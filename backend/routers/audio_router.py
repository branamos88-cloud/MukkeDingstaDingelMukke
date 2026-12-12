"""Durable, idempotent admission and a single GPU lane for a local studio."""

import asyncio
import json
import os
import shutil
import subprocess
import sys
import tempfile
import wave
from concurrent.futures import ThreadPoolExecutor
from importlib.util import find_spec
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, Header, HTTPException, UploadFile
from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert

from backend.database.models import DATA_ROOT, ROOT, AudioJob, SessionLocal, gen_uuid
from backend.schemas.contracts import Identifier, ProjectID, WorkbenchDispatch
from backend.services import openapi_audio
from backend.services.media import (
    WORKER_TIMEOUT,
    audio_format,
    ffmpeg,
    ffmpeg_bin,
    project_dir,
    public_url,
    save_audio_upload,
    worker_environment,
)

router = APIRouter(prefix="/api/studio", tags=["Audio-Worker"])
_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="studio-render")
ENGINES = {
    "ace_step_1_5": ("ACESTEP_ROOT", "ACESTEP_PYTHON", "acestep"),
    "heartmula_3b": ("HEARTMULA_MODEL_PATH", "HEARTMULA_PYTHON", "heartlib"),
    "musicgen_large": ("MUSICGEN_MODEL_PATH", "MUSICGEN_PYTHON", "transformers"),
    "yue2_3b": ("YUE2_GGUF_MODEL", None, None),
}


def engine_configured(name: str) -> bool:
    model_var, python_var, package = ENGINES[name]
    path = os.getenv(model_var)
    if not path or not Path(path).exists() or not ffmpeg_bin():
        return False
    if not package:
        return bool(Path(path).is_file() and shutil.which(os.getenv("AUDIO_CPP_CLI", "audio-cli")))
    if os.getenv(python_var):
        return bool(shutil.which(os.environ[python_var]))
    return find_spec(package) is not None and find_spec("torch") is not None


