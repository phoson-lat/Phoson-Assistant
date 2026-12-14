"""phoson-cli-compatible tools that execute inside the isolated sandbox.

The agent sees the same tool names and contracts as phoson-cli
(``bash``, ``read_file``, ``write_file``, ``patch_file``, ``list_dir``,
``grep``, ``glob``, ``web_search``, ``web_fetch``), but file/shell/search
tools are routed to the sandbox container over its internal execute API
instead of touching the worker's filesystem. File operations run as small
confined Python scripts via that same execute channel, so ownership and
privilege-dropping semantics match raw commands.

Deliberate deviations from phoson-cli, documented for the model/user:
- ``bash`` has no background mode and a 120s cap (the sandbox limit);
  phoson-cli's interactive confirmation service has no headless equivalent
  here, so ToolPolicy (``deny``) plus sandbox containment gate execution.
- ``view_image`` downloads the sandbox file and returns it as a multimodal
  result; memory tools, ``agent``/``agents`` subagents and ``skill`` are not
  included yet: they need sandbox-backed memory storage and the
  delegated-task domain respectively.
- Root execution (``as_root``) additionally requires per-command user
  approval through the interaction broker when one is wired.
- Tool policies: ``deny`` removes the corresponding tools. ``ask`` is not
  yet enforceable (no approval channel in the execution path) and currently
  behaves like ``allow`` for sandbox-contained tools.
"""
from __future__ import annotations

import base64
import json
from typing import Mapping

import httpx
from phoson_agent import AgentTool
from phoson_agent.models import ImageToolResult
from phoson_llm.schemas import ImageBlock

_MAX_TIMEOUT = 120.0
_FILE_SCRIPT = r"""
import json, os, sys
from pathlib import Path

HOME = Path(os.environ.get("HOME", "/home/phos")).resolve()
SKIP = {".git", "node_modules", "__pycache__", ".venv", "dist", "build"}

def confine(path):
    p = Path(path)
    target = (p if p.is_absolute() else HOME / p).resolve()
    if target != HOME and HOME not in target.parents:
        raise ValueError("path must be inside the sandbox home")
    return target

def emit(obj):
    print(json.dumps(obj))

op = sys.argv[1]
args = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
try:
    if op == "read":
        p = confine(args["path"])
        try:
            text = p.read_bytes().decode("utf-8")
        except UnicodeDecodeError:
            emit({"error": f"{args['path']} is not valid UTF-8 text and cannot be read as a text file"})
            sys.exit(0)
        lines = text.splitlines()
        start = max(1, int(args.get("start_line") or 1))
        end = int(args.get("end_line") or len(lines))
        end = min(end, len(lines))
        out = []
        size = 0
        last = start - 1
        for n in range(start, end + 1):
            row = f"{n:6}\t{lines[n - 1]}"
            size += len(row.encode("utf-8")) + 1
            if size > 50 * 1024:
                break
            out.append(row)
            last = n
        content = "\n".join(out)
        if last < end:
            content += f"\n[...truncated at line {last}; continue with start_line={last + 1}]"
        emit({"content": content, "total_lines": len(lines)})
    elif op == "write":
        p = confine(args["path"])
        existed = p.exists()
        p.parent.mkdir(parents=True, exist_ok=True)
        data = args["content"].encode("utf-8")
        p.write_bytes(data)
        emit({"status": "updated" if existed else "created", "bytes": len(data)})
    elif op == "patch":
        p = confine(args["path"])
        try:
            text = p.read_bytes().decode("utf-8")
        except UnicodeDecodeError:
            emit({"error": f"{args['path']} is not valid UTF-8 text and cannot be patched"})
            sys.exit(0)
        old = args["old_content"]
        if not old:
            emit({"error": "old_content must not be empty"})
            sys.exit(0)
        count = text.count(old)
        if count == 0:
            emit({"error": f"old_content not found in {args['path']} (0 matches); re-read the file and copy the anchor exactly"})
            sys.exit(0)
        if count > 1 and not args.get("replace_all"):
            idx = []
            start_at = 0
            while True:
                found = text.find(old, start_at)
                if found < 0:
                    break
                idx.append(text[:found].count("\n") + 1)
                start_at = found + 1
            emit({"error": f"old_content occurs {count} times at lines {idx}; extend the anchor to make it unique or set replace_all=true"})
            sys.exit(0)
        new_text = text.replace(old, args["new_content"]) if args.get("replace_all") else text.replace(old, args["new_content"], 1)
        p.write_bytes(new_text.encode("utf-8"))
        emit({"replacements": count if args.get("replace_all") else 1})
    elif op == "list":
        root = confine(args.get("path") or ".")
        if root.is_file():
            emit({"tree": root.name})
            sys.exit(0)
        lines = []
        def walk(directory, depth):
            if depth > 3 or len(lines) >= 500:
                return
            try:
                entries = sorted(directory.iterdir(), key=lambda e: (e.is_file(), e.name.lower()))
            except OSError as exc:
                lines.append("  " * depth + f"[error: {exc}]")
                return
            for entry in entries:
                if entry.name in SKIP or len(lines) >= 500:
                    continue
                lines.append("  " * depth + entry.name + ("/" if entry.is_dir() else ""))
                if entry.is_dir():
                    walk(entry, depth + 1)
        walk(root, 0)
        tree = "\n".join(lines) if lines else "(empty directory)"
        if len(lines) >= 500:
            tree += "\n[... listing stopped at 500 entries; narrow the path or use glob/grep]"
        emit({"tree": tree})
    else:
        emit({"error": f"unknown file operation {op}"})
except Exception as exc:
    emit({"error": str(exc)})
"""


