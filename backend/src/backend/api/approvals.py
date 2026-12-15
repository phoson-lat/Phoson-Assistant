"""Tool policies and the approvals runs wait on."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from backend.api.auth import current_user
from backend.approvals.catalog import CATALOG, user_policies
from backend.infrastructure.database.session import SessionLocal
from backend.models.agent import Agent
from backend.models.approval import Approval, ToolPolicy
from backend.models.conversation import Conversation
from backend.models.delegated_task import DelegatedTask
from backend.models.worker_task import WorkerTask
from backend.schemas.approval import ApprovalDecision, ApprovalView, ToolPolicyUpdate, ToolView
from backend.schemas.auth import CurrentUser
from backend.tasks.cancel import add_event

router = APIRouter(tags=["approvals"])


def _tool_views(policies: dict[str, str]) -> list[ToolView]:
    return [ToolView(name=tool.name, label=tool.label, description=tool.description, group=tool.group,
                     policy=policies[tool.name], default="ask" if tool.locked else tool.default, locked=tool.locked)
            for tool in CATALOG.values()]


@router.get("/tools", response_model=list[ToolView])
def list_tools(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _tool_views(user_policies(session, user.id))


@router.put("/tools/{tool_name}/policy", response_model=ToolView)
def set_tool_policy(tool_name: str, payload: ToolPolicyUpdate, user: CurrentUser = Depends(current_user)):
    tool = CATALOG.get(tool_name)
    if tool is None:
        raise HTTPException(status_code=404, detail="Tool not found")
    if tool.locked:
        raise HTTPException(status_code=409, detail="This tool always asks for approval")
    with SessionLocal.begin() as session:
        session.execute(insert(ToolPolicy).values(user_id=user.id, tool_name=tool_name, policy=payload.policy)
                        .on_conflict_do_update(index_elements=["user_id", "tool_name"],
                                               set_={"policy": payload.policy, "updated_at": func.now()}))
        policies = user_policies(session, user.id)
    return next(view for view in _tool_views(policies) if view.name == tool_name)


def _approval_query(user_id: int):
    return (select(Approval, WorkerTask.conversation_id, DelegatedTask.id, DelegatedTask.title, Conversation.title, Agent.name)
            .join(WorkerTask, WorkerTask.id == Approval.worker_task_id)
            .join(Conversation, Conversation.id == WorkerTask.conversation_id)
            .outerjoin(DelegatedTask, DelegatedTask.conversation_id == Conversation.id)
            .outerjoin(Agent, Agent.id == Approval.agent_id)
            .where(Approval.user_id == user_id, Conversation.user_id == user_id))


def _approval_view(row) -> ApprovalView:
    approval, conversation_id, task_id, task_title, conversation_title, agent_name = row
    tool = CATALOG.get(approval.tool_name)
    return ApprovalView(id=approval.id, status=approval.status, tool_name=approval.tool_name,
                        label=tool.label if tool else approval.tool_name, args=approval.args,
                        created_at=approval.created_at, decided_at=approval.decided_at,
                        worker_task_id=approval.worker_task_id, conversation_id=conversation_id, task_id=task_id,
                        title=task_title or conversation_title, agent_name=agent_name)


@router.get("/approvals", response_model=list[ApprovalView])
def list_approvals(status: Literal["pending", "all"] = Query("pending"), user: CurrentUser = Depends(current_user)):
    query = _approval_query(user.id)
    if status == "pending":
        query = query.where(Approval.status == "pending")
    with SessionLocal() as session:
        return [_approval_view(row) for row in session.execute(query.order_by(Approval.created_at.desc(), Approval.id.desc()).limit(100))]


@router.post("/approvals/{approval_id}/decision", response_model=ApprovalView)
def decide_approval(approval_id: int, payload: ApprovalDecision, user: CurrentUser = Depends(current_user)):
    """Approve or reject a pending tool call; the paused run then resumes and honors it."""
    with SessionLocal.begin() as session:
        task_id = session.scalar(select(Approval.worker_task_id).where(Approval.id == approval_id, Approval.user_id == user.id))
        if task_id is None:
            raise HTTPException(status_code=404, detail="Approval not found")
        # Run first, then approval: the same order as the worker and the stop button, which
        # lock the run for every change, so a decision never races or deadlocks with them.
        task = session.scalar(select(WorkerTask).where(WorkerTask.id == task_id).with_for_update())
        approval = session.scalar(select(Approval).where(Approval.id == approval_id).with_for_update())
        if approval.status != "pending" or task is None or task.status != "waiting":
            raise HTTPException(status_code=409, detail="This approval was already decided")
        approved = payload.decision == "approve"
        approval.status = "approved" if approved else "rejected"
        approval.decided_at = func.now()
        task.status = "queued"
        task.retry_after = None
        add_event(session, task, "approval.decided", {"approval_id": approval.id, "approved": approved})
        session.flush()
        row = session.execute(_approval_query(user.id).where(Approval.id == approval.id)).one()
        session.refresh(row[0])
        return _approval_view(row)