def _local_render(dispatch: dict, raw: Path) -> None:
    name = dispatch["engine"]
    model_var, python_var, _ = ENGINES[name]
    if not engine_configured(name):
        raise HTTPException(503, f"{name} ist nicht eingerichtet ({model_var}, Laufzeit und FFmpeg prüfen).")
    python = os.getenv(python_var, sys.executable) if python_var else sys.executable
    # The subprocess owns all SDK/CUDA references. It cannot leak a pipeline between jobs.
    subprocess.run(
        [python, "-m", "backend.services.render", str(raw)],
        input=json.dumps(dispatch).encode(),
        cwd=ROOT,
        env=worker_environment(),
        check=True,
        timeout=WORKER_TIMEOUT + 30,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def _run_engine(dispatch: dict, destination: Path) -> None:
    with tempfile.TemporaryDirectory(dir=DATA_ROOT) as scratch:
        raw = Path(scratch) / "raw.wav"
        if "adapter" in dispatch:
            openapi_audio.render_tool(dispatch["adapter"], dispatch, raw)
        else:
            _local_render(dispatch, raw)
        if not raw.is_file() or raw.resolve() != raw:
            raise HTTPException(502, "Der Renderer hat keine Audiodatei geliefert.")
        with raw.open("rb") as stream:
            fmt = audio_format(stream.read(16))
        if not fmt:
            raise HTTPException(502, "Unbekanntes Audioformat des Renderers.")
        checked = raw.with_name("validated.wav")
        ffmpeg(
            "-xerror",
            "-protocol_whitelist",
            "file,pipe",
            "-f",
            fmt,
            "-i",
            raw,
            "-vn",
            "-ac",
            "2",
            "-c:a",
            "pcm_s16le",
            checked,
        )
        with wave.open(str(checked), "rb") as wav:
            if checked.stat().st_size <= 10_240 or wav.getnframes() <= wav.getframerate() * 5:
                raise HTTPException(502, "Der Audio-Stream ist unvollständig.")
        destination.parent.mkdir(parents=True, exist_ok=True)
        checked.replace(destination)


def _execute_audio_job(job_id: str) -> None:
    with SessionLocal.begin() as db:
        # A sync retry may arrive while a restored job is already running.
        claim = db.execute(
            update(AudioJob)
            .where(AudioJob.id == job_id, AudioJob.status == "queued")
            .values(status="running")
        )
        if not claim.rowcount:
            return
        dispatch = db.get(AudioJob, job_id).dispatch
    try:
        path = project_dir("projects", dispatch["project_id"]) / f"master_{job_id}.wav"
        _run_engine(dispatch, path)
        result = {"status": "completed", "audio_url": public_url(path)}
    except HTTPException as exc:
        result = {"status": "failed", "error": exc.detail}
    except subprocess.TimeoutExpired:
        result = {"status": "failed", "error": "Zeitlimit für die Audiosynthese überschritten."}
    except Exception:  # noqa: BLE001 - terminal job boundary, never leave a renderer stuck in running
        result = {
            "status": "failed",
            "error": "Audio-Worker fehlgeschlagen. SDK, Modell und Ressourcen prüfen.",
        }
    with SessionLocal.begin() as db:
        db.execute(update(AudioJob).where(AudioJob.id == job_id).values(**result))


def recover_jobs() -> None:
    # A process crash cannot tell us whether an in-flight, possibly expensive render
    # finished. Do not charge twice; requeue only jobs never claimed by the worker.
    with SessionLocal.begin() as db:
        db.execute(
            update(AudioJob)
            .where(AudioJob.status == "running")
            .values(status="failed", error="Worker wurde unterbrochen. Bitte bewusst neu starten.")
        )
        waiting = db.scalars(
            select(AudioJob.id).where(AudioJob.status == "queued").order_by(AudioJob.created_at)
        ).all()
    for job_id in waiting:
        _executor.submit(_execute_audio_job, job_id)


def public_job(job: AudioJob) -> dict:
    info = {
        "job_id": job.id,
        "project_id": job.project_id,
        "engine": job.dispatch.get("adapter") or job.dispatch["engine"],
        "status": job.status,
    }
    if job.status == "completed":
        info["audio_url"] = job.audio_url
    if job.error:
        info["error"] = job.error
    return info


@router.post("/render-audio", status_code=202)
def render_audio(
    dispatch: WorkbenchDispatch,
    idempotency_key: Annotated[str | None, Header(pattern=r"^[0-9a-f]{32}$")] = None,
    adapter: Annotated[
        Literal["adapter_local_onnx_or_server", "adapter_tunee_mcp", "adapter_custom_openapi"],
        Header(alias="X-Studio-Adapter"),
    ] = "adapter_local_onnx_or_server",
) -> dict:
    job_id = idempotency_key or gen_uuid()
    payload = dispatch.model_dump(mode="json")
    if adapter != "adapter_local_onnx_or_server":
        if not openapi_audio.configured()[adapter]:
            raise HTTPException(409, "Gewählter Adapter ist im Gateway nicht aktiviert.")
        payload.pop("engine")
        payload["adapter"] = adapter
    with SessionLocal.begin() as db:
        inserted = db.execute(
            insert(AudioJob)
            .values(
                id=job_id,
                project_id=dispatch.project_id,
                dispatch=payload,
                status="queued",
            )
            .on_conflict_do_nothing(index_elements=[AudioJob.id])
        )
        job = db.get(AudioJob, job_id)
        if job.dispatch != payload:
            raise HTTPException(409, "Diese Job-ID gehört zu einem anderen Auftrag.")
        snapshot = public_job(job)
    if inserted.rowcount:
        _executor.submit(_execute_audio_job, job_id)
    return snapshot


def _snapshot(job_id: str) -> dict:
    with SessionLocal() as db:
        job = db.get(AudioJob, job_id)
        if not job:
            raise HTTPException(404, "Job-ID unbekannt.")
        return public_job(job)


@router.get("/jobs/{job_id}")
async def get_job_status(job_id: Identifier, wait: int = 0) -> dict:
    # Optional bounded long poll. Do not hold a database session during the wait.
    result = await asyncio.to_thread(_snapshot, job_id)
    first = result["status"]
    for _ in range(min(25, wait)):
        if result["status"] != first or first not in {"queued", "running"}:
            break
        await asyncio.sleep(1)
        result = await asyncio.to_thread(_snapshot, job_id)
    return result


@router.post("/upload")
def upload_audio(project_id: Annotated[ProjectID, Form()], file: Annotated[UploadFile, File()]) -> dict:
    source = save_audio_upload(project_id, file)
    return {"project_id": project_id, "source_url": public_url(source)}