def _validate_timeout(value, default=30.0):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 < value:
        raise ValueError("timeout must be a positive number of seconds")
    return min(float(value), _MAX_TIMEOUT)


def _validate_bool(args, name):
    value = args.get(name, False)
    if not isinstance(value, bool):
        raise ValueError(f"{name} must be a boolean")
    return value


class _SandboxTools:
    """Handlers for the sandbox-routed CLI tools sharing one HTTP client."""

    def __init__(self, base_url, secret, allow_root, client, broker=None):
        self.base_url = base_url.rstrip("/")
        self.secret = secret
        self.allow_root = allow_root
        self.http = client
        self.broker = broker

    def execute(self, argv, *, cwd=".", timeout=30.0, as_root=False):
        checker = getattr(self.broker, "check_stop", None)
        if callable(checker):
            checker()
        if as_root and not self.allow_root:
            raise ValueError("Root execution is not enabled by the administrator")
        payload = {"argv": argv, "cwd": cwd, "timeout": _validate_timeout(timeout)}
        if as_root:
            payload["as_root"] = True
        try:
            response = self.http.post(
                self.base_url + "/v1/execute", json=payload,
                headers={"Authorization": f"Bearer {self.secret}"},
            )
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise RuntimeError(f"Sandbox request failed: {exc}") from exc
        if not isinstance(result, dict):
            raise RuntimeError("Sandbox returned an invalid response")
        return result

    def _gate_root(self, summary: str, detail: str = "") -> None:
        """Ask the user (via the broker) before any root execution."""
        if self.broker is None:
            raise RuntimeError("Root execution requires user approval, which is unavailable in this execution")
        if not self.broker.request_sudo_approval(summary=summary, detail=detail):
            raise RuntimeError("Root execution was rejected by the user")

    def write_binary(self, path: str, data: bytes) -> dict:
        try:
            response = self.http.post(
                self.base_url + "/v1/files/write-binary",
                json={"path": path, "content_base64": base64.b64encode(data).decode("ascii")},
                headers={"Authorization": f"Bearer {self.secret}"},
            )
            response.raise_for_status()
            return response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise RuntimeError(f"Sandbox file write failed: {exc}") from exc

    def download(self, path: str) -> tuple[bytes, str]:
        try:
            response = self.http.get(
                self.base_url + "/v1/files/download", params={"path": path},
                headers={"Authorization": f"Bearer {self.secret}"},
            )
            response.raise_for_status()
        except httpx.HTTPError as exc:
            raise RuntimeError(f"Sandbox download failed: {exc}") from exc
        return response.content, response.headers.get("content-type", "application/octet-stream")

    def file_op(self, op, payload):
        result = self.execute(["python3", "-c", _FILE_SCRIPT, op, json.dumps(payload)], timeout=60.0)
        if result.get("timed_out"):
            raise RuntimeError("Sandbox file operation timed out")
        try:
            data = json.loads(result.get("stdout") or "")
        except (TypeError, ValueError):
            raise RuntimeError("Sandbox returned an invalid file result") from None
        if isinstance(data, dict) and "error" in data:
            raise RuntimeError(data["error"])
        return data

    # -- CLI-compatible handlers (handler(args, context) -> str) --
    def bash(self, args, context=None):
        command = args.get("command")
        if not isinstance(command, str) or not command.strip():
            raise ValueError("command must be a non-empty string")
        if _validate_bool(args, "background"):
            return "Background execution is not supported in the Assistant sandbox. Re-run in the foreground with a timeout of at most 120 seconds."
        timeout = _validate_timeout(args.get("timeout"), 30.0)
        as_root = _validate_bool(args, "as_root")
        if as_root and self.allow_root:
            self._gate_root(summary=command, detail="bash requested root execution in the sandbox")
        result = self.execute(["/bin/bash", "-c", command], timeout=timeout, as_root=as_root)
        output = f"{result.get('stdout') or ''}{result.get('stderr') or ''}"
        if result.get("timed_out"):
            output += f"\n[timed out after {timeout:g}s]"
        elif result.get("returncode"):
            output += f"\n[exit code {result['returncode']}]"
        return output or "(no output)"

    def read_file(self, args, context=None):
        path = args.get("path")
        if not isinstance(path, str) or not path:
            raise ValueError("path is required")
        payload = {"path": path}
        for key in ("start_line", "end_line"):
            if args.get(key) is not None:
                payload[key] = args[key]
        return self.file_op("read", payload)["content"]

    def write_file(self, args, context=None):
        path, content = args.get("path"), args.get("content")
        if not isinstance(path, str) or not path or not isinstance(content, str):
            raise ValueError("path and content are required")
        data = self.file_op("write", {"path": path, "content": content})
        return f"{data['status'].capitalize()} {path} ({data['bytes']} bytes)"

    def patch_file(self, args, context=None):
        if not isinstance(args.get("path"), str) or not isinstance(args.get("old_content"), str) or not isinstance(args.get("new_content"), str):
            raise ValueError("path, old_content and new_content are required")
        data = self.file_op("patch", {
            "path": args["path"], "old_content": args["old_content"],
            "new_content": args["new_content"], "replace_all": _validate_bool(args, "replace_all"),
        })
        return f"Patched {args['path']}: {data['replacements']} replacement(s)"

    def list_dir(self, args, context=None):
        return self.file_op("list", {"path": args.get("path") or "."})["tree"]

    def grep(self, args, context=None):
        pattern = args.get("pattern")
        if not isinstance(pattern, str) or not pattern:
            raise ValueError("pattern is required")
        argv = ["rg", "-n", "--no-heading"]
        if _validate_bool(args, "case_insensitive"):
            argv.append("-i")
        glob_arg = args.get("glob")
        if glob_arg:
            argv += ["-g", str(glob_arg)]
        context_lines = args.get("context") or 0
        if isinstance(context_lines, bool) or not isinstance(context_lines, int) or not 0 <= context_lines <= 5:
            raise ValueError("context must be an integer between 0 and 5")
        if context_lines:
            argv += ["-C", str(context_lines)]
        max_results = args.get("max_results") or 100
        if isinstance(max_results, bool) or not isinstance(max_results, int) or not 1 <= max_results <= 500:
            raise ValueError("max_results must be between 1 and 500")
        argv += ["--max-count", str(max_results), "--", pattern, "."]
        result = self.execute(argv, cwd=str(args.get("path") or "."), timeout=60.0)
        output = (result.get("stdout") or "").strip()
        if output and context_lines == 0:
            output = "\n".join(output.splitlines()[:max_results])
        if result.get("returncode") == 1 and not output:
            return "No matches found."
        if result.get("returncode", 0) > 1:
            raise RuntimeError(result.get("stderr") or "grep failed in the sandbox")
        if result.get("truncated"):
            output += "\n[... output truncated by the sandbox]"
        return output or "No matches found."

    def glob(self, args, context=None):
        pattern = args.get("pattern")
        if not isinstance(pattern, str) or not pattern:
            raise ValueError("pattern is required")
        result = self.execute(["rg", "--files", "-g", pattern], cwd=str(args.get("path") or "."), timeout=60.0)
        if result.get("returncode", 0) > 1:
            raise RuntimeError(result.get("stderr") or "glob failed in the sandbox")
        lines = [line for line in (result.get("stdout") or "").splitlines() if line][:500]
        return "\n".join(lines) if lines else "No files matched."


    def view_image(self, args, context=None):
        path = args.get("path")
        if not isinstance(path, str) or not path:
            raise ValueError("path is required")
        suffix = path.rsplit(".", 1)[-1].lower() if "." in path else ""
        mime_types = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}
        if suffix not in mime_types:
            raise ValueError("view_image only supports png, jpg, gif and webp images")
        data, _ = self.download(path)
        if len(data) > 12 * 1024 * 1024:
            raise RuntimeError("Image exceeds the 12 MB limit")
        mime = mime_types[suffix]
        return ImageToolResult(
            text=f"Image {path} ({mime}, {len(data)} bytes). Image content follows.",
            image=ImageBlock(source=f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}", media_type=mime),
        )


