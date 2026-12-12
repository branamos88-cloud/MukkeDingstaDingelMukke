"""The only conversion between public URLs and paths on the local filesystem."""

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from fastapi import HTTPException, UploadFile
from fastapi.staticfiles import StaticFiles

from backend.database.models import DATA_ROOT, MEDIA_ROOT, gen_uuid
from backend.schemas.contracts import PROJECT_ID_PATTERN

AUDIO_EXTENSIONS = {".wav", ".mp3", ".ogg", ".flac"}
PUBLIC_EXTENSIONS = AUDIO_EXTENSIONS | {".glb", ".pdf", ".mid", ".mp4", ".webm"}
MAX_AUDIO_BYTES = 96 * 1024 * 1024
WORKER_TIMEOUT = max(300, int(os.getenv("STUDIO_JOB_TIMEOUT", "1200")))


class PublicMedia(StaticFiles):
    async def get_response(self, path, scope):
        if Path(path).suffix.lower() not in PUBLIC_EXTENSIONS:
            raise HTTPException(404, "Medium nicht gefunden.")
        return await super().get_response(path, scope)


def checked_id(value: str) -> str:
    if not (1 <= len(value) <= 64 and PROJECT_ID_PATTERN.fullmatch(value)):
        raise HTTPException(400, "Ungültige ID.")
    return value


def public_url(path: Path) -> str:
    return "/media/" + path.resolve().relative_to(MEDIA_ROOT).as_posix()


def project_dir(area: str, project_id: str) -> Path:
    directory = MEDIA_ROOT / area / checked_id(project_id)
    if directory.resolve() != directory:
        raise HTTPException(400, "Ungültiges Projektverzeichnis.")
    return directory


def audio_file(project_id: str, rel_path: str) -> Path:
    rel = rel_path.removeprefix("/").removeprefix("media/")
    parts = rel.split("/")
    if (
        len(parts) < 3
        or parts[0] not in {"projects", "stems", "uploads", "post"}
        or parts[1] != project_id
        or not all(len(p.encode()) <= 255 and re.fullmatch(r"[\w-][\w.-]*", p) for p in parts)
    ):
        raise HTTPException(400, "Die Datei muss zum gewählten Projekt gehören.")
    path = project_dir(parts[0], project_id).joinpath(*parts[2:])
    if path.resolve() != path or path.suffix.lower() not in AUDIO_EXTENSIONS:
        raise HTTPException(400, "Ungültiger Audiopfad.")
    if not path.is_file():
        raise HTTPException(404, "Audiodatei nicht gefunden.")
    return path


def sha256_file(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def ffmpeg_bin() -> str | None:
    binary = shutil.which(os.getenv("FFMPEG_BINARY", "ffmpeg"))
    if binary:
        return binary
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, RuntimeError):
        return None


def worker_environment() -> dict[str, str]:
    environment = {
        k: v
        for k, v in os.environ.items()
        if not k.upper().endswith(("_TOKEN", "_KEY", "_SECRET", "_PASSWORD"))
    }
    environment.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", TRANSFORMERS_OFFLINE="1")
    return environment


def run_tool(args: list, name: str, timeout: int = WORKER_TIMEOUT) -> None:
    try:
        subprocess.run(
            args,
            check=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            env=worker_environment(),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(504, f"Zeitüberschreitung bei {name}.") from exc
    except FileNotFoundError as exc:
        raise HTTPException(503, f"{name} ist nicht installiert.") from exc
    except (OSError, subprocess.CalledProcessError) as exc:
        raise HTTPException(502, f"{name} konnte die Verarbeitung nicht abschließen.") from exc


def ffmpeg(*args) -> None:
    binary = ffmpeg_bin()
    if not binary:
        raise HTTPException(503, "FFmpeg ist nicht installiert.")
    run_tool([binary, "-nostdin", "-loglevel", "error", "-y", *args], "FFmpeg")


def audio_format(header: bytes) -> str | None:
    if header[:4] == b"RIFF" and header[8:12] == b"WAVE":
        return "wav"
    if header.startswith(b"ID3") or (len(header) >= 2 and header[0] == 255 and header[1] & 0xE6 == 0xE2):
        return "mp3"
    if header.startswith(b"fLaC"):
        return "flac"
    if header.startswith(b"OggS"):
        return "ogg"
    return None


def copy_limited(upload: UploadFile, path: Path, limit: int) -> None:
    total = 0
    upload.file.seek(0)
    with path.open("xb") as output:
        while chunk := upload.file.read(1024 * 1024):
            total += len(chunk)
            if total > limit:
                raise HTTPException(413, "Die Datei ist zu groß.")
            output.write(chunk)
    if total < 1024:
        raise HTTPException(400, "Die Datei ist leer oder unvollständig.")


def save_audio_upload(project_id: str, upload: UploadFile) -> Path:
    directory = project_dir("uploads", project_id)
    fmt = audio_format(upload.file.read(16))
    if not fmt:
        raise HTTPException(400, "Magic Bytes: WAV, MP3, OGG oder FLAC erwartet.")
    # Do not trust client filename, MIME type or a magic string on its own.
    with tempfile.TemporaryDirectory(dir=DATA_ROOT) as scratch:
        path = Path(scratch) / f"{gen_uuid()}.{fmt}"
        copy_limited(upload, path, MAX_AUDIO_BYTES)
        try:
            ffmpeg(
                "-xerror",
                "-protocol_whitelist",
                "file,pipe",
                "-f",
                fmt,
                "-i",
                path,
                "-map",
                "0:a:0",
                "-f",
                "null",
                "-",
            )
        except HTTPException as exc:
            if exc.status_code == 502:
                raise HTTPException(400, "Audio konnte nicht dekodiert werden.") from exc
            raise
        directory.mkdir(parents=True, exist_ok=True)
        return path.replace(directory / path.name)
