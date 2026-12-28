"""The user's skills. Only here can a version be approved: no agent tool does it."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response

from backend.api.auth import current_user
from backend.infrastructure.database.session import SessionLocal
from backend.models.skill import Skill
from backend.schemas.auth import CurrentUser
from backend.schemas.skill import SkillDetail, SkillImport, SkillReview, SkillSwitch, SkillView
from backend.skills import document, github, service

router = APIRouter(prefix="/skills", tags=["skills"])


def _view(skill: Skill) -> SkillView:
    pending = skill.proposed_instructions is not None
    return SkillView(id=skill.id, name=skill.name,
                     # A skill not approved yet is listed by what it says it is.
                     description=skill.description or skill.proposed_description or "", enabled=skill.enabled,
                     approved=bool(skill.instructions), pending=pending, source=skill.source, updated_at=skill.updated_at)


def _detail(skill: Skill) -> SkillDetail:
    return SkillDetail(**_view(skill).model_dump(), instructions=skill.instructions,
                       proposed_description=skill.proposed_description,
                       proposed_instructions=skill.proposed_instructions, proposed_source=skill.proposed_source,
                       files=skill.files, proposed_files=skill.proposed_files, revision=skill.revision)


def _owned(session, skill_id: int, user_id: int) -> Skill:
    skill = service.find(session, user_id, skill_id, for_update=True)
    if skill is None:
        raise HTTPException(status_code=404, detail="Skill not found")
    return skill


@router.get("", response_model=list[SkillView])
def list_skills(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return [_view(skill) for skill in service.all_of(session, user.id)]


@router.post("/import", response_model=SkillDetail, status_code=201)
def import_skill(payload: SkillImport, user: CurrentUser = Depends(current_user)):
    try:
        source, text, files = github.download(payload.url)
        found, files = document.parse(text), document.check_files(files)
        with SessionLocal.begin() as session:
            skill = service.propose(session, user.id, found, source, files)
            session.refresh(skill)
            return _detail(skill)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("/{skill_id}", response_model=SkillDetail)
def get_skill(skill_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        skill = service.find(session, user.id, skill_id)
        if skill is None:
            raise HTTPException(status_code=404, detail="Skill not found")
        return _detail(skill)


@router.post("/{skill_id}/approve", response_model=SkillDetail)
def approve_skill(skill_id: int, payload: SkillReview, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        skill = _owned(session, skill_id, user.id)
        try:
            service.approve(session, skill, payload.revision)
        except service.SkillChanged as exc:
            raise HTTPException(status_code=409, detail=str(exc))
        session.refresh(skill)
        return _detail(skill)


@router.post("/{skill_id}/reject", status_code=204)
def reject_skill(skill_id: int, payload: SkillReview, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        skill = _owned(session, skill_id, user.id)
        try:
            service.reject(session, skill, payload.revision)
        except service.SkillChanged as exc:
            raise HTTPException(status_code=409, detail=str(exc))
    return Response(status_code=204)


@router.patch("/{skill_id}", response_model=SkillDetail)
def switch_skill(skill_id: int, payload: SkillSwitch, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        skill = _owned(session, skill_id, user.id)
        if not skill.instructions:
            raise HTTPException(status_code=409, detail="Approve it first")
        skill.enabled = payload.enabled
        session.flush()
        session.refresh(skill)
        return _detail(skill)


@router.delete("/{skill_id}", status_code=204)
def delete_skill(skill_id: int, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        session.delete(_owned(session, skill_id, user.id))
    return Response(status_code=204)