def _normalize_questions(raw) -> list[dict]:
    if not isinstance(raw, list) or not 1 <= len(raw) <= 4:
        raise ValueError("questions must be an array of 1 to 4 questions")
    normalized = []
    seen_ids = set()
    for entry in raw:
        if not isinstance(entry, dict):
            raise ValueError("each question must be an object")
        question_id = entry.get("id")
        question_text = entry.get("question")
        options = entry.get("options")
        if not isinstance(question_id, str) or not question_id or question_id in seen_ids:
            raise ValueError("each question needs a unique string id")
        if not isinstance(question_text, str) or not question_text.strip():
            raise ValueError(f"question {question_id} needs question text")
        if not isinstance(options, list) or not 1 <= len(options) <= 6:
            raise ValueError(f"question {question_id} needs 1 to 6 options")
        seen_ids.add(question_id)
        normalized_options = []
        for option in options:
            if not isinstance(option, dict) or not isinstance(option.get("id"), str) or not option.get("id") or not isinstance(option.get("label"), str) or not option.get("label"):
                raise ValueError(f"question {question_id} has an invalid option")
            normalized_options.append({
                "id": option["id"], "label": option["label"],
                "description": str(option.get("description") or "")[:300],
            })
        normalized.append({
            "id": question_id,
            "header": str(entry.get("header") or question_id)[:100],
            "question": question_text.strip()[:2000],
            "options": normalized_options,
            "multi_select": entry.get("multi_select") is True,
            "allow_other": entry.get("allow_other") is not False,
        })
    return normalized


