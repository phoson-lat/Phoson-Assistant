"""Approval requests and task results as Telegram messages.

An approval comes with buttons: Approve and Reject for a tool call, or one button per
option for a single-choice question (with Skip). Button data is short ("ap:<id>:a"),
well under Telegram's 64-byte limit; pressing one decides through the same service as
the web app. Once decided, anywhere, the message is rewritten with the outcome.
"""
from __future__ import annotations

import html
import json
import re

from backend.approvals.catalog import CATALOG
from backend.integrations.engine.questions import ASK_USER
from backend.models.approval import Approval

MAX_DETAIL = 2500
# Visible characters of a question message, leaving room under 4096 for its outcome.
MAX_QUESTION = 3500
MAX_RESULT = 1500

OUTCOMES = {"approved": "✅ Approved", "rejected": "❌ Rejected", "cancelled": "⏹ No longer needed"}


def _esc(text: str) -> str:
    return html.escape(text, quote=False)


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1] + "…"


def single_question(approval: Approval) -> dict | None:
    """The question when it can be answered with one button press, else None."""
    questions = (approval.args or {}).get("questions") or []
    if len(questions) == 1 and not questions[0].get("multi_select"):
        return questions[0]
    return None


def _call_detail(approval: Approval) -> str:
    args = approval.args or {}
    command = args.get("command")
    if isinstance(command, list):
        command = " ".join(str(part) for part in command)
    if isinstance(command, str) and command.strip():
        detail = command
    else:
        detail = json.dumps(args, ensure_ascii=False, indent=1) if args else ""
    if not detail:
        return ""
    more = "\n<i>Cut here: open the web app to see all of it.</i>" if len(detail) > MAX_DETAIL else ""
    return f"<pre>{_esc(_clip(detail, MAX_DETAIL))}</pre>{more}"


def approval_text(approval: Approval, agent_name: str | None, title: str | None) -> str:
    who = _esc(agent_name or "Your agent")
    where = f" · {_esc(_clip(title, 80))}" if title else ""
    if approval.tool_name == ASK_USER:
        text = _question_text(approval, f"❓ <b>{who}</b> has a question{where}", short=False)
        if _visible(text) > MAX_QUESTION:
            text = _question_text(approval, f"❓ <b>{who}</b> has a question{where}", short=True)
        return text
    tool = CATALOG.get(approval.tool_name)
    label = tool.label if tool else approval.tool_name
    root = " as root" if (approval.args or {}).get("as_root") is True else ""
    return f"🔐 <b>{who}</b> wants to: <b>{_esc(label)}</b>{root}{where}\n{_call_detail(approval)}".rstrip()


def _visible(text: str) -> int:
    """Length as Telegram counts it: without tags, with entities resolved."""
    return len(html.unescape(re.sub(r"<[^>]+>", "", text)))


def _question_text(approval: Approval, head: str, *, short: bool) -> str:
    text_limit, label_limit = (250, 60) if short else (1000, 100)
    lines = [head]
    for question in (approval.args or {}).get("questions") or []:
        lines.append(f"\n<b>{_esc(question.get('header') or '')}</b>: {_esc(_clip(question.get('question') or '', text_limit))}")
        for option in question.get("options") or []:
            description = f" — {_esc(option['description'])}" if not short and option.get("description") else ""
            lines.append(f"• {_esc(_clip(option['label'], label_limit))}{description}")
    if single_question(approval) is None:
        lines.append("\n<i>Answer in the web app, or skip.</i>")
    elif (single_question(approval) or {}).get("allow_other"):
        lines.append("\n<i>Pick an option, or reply with your own answer.</i>")
    return "\n".join(lines)


def approval_markup(approval: Approval) -> dict:
    if approval.tool_name == ASK_USER:
        question = single_question(approval)
        rows = [[{"text": _clip(option["label"], 60), "callback_data": f"aq:{approval.id}:{index}"}]
                for index, option in enumerate((question or {}).get("options") or [])]
        rows.append([{"text": "Skip", "callback_data": f"ap:{approval.id}:r"}])
        return {"inline_keyboard": rows}
    return {"inline_keyboard": [[{"text": "Approve", "callback_data": f"ap:{approval.id}:a"},
                                 {"text": "Reject", "callback_data": f"ap:{approval.id}:r"}]]}


def outcome(approval: Approval, where: str = "") -> str:
    if approval.status == "answered":
        labels = []
        for question in (approval.args or {}).get("questions") or []:
            given = (approval.answer or {}).get(question["id"]) or {}
            names = {option["id"]: option["label"] for option in question["options"]}
            labels += [names.get(item, item) for item in given.get("selected") or []]
            if given.get("other"):
                labels.append(given["other"])
        text = f"💬 Answered: {', '.join(labels)}" if labels else "💬 Answered"
    elif approval.tool_name == ASK_USER and approval.status == "rejected":
        text = "⏭ Skipped"
    else:
        text = OUTCOMES.get(approval.status, approval.status)
    return f"{_esc(_clip(text, 300))}{_esc(where)}"


def decided_text(approval: Approval, agent_name: str | None, title: str | None, where: str = "") -> str:
    return f"{approval_text(approval, agent_name, title)}\n\n<b>{outcome(approval, where)}</b>"


def parse_callback(data: str) -> tuple[str, int, str] | None:
    """("ap", approval id, "a"|"r"), ("aq", approval id, option index) or ("sg", suggestion id, "a"|"r")."""
    parts = (data or "").split(":")
    if len(parts) != 3 or parts[0] not in ("ap", "aq", "sg") or not parts[1].isdigit():
        return None
    if parts[0] in ("ap", "sg") and parts[2] not in ("a", "r"):
        return None
    if parts[0] == "aq" and not parts[2].isdigit():
        return None
    return parts[0], int(parts[1]), parts[2]


def suggestion_text(title: str, reason: str, kind: str, request: str) -> str:
    extra = "\n<i>It repeats: review and save it in the web app.</i>" if kind == "automation" else ""
    # Accepting runs the request, so it is shown in full.
    return f"💡 <b>{_esc(title)}</b>\n{_esc(reason)}\n\n<blockquote>{_esc(request)}</blockquote>{extra}"


def suggestion_markup(suggestion_id: int) -> dict:
    return {"inline_keyboard": [[{"text": "Accept", "callback_data": f"sg:{suggestion_id}:a"},
                                 {"text": "Dismiss", "callback_data": f"sg:{suggestion_id}:r"}]]}


def task_notice(agent_name: str | None, task_title: str, text: str) -> str:
    """Markdown for a task run's result; the delivery converts it like a reply."""
    head = f"📋 **{agent_name or 'Your agent'}** · {task_title}"
    return f"{head}\n\n{_clip(text.strip(), MAX_RESULT)}"
