"""Store an agent turn's structured history (text, tool calls and tool results) as JSON.

The messages table keeps the visible reply as text; the turn keeps what the model
did to produce it, so later turns see the tools it ran and a stopped turn loses nothing.
"""
from __future__ import annotations

import json
from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from phoson_llm import Message
from phoson_llm.schemas.inputs import TextBlock, ToolResultBlock, ToolUseBlock

# Bounds what one stored tool result can add to every later prompt and to the database.
MAX_STORED_RESULT_CHARS = 20_000
STOPPED_NOTE = "[The user stopped this reply here. Anything not shown above was not done.]"
FAILED_NOTE = "[This reply failed here ({reason}). Anything not shown above was not done.]"


def clip_result(text: str) -> str:
    if len(text) <= MAX_STORED_RESULT_CHARS:
        return text
    return text[:MAX_STORED_RESULT_CHARS] + f"\n[... {len(text) - MAX_STORED_RESULT_CHARS} characters omitted]"


def _block_to_dict(block: Any) -> dict | None:
    if isinstance(block, TextBlock):
        return {"type": "text", "text": block.text}
    if isinstance(block, ToolUseBlock):
        return {"type": "tool_use", "id": block.tool_call_id, "name": block.tool_name, "args": block.args}
    if isinstance(block, ToolResultBlock):
        return {"type": "tool_result", "id": block.tool_call_id, "result": clip_result(block.result), "error": block.error}
    # Media blocks are not produced by this app's tools; keep a marker rather than the bytes.
    return {"type": "text", "text": f"[{type(block).__name__} omitted]"}


def serialize_turn(messages: Iterable[Message]) -> list[dict]:
    turn = []
    for message in messages:
        if message.role == "system":
            continue
        content = message.content if isinstance(message.content, str) else [
            item for item in (_block_to_dict(block) for block in message.content) if item is not None]
        entry: dict[str, Any] = {"role": message.role, "content": content}
        if message.reasoning:
            entry["reasoning"] = message.reasoning
        if message.reasoning_signature:
            entry["reasoning_signature"] = message.reasoning_signature
        turn.append(entry)
    return turn


def _block_from_dict(item: Mapping[str, Any]):
    kind = item.get("type")
    if kind == "tool_use":
        return ToolUseBlock(tool_call_id=str(item["id"]), tool_name=str(item["name"]), args=dict(item.get("args") or {}))
    if kind == "tool_result":
        return ToolResultBlock(tool_call_id=str(item["id"]), result=str(item.get("result", "")), error=bool(item.get("error")))
    return TextBlock(text=str(item.get("text", "")))


def deserialize_turn(turn: Sequence[Mapping[str, Any]]) -> list[Message]:
    messages = []
    for entry in turn:
        content = entry.get("content", "")
        if not isinstance(content, str):
            content = [_block_from_dict(item) for item in content]
        messages.append(Message(role=entry["role"], content=content, reasoning=entry.get("reasoning"),
                                reasoning_signature=entry.get("reasoning_signature")))
    return messages


def stopped_turn(turn: Sequence[Mapping[str, Any]] | None, partial_text: str, note: str = STOPPED_NOTE) -> list[Message]:
    """The turn as the model should remember it after the user stopped it.

    Ends with an assistant message carrying the text it had streamed and a note that it
    was stopped, so the next user message follows an assistant turn and the model knows
    the work is unfinished.
    """
    messages = deserialize_turn(turn or [])
    tail = (partial_text + "\n\n" if partial_text else "") + note
    last = messages[-1] if messages else None
    if last is not None and last.role == "assistant" and isinstance(last.content, str) and not _has_tool_use(last):
        messages[-1] = Message(role="assistant", content=(last.content + "\n\n" + note) if last.content else tail,
                               reasoning=last.reasoning, reasoning_signature=last.reasoning_signature)
    else:
        messages.append(Message(role="assistant", content=tail))
    return messages


def _has_tool_use(message: Message) -> bool:
    return not isinstance(message.content, str) and any(isinstance(block, ToolUseBlock) for block in message.content)


def conversation(messages: Iterable[Mapping[str, Any]]) -> list[Message]:
    """Engine messages for a stored conversation, expanding each assistant reply's turn."""
    result: list[Message] = []
    for item in messages:
        turn = item.get("turn")
        if item.get("failure"):
            note = FAILED_NOTE.format(reason=str(item["failure"])[:300])
            result.extend(stopped_turn(turn, item.get("content", "") if not turn else "", note))
        elif item.get("stopped"):
            result.extend(stopped_turn(turn, item.get("content", "") if not turn else ""))
        elif turn:
            result.extend(deserialize_turn(turn))
        else:
            result.append(Message(role=item["role"], content=item["content"]))
    return result


# What the chat shows of a stored tool call, matching the bounds of live tool events.
DISPLAY_PREVIEW_CHARS = 2000
# File edits show as diffs, which need their whole arguments.
EDIT_TOOLS = frozenset({"write_file", "patch_file"})
EDIT_ARGS_PREVIEW_CHARS = 20_000


def _preview(text: str, limit: int = DISPLAY_PREVIEW_CHARS) -> tuple[str, bool]:
    return (text, False) if len(text) <= limit else (text[:limit], True)


def _shown_error(text: str) -> str:
    """A refused call's error as the user should read it, not the model's instructions."""
    from backend.integrations.engine.approval import DENIED_LABEL, REJECTED_LABEL, REJECTED_RESULT
    if text == REJECTED_RESULT:
        return REJECTED_LABEL
    if text.startswith("The user's policy does not allow "):
        return DENIED_LABEL
    return text


def display_parts(turn: Sequence[Mapping[str, Any]] | None) -> list[dict] | None:
    """The turn as the chat shows it: text and tool calls in order, with their outcome.

    Shaped like the frontend's reply parts. None when the turn ran no tools, since the
    message text then says everything.
    """
    if not turn:
        return None
    parts: list[dict] = []
    calls: dict[str, dict] = {}
    for entry in turn:
        content = entry.get("content")
        if isinstance(content, str):
            if entry.get("role") == "assistant" and content:
                parts.append({"kind": "text", "text": content})
            continue
        for item in content or []:
            kind = item.get("type")
            if kind == "text" and entry.get("role") == "assistant" and item.get("text"):
                parts.append({"kind": "text", "text": item["text"]})
            elif kind == "tool_use":
                limit = EDIT_ARGS_PREVIEW_CHARS if item.get("name") in EDIT_TOOLS else DISPLAY_PREVIEW_CHARS
                args, args_truncated = _preview(json.dumps(item.get("args") or {}, ensure_ascii=False), limit)
                call = {"callId": str(item.get("id", "")), "tool": str(item.get("name", "")), "status": "running",
                        "args": args, "argsTruncated": args_truncated}
                calls[call["callId"]] = call
                parts.append({"kind": "tool", "tool": call})
            elif kind == "tool_result" and str(item.get("id", "")) in calls:
                call = calls[str(item["id"])]
                text, truncated = _preview(str(item.get("result", "")))
                if item.get("error"):
                    call.update(status="failed", error=_shown_error(text))
                else:
                    call.update(status="completed", result=text, resultTruncated=truncated)
    if not calls:
        return None
    # A call left without a result was interrupted with its turn.
    for call in calls.values():
        if call["status"] == "running":
            call.update(status="failed", error="Stopped before it finished.")
    return parts
