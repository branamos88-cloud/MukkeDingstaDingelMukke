import os
import shutil
import tempfile
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from backend.database.models import DATA_ROOT, gen_uuid
from backend.routers.stems_manifest_api import get_stems_manifest
from backend.schemas.contracts import DemucsRequest, ProjectID
from backend.services.media import (
    audio_file,
    project_dir,
    public_url,
    run_tool,
    save_audio_upload,
)

router = APIRouter(prefix="/api/demucs", tags=["Stem-Separation"])


def configured() -> bool:
    # The standard CLI auto-downloads missing checkpoints. Use a local repository
    # or an explicitly configured offline wrapper rather than doing that on upload.
    binary = os.getenv("DEMUCS_CLI", "demucs")
    repo = os.getenv("DEMUCS_REPO")
    return bool(shutil.which(binary) and (Path(repo).is_dir() if repo else os.getenv("DEMUCS_CLI")))


def run_demucs_cli(
    abs_audio_path: Path, project_id: str, six_stems: bool = True, stem_count: int | None = None
) -> dict:
    if not configured():
        raise HTTPException(503, "Demucs und lokales Modellverzeichnis DEMUCS_REPO einrichten.")
    count = stem_count or (6 if six_stems else 4)
    model = "htdemucs_6s" if count == 6 else "htdemucs"
    expected = ["vocals", "no_vocals"] if count == 2 else ["vocals", "bass", "drums", "other"]
    if count == 6:
        expected += ["guitar", "piano"]
    project = project_dir("stems", project_id)
    stem_set = gen_uuid()
    with tempfile.TemporaryDirectory(dir=DATA_ROOT) as scratch:
        cmd = [os.getenv("DEMUCS_CLI", "demucs"), "-n", model, "--out", scratch]
        if count == 2:
            cmd += ["--two-stems", "vocals"]
        if os.getenv("DEMUCS_REPO"):
            cmd += ["--repo", os.environ["DEMUCS_REPO"]]
        run_tool([*cmd, abs_audio_path], "Demucs")
        output = Path(scratch) / model / abs_audio_path.stem
        for name in expected:
            path = output / f"{name}.wav"
            if not path.is_file() or path.stat().st_size <= 44 or path.resolve() != path:
                raise HTTPException(502, f"Demucs: Spur {name} fehlt oder ist leer.")
        # Publish the entire set in one rename after all requested files have arrived.
        destination = project / stem_set / model / abs_audio_path.stem
        destination.parent.mkdir(parents=True, exist_ok=True)
        output.rename(destination)
    manifest = get_stems_manifest(project_id, stem_set)
    return {
        "ok": True,
        "project_id": project_id,
        "stem_set": stem_set,
        "stems": {stem["id"]: stem["url"] for stem in manifest["stems"]},
    }


@router.post("/separate")
def separate_existing_track(req: DemucsRequest) -> dict:
    path = audio_file(req.project_id, req.audio_rel_path)
    return run_demucs_cli(path, req.project_id, req.six_stems, req.stem_count)


@router.post("/upload-and-separate")
def upload_and_separate(
    project_id: Annotated[ProjectID, Form()],
    file: Annotated[UploadFile, File()],
    six_stems: Annotated[bool, Form()] = True,
    stem_count: Annotated[Literal["2", "4", "6"] | None, Form()] = None,
) -> dict:
    path = save_audio_upload(project_id, file)
    result = run_demucs_cli(path, project_id, six_stems, int(stem_count) if stem_count else None)
    return {**result, "source_url": public_url(path)}
