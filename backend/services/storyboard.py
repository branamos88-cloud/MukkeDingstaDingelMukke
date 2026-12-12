from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session, selectinload

from backend.database.models import Character, SceneBackground
from backend.database.models import StoryboardSceneMapping as Scene
from backend.schemas.contracts import StoryboardSceneSpec


def replace_scenes(db: Session, project_id: str, scenes: list[StoryboardSceneSpec]) -> None:
    ids = {cid for scene in scenes for cid in scene.character_ids}
    backgrounds = {scene.background_id for scene in scenes if scene.background_id}
    actors = {a.id: a for a in db.scalars(select(Character).where(Character.id.in_(ids)))}
    known = set(db.scalars(select(SceneBackground.id).where(SceneBackground.id.in_(backgrounds))))
    if ids != actors.keys() or backgrounds != known:
        raise HTTPException(422, "Charakter- oder Hintergrund-ID ist nicht im lokalen Katalog.")
    # The deletion, including association rows, and all inserts form one transaction.
    db.execute(delete(Scene).where(Scene.project_id == project_id))
    for scene in scenes:
        values = scene.model_dump(exclude={"character_ids", "is_lip_sync"})
        db.add(
            Scene(
                project_id=project_id,
                **values,
                enable_lip_sync=scene.is_lip_sync,
                characters=[actors[cid] for cid in scene.character_ids],
            )
        )
    db.commit()


def read_scenes(db: Session, project_id: str) -> list[StoryboardSceneSpec]:
    result = db.scalars(
        select(Scene)
        .where(Scene.project_id == project_id)
        .order_by(Scene.scene_number)
        .options(selectinload(Scene.characters))
    )
    return [
        StoryboardSceneSpec(
            scene_number=row.scene_number,
            time_start=row.time_start,
            time_end=row.time_end,
            motion_type=row.motion_type,
            is_lip_sync=row.enable_lip_sync,
            camera_motion=row.camera_motion,
            visual_prompt=row.visual_prompt,
            character_ids=sorted(c.id for c in row.characters),
            lead_singer_id=row.lead_singer_id,
            background_id=row.background_id,
        )
        for row in result
    ]
