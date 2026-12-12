import os
import shutil
from contextlib import asynccontextmanager
from importlib.util import find_spec
from typing import Annotated

import httpx
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.types import ASGIApp, Receive, Scope, Send

from backend.database.models import MEDIA_ROOT, ROOT, Character, get_db, init_db
from backend.routers import (
    audio_router,
    routes_demucs,
    routes_voice,
    stems_manifest_api,
)
from backend.schemas.contracts import (
    AgentResponseContract,
    ChatTurnRequest,
    ClearanceRequest,
    ProjectID,
    SceneList,
)
from backend.services import openapi_audio
from backend.services.clearance import generate_isrc_certificate
from backend.services.media import MAX_AUDIO_BYTES, PublicMedia, ffmpeg_bin, public_url
from backend.services.orchestrator import SandboxedChatOrchestrator
from backend.services.storyboard import read_scenes, replace_scenes

Database = Annotated[Session, Depends(get_db)]
FRONTEND = ROOT / "frontend"
ORIGINS = [o.strip() for o in os.getenv("STUDIO_ORIGINS", "").split(",") if o.strip() and o.strip() != "*"]
WRITE_METHODS = {"POST", "PUT", "DELETE", "PATCH"}
# Multipart envelope in addition to the checked per-file sizes in the routers.
UPLOAD_LIMITS = {
    "/api/voice/upload-profile": 1024 * 1024 * 1024,
    "/api/studio/upload": MAX_AUDIO_BYTES,
    "/api/demucs/upload-and-separate": MAX_AUDIO_BYTES,
}
init_db()
orchestrator = SandboxedChatOrchestrator()


class RequestSizeLimit:
    """Stop oversized bodies before FastAPI materializes JSON or spools uploads."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] not in WRITE_METHODS:
            return await self.app(scope, receive, send)
        remaining = UPLOAD_LIMITS.get(scope["path"].rstrip("/"), 6 * 1024 * 1024) + 65536
        size = dict(scope["headers"]).get(b"content-length", b"0")
        if not size.isdigit() or len(size) > 12 or int(size) > remaining:
            response = JSONResponse({"detail": "Anfrage zu groß."}, status_code=413)
            return await response(scope, receive, send)

        async def bounded_receive():
            nonlocal remaining
            message = await receive()
            remaining -= len(message.get("body", b""))
            if remaining < 0:
                raise HTTPException(413, "Anfrage zu groß.")
            return message

        await self.app(scope, bounded_receive, send)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    audio_router.recover_jobs()
    yield


app = FastAPI(
    title="Autonomous Music & Music Video Studio Gateway",
    version="2.0.0",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
)
app.add_middleware(RequestSizeLimit)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=["Content-Type", "Idempotency-Key", "X-Studio-Adapter"],
)


@app.middleware("http")
async def local_boundary(request: Request, call_next):
    origin = request.headers.get("origin")
    if (
        request.method in WRITE_METHODS
        and origin
        and origin not in ORIGINS
        and request.headers.get("sec-fetch-site") != "same-origin"
        and origin != f"{request.url.scheme}://{request.headers.get('host')}"
    ):
        return JSONResponse({"detail": "Fremder Ursprung."}, status_code=403)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; "
        "media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'"
    )
    if request.url.path.startswith(("/api/", "/media/")):
        response.headers["Cache-Control"] = "private, no-store"
    return response


app.include_router(audio_router.router)
app.include_router(routes_demucs.router)
app.include_router(stems_manifest_api.router)
app.include_router(routes_voice.router)


@app.get("/api/health")
def health_check() -> dict:
    return {"status": "ok"}


@app.get("/api/studio/capabilities")
def capabilities() -> dict:
    embeddings = FRONTEND / "models" / "mixedbread-ai" / "mxbai-embed-xsmall-v1"
    return {
        "engines": {name: audio_router.engine_configured(name) for name in audio_router.ENGINES},
        "adapters": openapi_audio.configured(),
        "orchestrator": bool(os.getenv("VLLM_BASE_URL")),
        "external_chat": orchestrator.external_chat,
        "embeddings": (embeddings / "onnx" / "model_quantized.onnx").is_file(),
        "ffmpeg": bool(ffmpeg_bin()),
        "demucs": routes_demucs.configured(),
        "rvc": bool(os.getenv("RVC_TRUSTED_SHA256") and shutil.which(os.getenv("RVC_INFER_CLI", "rvc-cli"))),
        "basic_pitch": find_spec("basic_pitch") is not None,
        "matchering": find_spec("matchering") is not None,
    }


@app.get("/api/chat/schema")
def chat_schema() -> dict:
    return AgentResponseContract.model_json_schema()


@app.post("/api/chat/turn", response_model=AgentResponseContract)
async def chat_turn(req: ChatTurnRequest, db: Database) -> AgentResponseContract:
    try:
        contract = await orchestrator.run_turn([m.model_dump() for m in req.history], fast_mode=req.fast_mode)
    except httpx.TimeoutException as exc:
        raise HTTPException(504, "Der Orchestrator antwortet nicht rechtzeitig.") from exc
    except httpx.RequestError as exc:
        raise HTTPException(503, "Orchestrator nicht erreichbar. VLLM_BASE_URL prüfen.") from exc
    except (httpx.HTTPStatusError, httpx.InvalidURL, ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(502, "Ungültige Modellantwort. Modell und JSON-Schema prüfen.") from exc
    if contract.dispatch:
        # Bind the project BEFORE storing scenes. The model must not redirect a write
        # to a different project from the one the caller selected.
        disp = contract.dispatch
        disp.project_id = req.project_id or disp.project_id
        disp.engine = req.engine or disp.engine
        replace_scenes(db, disp.project_id, disp.storyboard)
    return contract


@app.get("/api/storyboard/{project_id}")
def get_storyboard(project_id: ProjectID, db: Database) -> SceneList:
    return SceneList(storyboard=read_scenes(db, project_id))


@app.put("/api/storyboard/{project_id}")
def save_storyboard(project_id: ProjectID, data: SceneList, db: Database) -> SceneList:
    replace_scenes(db, project_id, data.storyboard)
    return data


@app.get("/api/characters")
def characters(db: Database) -> list[dict]:
    items = []
    for actor in db.scalars(select(Character).order_by(Character.name, Character.id)):
        path = (MEDIA_ROOT / actor.mesh_glb_path.removeprefix("/media/")).resolve()
        if path.is_relative_to(MEDIA_ROOT) and path.suffix == ".glb" and path.is_file():
            items.append({"id": actor.id, "name": actor.name, "mesh_glb_path": public_url(path)})
    return items


@app.post("/api/clearance/generate")
def clearance(req: ClearanceRequest) -> dict:
    return generate_isrc_certificate(req)


app.mount("/media", PublicMedia(directory=MEDIA_ROOT), name="media")
app.mount("/", StaticFiles(directory=FRONTEND, html=True), name="studio")
