"""Criteria an agent might be given, and how events are shown to the models.

Objective criteria have a truth computed from the event's metadata (paths, labels, title
prefix): they test whether a model reads the event correctly. Semantic criteria need a
judgment; their labels live in data/labels_semantic.jsonl (proposed, then reviewed by a person).
Some criteria are written in Spanish on purpose: users will write them that way.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable

MAX_BODY_SHOWN = 1500
MAX_FILES_SHOWN = 40
FRONTEND_PREFIXES = ("frontend/", "apps/web/")
DEPENDENCY_FILES = {"pyproject.toml", "uv.lock", "package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock",
                    "bun.lockb", "bun.lock", "Cargo.toml", "Cargo.lock", "requirements.txt"}
CONVENTIONAL = re.compile(r"^(feat|fix|perf|chore|ci|docs|test|tests|refactor|build|style|bump)\b[(:!]?", re.IGNORECASE)


@dataclass(frozen=True)
class Criterion:
    id: str
    lang: str
    text: str
    # None: semantic, labelled by hand. Otherwise returns True/False, or None to leave the event out.
    truth: Callable[[dict], bool | None] | None = None


def _pr(event: dict) -> bool:
    return event["kind"] == "pull_request"


def _adapters(event: dict) -> bool:
    return _pr(event) and any(path.startswith("phoson_llm/chats/") for path in event["files"])


def _frontend(event: dict) -> bool:
    if not _pr(event):
        return False
    desktop = event["repository"].endswith("/Phoson-Desktop")
    return any(path.startswith(FRONTEND_PREFIXES) or (desktop and path.startswith("src/")) for path in event["files"])


def _dependencies(event: dict) -> bool:
    return _pr(event) and any(path.rsplit("/", 1)[-1] in DEPENDENCY_FILES for path in event["files"])


def _ci(event: dict) -> bool:
    return _pr(event) and any(path.startswith(".github/") for path in event["files"])


def _features_and_fixes(event: dict) -> bool | None:
    if not _pr(event):
        return False
    match = CONVENTIONAL.match(event["title"].strip())
    if match is None:
        return None  # no conventional prefix: the truth is not derivable, leave it out
    return match.group(1).lower() in {"feat", "fix", "perf"}


def _bug_label(event: dict) -> bool:
    return event["kind"] == "issue" and any(label.lower() == "bug" for label in event["labels"])


CRITERIA = [
    Criterion("adapters", "en", "Review pull requests that change the LLM provider adapters in phoson_llm/chats.", _adapters),
    Criterion("frontend", "es", "Revisa los pull requests que cambien la interfaz web o de escritorio: componentes, páginas o estilos del frontend.", _frontend),
    Criterion("dependencies", "en", "Act on pull requests that change dependencies: pyproject.toml, uv.lock, package.json, Cargo.toml or other lockfiles.", _dependencies),
    Criterion("ci", "en", "Tell me when a pull request changes CI: GitHub Actions workflows or anything under .github/.", _ci),
    Criterion("features_fixes", "en", "Ignore chores, CI, docs, tests and refactors; act only on pull requests that add features or fix bugs.", _features_and_fixes),
    Criterion("bug_label", "es", "Atiende los issues marcados con la etiqueta bug.", _bug_label),
    Criterion("security", "en", "Wake me for anything security-related: authentication, permissions, sandboxing, secrets, trust or prompt injection."),
    Criterion("performance", "es", "Avísame de problemas o mejoras de rendimiento: lentitud, uso de CPU o memoria, latencia."),
    Criterion("bug_report", "en", "Triage defects: issues that report a bug, or pull requests that fix one (not new features)."),
    Criterion("breaking", "es", "Cambios que rompen compatibilidad de la API pública o que obligan a los usuarios a migrar algo."),
]
BY_ID = {criterion.id: criterion for criterion in CRITERIA}
SEMANTIC = [criterion.id for criterion in CRITERIA if criterion.truth is None]


def render(event: dict) -> str:
    """The event as the relevance gate would see it: metadata first, then an excerpt of the body."""
    kind = "Pull request" if _pr(event) else "Issue"
    lines = [f"{kind} #{event['number']} in {event['repository']}", f"Title: {event['title']}"]
    if event["labels"]:
        lines.append("Labels: " + ", ".join(event["labels"]))
    if _pr(event):
        files = event["files"][:MAX_FILES_SHOWN]
        more = len(event["files"]) - len(files)
        lines.append("Changed files: " + ", ".join(files) + (f" (+{more} more)" if more > 0 else ""))
    body = event["body"].strip()
    if body:
        lines.append("Body:\n" + body[:MAX_BODY_SHOWN] + ("…" if len(body) > MAX_BODY_SHOWN else ""))
    return "\n".join(lines)
