"""Private SQLite catalog. Only MEDIA_ROOT (not the database or voice profiles) is public."""

import os
import uuid
from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import (
    JSON,
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Table,
    UniqueConstraint,
    create_engine,
    event,
)
from sqlalchemy.orm import declarative_base, relationship, sessionmaker

ROOT = Path(__file__).resolve().parents[2]
DATA_ROOT = Path(os.getenv("STUDIO_DATA_DIR", ROOT / "media_storage")).resolve()
MEDIA_ROOT = DATA_ROOT / "media"
MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
DB_URL = f"sqlite:///{DATA_ROOT / 'studio.db'}"
engine = create_engine(DB_URL, connect_args={"check_same_thread": False, "timeout": 30})
SessionLocal = sessionmaker(autoflush=False, expire_on_commit=False, bind=engine)
Base = declarative_base()


@event.listens_for(engine, "connect")
def _sqlite_options(connection, _record):
    connection.execute("PRAGMA foreign_keys=ON")


def gen_uuid() -> str:
    return uuid.uuid4().hex


def utc_now() -> datetime:
    return datetime.now(UTC)


scene_characters = Table(
    "scene_characters",
    Base.metadata,
    Column(
        "scene_id", String, ForeignKey("storyboard_scene_mappings.id", ondelete="CASCADE"), primary_key=True
    ),
    Column("character_id", String, ForeignKey("characters.id", ondelete="CASCADE"), primary_key=True),
)


class Character(Base):
    __tablename__ = "characters"
    id = Column(String(32), primary_key=True, default=gen_uuid)
    name = Column(String(120), nullable=False)
    role_description = Column(String(400), default="")
    source_photo_path = Column(String(512), nullable=False)
    mesh_glb_path = Column(String(512), nullable=False)
    embedding_npy_path = Column(String(512))
    created_at = Column(DateTime, default=utc_now, nullable=False)
    scenes = relationship("StoryboardSceneMapping", secondary=scene_characters, back_populates="characters")


class SceneBackground(Base):
    __tablename__ = "scene_backgrounds"
    id = Column(String(32), primary_key=True, default=gen_uuid)
    title = Column(String(160), nullable=False)
    original_photo_path = Column(String(512), nullable=False)
    clean_plate_path = Column(String(512), nullable=False)
    depth_map_path = Column(String(512), nullable=False)
    created_at = Column(DateTime, default=utc_now, nullable=False)


class StoryboardSceneMapping(Base):
    __tablename__ = "storyboard_scene_mappings"
    __table_args__ = (UniqueConstraint("project_id", "scene_number"),)
    id = Column(String(32), primary_key=True, default=gen_uuid)
    project_id = Column(String(64), index=True, nullable=False)
    scene_number = Column(Integer, nullable=False)
    time_start = Column(Float, nullable=False)
    time_end = Column(Float, nullable=False)
    motion_type = Column(String(64), nullable=False)
    enable_lip_sync = Column(Boolean, default=False, nullable=False)
    lead_singer_id = Column(String, ForeignKey("characters.id"))
    background_id = Column(String, ForeignKey("scene_backgrounds.id"))
    camera_motion = Column(String(160), nullable=False, default="static")
    visual_prompt = Column(String(600), nullable=False)
    output_video_path = Column(String(512))
    characters = relationship("Character", secondary=scene_characters, back_populates="scenes")
    background = relationship("SceneBackground")


class AudioJob(Base):
    __tablename__ = "audio_jobs"
    id = Column(String(32), primary_key=True, default=gen_uuid)
    project_id = Column(String(64), index=True, nullable=False)
    dispatch = Column(JSON, nullable=False)
    status = Column(String(24), nullable=False, default="queued")
    audio_url = Column(String(512))
    error = Column(String(512))
    created_at = Column(DateTime, default=utc_now, nullable=False)


def init_db() -> None:
    Base.metadata.create_all(bind=engine)


def get_db():
    with SessionLocal() as db:
        yield db
