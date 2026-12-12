import os
import tempfile
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from backend.database.models import DATA_ROOT, gen_uuid
from backend.routers.stems_manifest_api import find_stem_dir
from backend.schemas.contracts import MidiAndMasterRequest, VoiceConvertRequest
from backend.services.media import (
    audio_file,
    copy_limited,
    ffmpeg,
    project_dir,
    public_url,
    run_tool,
    sha256_file,
)

router = APIRouter(prefix="/api/voice", tags=["Stimme und Mastering"])
VOICE_ROOT = DATA_ROOT / "voice_profiles"


def _require_consent(confirmed: bool) -> None:
    if not confirmed:
        raise HTTPException(403, "Die Einwilligung des Stimminhabers muss bestätigt werden.")


def _require_trusted_file(path: Path) -> None:
    # .pth is potentially executable pickle, and FAISS indexes are native inputs.
    # Consent to a voice is NOT permission to execute arbitrary uploaded models.
    trusted = {s.strip().lower() for s in os.getenv("RVC_TRUSTED_SHA256", "").split(",")}
    if path.is_symlink() or sha256_file(path) not in trusted:
        raise HTTPException(403, "Stimmdatei nicht vom Betreiber freigegeben (RVC_TRUSTED_SHA256).")


@router.post("/upload-profile")
def upload_voice_profile(
    profile_name: Annotated[str, Form(min_length=1, max_length=120)],
    consent_confirmed: Annotated[bool, Form()],
    pth_file: Annotated[UploadFile, File()],
    index_file: Annotated[UploadFile | None, File()] = None,
) -> dict:
    _require_consent(consent_confirmed)
    if not os.getenv("RVC_TRUSTED_SHA256"):
        raise HTTPException(403, "Der Betreiber muss geprüfte RVC-Dateien vor dem Upload freigeben.")
    profile_id = f"vp_{gen_uuid()}"
    VOICE_ROOT.mkdir(exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=VOICE_ROOT) as tmp:
        folder = Path(tmp) / profile_id
        folder.mkdir(mode=0o700)
        for upload, name in ((pth_file, "model.pth"), (index_file, "added.index")):
            if upload is None:
                continue
            if Path(upload.filename or "").suffix.lower() != Path(name).suffix:
                raise HTTPException(400, "Ungültiger Stimmprofil-Dateityp.")
            copy_limited(upload, folder / name, 512 * 1024 * 1024)
            _require_trusted_file(folder / name)
        folder.rename(VOICE_ROOT / profile_id)
    return {
        "ok": True,
        "voice_profile_id": profile_id,
        "profile_name": profile_name,
        "has_index": index_file is not None,
    }


def _mix_aligned(backing: list[Path], converted: Path, remix: Path) -> None:
    # Use the backing length even when the converted voice is shorter. Reset all
    # timestamps to the same sample clock BEFORE amix, never mix original vocals in.
    inputs = [*backing, converted]
    filters = [f"[{i}:a]aresample=44100,asetpts=N/SR/TB[a{i}]" for i in range(len(inputs))]
    labels = "".join(f"[a{i}]" for i in range(len(inputs)))
    filters.append(f"{labels}amix=inputs={len(inputs)}:duration=first:dropout_transition=0:normalize=0[mix]")
    ffmpeg(
        *[arg for path in inputs for arg in ("-i", path)],
        "-filter_complex",
        ";".join(filters),
        "-map",
        "[mix]",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "320k",
        remix,
    )


@router.post("/convert")
def convert_vocals_and_remix(req: VoiceConvertRequest) -> dict:
    _require_consent(req.consent_confirmed)
    profile = VOICE_ROOT / req.voice_profile_id
    pth, index = profile / "model.pth", profile / "added.index"
    if profile.resolve() != profile or not pth.is_file():
        raise HTTPException(404, "Stimmprofil nicht gefunden.")
    _require_trusted_file(pth)
    folder = find_stem_dir(req.project_id, req.stem_set)
    tracks = [folder / f"{key}.wav" for key in ("no_vocals", "drums", "bass", "other", "guitar", "piano")]
    backing = [p for p in tracks if p.is_file() and p.resolve() == p]
    if not backing:
        raise HTTPException(404, "Instrumentalspuren fehlen.")
    destination = project_dir("post", req.project_id) / gen_uuid()
    with tempfile.TemporaryDirectory(dir=DATA_ROOT) as scratch:
        converted = Path(scratch) / "cloned_vocals.wav"
        remix = Path(scratch) / "master_rvc_remix.mp3"
        command = [
            os.getenv("RVC_INFER_CLI", "rvc-cli"),
            "--model",
            pth,
            "--input",
            folder / "vocals.wav",
            "--output",
            converted,
            "--f0method",
            req.f0_method,
            "--f0up_key",
            str(req.pitch_shift),
        ]
        if index.is_file():
            _require_trusted_file(index)
            command.extend(["--index", index])
        run_tool(command, "RVC")
        if not converted.is_file() or converted.resolve() != converted:
            raise HTTPException(502, "Keine konvertierte Gesangsspur erhalten.")
        _mix_aligned(backing, converted, remix)
        destination.mkdir(parents=True)
        vocals = converted.replace(destination / converted.name)
        master = remix.replace(destination / remix.name)
    return {
        "ok": True,
        "project_id": req.project_id,
        "cloned_vocals_url": public_url(vocals),
        "master_remix_url": public_url(master),
    }


@router.post("/midi-and-master")
def extract_midi_and_matchering(req: MidiAndMasterRequest) -> dict:
    target = audio_file(req.project_id, req.target_audio_rel_path)
    reference = (
        audio_file(req.project_id, req.reference_audio_rel_path) if req.reference_audio_rel_path else None
    )
    try:
        from basic_pitch import ICASSP_2022_MODEL_PATH
        from basic_pitch.inference import predict_and_save

        if reference:
            import matchering as mg
    except ImportError as exc:
        raise HTTPException(503, "Basic Pitch oder Matchering ist nicht installiert.") from exc
    output = project_dir("post", req.project_id) / gen_uuid()
    with tempfile.TemporaryDirectory(dir=DATA_ROOT) as scratch:
        midi = Path(scratch) / f"{target.stem}_basic_pitch.mid"
        master = Path(scratch) / f"{target.stem}_mastered.wav"
        try:
            predict_and_save(
                audio_path_list=[target],
                output_directory=Path(scratch),
                save_midi=True,
                sonify_midi=False,
                save_model_outputs=False,
                save_notes=False,
                model_or_model_path=ICASSP_2022_MODEL_PATH,
            )
            if reference:
                mg.process(target=str(target), reference=str(reference), results=[mg.pcm24(str(master))])
            if not midi.stat().st_size or (reference and not master.stat().st_size):
                raise ValueError("Leere Ausgabe")
        except Exception as exc:
            raise HTTPException(502, "MIDI-Analyse oder Mastering fehlgeschlagen.") from exc
        output.mkdir(parents=True)
        midi_url = public_url(midi.replace(output / midi.name))
        master_url = public_url(master.replace(output / master.name)) if reference else None
    return {"ok": True, "midi_url": midi_url, "mastered_url": master_url}
