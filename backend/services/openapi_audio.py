"""Optional, explicitly bound audio tools for the FastClaw bridge.

Never infer an operation from its name or let model/browser data choose a URL.
The administrator selects an exact operationId and the allowed payload mapping.
"""

import base64
import json
import os
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError
from referencing import Registry
from referencing.exceptions import Unresolvable

from backend.services.media import MAX_AUDIO_BYTES, audio_format

MCPO = "http://127.0.0.1:8000/tunee"
PREFIXES = {"adapter_tunee_mcp": "TUNEE_MCPO", "adapter_custom_openapi": "CUSTOM_OPENAPI"}
AUDIO_FIELDS = {"title", "bpm", "time_signature", "structured_lyrics", "style_prompt_en", "six_stems"}


def configured() -> dict[str, bool]:
    return {
        "adapter_tunee_mcp": bool(os.getenv("TUNEE_MCPO_OPERATION_ID")),
        "adapter_custom_openapi": bool(
            os.getenv("CUSTOM_OPENAPI_BASE_URL") and os.getenv("CUSTOM_OPENAPI_OPERATION_ID")
        ),
    }


def _base(driver: str) -> str:
    if driver == "adapter_tunee_mcp":
        return MCPO
    base = os.environ["CUSTOM_OPENAPI_BASE_URL"].rstrip("/")
    url = urlsplit(base)
    if (
        not url.hostname
        or url.username
        or url.password
        or url.query
        or url.fragment
        or url.scheme not in ("http", "https")
    ):
        raise ValueError("Invalid custom base URL")
    return base


def _headers(driver: str) -> dict:
    # MCPO_API_KEY is never a fallback for custom hosts, even on the same LAN.
    key = os.getenv("MCPO_API_KEY" if driver == "adapter_tunee_mcp" else "CUSTOM_OPENAPI_API_KEY")
    return {"Authorization": f"Bearer {key}"} if key else {}


def _pointer(value, pointer: str):
    if not pointer.startswith("/"):
        raise ValueError("JSON pointer required")
    for part in pointer[1:].split("/"):
        key = part.replace("~1", "/").replace("~0", "~")
        value = value[int(key)] if isinstance(value, list) else value[key]
    return value


def _bounded(response: httpx.Response, limit: int):
    count = 0
    for chunk in response.iter_bytes():
        count += len(chunk)
        if count > limit:
            raise HTTPException(502, "Antwort des Audio-Tools überschreitet das Größenlimit.")
        yield chunk


@lru_cache(maxsize=2)
def _binding(driver: str, base: str, operation: str) -> tuple[str, dict, Draft202012Validator]:
    with (
        httpx.Client(timeout=300, trust_env=False, follow_redirects=False) as client,
        client.stream("GET", f"{base}/openapi.json", headers=_headers(driver)) as res,
    ):
        res.raise_for_status()
        document = json.loads(b"".join(_bounded(res, 4 * 1024 * 1024)))
    matches = [
        (path, item)
        for path, item in document["paths"].items()
        if item.get("post", {}).get("operationId") == operation
    ]
    if len(matches) != 1:
        raise ValueError("Ambiguous or missing operationId")
    path, item = matches[0]
    if not re.fullmatch(r"/[a-zA-Z0-9_./-]+", path) or ".." in path or "//" in path:
        raise ValueError("Only fixed relative OpenAPI paths are supported")
    op = item["post"]
    for param in [*item.get("parameters", []), *op.get("parameters", [])]:
        if param.get("required") or "$ref" in param:
            raise ValueError("Expected JSON body, not required path or query parameters")
    schema = op["requestBody"]["content"]["application/json"]["schema"]
    if "$ref" in schema:
        if not schema["$ref"].startswith("#/components/schemas/"):
            raise ValueError("Remote references disabled")
        schema = _pointer(document, schema["$ref"][1:])
    properties = schema["properties"]
    # No HTTP resolution of schema references or OpenAPI servers supplied by tools.
    root = {**schema, "components": document.get("components", {})}
    Draft202012Validator.check_schema(root)
    validator = Draft202012Validator(root, registry=Registry())
    direct = {k: k for k in properties if k in AUDIO_FIELDS}
    mapping = json.loads(os.getenv(f"{PREFIXES[driver]}_BINDINGS", json.dumps(direct)))
    if (
        not isinstance(mapping, dict)
        or not mapping
        or not set(mapping) <= set(properties)
        or not set(mapping.values()) <= AUDIO_FIELDS
        or not set(schema.get("required", [])) <= set(mapping)
    ):
        raise ValueError("Unbound required parameters")
    return base + path, mapping, validator


def render_tool(driver: str, dispatch: dict, output: Path) -> None:
    if not configured().get(driver):
        raise HTTPException(503, "Der ausgewählte Tool-Adapter ist nicht eingerichtet.")
    prefix = PREFIXES[driver]
    try:
        url, mapping, validator = _binding(driver, _base(driver), os.environ[f"{prefix}_OPERATION_ID"])
        payload = {param: dispatch[field] for param, field in mapping.items()}
        if not validator.is_valid(payload):
            raise HTTPException(422, "TrackSpec entspricht nicht dem gebundenen Tool-Schema.")
        with (
            httpx.Client(timeout=300, trust_env=False, follow_redirects=False) as client,
            client.stream("POST", url, json=payload, headers=_headers(driver)) as response,
        ):
            response.raise_for_status()
            content_type = response.headers.get("content-type", "").split(";")[0]
            if content_type == "application/json":
                value = json.loads(b"".join(_bounded(response, MAX_AUDIO_BYTES * 2)))
                encoded = _pointer(value, os.environ[f"{prefix}_AUDIO_POINTER"])
                audio = base64.b64decode(encoded, validate=True)
                if len(audio) > MAX_AUDIO_BYTES:
                    raise ValueError("Audio too large")
                output.write_bytes(audio)
            elif content_type.startswith("audio/") or content_type == "application/octet-stream":
                with output.open("xb") as dest:
                    dest.writelines(_bounded(response, MAX_AUDIO_BYTES))
            else:
                raise HTTPException(502, "Kein unterstützter Audio-Stream erhalten.")
        with output.open("rb") as stream:
            if not audio_format(stream.read(16)):
                raise HTTPException(502, "Das Tool hat kein gültiges Audio geliefert.")
    except httpx.TimeoutException as exc:
        raise HTTPException(504, "Zeitlimit des Audio-Tools überschritten.") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "OpenAPI-Proxy oder Audio-Tool nicht erreichbar bzw. abgelehnt.") from exc
    except (KeyError, TypeError, IndexError, AttributeError, ValueError, SchemaError, Unresolvable) as exc:
        raise HTTPException(502, "Tool-Schema, Bindings oder Audio-Antwort prüfen.") from exc
