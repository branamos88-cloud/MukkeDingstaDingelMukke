import hashlib
import json
import os

import httpx
from jinja2 import StrictUndefined
from jinja2.sandbox import ImmutableSandboxedEnvironment

from backend.schemas.contracts import AgentResponseContract, ChatMessage

ORCHESTRATOR_SYSTEM_PROMPT = """Du bist der Musik- und Musikvideo-Architekt der Studio-Plattform.
1. Analysiere Nutzerabsicht und Konversationshistorie. Antworte in der Sprache des Nutzers.
2. Bei fehlenden Angaben zu Genre, BPM, Instrumenten oder visueller Richtung: gezielt nachfragen
   (mode=conversation, dispatch=null). Stilvorschläge des Skripters sind keine expliziten Nutzerangaben.
   Bei vollständigen Angaben: mode=workbench_dispatch mit dispatch.
3. Strukturiere Lyrics mit [Intro], [Verse 1], [Pre-Chorus], [Chorus], [Bridge], [Outro].
   Nutze '--' und '...' für Phrasierung. Behalte vorgegebene Lyrics bei.
4. style_prompt_en: englischer Produktions-Prompt aus Subgenre, 3–4 Instrumenten, exakten BPM und
   Taktart, Mix und Vokalcharakter. Bei Rap/Drill/Cypher kein Heavy Autotune, Bright Acoustic oder Pop-Ballad.
5. Storyboard-Zeiten in Sekunden an BPM/Takt binden, aufsteigend, keine Überlappungen.
   Gesang: lip_sync_performance und is_lip_sync=true. Tanz und B-Roll: false. Keine IDs erfinden.
6. Antworte ausschließlich im geforderten JSON-Schema. Melde niemals ungeprüfte Rendererfolge."""

DEFAULT_CHATML_TEMPLATE = (
    "{% for message in messages %}"
    "{{ '<|im_start|>' + message['role'] + '\\n' + message['content'] + '<|im_end|>\\n' }}"
    "{% endfor %}"
    "{% if add_generation_prompt %}{{ '<|im_start|>assistant\\n' }}{% endif %}"
)


def _require_properties(schema: dict) -> None:
    """OpenAI strict objects require all keys, including nullable properties."""
    schema.pop("default", None)
    if "properties" in schema:
        schema["required"] = list(schema["properties"])
    for nested in schema.values():
        if isinstance(nested, dict):
            _require_properties(nested)
        elif isinstance(nested, list):
            for item in nested:
                if isinstance(item, dict):
                    _require_properties(item)


class SandboxedChatOrchestrator:
    def __init__(self) -> None:
        self.vllm_base_url = os.getenv("VLLM_BASE_URL", "http://127.0.0.1:8001/v1").rstrip("/")
        self.vllm_api_key = os.getenv("VLLM_API_KEY", "EMPTY")
        self.model_name = os.getenv("ORCHESTRATOR_MODEL", "Qwen/Qwen2.5-72B-Instruct")
        self.guidance = os.getenv("VLLM_GUIDANCE", "guided_json")
        self.sandbox_env = ImmutableSandboxedEnvironment(autoescape=False, undefined=StrictUndefined)
        # Never compile a template supplied by the client or by a model repository.
        self.compiled_template = self.sandbox_env.from_string(DEFAULT_CHATML_TEMPLATE)

    @property
    def external_chat(self) -> bool:
        # The browser only needs to know whether it must ask for confirmation,
        # not the server's network topology, model credentials or URL.
        try:
            return httpx.URL(self.vllm_base_url).host not in {"127.0.0.1", "::1", "localhost"}
        except httpx.InvalidURL:
            return True

    def render_sandboxed_prompt(self, messages: list[dict[str, str]]) -> dict:
        prompt = self.compiled_template.render(messages=messages, add_generation_prompt=True)
        return {
            "formatted_prompt": prompt,
            "add_special_tokens": False,
            "wire_sha256": hashlib.sha256(prompt.encode()).hexdigest(),
        }

    async def run_turn(self, history: list[dict[str, str]], fast_mode: bool = False) -> AgentResponseContract:
        system = ORCHESTRATOR_SYSTEM_PROMPT
        if fast_mode:
            system += "\nFAST MODE: Keine Rückfragen. Gib direkt mode=workbench_dispatch aus."
        messages = [{"role": "system", "content": system}]
        messages.extend(ChatMessage.model_validate(m).model_dump() for m in history)
        wire = self.render_sandboxed_prompt(messages)
        schema = AgentResponseContract.model_json_schema()
        payload = {"model": self.model_name, "messages": messages, "temperature": 0.0}
        # httpx sends the raw body: SDK extra_body keys must be top-level. Never combine
        # multiple decoding constraints, nor send the ChatML prompt a second time.
        if self.guidance == "json_schema":
            _require_properties(schema)
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"name": "AgentResponseContract", "schema": schema, "strict": True},
            }
        else:
            payload["add_special_tokens"] = wire["add_special_tokens"]
            if self.guidance == "structured_outputs":
                payload["structured_outputs"] = {"json": schema}
            elif self.guidance == "guided_json":
                payload["guided_json"] = schema
            else:
                raise ValueError("Ungültige VLLM_GUIDANCE.")
        async with httpx.AsyncClient(timeout=300.0, trust_env=False, follow_redirects=False) as client:
            response = await client.post(
                f"{self.vllm_base_url}/chat/completions",
                json=payload,
                headers={"Authorization": f"Bearer {self.vllm_api_key}"},
            )
            response.raise_for_status()
            raw = response.json()["choices"][0]["message"]["content"]
        contract = AgentResponseContract.model_validate(json.loads(raw) if isinstance(raw, str) else raw)
        if fast_mode and contract.dispatch is None:
            raise ValueError("Im Fast Mode fehlt der Dispatch.")
        return contract
