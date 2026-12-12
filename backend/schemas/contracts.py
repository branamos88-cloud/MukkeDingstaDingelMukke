"""Public wire types. The same JSON schema is sent to the inference server."""

import re
from enum import StrEnum
from itertools import pairwise
from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)

PROJECT_ID_PATTERN = re.compile(r"^[a-zA-Z0-9_-]+$")
Identifier = Annotated[str, Field(pattern=PROJECT_ID_PATTERN.pattern, min_length=1, max_length=64)]
ProjectID = Annotated[Identifier, Field(min_length=2)]
MediaPath = Annotated[str, Field(min_length=1, max_length=512)]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class AudioEngineChoice(StrEnum):
    ACE_STEP = "ace_step_1_5"
    YUE2_3B = "yue2_3b"
    HEARTMULA_3B = "heartmula_3b"
    MUSICGEN = "musicgen_large"


class StoryboardSceneSpec(Contract):
    scene_number: int = Field(ge=1, le=10_000, strict=True)
    time_start: float = Field(ge=0, strict=True)
    time_end: float = Field(gt=0, strict=True)
    motion_type: Literal["lip_sync_performance", "b_roll_cinematic", "dance_choreography"]
    is_lip_sync: StrictBool = Field(description="Nur bei Gesang, nie bei Tanz oder B-Roll.")
    camera_motion: str = Field(min_length=3, max_length=160)
    visual_prompt: str = Field(min_length=10, max_length=600)
    character_ids: list[Identifier] = Field(default_factory=list, max_length=32)
    lead_singer_id: Identifier | None = None
    background_id: Identifier | None = None

    @model_validator(mode="after")
    def validate_scene(self) -> Self:
        if self.time_end <= self.time_start:
            raise ValueError("Das Szenenende muss nach dem Start liegen.")
        if self.is_lip_sync != (self.motion_type == "lip_sync_performance"):
            raise ValueError("Lip-Sync ist ausschließlich für Gesang vorgesehen.")
        if len(set(self.character_ids)) != len(self.character_ids):
            raise ValueError("Doppelte Charakter-ID.")
        if self.lead_singer_id and self.lead_singer_id not in self.character_ids:
            raise ValueError("Die Lead-Stimme muss Teil der Szene sein.")
        return self


class SceneList(Contract):
    storyboard: list[StoryboardSceneSpec] = Field(default_factory=list, max_length=256)

    @field_validator("storyboard")
    @classmethod
    def check_sequence(cls, scenes: list[StoryboardSceneSpec]) -> list[StoryboardSceneSpec]:
        for prev, scene in pairwise(scenes):
            if prev.scene_number >= scene.scene_number or prev.time_end > scene.time_start:
                raise ValueError("Szenen müssen aufsteigend und überschneidungsfrei sein.")
        return scenes


class WorkbenchDispatch(SceneList):
    project_id: ProjectID
    title: str = Field(min_length=1, max_length=120, pattern=r"\S")
    bpm: int = Field(ge=60, le=220, strict=True)
    time_signature: str = Field(default="4/4", pattern=r"^[1-9]\d?/(1|2|4|8|16|32)$")
    engine: AudioEngineChoice = AudioEngineChoice.ACE_STEP
    style_prompt_en: str = Field(
        min_length=15,
        max_length=800,
        pattern=r"\S",
        description="Subgenre, instrumentation, tempo/meter, mix, vocal timbre (English).",
    )
    structured_lyrics: str = Field(
        min_length=10,
        max_length=32_000,
        description="Lyrics in [Intro], [Verse], [Chorus] (or [Hook]), [Outro] sections.",
    )
    six_stems: StrictBool = True

    @field_validator("style_prompt_en")
    @classmethod
    def check_style(cls, value: str) -> str:
        # Direct API clients must not bypass the scripter's incompatible-tag filter.
        if re.search(r"\b(drill|trap|cypher|(?:deutsch)?rap|hip[ -]?hop)\b", value, re.IGNORECASE) and re.search(
            r"pop[ _-]*ballad|heavy[ _-]*auto[ _-]*tune|bright[ _-]*acoustic", value, re.IGNORECASE
        ):
            raise ValueError("Widersprüchliche Stil-Tags für Rap, Drill oder Cypher.")
        return value

    @field_validator("structured_lyrics")
    @classmethod
    def check_lyrics(cls, value: str) -> str:
        sections = re.findall(r"\[(intro|verse|chorus|hook|outro)(?:\s+\d+)?\]", value.lower())
        required = iter(["intro", "verse", "chorus", "outro"])
        expected = next(required)
        for section in sections:
            if ("chorus" if section == "hook" else section) == expected:
                expected = next(required, None)
        if expected:
            raise ValueError("Struktur benötigt [Intro], [Verse], [Chorus]/[Hook] und [Outro].")
        return value


class AgentResponseContract(Contract):
    mode: Literal["conversation", "workbench_dispatch"]
    assistant_reply: str = Field(min_length=1, max_length=16_384, pattern=r"\S")
    follow_up_questions: list[Annotated[str, Field(max_length=1024)]] = Field(
        default_factory=list, max_length=12
    )
    dispatch: WorkbenchDispatch | None = None

    @model_validator(mode="after")
    def check_mode(self) -> Self:
        if (self.mode == "workbench_dispatch") != (self.dispatch is not None):
            raise ValueError("Dispatch und Modus widersprechen einander.")
        return self


class ChatMessage(Contract):
    role: Literal["user", "assistant"]
    # Allows a full 32k lyric plus the actual turn and production cues.
    content: str = Field(min_length=1, max_length=48_000, pattern=r"\S")

    @field_validator("content")
    @classmethod
    def no_control_tokens(cls, value: str) -> str:
        if any(token in value for token in ("<|im_start|>", "<|im_end|>", "<|endoftext|>")):
            raise ValueError("Reservierte ChatML-Tokens.")
        return value


class ChatTurnRequest(Contract):
    history: list[ChatMessage] = Field(min_length=1, max_length=80)
    fast_mode: StrictBool = False
    project_id: ProjectID | None = None
    engine: AudioEngineChoice | None = None


class DemucsRequest(Contract):
    project_id: ProjectID
    audio_rel_path: MediaPath
    six_stems: StrictBool = True
    stem_count: Literal[2, 4, 6] | None = None


class VoiceConvertRequest(Contract):
    project_id: ProjectID
    voice_profile_id: Identifier
    pitch_shift: int = Field(default=0, ge=-12, le=12, strict=True)
    f0_method: Literal["harvest", "crepe"] = "harvest"
    consent_confirmed: StrictBool = Field(description="Einwilligung des Stimminhabers liegt vor.")
    stem_set: Identifier | None = None


class MidiAndMasterRequest(Contract):
    project_id: ProjectID
    target_audio_rel_path: MediaPath
    reference_audio_rel_path: MediaPath | None = None


class ClearanceRequest(Contract):
    project_id: ProjectID
    title: str = Field(min_length=1, max_length=120, pattern=r"^[^\x00-\x1F]+$")
    artist_name: str = Field(min_length=1, max_length=120, pattern=r"^[^\x00-\x1F]+$")
    audio_rel_path: MediaPath
    country_code: str = Field(default="DE", pattern=r"^[A-Za-z]{2}$")
    registrant_code: str = Field(default="ATZ", pattern=r"^[A-Za-z0-9]{3}$")
