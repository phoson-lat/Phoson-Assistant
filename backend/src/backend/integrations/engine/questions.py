"""ask_user: the agent asks the user multiple-choice questions and waits for the answers.

A call never runs as a tool. The policy middleware pauses the run on it, like a call that
needs approval; the chat shows the questions, and the user's answers become the call's
result when the run resumes.
"""
from __future__ import annotations

from typing import Any, Mapping

from phoson_agent import AgentTool

ASK_USER = "ask_user"
MAX_QUESTIONS = 4
MAX_OPTIONS = 6

ASK_USER_PROMPT = """You can ask the user up to 4 multiple-choice questions with ask_user when a decision genuinely blocks your work and you cannot reasonably decide alone. The run pauses until they answer. Do not use it for things you can find out or decide yourself."""

SKIPPED_RESULT = ("The user skipped these questions without answering. Continue with reasonable assumptions, "
                  "and tell the user which ones you made.")


def _text(value: Any, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


def normalize_questions(args: Mapping[str, Any]) -> dict:
    """The call's questions in a fixed, bounded shape; ValueError says what to fix."""
    raw = args.get("questions")
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_QUESTIONS:
        raise ValueError(f"questions must be a list of 1 to {MAX_QUESTIONS} questions")
    questions, seen = [], set()
    for index, entry in enumerate(raw, start=1):
        if not isinstance(entry, dict):
            raise ValueError("each question must be an object")
        question_id = _text(entry.get("id"), 64) or f"q{index}"
        if question_id in seen:
            raise ValueError(f"question ids must be unique ({question_id} repeats)")
        text = _text(entry.get("question"), 1000)
        if not text:
            raise ValueError(f"question {question_id} needs its question text")
        options = entry.get("options")
        if not isinstance(options, list) or not 1 <= len(options) <= MAX_OPTIONS:
            raise ValueError(f"question {question_id} needs 1 to {MAX_OPTIONS} options")
        normalized, option_ids = [], set()
        for number, option in enumerate(options, start=1):
            option = option if isinstance(option, dict) else {"label": option}
            label = _text(option.get("label"), 100)
            if not label:
                raise ValueError(f"question {question_id} has an option without a label")
            option_id = _text(option.get("id"), 64) or f"o{number}"
            if option_id in option_ids:
                raise ValueError(f"question {question_id} repeats the option id {option_id}")
            option_ids.add(option_id)
            normalized.append({"id": option_id, "label": label, "description": _text(option.get("description"), 300)})
        seen.add(question_id)
        questions.append({
            "id": question_id, "header": _text(entry.get("header"), 60) or f"Question {index}", "question": text,
            "options": normalized, "multi_select": entry.get("multi_select") is True,
            "allow_other": entry.get("allow_other") is not False,
        })
    return {"title": _text(args.get("title"), 200), "questions": questions}


def validate_answer(asked: Mapping[str, Any], answers: Mapping[str, Any]) -> dict:
    """The user's answers checked against what was asked: {question id: {selected, other}}."""
    questions = {question["id"]: question for question in asked.get("questions") or []}
    clean = {}
    for question_id, answer in answers.items():
        question = questions.get(question_id)
        if question is None:
            raise ValueError(f"Unknown question: {question_id}")
        selected = [str(item) for item in (answer.get("selected") or [])]
        options = {option["id"] for option in question["options"]}
        if any(item not in options for item in selected) or len(set(selected)) != len(selected):
            raise ValueError(f"Unknown option for question: {question_id}")
        if len(selected) > 1 and not question["multi_select"]:
            raise ValueError(f"Question {question_id} takes a single choice")
        other = (answer.get("other") or "").strip()[:2000]
        if other and not question["allow_other"]:
            raise ValueError(f"Question {question_id} does not take a written answer")
        if selected or other:
            clean[question_id] = {"selected": selected, "other": other}
    if not clean:
        raise ValueError("Answer at least one question, or skip them")
    return clean


def format_answers(asked: Mapping[str, Any], answers: Mapping[str, Any]) -> str:
    lines = []
    for question in asked.get("questions") or []:
        answer = answers.get(question["id"]) or {}
        labels = {option["id"]: option["label"] for option in question["options"]}
        values = [labels.get(item, item) for item in answer.get("selected") or []]
        if answer.get("other"):
            values.append(f"Other: {answer['other']}")
        lines.append(f"- {question['header']} ({question['question']}): {'; '.join(values) if values else '(no answer)'}")
    return "The user answered:\n" + "\n".join(lines)


def _never_runs(args, context=None):
    raise RuntimeError("ask_user is answered by the user; it cannot run on its own")


def ask_user_tool() -> AgentTool:
    option = {"type": "object", "properties": {
        "id": {"type": "string"}, "label": {"type": "string"}, "description": {"type": "string"},
    }, "required": ["label"]}
    question = {"type": "object", "properties": {
        "id": {"type": "string", "description": "Short unique id, e.g. \"framework\"."},
        "header": {"type": "string", "description": "A few words naming the topic."},
        "question": {"type": "string"},
        "options": {"type": "array", "items": option, "minItems": 1, "maxItems": MAX_OPTIONS},
        "multi_select": {"type": "boolean", "description": "Allow choosing several options."},
        "allow_other": {"type": "boolean", "description": "Allow a written answer (default true)."},
    }, "required": ["question", "options"]}
    return AgentTool(
        name=ASK_USER,
        description="Ask the user 1 to 4 multiple-choice questions and wait for their answers. The run pauses until they "
                    "answer or skip. Use it only when a decision blocks your work and you cannot decide alone.",
        parameters={"type": "object", "properties": {
            "title": {"type": "string"},
            "questions": {"type": "array", "items": question, "minItems": 1, "maxItems": MAX_QUESTIONS},
        }, "required": ["questions"], "additionalProperties": False},
        handler=_never_runs,
        metadata={},
    )
