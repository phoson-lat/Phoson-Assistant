"""Tool policies and the approvals runs wait on."""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from backend.api.auth import current_user
from backend.approvals.catalog import CATALOG, user_policies
from backend.mcp_servers import tools as mcp
from backend.approvals.decisions import DecisionError, answer, approve_or_reject, decide
from backend.infrastructure.database.session import SessionLocal
from backend.models.agent import Agent
from backend.models.approval import Approval, ToolPolicy
from backend.models.conversation import Conversation
from backend.models.delegated_task import DelegatedTask
from backend.models.mcp import McpServer
from backend.models.worker_task import WorkerTask
from backend.schemas.approval import ApprovalAnswer, ApprovalDecision, ApprovalView, ToolPolicyUpdate, ToolView
from backend.schemas.auth import CurrentUser

router = APIRouter(tags=["approvals"])


def _tool_views(session, user_id: int) -> list[ToolView]:
    """The built-in tools, then each connected server's."""
    policies = user_policies(session, user_id)
    connected = [ToolView(name=name, label=tool["name"], description=tool["description"][:300], group=f"MCP · {server.name}",
                          policy=policies.get(name, "ask"), default="ask", locked=False)
                 for server in mcp.enabled_servers(session, user_id) for name, tool in mcp.server_tools(server)]
    return [ToolView(name=tool.name, label=tool.label, description=tool.description, group=tool.group,
                     policy=policies[tool.name], default="ask" if tool.locked else tool.default, locked=tool.locked)
            for tool in CATALOG.values()] + connected


@router.get("/tools", response_model=list[ToolView])
def list_tools(user: CurrentUser = Depends(current_user)):
    with SessionLocal() as session:
        return _tool_views(session, user.id)


@router.put("/tools/{tool_name}/policy", response_model=ToolView)
def set_tool_policy(tool_name: str, payload: ToolPolicyUpdate, user: CurrentUser = Depends(current_user)):
    with SessionLocal.begin() as session:
        # Held until the policy is saved, so a server cannot be disconnected in between and
        # leave its "allow" behind for a later one with the same name.
        session.execute(select(McpServer.id).where(McpServer.user_id == user.id).with_for_update())
        current = next((view for view in _tool_views(session, user.id) if view.name == tool_name), None)
        if current is None:
            raise HTTPException(status_code=404, detail="Tool not found")
        if current.locked:
            raise HTTPException(status_code=409, detail="This tool always asks for approval")
        session.execute(insert(ToolPolicy).values(user_id=user.id, tool_name=tool_name, policy=payload.policy)
                        .on_conflict_do_update(index_elements=["user_id", "tool_name"],
                                               set_={"policy": payload.policy, "updated_at": func.now()}))
    return current.model_copy(update={"policy": payload.policy})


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
                        label=tool.label if tool else approval.tool_name, args=approval.args, answer=approval.answer,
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


def _decide(approval_id: int, user_id: int, settle) -> ApprovalView:
    """Settle a pending approval and queue its paused run again."""
    with SessionLocal.begin() as session:
        try:
            approval = decide(session, approval_id, user_id, settle)
        except DecisionError as exc:
            raise HTTPException(status_code=exc.status, detail=str(exc)) from None
        row = session.execute(_approval_query(user_id).where(Approval.id == approval.id)).one()
        session.refresh(row[0])
        return _approval_view(row)


@router.post("/approvals/{approval_id}/decision", response_model=ApprovalView)
def decide_approval(approval_id: int, payload: ApprovalDecision, user: CurrentUser = Depends(current_user)):
    """Approve or reject a pending tool call; the paused run then resumes and honors it.

    For questions, rejecting skips them; they are answered with the answer endpoint.
    """
    return _decide(approval_id, user.id, approve_or_reject(payload.decision))


@router.post("/approvals/{approval_id}/answer", response_model=ApprovalView)
def answer_questions(approval_id: int, payload: ApprovalAnswer, user: CurrentUser = Depends(current_user)):
    """Answer the questions an agent asked; its paused run resumes with the answers."""
    return _decide(approval_id, user.id, answer({key: value.model_dump() for key, value in payload.answers.items()}))
