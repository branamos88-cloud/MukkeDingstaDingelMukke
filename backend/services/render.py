"""One short-lived, optionally isolated Python interpreter per model invocation.

Only stdlib imports at startup: ACE-Step, HeartMuLa and Transformers need not
share a Python environment. The dispatch arrives on stdin, not in a shell.
"""

import gc
import hashlib
import json
import os
import random
import shutil
import subprocess
import sys
import wave
from pathlib import Path
from types import SimpleNamespace


def _score_seed(dispatch) -> int:
    # Do not change the performance when only a camera or a project ID changes.
    fields = [
        dispatch.title,
        dispatch.bpm,
        dispatch.time_signature,
        dispatch.style_prompt_en,
        dispatch.structured_lyrics,
    ]
    digest = hashlib.sha256(json.dumps(fields, ensure_ascii=False).encode()).digest()
    return int.from_bytes(digest[:4], "big") & 0x7FFFFFFF


def _render_ace_step(dispatch, out_wav: Path) -> None:
    from acestep.handler import AceStepHandler
    from acestep.inference import GenerationConfig, GenerationParams, generate_music

    pipe = AceStepHandler()
    try:
        _, ready = pipe.initialize_service(
            project_root=os.environ["ACESTEP_ROOT"],
            config_path=os.getenv("ACESTEP_CONFIG", "acestep-v15-turbo"),
            device="auto",
        )
        if not ready:
            raise RuntimeError("ACE-Step konnte nicht initialisiert werden.")
        params = GenerationParams(
            caption=dispatch.style_prompt_en,
            lyrics=dispatch.structured_lyrics,
            bpm=dispatch.bpm,
            timesignature=dispatch.time_signature.split("/")[0],
            duration=60.0,
            thinking=False,
            use_cot_metas=False,
            use_cot_caption=False,
            use_cot_language=False,
            seed=_score_seed(dispatch),
            inference_steps=8,
        )
        result = generate_music(
            pipe,
            None,
            params,
            GenerationConfig(batch_size=1, audio_format="wav", use_random_seed=False),
            save_dir=str(out_wav.parent),
        )
        if not result.success or not result.audios:
            raise RuntimeError("ACE-Step lieferte keine Aufnahme.")
        source = Path(result.audios[0]["path"]).resolve()
        if not source.is_relative_to(out_wav.parent):
            raise ValueError("Unerwartetes Ausgabeverzeichnis.")
        shutil.move(source, out_wav)
    finally:
        del pipe


def _render_heartmula(dispatch, out_wav: Path) -> None:
    import torch
    from heartlib import HeartMuLaGenPipeline

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    pipe = HeartMuLaGenPipeline.from_pretrained(
        os.environ["HEARTMULA_MODEL_PATH"],
        version="3B",
        device={"mula": device, "codec": device},
        dtype={"mula": torch.bfloat16 if device.type == "cuda" else torch.float32, "codec": torch.float32},
    )
    try:
        # The SDK accepts text file paths. Never interpret user-supplied lyrics as paths.
        inputs = {}
        for name, text in [("lyrics", dispatch.structured_lyrics), ("tags", dispatch.style_prompt_en)]:
            path = out_wav.with_name(f"{name}.txt")
            path.write_text(text, encoding="utf-8")
            inputs[name] = str(path)
        with torch.inference_mode():
            pipe(inputs, max_audio_length_ms=240_000, save_path=str(out_wav))
    finally:
        del pipe


def _render_yue2_gguf(dispatch, out_wav: Path) -> None:
    subprocess.run(
        [
            os.getenv("AUDIO_CPP_CLI", "audio-cli"),
            "-m",
            os.environ["YUE2_GGUF_MODEL"],
            "--prompt",
            dispatch.style_prompt_en,
            "--lyrics",
            dispatch.structured_lyrics,
            "-o",
            str(out_wav),
        ],
        stdin=subprocess.DEVNULL,
        check=True,
        timeout=max(300, int(os.getenv("STUDIO_JOB_TIMEOUT", "1200"))),
    )


def _render_musicgen(dispatch, out_wav: Path) -> None:
    import torch
    from transformers import AutoProcessor, MusicgenForConditionalGeneration

    model = os.environ["MUSICGEN_MODEL_PATH"]
    device = "cuda" if torch.cuda.is_available() else "cpu"
    processor = AutoProcessor.from_pretrained(model, local_files_only=True)
    pipe = MusicgenForConditionalGeneration.from_pretrained(model, local_files_only=True).to(device)
    try:
        encoded = processor(text=[dispatch.style_prompt_en], return_tensors="pt", padding=True).to(device)
        with torch.inference_mode():
            pcm = pipe.generate(**encoded, do_sample=True, max_new_tokens=1024)[0]
        with wave.open(str(out_wav), "wb") as dest:
            dest.setparams((pcm.shape[0], 2, pipe.config.audio_encoder.sampling_rate, 0, "NONE", ""))
            dest.writeframes((pcm.clamp(-1, 1).T * 32767).short().cpu().numpy().tobytes())
    finally:
        del pipe


if __name__ == "__main__":
    spec = SimpleNamespace(**json.load(sys.stdin))
    render = {
        "ace_step_1_5": _render_ace_step,
        "heartmula_3b": _render_heartmula,
        "yue2_3b": _render_yue2_gguf,
        "musicgen_large": _render_musicgen,
    }[spec.engine]
    try:
        if spec.engine != "yue2_3b":
            import torch

            seed = _score_seed(spec)
            random.seed(seed)
            torch.manual_seed(seed)
        render(spec, Path(sys.argv[1]))
    finally:
        gc.collect()
        torch = sys.modules.get("torch")
        if torch is not None and torch.cuda.is_available():
            torch.cuda.empty_cache()
            torch.cuda.ipc_collect()
