"""Agent tools to read and change the user's setup from the chat.

Every change waits for the user's approval (locked in the tool catalog). What the tools
cannot touch is on purpose: tool permissions, approvals, pausing, spending limits, models,
and secrets, which are only ever typed into the web app.
"""
from __future__ import annotations

from datetime import datetime
from urllib.parse import urlencode, urlsplit

from phoson_agent import AgentTool
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from backend.agents.service import find_agent_by_name, list_agents
from backend.models.conversation import Conversation
from backend.models.delegated_task import DelegatedTask
from backend.models.mcp import McpServer
from backend.models.proactivity import Proactivity
from backend.models.user import User
from backend.models.worker_task import WorkerTask
from backend.proactivity import proactivity_record
from backend.schemas.agent import AgentUpdate
from backend.schemas.proactivity import STORED, ProactivitySettings
from backend.tasks.service import change_schedule, find_owned_task, set_task_enabled
from backend.worker_status import PENDING

VIEW_SETUP = "view_setup"
UPDATE_TASK = "update_task"
UPDATE_AGENT = "update_agent"
UPDATE_CHECKS = "update_background_checks"
SET_CONNECTION = "set_connection_enabled"
CONNECT_SERVICE = "connect_service"
CONFIG_TOOL_NAMES = (VIEW_SETUP, UPDATE_TASK, UPDATE_AGENT, UPDATE_CHECKS, SET_CONNECTION, CONNECT_SERVICE)

CONFIGURATION_PROMPT = """You can read and change the user's setup when they ask: view_setup first, then update_task,
update_agent, update_background_checks or set_connection_enabled. Each change is shown to the user to approve, so
change only what they asked for. When you rewrite instructions, read the current ones first and keep what still applies.
To connect a service, use connect_service and give the user the link: never ask for, accept or repeat a password, token
or key in the chat. If one is pasted there, tell them to revoke it and enter a new one in the web app.
You cannot change tool permissions, approvals, pausing, spending limits or models; say where the user does that
(Tools, or Settings)."""

PREVIEW = 200
INSTRUCTIONS = {"type": "string", "maxLength": 20000}
# Name -> fields that may be sent with the background checks.
CHECK_FIELDS = ("enabled", "watch", "suggestions", "interval_minutes", "start_hour", "end_hour",
                "brief_enabled", "brief_hour", "brief_voice")


def _object(properties: dict, required: tuple[str, ...] = ()) -> dict:
    return {"type": "object", "additionalProperties": False, "properties": properties, "required": list(required)}


def _clip(text: str) -> str:
    return text if len(text) <= PREVIEW else text[:PREVIEW] + "…"


def _message(exc: ValidationError) -> str:
    return "; ".join(f"{'.'.join(str(item) for item in error['loc']) or 'input'}: {error['msg']}" for error in exc.errors()[:3])


