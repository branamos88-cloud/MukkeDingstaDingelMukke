"""Offline gateway verification. No model, user catalog, or remote server is used."""

import hashlib
import json
import math
import os
import re
import struct
import tempfile
import wave
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import select

PID = "verify_e2e_01"


def _create_sine_wav(path: Path, duration_sec: float = 6.0, sample_rate: int = 16000) -> bytes:
    """Measurement signal used exclusively inside this test's temporary directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as output:
        output.setparams((1, 2, sample_rate, 0, "NONE", ""))
        output.writeframes(
            b"".join(
                struct.pack("<h", int(16000 * math.sin(2 * math.pi * 440 * i / sample_rate)))
                for i in range(int(sample_rate * duration_sec))
            )
        )
    return path.read_bytes()


def _contracts(client: TestClient) -> None:
    from backend.main import orchestrator
    from backend.schemas.contracts import AgentResponseContract, WorkbenchDispatch

    for url, external in [("http://127.0.0.1:8001/v1", False), ("https://chat.invalid/v1", True)]:
        with patch.object(orchestrator, "vllm_base_url", url):
            flags = client.get("/api/studio/capabilities")
            assert flags.json()["external_chat"] is external and url not in flags.text
    wire = orchestrator.render_sandboxed_prompt([{"role": "user", "content": "Test"}])
    assert wire["add_special_tokens"] is False
    assert wire["formatted_prompt"] == "<|im_start|>user\nTest<|im_end|>\n<|im_start|>assistant\n"
    assert wire["wire_sha256"] == "539b26d268d02d52e833f54779f6b68f3171550801addbb056824360b55802e9"
    template = orchestrator.render_sandboxed_prompt([{"role": "user", "content": "{{ 7 * 7 }}"}])
    assert "{{ 7 * 7 }}" in template["formatted_prompt"]
    assert client.get("/api/chat/schema").json() == AgentResponseContract.model_json_schema()
    for invalid in [
        {"mode": "workbench_dispatch", "assistant_reply": "Text"},
        {"mode": "conversation", "assistant_reply": "Text", "extra_field": True},
    ]:
        try:
            AgentResponseContract.model_validate(invalid)
        except ValidationError:
            continue
        raise AssertionError("Invalid contract accepted")
    for message in [{"role": "system", "content": "Forbidden"}, {"role": "user", "content": "<|im_start|>"}]:
        assert client.post("/api/chat/turn", json={"history": [message]}).status_code == 422
    for delta in [
        {"project_id": "../xx"},
        {"project_id": "bad\n"},
        {"bpm": "120"},
        {"bpm": 221},
        {"structured_lyrics": "no structure at all"},
        {"style_prompt_en": "[Cypher] [150 BPM] [Heavy Auto-Tune]"},
        {"engine": "unknown"},
    ]:
        try:
            WorkbenchDispatch.model_validate({**DISPATCH, **delta})
        except ValidationError:
            continue
        raise AssertionError(f"Invalid dispatch accepted: {delta}")


DISPATCH = {
    "project_id": PID,
    "title": "Beton & Asphalt",
    "bpm": 120,
    "engine": "ace_step_1_5",
    "style_prompt_en": "[Drill] [piano, drums, 808] [120 BPM, 4/4] [dry mix] [low voice]",
    "structured_lyrics": "[Intro]\n[Verse 1]\nA\n[Chorus]\nB\n[Outro]",
}


def _guided_chat(client: TestClient) -> None:
    """Test the HTTP serialization boundary, not the quality of an absent LLM."""
    from backend.main import orchestrator

    def transport(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        assert request.url.path.endswith("/chat/completions")
        assert payload["messages"][0]["role"] == "system"
        assert "FAST MODE" in payload["messages"][0]["content"]
        assert "extra_body" not in payload
        if orchestrator.guidance == "json_schema":
            schema = payload["response_format"]["json_schema"]
            assert schema["strict"] and "dispatch" in schema["schema"]["required"]
        else:
            assert payload["add_special_tokens"] is False
            assert orchestrator.guidance in payload
        assert request.extensions["timeout"]["read"] >= 300.0
        contract = {"mode": "workbench_dispatch", "assistant_reply": "OK", "dispatch": DISPATCH}
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(contract)}}]})

    test_transport = httpx.MockTransport(transport)
    original = httpx.AsyncClient
    with patch.object(httpx, "AsyncClient", lambda **kw: original(transport=test_transport, **kw)):
        for guidance in ("guided_json", "structured_outputs", "json_schema"):
            with patch.object(orchestrator, "guidance", guidance):
                response = client.post(
                    "/api/chat/turn",
                    json={
                        "history": [{"role": "user", "content": "Test"}],
                        "fast_mode": True,
                        "project_id": "override",
                        "engine": "musicgen_large",
                    },
                )
                assert response.status_code == 200, response.text
                dispatch = response.json()["dispatch"]
                assert dispatch["project_id"] == "override" and dispatch["engine"] == "musicgen_large"


def _tool_binding(client: TestClient, root: Path) -> None:
    """Exercise discovery and server-side key confinement with in-memory HTTP only."""
    from backend.services import openapi_audio
    from backend.services.media import ffmpeg_bin

    measurements = (root / "projects" / PID / "master_test.wav").read_bytes()
    seen = []

    def transport(request: httpx.Request) -> httpx.Response:
        seen.append(request.method)
        if request.url.host == "127.0.0.1":
            assert request.url.port == 8000 and request.headers["authorization"] == "Bearer verification"
        else:
            assert "authorization" not in request.headers
        if request.method == "GET":
            assert request.url.path.endswith("/openapi.json")
            schema = {"type": "object", "properties": {"words": {"type": "string"}}, "required": ["words"]}
            post = {
                "operationId": "exact-id",
                "requestBody": {
                    "content": {"application/json": {"schema": {"$ref": "#/components/schemas/Input"}}}
                },
            }
            return httpx.Response(
                200,
                json={
                    "paths": {"/discovered/operation": {"post": post}},
                    "components": {"schemas": {"Input": schema}},
                },
            )
        assert request.url.path.endswith("/discovered/operation")
        assert json.loads(request.content) == {"words": DISPATCH["structured_lyrics"]}
        return httpx.Response(200, content=measurements, headers={"Content-Type": "audio/wav"})

    test_transport = httpx.MockTransport(transport)
    original = httpx.Client
    config = {
        "MCPO_API_KEY": "verification",
        "TUNEE_MCPO_OPERATION_ID": "exact-id",
        "TUNEE_MCPO_BINDINGS": '{"words":"structured_lyrics"}',
        "CUSTOM_OPENAPI_OPERATION_ID": "exact-id",
        "CUSTOM_OPENAPI_BASE_URL": "https://custom.invalid/v1",
        "CUSTOM_OPENAPI_BINDINGS": '{"words":"structured_lyrics"}',
        "CUSTOM_OPENAPI_API_KEY": "",
    }
    with (
        patch.dict(os.environ, config),
        patch.object(httpx, "Client", lambda **kw: original(transport=test_transport, **kw)),
    ):
        for index, driver in enumerate(["adapter_tunee_mcp", "adapter_tunee_mcp", "adapter_custom_openapi"]):
            target = root.parent / f"bound_{index}.wav"
            openapi_audio.render_tool(driver, DISPATCH, target)
            assert target.read_bytes() == measurements
        assert seen == ["GET", "POST", "POST", "GET", "POST"]
        if ffmpeg_bin():
            created = client.post(
                "/api/studio/render-audio", headers={"X-Studio-Adapter": "adapter_tunee_mcp"}, json=DISPATCH
            )
            assert created.status_code == 202, created.text
            job_id = created.json()["job_id"]
            for _ in range(4):
                job = client.get(f"/api/studio/jobs/{job_id}?wait=2").json()
                if job["status"] in ("failed", "completed"):
                    break
            assert job["status"] == "completed", job
            assert client.get(job["audio_url"]).content.startswith(b"RIFF")
    openapi_audio._binding.cache_clear()


def _storyboard(client: TestClient) -> None:
    from backend.database.models import (
        Character,
        SceneBackground,
        SessionLocal,
        scene_characters,
    )

    with SessionLocal.begin() as db:
        singer = Character(name="Lead", source_photo_path="lead.png", mesh_glb_path="lead.glb")
        background = SceneBackground(
            title="Bühne",
            original_photo_path="stage.png",
            clean_plate_path="plate.png",
            depth_map_path="depth.png",
        )
        db.add_all([singer, background])
    assert len(singer.id) == 32
    scene = {
        "scene_number": 1,
        "time_start": 0,
        "time_end": 4,
        "is_lip_sync": True,
        "motion_type": "lip_sync_performance",
        "visual_prompt": "Licht auf einer Bühne",
        "camera_motion": "Static",
        "character_ids": [singer.id],
        "lead_singer_id": singer.id,
        "background_id": background.id,
    }
    url = f"/api/storyboard/{PID}"
    assert client.put(url, json={"storyboard": [scene]}).status_code == 200
    assert client.get(url).json()["storyboard"] == [scene]
    for delta in [
        {"time_end": 0},
        {"is_lip_sync": False},
        {"motion_type": "dance_choreography"},
        {"character_ids": []},
        {"background_id": "does_not_exist"},
    ]:
        assert client.put(url, json={"storyboard": [{**scene, **delta}]}).status_code == 422
    assert client.put(url, json={"storyboard": [scene, {**scene, "scene_number": 2}]}).status_code == 422
    assert client.get(url).json()["storyboard"] == [scene]
    with SessionLocal() as db:
        assert len(db.execute(select(scene_characters)).all()) == 1
    assert client.put(url, json={"storyboard": []}).status_code == 200
    with SessionLocal() as db:
        assert not db.execute(select(scene_characters)).all()


def _clearance_and_media(client: TestClient, root: Path) -> dict:
    from backend.services.media import ffmpeg_bin

    audio = _create_sine_wav(root / "projects" / PID / "master_test.wav")
    path = f"/media/projects/{PID}/master_test.wav"
    req = {
        "project_id": PID,
        "title": "Beton & Asphalt Master",
        "artist_name": "Atze030",
        "audio_rel_path": path,
    }
    assert client.get(path).content == audio
    assert client.get(path, headers={"Range": "bytes=0-3"}).content == b"RIFF"
    assert client.get("/media/studio.db").status_code == 404
    assert client.get("/api/audio/stems/..%2Fetc/manifest").status_code in (400, 404, 422)
    for change in [
        {"audio_rel_path": "/media/../studio.db"},
        {"project_id": "another_project"},
        {"country_code": "../"},
        {"registrant_code": "A/B"},
        {"audio_rel_path": path + "/../x.wav"},
    ]:
        assert client.post("/api/clearance/generate", json={**req, **change}).status_code in (400, 422)
    for origin in ("https://untrusted.invalid", "https://[a", "null"):
        rejected = client.post("/api/clearance/generate", json=req, headers={"Origin": origin})
        assert rejected.status_code == 403, rejected.text
    for project_id in ("p", "a" * 65, "../ab", "ab\n"):
        invalid_id = client.post(
            "/api/studio/upload", data={"project_id": project_id}, files={"file": ("track.wav", audio)}
        )
        assert invalid_id.status_code == 422, invalid_id.text
    for data in (
        {"headers": {"Content-Length": "1000000000"}},
        {"content": iter([b" " * 1024 * 1024] * 7), "headers": {"Content-Type": "application/json"}},
    ):
        assert client.post("/api/studio/render-audio", **data).status_code == 413
    response = client.post("/api/clearance/generate", json=req)
    assert response.status_code == 200, response.text
    payload = response.json()
    assert re.fullmatch(r"DE-ATZ-\d{2}-\d{5}", payload["isrc"])
    assert payload["draft"] and payload["sha256"] == hashlib.sha256(audio).hexdigest()
    assert client.get(payload["certificate_url"]).content.startswith(b"%PDF-")
    for header in [b"not audio", b"RIFF1234AVI "]:
        bad = client.post(
            "/api/demucs/upload-and-separate",
            data={"project_id": PID},
            files={"file": ("track.wav", header + bytes(4096), "audio/wav")},
        )
        assert bad.status_code == 400, bad.text
    if ffmpeg_bin():
        upload = client.post(
            "/api/studio/upload", data={"project_id": PID}, files={"file": ("not.html", audio)}
        )
        assert upload.status_code == 200, upload.text
        assert upload.json()["source_url"].endswith(".wav")
    denied = client.post(
        "/api/voice/upload-profile",
        data={"profile_name": "Lead", "consent_confirmed": "false"},
        files={"pth_file": ("voice.pth", bytes(4096))},
    )
    assert denied.status_code == 403
    assert (
        client.post(
            "/api/voice/convert",
            json={"project_id": PID, "voice_profile_id": "vp_a", "consent_confirmed": False},
        ).status_code
        == 403
    )
    for invalid in [
        {"pitch_shift": -13},
        {"pitch_shift": 13},
        {"f0_method": "other"},
        {"consent_confirmed": "yes"},
    ]:
        request = {"project_id": PID, "voice_profile_id": "vp_a", "consent_confirmed": True, **invalid}
        assert client.post("/api/voice/convert", json=request).status_code == 422
    # An uploaded file never becomes an executable model through consent alone.
    with patch.dict(os.environ, {"RVC_TRUSTED_SHA256": "0" * 64}):
        unknown = client.post(
            "/api/voice/upload-profile",
            data={"profile_name": "Lead", "consent_confirmed": "true"},
            files={"pth_file": ("voice.pth", bytes(4096))},
        )
        assert unknown.status_code == 403
        assert not list((root.parent / "voice_profiles").rglob("*.pth"))
    return payload


def _stems(client: TestClient, root: Path) -> None:
    audio = (root / "projects" / PID / "master_test.wav").read_bytes()
    for mode, keys in [
        (2, ["vocals", "no_vocals"]),
        (4, ["vocals", "drums", "bass", "other"]),
        (6, ["vocals", "drums", "bass", "guitar", "piano", "other"]),
    ]:
        folder = root / "stems" / PID / str(mode) / "htdemucs" / "master_test"
        folder.mkdir(parents=True)
        for key in reversed([*keys, "cloned_vocals"]):
            (folder / f"{key}.wav").write_bytes(audio)
        summary = client.get(f"/api/audio/stems/{PID}/manifest?stem_set={mode}").json()
        assert summary["stem_count"] == mode
        assert [s["id"] for s in summary["stems"]] == keys
        assert all(client.get(s["url"]).content == audio for s in summary["stems"])


def _remix(root: Path) -> None:
    """Exercise real FFmpeg resampling, amix and MP3, without a voice model."""
    from backend.routers.routes_voice import _mix_aligned
    from backend.services.media import audio_format, ffmpeg, ffmpeg_bin

    if not ffmpeg_bin():
        return
    backing = root / "projects" / PID / "master_test.wav"
    short = root.parent / "short.wav"
    _create_sine_wav(short, duration_sec=2, sample_rate=24000)
    mp3 = root.parent / "sum.mp3"
    _mix_aligned([backing], short, mp3)
    assert audio_format(mp3.read_bytes()[:16]) == "mp3"
    assert 239000 <= mp3.stat().st_size <= 246000  # 320 kbit/s for six seconds, plus headers
    decoded = root.parent / "decoded.wav"
    ffmpeg("-i", mp3, "-c:a", "pcm_s16le", decoded)
    with wave.open(str(decoded), "rb") as audio:
        assert audio.getframerate() == 44100
        assert abs(audio.getnframes() / 44100 - 6.0) < 0.05


def _jobs(client: TestClient) -> None:
    # No weights are installed/used by this verification. Failure must remain a failure.
    headers = {"Idempotency-Key": "a" * 32}
    with patch.dict(os.environ, {"ACESTEP_ROOT": ""}):
        url = "/api/studio/render-audio"
        created = client.post(url, headers=headers, json=DISPATCH)
        assert created.status_code == 202, created.text
        job_id = created.json()["job_id"]
        assert created.json()["status"] == "queued" and "audio_url" not in created.json()
        assert client.post(url, headers=headers, json=DISPATCH).json()["job_id"] == job_id
        assert client.post(url, headers=headers, json={**DISPATCH, "bpm": 133}).status_code == 409
        for _ in range(3):
            job = client.get(f"/api/studio/jobs/{job_id}?wait=2").json()
            if job["status"] == "failed":
                break
        assert job["status"] == "failed" and "audio_url" not in job and "error" in job
    assert client.get("/api/studio/jobs/unknown").status_code == 404


def _restart() -> None:
    """Reopen SQLite and the application with work left behind by the previous process."""
    from backend.database.models import AudioJob, SessionLocal, engine
    from backend.main import app

    waiting, interrupted = "b" * 32, "c" * 32
    with SessionLocal.begin() as db:
        for job_id, status in ((waiting, "queued"), (interrupted, "running")):
            db.add(AudioJob(id=job_id, project_id=PID, dispatch=DISPATCH, status=status))
    engine.dispose()
    # Startup must schedule only the never-claimed job. No SDK or network is invoked.
    with patch.dict(os.environ, {"ACESTEP_ROOT": ""}), TestClient(app) as client:
        old = client.get(f"/api/studio/jobs/{'a' * 32}").json()
        assert old["status"] == "failed" and "ACESTEP_ROOT" in old["error"]
        stopped = client.get(f"/api/studio/jobs/{interrupted}").json()
        assert stopped["status"] == "failed" and "unterbrochen" in stopped["error"]
        for _ in range(3):
            recovered = client.get(f"/api/studio/jobs/{waiting}?wait=2").json()
            if recovered["status"] == "failed":
                break
        assert recovered["status"] == "failed" and "ACESTEP_ROOT" in recovered["error"]


def run_verification() -> None:
    with (
        tempfile.TemporaryDirectory(prefix="tunee-verify-") as scratch,
        patch.dict(os.environ, {"STUDIO_DATA_DIR": scratch, "STUDIO_ORIGINS": ""}),
    ):
        from backend.database.models import MEDIA_ROOT, engine
        from backend.main import app

        assert MEDIA_ROOT.parent == Path(scratch), "Verifikation benötigt einen eigenen Prozess."
        with TestClient(app) as client:
            assert client.get("/api/health").json() == {"status": "ok"}
            assert 'id="tabMixer"' in client.get("/").text
            assert client.get("/sw.js").status_code == 200
            _contracts(client)
            _guided_chat(client)
            _storyboard(client)
            output = _clearance_and_media(client, MEDIA_ROOT)
            _stems(client, MEDIA_ROOT)
            _remix(MEDIA_ROOT)
            _tool_binding(client, MEDIA_ROOT)
            _jobs(client)
        _restart()
        engine.dispose()
        print(
            "E2E-Verifikation erfolgreich: Verträge, Sandbox, SQLite, Medien, Consent, Stems, Jobs, Neustart, PDF",
            output["isrc"],
        )


if __name__ == "__main__":
    run_verification()
