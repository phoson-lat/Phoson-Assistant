"""Opt-in adapter for the isolated sandbox's internal execution API."""
from __future__ import annotations

import os
from typing import Mapping

import httpx
from phoson_agent import AgentTool

SANDBOX_PROMPT = """An isolated sandbox is available through the bash/file/search tools and the raw sandbox_exec tool. Commands run inside a separate Debian-based sandbox container, not on the host and not inside this application. The default working directory and only persistent writable storage is the sandbox home /home/phos, shared across conversations and kept between sessions; the rest of the filesystem is read-only except /tmp. Commands run as the unprivileged user phos; root is available via as_root only when the administrator enabled it, and such calls fail otherwise. The sandbox has NO internet egress: external network commands will fail — use web_search/web_fetch for public web access. Installed command-line tools include git, jq, ripgrep (rg), fd-find (fdfind), tree, file, sqlite3, ffmpeg/ffprobe, ImageMagick (magick/convert), zip/unzip and Python 3.12; probe with `command -v` before assuming more. Pass sandbox_exec commands as an argv array (never a shell string); bash takes a shell string run with bash -c. The environment is minimal (HOME, PATH, LANG only), each command is capped at 120 seconds, and each output stream is truncated at 256 KB. Inspect stdout, stderr, return code, timeout and truncation status; do not claim success when a command fails."""


def create_sandbox_tool(
    environ: Mapping[str, str] | None = None,
    *,
    client: httpx.Client | None = None,
    broker=None,
) -> AgentTool | None:
    """Create sandbox_exec only when explicitly enabled and fully configured.

    Supply SANDBOX_URL (base URL) and SANDBOX_SECRET. Missing settings safely
    disable the tool; malformed configuration fails closed with ValueError.
    """
    values = os.environ if environ is None else environ
    enabled = values.get("SANDBOX_ENABLED", "").strip().lower() in {"1", "true", "yes", "on"}
    if not enabled:
        return None
    base_url = values.get("SANDBOX_URL", "").strip().rstrip("/")
    secret = values.get("SANDBOX_SECRET", "")
    if not base_url or not secret:
        raise ValueError("SANDBOX_ENABLED requires SANDBOX_URL and SANDBOX_SECRET")
    if not base_url.startswith(("http://", "https://")):
        raise ValueError("SANDBOX_URL must be an http(s) URL")
    owned_client = client is None
    http = client or httpx.Client(timeout=httpx.Timeout(125.0, connect=5.0), follow_redirects=False, trust_env=False)

    def handler(args: dict, context=None):
        command = args.get("command")
        if not isinstance(command, list) or not command or len(command) > 128 or any(not isinstance(item, str) or "\0" in item for item in command):
            raise ValueError("command must be a non-empty argv array of strings")
        if sum(len(item.encode()) for item in command) > 32 * 1024:
            raise ValueError("command argv is too large")
        payload = {"argv": command}
        if "cwd" in args:
            payload["cwd"] = args["cwd"]
        if "timeout" in args:
            timeout = args["timeout"]
            if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0 < timeout <= 120:
                raise ValueError("timeout must be between 0 and 120 seconds")
            payload["timeout"] = timeout
        if "as_root" in args:
            as_root = args["as_root"]
            if not isinstance(as_root, bool):
                raise ValueError("as_root must be a boolean")
            if as_root:
                if values.get("SANDBOX_ALLOW_ROOT", "").strip().lower() not in {"1", "true", "yes", "on"}:
                    raise ValueError("Root execution is not enabled by the administrator")
                if broker is None:
                    raise RuntimeError("Root execution requires user approval, which is unavailable in this execution")
                if not broker.request_sudo_approval(summary=" ".join(command)[:2000], detail="sandbox_exec requested root execution"):
                    raise RuntimeError("Root execution was rejected by the user")
                payload["as_root"] = True
        checker = getattr(broker, "check_stop", None)
        if callable(checker):
            checker()
        try:
            response = http.post(base_url + "/v1/execute", json=payload,
                                 headers={"Authorization": f"Bearer {secret}"})
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise RuntimeError(f"Sandbox request failed: {exc}") from exc
        if not isinstance(result, dict):
            raise RuntimeError("Sandbox returned an invalid response")
        return result

    # Client ownership follows tool lifetime; close only clients created here.
    handler.close = http.close if owned_client else (lambda: None)
    return AgentTool(
        name="sandbox_exec",
        description="Run a command as an argv array in the isolated sandbox. Not a shell string. Optional cwd must be within the sandbox home; timeout is at most 120 seconds. Optional as_root runs as root only when the sandbox administrator enabled it.",
        parameters={"type": "object", "properties": {
            "command": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 128, "description": "Executable and arguments, e.g. [\"python\", \"-c\", \"print(1)\"]"},
            "cwd": {"type": "string", "description": "Optional working directory relative to sandbox home."},
            "timeout": {"type": "number", "exclusiveMinimum": 0, "maximum": 120},
            "as_root": {"type": "boolean", "description": "Run as root inside the sandbox; only honored when the administrator enabled SANDBOX_ALLOW_ROOT."},
        }, "required": ["command"], "additionalProperties": False},
        handler=handler,
        metadata={},
    )