def configuration_tools(*, user_id: int | None, conversation_id: int | None, session_factory=None) -> list[AgentTool]:
    """The tools for the user's own chat; none outside a conversation."""
    if user_id is None or conversation_id is None:
        return []
    if session_factory is None:
        from backend.infrastructure.database.session import SessionLocal
        session_factory = SessionLocal

    def run(work, args):
        if not isinstance(args, dict):
            raise ValueError("Arguments must be an object")
        try:
            with session_factory.begin() as session:
                owned = session.scalar(select(Conversation.id).where(
                    Conversation.id == conversation_id, Conversation.user_id == user_id))
                if owned is None:
                    raise ValueError("Conversation is not available")
                # A task's input can come from outside (webhooks, pull requests): it must not reach the setup.
                if session.scalar(select(DelegatedTask.id).where(DelegatedTask.conversation_id == conversation_id)) is not None:
                    raise ValueError("Agents working on a task cannot see or change the setup")
                return work(session, args)
        except ValidationError as exc:
            raise ValueError(_message(exc)) from exc
        except IntegrityError as exc:
            raise ValueError("That name is already taken") from exc
        except SQLAlchemyError as exc:
            raise RuntimeError("The setup could not be changed") from exc

    def tool(name: str, description: str, parameters: dict, work) -> AgentTool:
        return AgentTool(name=name, description=description, parameters=parameters,
                         handler=lambda args, context=None: run(work, args), metadata={})

    return [
        tool(VIEW_SETUP, "Read the user's tasks, agents, background checks and connected services. Pass task_id or "
             "agent to read its full instructions.",
             _object({"task_id": {"type": "integer"}, "agent": {"type": "string", "maxLength": 100}}),
             lambda session, args: _view(session, user_id, args)),
        tool(UPDATE_TASK, "Edit, pause or resume one of the user's tasks. Send only what changes. To change how it is "
             "triggered, create a new task.",
             _object({
                 "task_id": {"type": "integer"},
                 "current_title": {"type": "string", "description": "The task's title now, as view_setup gives it."},
                 "title": {"type": "string", "minLength": 1, "maxLength": 200},
                 "instructions": INSTRUCTIONS,
                 "agent": {"type": "string", "maxLength": 100, "description": "Name of the agent that takes it over."},
                 "agent_id": {"type": "integer", "description": "That agent's id; required with `agent`."},
                 "schedule_cron": {"type": "string", "maxLength": 120},
                 "schedule_timezone": {"type": "string", "maxLength": 64},
                 "run_at": {"type": "string", "format": "date-time"},
                 "enabled": {"type": "boolean", "description": "False pauses it, true resumes it."},
             }, ("task_id", "current_title")),
             lambda session, args: _update_task(session, user_id, args)),
        tool(UPDATE_AGENT, "Edit one of the user's agents: name, role, instructions or goals. Send only what changes.",
             _object({
                 "agent_id": {"type": "integer"},
                 "agent": {"type": "string", "maxLength": 100, "description": "The agent's name now."},
                 "name": {"type": "string", "minLength": 1, "maxLength": 100},
                 "role": {"type": "string", "maxLength": 200},
                 "instructions": INSTRUCTIONS,
                 "goals": {"type": "string", "maxLength": 5000},
             }, ("agent_id", "agent")),
             lambda session, args: _update_agent(session, user_id, args)),
        tool(UPDATE_CHECKS, "Change the background checks: whether the agent looks at what is new on its own, what it "
             "watches for, how often and between which hours. The daily budget is the user's to set in Settings.",
             _object({
                 "enabled": {"type": "boolean"},
                 "watch": {"type": "string", "maxLength": 4000, "description": "What the user wants to hear about."},
                 "suggestions": {"type": "boolean", "description": "Suggest things to do, once a day."},
                 "interval_minutes": {"type": "integer", "minimum": 15, "maximum": 1440},
                 "start_hour": {"type": "integer", "minimum": 0, "maximum": 23},
                 "end_hour": {"type": "integer", "minimum": 1, "maximum": 24},
                 "brief_enabled": {"type": "boolean", "description": "A morning brief each day."},
                 "brief_hour": {"type": "integer", "minimum": 0, "maximum": 23},
                 "brief_voice": {"type": "boolean", "description": "Also send the brief as a voice note."},
             }),
             lambda session, args: _update_checks(session, user_id, args)),
        tool(SET_CONNECTION, "Turn a connected service (MCP server or integration) on or off.",
             _object({"connection_id": {"type": "integer"}, "name": {"type": "string", "maxLength": 100},
                      "enabled": {"type": "boolean"}}, ("connection_id", "name", "enabled")),
             lambda session, args: _set_connection(session, user_id, args)),
        tool(CONNECT_SERVICE, "Get the link where the user connects a service themselves. For an MCP server over HTTP "
             "or SSE, its name and URL fill the form in. Connects nothing.",
             _object({
                 "name": {"type": "string", "pattern": "^[a-z0-9][a-z0-9-]{0,23}$"},
                 "url": {"type": "string", "maxLength": 500},
                 "transport": {"type": "string", "enum": ["http", "sse"]},
             }),
             lambda session, args: _connect(session, user_id, args)),
    ]


