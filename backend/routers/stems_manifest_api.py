from pathlib import Path

from fastapi import APIRouter, HTTPException

from backend.database.models import MEDIA_ROOT
from backend.schemas.contracts import Identifier, ProjectID
from backend.services.media import checked_id, project_dir, public_url

router = APIRouter(prefix="/api/audio", tags=["Stems-Manifest"])
STEMS_ROOT = MEDIA_ROOT / "stems"
STEM_PALETTE = {
    "vocals": {"order": 1, "label": "Vocals", "color": "#ff3b1f"},
    "drums": {"order": 2, "label": "Drums", "color": "#f5a623"},
    "bass": {"order": 3, "label": "808 / Bass", "color": "#9b51e0"},
    "guitar": {"order": 4, "label": "Guitar", "color": "#2d9cdb"},
    "piano": {"order": 5, "label": "Keys / Piano", "color": "#27ae60"},
    "other": {"order": 6, "label": "Synths / Other", "color": "#56ccf2"},
    "no_vocals": {"order": 7, "label": "Instrumental", "color": "#56ccf2"},
}


def find_stem_dir(project_id: str, stem_set: str | None = None) -> Path:
    base = project_dir("stems", project_id)
    if stem_set:
        base /= checked_id(stem_set)
    # Do not combine multiple separations or the subsequent RVC outputs in one mix.
    candidates = [p.parent for p in base.rglob("vocals.wav") if p.is_file() and p.resolve() == p]
    if not candidates:
        raise HTTPException(404, "Keine Stem-Spuren im Projekt gefunden.")
    return max(candidates, key=lambda p: (p.stat().st_mtime_ns, str(p)))


@router.get("/stems/{project_id}/manifest")
def get_stems_manifest(project_id: ProjectID, stem_set: Identifier | None = None) -> dict:
    folder = find_stem_dir(project_id, stem_set)
    stems = []
    for key, meta in STEM_PALETTE.items():
        path = folder / f"{key}.wav"
        if path.is_file() and path.resolve() == path:
            stems.append({"id": key, **meta, "url": public_url(path), "size_bytes": path.stat().st_size})
    stems.sort(key=lambda s: (s["order"], s["id"]))
    parts = folder.relative_to(STEMS_ROOT / project_id).parts
    return {
        "project_id": project_id,
        "stem_set": parts[0] if parts else None,
        "stem_count": len(stems),
        "stems": stems,
    }
