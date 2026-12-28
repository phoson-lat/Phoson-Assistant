"""Proposing, approving and listing a user's skills."""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend.models.skill import Skill
from backend.models.user import User
from backend.skills.document import Document

MAX_SKILLS = 50


class SkillChanged(ValueError):
    """There is a newer proposal than the one the user read, or none."""


def find(session: Session, user_id: int, skill_id: int, *, for_update: bool = False) -> Skill | None:
    query = select(Skill).where(Skill.id == skill_id, Skill.user_id == user_id)
    return session.scalar(query.with_for_update() if for_update else query)


def find_by_name(session: Session, user_id: int, name: str, *, for_update: bool = False) -> Skill | None:
    query = select(Skill).where(Skill.user_id == user_id, Skill.name == name)
    return session.scalar(query.with_for_update() if for_update else query)


def all_of(session: Session, user_id: int) -> list[Skill]:
    return list(session.scalars(select(Skill).where(Skill.user_id == user_id).order_by(Skill.name)))


def enabled(session: Session, user_id: int) -> list[tuple[str, str]]:
    """(name, description) of the skills agents may load."""
    return [tuple(row) for row in session.execute(
        select(Skill.name, Skill.description).where(Skill.user_id == user_id, Skill.enabled.is_(True))
        .order_by(Skill.name))]


def propose(session: Session, user_id: int, document: Document, source: str = "",
            files: dict[str, str] | None = None) -> Skill:
    """Keep a version for the user to review; what agents use does not change.

    `files` of None keeps the ones the skill already has.
    """
    # Locked so two proposals cannot both create the name or take the last place.
    session.execute(select(User.id).where(User.id == user_id).with_for_update())
    skill = find_by_name(session, user_id, document.name, for_update=True)
    if skill is None:
        if session.scalar(select(func.count()).select_from(Skill).where(Skill.user_id == user_id)) >= MAX_SKILLS:
            raise ValueError(f"At most {MAX_SKILLS} skills; delete one first")
        skill = Skill(user_id=user_id, name=document.name, revision=0, instructions="", description="", source="", files={})
        session.add(skill)
    if files is None:
        files = skill.files if skill.proposed_files is None else skill.proposed_files
    skill.proposed_files = files
    skill.proposed_description = document.description
    skill.proposed_instructions = document.instructions
    skill.proposed_source = source[:500]
    skill.revision += 1
    session.flush()
    return skill


def _proposal(skill: Skill, revision: int) -> None:
    if skill.proposed_instructions is None or skill.revision != revision:
        raise SkillChanged("This skill changed since you opened it. Read the new version first.")


def approve(session: Session, skill: Skill, revision: int) -> None:
    """Use the proposed version. A new skill is switched on; an existing one keeps its switch."""
    _proposal(skill, revision)
    if not skill.instructions:
        skill.enabled = True
    skill.description, skill.instructions, skill.source = (
        skill.proposed_description, skill.proposed_instructions, skill.proposed_source or "")
    skill.files = skill.proposed_files or {}
    skill.proposed_description = skill.proposed_instructions = skill.proposed_source = skill.proposed_files = None
    session.flush()


def reject(session: Session, skill: Skill, revision: int) -> bool:
    """Drop the proposal; a skill that was never approved goes with it. True when deleted."""
    _proposal(skill, revision)
    if not skill.instructions:
        session.delete(skill)
        return True
    skill.proposed_description = skill.proposed_instructions = skill.proposed_source = skill.proposed_files = None
    session.flush()
    return False