def _task(task: DelegatedTask, *, full: bool = False) -> dict:
    return {
        "task_id": task.id, "title": task.title, "agent": task.agent.name, "trigger": task.trigger_kind,
        "enabled": task.enabled, "schedule_cron": task.schedule_cron, "schedule_timezone": task.schedule_timezone,
        "next_run_at": task.next_run_at.isoformat() if task.next_run_at else None,
        "instructions": task.instructions if full else _clip(task.instructions),
    }


def _view(session, user_id: int, args: dict) -> dict:
    if args.get("task_id") is not None:
        task = find_owned_task(session, args["task_id"], user_id)
        if task is None:
            raise ValueError("No task with that id")
        return _task(task, full=True)
    if args.get("agent"):
        agent = find_agent_by_name(session, user_id, args["agent"])
        if agent is None:
            raise ValueError("No agent with that name")
        return {"agent_id": agent.id, "name": agent.name, "role": agent.role, "instructions": agent.instructions, "goals": agent.goals}
    tasks = session.scalars(select(DelegatedTask).where(DelegatedTask.user_id == user_id).order_by(DelegatedTask.id)).all()
    record = session.get(Proactivity, user_id)
    checks = ProactivitySettings(**({} if record is None else {
        name: getattr(record, name) for name in STORED}))
    # Names only: a server's URL or command can carry a credential.
    servers = session.scalars(select(McpServer).where(McpServer.user_id == user_id).order_by(McpServer.name)).all()
    return {
        "agents": [{"agent_id": agent.id, "name": agent.name, "role": agent.role, "primary": agent.is_primary}
                   for agent in list_agents(session, user_id)],
        "tasks": [_task(task) for task in tasks],
        "background_checks": checks.model_dump(exclude={"daily_budget_usd", "background_sources"}),
        "connections": [{"connection_id": server.id, "name": server.name, "enabled": server.enabled, "tools": len(server.tools)} for server in servers],
    }


def _named_agent(session, user_id: int, agent_id, name):
    """The agent with that id and name: both, so an approval cannot land on another one given the name since."""
    agent = find_agent_by_name(session, user_id, str(name or ""))
    if agent is None or agent.id != agent_id:
        raise ValueError("No agent with that id and name; read them with view_setup")
    return agent


def _update_task(session, user_id: int, args: dict) -> dict:
    task = find_owned_task(session, args.get("task_id"), user_id, for_update=True)
    # The title is what the user reads when approving, so it has to be that task's.
    if task is None or str(args.get("current_title", "")).strip() != task.title:
        raise ValueError("No task with that id and title; read them with view_setup")
    changes = {key: value for key, value in args.items() if key not in ("task_id", "current_title") and value is not None}
    if not changes:
        raise ValueError("Say what to change")
    for field, limit in (("title", 200), ("instructions", 20000)):
        if field in changes:
            value = str(changes[field]).strip()
            if not value or len(value) > limit:
                raise ValueError(f"{field} must have 1 to {limit} characters")
            setattr(task, field, value)
    if "title" in changes:
        session.get(Conversation, task.conversation_id).title = task.title
    if {"agent", "agent_id"} & changes.keys():
        agent = _named_agent(session, user_id, changes.get("agent_id"), changes.get("agent"))
        # A call still waiting was made by the old agent: resumed, it would act as the new one.
        busy = session.scalar(select(WorkerTask.id).where(
            WorkerTask.conversation_id == task.conversation_id, WorkerTask.status.in_(PENDING)).limit(1))
        if agent.id != task.agent_id and busy is not None:
            raise ValueError("That task has a run in progress or waiting; hand it over once it ends")
        task.agent = agent
    if {"schedule_cron", "schedule_timezone", "run_at"} & changes.keys():
        run_at = changes.get("run_at")
        change_schedule(session, task, cron=changes.get("schedule_cron"), timezone_name=changes.get("schedule_timezone"),
                        run_at=None if run_at is None else datetime.fromisoformat(str(run_at)))
    # After the new time: a one-time task whose old time passed can be resumed with a new one.
    if "enabled" in changes:
        if not isinstance(changes["enabled"], bool):
            raise ValueError("enabled must be true or false")
        set_task_enabled(session, task, changes["enabled"])
    session.flush()
    return _task(task)