def _format_answers(questions, answer) -> str:
    selections = answer.get("selections") or {}
    other = answer.get("other") or {}
    lines = []
    for question in questions:
        labels = {option["id"]: option["label"] for option in question["options"]}
        chosen = [labels.get(option_id, option_id) for option_id in selections.get(question["id"]) or []]
        free = (other.get(question["id"]) or "").strip()
        values = chosen + ([f"Other: {free}"] if free else [])
        lines.append(f"- {question['header']}: {'; '.join(values) if values else '(no answer)'}")
    return "User answers:\n" + "\n".join(lines)


def _tool(name, description, parameters, handler, client):
    # Bound methods cannot carry attributes; wrap so the runtime can close
    # the shared HTTP client through any tool handler (idempotent).
    def wrapped(args, context=None, _handler=handler):
        return _handler(args, context)

    wrapped.close = client.close
    return AgentTool(name=name, description=description, parameters=parameters, handler=wrapped, metadata={})


def build_cli_tools(
    *,
    sandbox_url: str | None = None,
    sandbox_secret: str = "",
    sandbox_allow_root: bool = False,
    policies: Mapping[str, str] | None = None,
    client: httpx.Client | None = None,
    broker=None,
) -> tuple[list[AgentTool], bool]:
    """Build CLI-compatible tools honored by the user's ToolPolicy settings.

    Returns ``(tools, sandbox_active)``. Web tools run in the worker (the
    sandbox has no egress); sandbox tools exist only when URL+secret are set.
    """
    policies = policies or {}
    tools: list[AgentTool] = []
    sandbox_active = bool(sandbox_url and sandbox_secret)
    http = client or (httpx.Client(timeout=httpx.Timeout(125.0, connect=5.0), follow_redirects=False, trust_env=False) if sandbox_active else None)
    if sandbox_active:
        sandbox = _SandboxTools(sandbox_url, sandbox_secret, sandbox_allow_root, http, broker=broker)
        if policies.get("shell") != "deny":
            tools.append(_tool(
                "bash",
                "Run a shell command inside the isolated sandbox and return its combined output. "
                "Use for builds/tests, git and anything the dedicated tools do not cover. "
                "The foreground timeout is capped at 120 seconds; background mode is not supported. "
                "Optional as_root runs as root only when the administrator enabled it.",
                {"type": "object", "properties": {
                    "command": {"type": "string", "description": "Shell command to run with bash -c inside the sandbox."},
                    "timeout": {"type": "number", "description": "Hard timeout in seconds (default 30, capped at 120)."},
                    "background": {"type": "boolean", "description": "Background execution is not supported in the Assistant sandbox."},
                    "as_root": {"type": "boolean", "description": "Run as root inside the sandbox; only when the administrator enabled it."},
                }, "required": ["command"], "additionalProperties": False},
                sandbox.bash, http,
            ))
        if policies.get("files") != "deny":
            where = " Paths are relative to the sandbox home; files outside the sandbox are not accessible."
            tools.extend([
                _tool("read_file", "Read a sandbox file with 1-based line numbers (display-only, capped at 50KB). Use start_line/end_line to read a slice of a large file." + where,
                      {"type": "object", "properties": {
                          "path": {"type": "string"},
                          "start_line": {"type": "integer"},
                          "end_line": {"type": "integer"},
                      }, "required": ["path"], "additionalProperties": False}, sandbox.read_file, http),
                _tool("write_file", "Create or fully overwrite a sandbox file. Creates parent directories as needed; prefer patch_file for targeted edits." + where,
                      {"type": "object", "properties": {
                          "path": {"type": "string"},
                          "content": {"type": "string"},
                      }, "required": ["path", "content"], "additionalProperties": False}, sandbox.write_file, http),
                _tool("patch_file", "Replace an exact text block in a sandbox file. old_content must match literally and, unless replace_all=true, occur exactly once." + where,
                      {"type": "object", "properties": {
                          "path": {"type": "string"},
                          "old_content": {"type": "string"},
                          "new_content": {"type": "string"},
                          "replace_all": {"type": "boolean"},
                      }, "required": ["path", "old_content", "new_content"], "additionalProperties": False}, sandbox.patch_file, http),
                _tool("list_dir", "List a sandbox directory tree (max 3 levels, 500 entries; skips .git, node_modules, __pycache__)." + where,
                      {"type": "object", "properties": {"path": {"type": "string"}}, "additionalProperties": False}, sandbox.list_dir, http),
                _tool("grep", "Search sandbox file contents for a regular expression (ripgrep-backed, .gitignore-aware). Returns path:line: content output." + where,
                      {"type": "object", "properties": {
                          "pattern": {"type": "string"},
                          "path": {"type": "string"},
                          "glob": {"type": "string"},
                          "case_insensitive": {"type": "boolean"},
                          "max_results": {"type": "integer"},
                          "context": {"type": "integer"},
                      }, "required": ["pattern"], "additionalProperties": False}, sandbox.grep, http),
                _tool("glob", "Find sandbox files by name pattern (ripgrep-backed, .gitignore-aware, capped at 500 results)." + where,
                      {"type": "object", "properties": {
                          "pattern": {"type": "string"},
                          "path": {"type": "string"},
                      }, "required": ["pattern"], "additionalProperties": False}, sandbox.glob, http),
                _tool("view_image", "View an image file in the sandbox (png, jpg, gif, webp) — you will actually see its contents. Use for screenshots, diagrams, photos the user attached, or images you generated." + where,
                      {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"], "additionalProperties": False}, sandbox.view_image, http),
            ])
    if policies.get("search") != "deny":
        from phoson_cli.tools import web_search

        tools.append(web_search)
    if policies.get("browser") != "deny":
        from phoson_cli.tools import web_fetch

        tools.append(web_fetch)
    if broker is not None:
        def questions(args, context=None, _broker=broker):
            normalized = _normalize_questions(args.get("questions"))
            title = str(args.get("title") or "")[:200]
            answer = _broker.ask_questions(normalized, title=title)
            if answer is None:
                return "The user did not answer the questions (cancelled or timed out). Continue with reasonable assumptions and say so."
            return _format_answers(normalized, answer)

        tools.append(AgentTool(
            name="questions",
            description="Ask the user 1-4 multiple-choice questions and wait for their answers in the chat (AskUserQuestion style). Use only when a decision genuinely blocks progress and you cannot reasonably decide alone.",
            parameters={"type": "object", "properties": {
                "title": {"type": "string"},
                "questions": {"type": "array", "items": {"type": "object", "properties": {
                    "id": {"type": "string"},
                    "header": {"type": "string"},
                    "question": {"type": "string"},
                    "options": {"type": "array", "items": {"type": "object", "properties": {
                        "id": {"type": "string"}, "label": {"type": "string"}, "description": {"type": "string"},
                    }, "required": ["id", "label"]}},
                    "multi_select": {"type": "boolean"},
                    "allow_other": {"type": "boolean"},
                }, "required": ["id", "question", "options"]}},
            }, "required": ["questions"], "additionalProperties": False},
            handler=questions,
            metadata={},
        ))
    return tools, sandbox_active
