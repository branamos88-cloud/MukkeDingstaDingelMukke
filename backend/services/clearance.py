from datetime import UTC, datetime
from pathlib import Path

from fpdf import FPDF

from backend.database.models import gen_uuid
from backend.schemas.contracts import ClearanceRequest
from backend.services.media import audio_file, project_dir, public_url, sha256_file


def generate_isrc_certificate(req: ClearanceRequest) -> dict:
    audio = audio_file(req.project_id, req.audio_rel_path)
    digest = sha256_file(audio)
    issued = datetime.now(UTC)
    designation = int(digest[:8], 16) % 100000
    isrc = f"{req.country_code.upper()}-{req.registrant_code.upper()}-{issued:%y}-{designation:05d}"
    # A hash-derived designation is only a proposal. Do not imply official registration
    # or overwrite another certificate when two 5-digit designations collide.
    path = project_dir("clearance", req.project_id) / gen_uuid() / f"{isrc}.pdf"
    pdf = FPDF()
    pdf.add_page()
    pdf.set_margins(20, 20, 20)
    pdf.set_y(23)
    font_file = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    if font_file.exists():
        pdf.add_font("Studio", fname=str(font_file))
    pdf.set_text_color(242, 75, 35)
    pdf.set_font("Helvetica", "B", 15)
    pdf.multi_cell(0, 9, "TUNEE    /    MASTER CLEARANCE", new_x="LMARGIN")
    pdf.set_text_color(24, 24, 26)
    pdf.set_font("Helvetica", "B", 23)
    pdf.multi_cell(0, 18, f"ISRC   {isrc}", new_x="LMARGIN")
    pdf.set_font("Helvetica", size=10)
    pdf.multi_cell(
        0, 8, "ISO 3901  /  Lokaler Entwurf - keine Registrierung oder Rechtepruefung.", new_x="LMARGIN"
    )
    pdf.ln(8)
    pdf.set_font("Studio" if font_file.exists() else "Helvetica", size=11)
    for key, value in (
        ("Projekt", req.project_id),
        ("Titel", req.title),
        ("Artist / Rechteinhaber", req.artist_name),
        ("Erstellt (UTC)", issued.isoformat(timespec="seconds")),
    ):
        text = f"{key}: {value}"
        if not font_file.exists():
            text = text.encode("latin-1", "replace").decode("latin-1")
        pdf.multi_cell(0, 8, text, new_x="LMARGIN")
    pdf.ln(8)
    pdf.set_font("Courier", size=10)
    pdf.multi_cell(0, 7, f"SHA-256 Master Fingerprint\n{digest}", new_x="LMARGIN")
    path.parent.mkdir(parents=True)
    pdf.output(str(path))
    return {"ok": True, "isrc": isrc, "sha256": digest, "certificate_url": public_url(path), "draft": True}