def _update_agent(session, user_id: int, args: dict) -> dict:
    current = _named_agent(session, user_id, args.get("agent_id"), args.get("agent"))
    sent = {key: value for key, value in args.items() if key not in ("agent", "agent_id") and value is not None}
    if not sent:
        raise ValueError("Say what to change")
    if {"provider_connection_id", "model"} & sent.keys():
        raise ValueError("The user chooses an agent's model in the Agents page")
    changes = AgentUpdate.model_validate(sent).model_dump(exclude_unset=True)
    if "role" in changes and not changes["role"]:
        raise ValueError("role: describe what the agent does in one line")
    if "name" in changes:
        other = find_agent_by_name(session, user_id, changes["name"])
        if other is not None and other.id != current.id:
            raise ValueError("That name is already taken")
    for field, value in changes.items():
        setattr(current, field, value)
    session.flush()
    return {"name": current.name, "role": current.role, "updated": sorted(changes)}


def _update_checks(session, user_id: int, args: dict) -> dict:
    changes = {key: value for key, value in args.items() if value is not None}
    if not changes or set(changes) - set(CHECK_FIELDS):
        raise ValueError(f"Send at least one of: {', '.join(CHECK_FIELDS)}")
    record = proactivity_record(session, user_id)
    current = {name: getattr(record, name) for name in STORED}
    checked = ProactivitySettings.model_validate(current | {"daily_budget_usd": float(record.daily_budget_usd)} | changes)
    for name in changes:
        setattr(record, name, getattr(checked, name))
    # The new interval and hours count from now.
    record.next_check_at = None
    return checked.model_dump(exclude={"daily_budget_usd", "background_sources"})


def _is_admin(session, user_id: int) -> bool:
    return bool(session.scalar(select(User.is_admin).where(User.id == user_id)))


def _set_connection(session, user_id: int, args: dict) -> dict:
    if not _is_admin(session, user_id):
        raise ValueError("Only an administrator can manage connected services")
    if not isinstance(args.get("enabled"), bool):
        raise ValueError("enabled must be true or false")
    server = session.scalar(select(McpServer).where(
        McpServer.user_id == user_id, McpServer.id == args.get("connection_id")).with_for_update())
    if server is None or server.name != args.get("name"):
        raise ValueError("No connected service with that id and name; read them with view_setup")
    server.enabled = args["enabled"]
    return {"name": server.name, "enabled": server.enabled,
            "next": "Its tools are available from the next message." if server.enabled else "Its tools stop working now."}


def _connect(session, user_id: int, args: dict) -> dict:
    if not _is_admin(session, user_id):
        raise ValueError("Only an administrator can connect services")
    query = {key: args[key] for key in ("name", "url", "transport") if args.get(key)}
    url = query.get("url", "")
    if url:
        parts = urlsplit(url)
        # Anything that could be a credential stays out of the chat and the link.
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password or parts.query or parts.fragment:
            raise ValueError("url must be an http or https address with no user, password, query or fragment in it")
    link = "/integrations" + (f"?{urlencode({f'mcp_{key}': value for key, value in query.items()})}" if query else "")
    return {"page": "Integrations", "link": link,
            "next": "Give the user this link, as a Markdown link, and name the Integrations page. "
                    "They type any token there."}
