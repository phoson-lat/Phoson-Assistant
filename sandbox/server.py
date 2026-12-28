"""Small internal command runner. Not a security boundary against kernel/container escapes.

By default the server runs as the unprivileged ``phos`` user and so does every command.
Root execution is opt-in twice over: the container must start the server as root, and
SANDBOX_ALLOW_ROOT must be true. Even then commands run as ``phos`` unless a request asks
for ``as_root`` (the backend asks the user first), and file transfers always run as
``phos`` in a child process, so a symlink the agent plants cannot make the root server
read or write anything ``phos`` could not.
"""
import base64
import binascii
import hmac
import importlib.util
import json
import os
import pwd
import signal
import selectors
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HOME = Path(os.environ.get("SANDBOX_HOME", "/home/phos")).resolve()
SECRET = os.environ.get("SANDBOX_INTERNAL_SECRET", "")
BIND_HOST = os.environ.get("SANDBOX_BIND_HOST", "0.0.0.0").strip() or "0.0.0.0"
BIND_PORT = int(os.environ.get("SANDBOX_PORT", "8765"))
ALLOW_ROOT = os.environ.get("SANDBOX_ALLOW_ROOT", "").strip().lower() in {"1", "true", "yes", "on"}
# Set with the network it describes (docker-compose: SANDBOX_OFFLINE), so the agent is told the truth.
OFFLINE = os.environ.get("SANDBOX_OFFLINE", "").strip().lower() in {"1", "true", "yes", "on"}
HOST_MODE = os.environ.get("SANDBOX_HOST_MODE", "").strip().lower() in {"1", "true", "yes", "on"}
MAX_ARGV_BYTES = 128 * 1024
MAX_STDIN_BYTES = 2 * 1024 * 1024
# Room for the largest stdin as JSON-escaped text.
MAX_REQUEST = 2 * MAX_STDIN_BYTES + MAX_ARGV_BYTES + 64 * 1024
MAX_OUTPUT = 256 * 1024
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_FILE_REQUEST = MAX_FILE_BYTES * 4 // 3 + 64 * 1024
MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024
MAX_LISTED = 500


def command_env():
    # In host mode, preserve the host PATH so installed tools (node, uv, git, docker, etc.) work as expected.
    if HOST_MODE:
        host_path = os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin")
        return {"HOME": str(HOME), "PATH": f"{HOME}/.local/bin:{host_path}", "LANG": os.environ.get("LANG", "C.UTF-8")}
    # ~/.local/bin first: what the agent installs with `pip install --user` lives there.
    return {"HOME": str(HOME), "PATH": f"{HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}


def _phos_ids():
    try:
        entry = pwd.getpwnam("phos")
        return entry.pw_uid, entry.pw_gid
    except KeyError:
        return 10001, 10001


PHOS_UID, PHOS_GID = _phos_ids()


def is_root():
    return os.geteuid() == 0


def root_available():
    return ALLOW_ROOT and is_root()


def as_phos():
    """Popen arguments that drop a root server's child to phos; nothing when not root."""
    return {"user": PHOS_UID, "group": PHOS_GID, "extra_groups": []} if is_root() else {}


def execute(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("argv"), list):
        raise ValueError("argv must be a non-empty array of strings")
    argv = payload["argv"]
    if not argv or len(argv) > 128 or any(not isinstance(x, str) or "\0" in x for x in argv):
        raise ValueError("argv must be a non-empty array of strings")
    if sum(len(x.encode()) for x in argv) > MAX_ARGV_BYTES:
        raise ValueError("argv is too large")
    stdin = payload.get("stdin")
    if stdin is not None and (not isinstance(stdin, str) or len(stdin.encode()) > MAX_STDIN_BYTES):
        raise ValueError("stdin must be a string of at most 2 MiB")
    as_root = payload.get("as_root", False)
    if not isinstance(as_root, bool):
        raise ValueError("as_root must be a boolean")
    if as_root and not root_available():
        raise ValueError("root execution is not enabled in this sandbox")
    cwd = (HOME / str(payload.get("cwd", "."))).resolve()
    if cwd != HOME and HOME not in cwd.parents:
        raise ValueError("cwd must be inside the persistent home")
    timeout = payload.get("timeout", 30)
    if not isinstance(timeout, (int, float)) or isinstance(timeout, bool) or not 0 < timeout <= 120:
        raise ValueError("timeout must be between 0 and 120 seconds")
    owner = {} if as_root else as_phos()
    proc = subprocess.Popen(argv, cwd=cwd, env=command_env(), stdin=subprocess.DEVNULL if stdin is None else subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True, **owner)
    if stdin is not None:
        def feed(pipe=proc.stdin, data=stdin.encode()):
            try:
                pipe.write(data)
            except (BrokenPipeError, OSError):
                pass
            finally:
                try:
                    pipe.close()
                except OSError:
                    pass

        threading.Thread(target=feed, daemon=True).start()
    # Drain both pipes concurrently, but retain only the configured response limit.
    captured = {proc.stdout: bytearray(), proc.stderr: bytearray()}
    truncated = {proc.stdout: False, proc.stderr: False}
    selector = selectors.DefaultSelector()
    for stream in captured:
        os.set_blocking(stream.fileno(), False)
        selector.register(stream, selectors.EVENT_READ)
    deadline = time.monotonic() + timeout
    timed_out = False
    try:
        while selector.get_map():
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                timed_out = True
                break
            for key, _ in selector.select(min(remaining, 0.1)):
                stream = key.fileobj
                try:
                    chunk = os.read(stream.fileno(), 65536)
                except BlockingIOError:
                    continue
                if not chunk:
                    selector.unregister(stream)
                    stream.close()
                    continue
                room = MAX_OUTPUT - len(captured[stream])
                captured[stream].extend(chunk[:room])
                if len(chunk) > room:
                    truncated[stream] = True
        if timed_out:
            # The child is a session leader; terminate its entire process group, including descendants.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        try:
            proc.wait(timeout=1)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        # Close pipes if descendants held them open; don't wait indefinitely for inherited descriptors.
        for stream in captured:
            if not stream.closed:
                stream.close()
    finally:
        selector.close()
    return {"returncode": proc.returncode, "stdout": bytes(captured[proc.stdout]).decode("utf-8", "replace"), "stderr": bytes(captured[proc.stderr]).decode("utf-8", "replace"), "timed_out": timed_out, "truncated": any(truncated.values())}


# Runs as phos in a child process: confinement checks and file access happen with
# phos's own permissions, so a race that swaps a path for a symlink gains nothing.
_FILE_HELPER = r"""
import json, os, sys
from pathlib import Path
home = Path(sys.argv[1]).resolve()
op, raw, limit = sys.argv[2], sys.argv[3], int(sys.argv[4])
def fail(message):
    sys.stderr.write(message)
    sys.exit(2)
target = (Path(raw) if os.path.isabs(raw) else home / raw).resolve()
if target != home and home not in target.parents:
    fail("path must be inside the sandbox home")
if op == "write":
    data = sys.stdin.buffer.read(limit + 1)
    if len(data) > limit:
        fail("file exceeds the sandbox size limit")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    print(json.dumps({"path": target.relative_to(home).as_posix(), "bytes": len(data)}))
elif op == "download":
    if not target.is_file():
        fail("file not found in the sandbox home")
    with target.open("rb") as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        fail("file exceeds the download size limit")
    sys.stdout.buffer.write(data)
elif op == "list":
    if target.is_file():
        print(json.dumps({"entries": [{"path": target.relative_to(home).as_posix(), "is_dir": False, "size_bytes": target.stat().st_size}], "truncated": False}))
        sys.exit(0)
    if not target.is_dir():
        fail("path not found in the sandbox home")
    entries, truncated = [], False
    for current, dirs, files in os.walk(target):
        dirs[:] = sorted(name for name in dirs if name not in {".git", "node_modules", "__pycache__", ".venv"})
        for name in dirs + sorted(files):
            entry = Path(current) / name
            is_dir = name in dirs
            try:
                size = None if is_dir else entry.lstat().st_size
            except OSError:
                continue
            entries.append({"path": entry.relative_to(home).as_posix(), "is_dir": is_dir, "size_bytes": size})
            if len(entries) >= limit:
                truncated = True
                break
        if truncated:
            break
    print(json.dumps({"entries": entries, "truncated": truncated}))
else:
    fail("unknown file operation")
"""


def file_operation(op, path, *, data=None, limit):
    if not isinstance(path, str) or not path or "\0" in path:
        raise ValueError("path is required")
    completed = subprocess.run(
        [sys.executable, "-I", "-c", _FILE_HELPER, str(HOME), op, path, str(limit)],
        input=data if data is not None else b"", capture_output=True, timeout=60, cwd="/", env=command_env(), **as_phos(),
    )
    if completed.returncode != 0:
        raise ValueError(completed.stderr.decode("utf-8", "replace").strip()[-500:] or f"{op} failed")
    return completed.stdout


def write_file(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("content_base64"), str):
        raise ValueError("path and content_base64 are required")
    try:
        data = base64.b64decode(payload["content_base64"], validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("content_base64 is not valid base64") from None
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("file exceeds the sandbox size limit")
    return json.loads(file_operation("write", payload.get("path"), data=data, limit=MAX_FILE_BYTES))


def download_file(path):
    return file_operation("download", path, limit=MAX_DOWNLOAD_BYTES)


def list_files(path):
    return json.loads(file_operation("list", path or ".", limit=MAX_LISTED))


def status_payload():
    script = Path(__file__).resolve().with_name("browser.py")
    # Offered only in the container: web pages are untrusted and Chromium runs without its own sandbox.
    offered = not (OFFLINE or HOST_MODE) and script.is_file() and importlib.util.find_spec("playwright")
    browser = str(script) if offered else None
    return {"allow_root": root_available(), "internet": not OFFLINE, "home": str(HOME), "host_mode": HOST_MODE,
            "browser": browser}


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        return bool(SECRET) and hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + SECRET)

    def do_POST(self):
        route = urlsplit(self.path).path
        limits = {"/v1/execute": MAX_REQUEST, "/v1/files/write": MAX_FILE_REQUEST}
        if route not in limits:
            return self.respond(404, {"error": "not found"})
        if not self._authorized():
            return self.respond(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "-1"))
            if length < 0 or length > limits[route]:
                return self.respond(413, {"error": "request too large"})
            payload = json.loads(self.rfile.read(length))
            self.respond(200, execute(payload) if route == "/v1/execute" else write_file(payload))
        except (ValueError, json.JSONDecodeError, subprocess.TimeoutExpired) as exc:
            self.respond(400, {"error": str(exc)})
        except OSError as exc:
            self.respond(400, {"error": str(exc)})

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path not in ("/v1/status", "/v1/files/download", "/v1/files/list"):
            return self.respond(404, {"error": "not found"})
        if not self._authorized():
            return self.respond(401, {"error": "unauthorized"})
        if parsed.path == "/v1/status":
            return self.respond(200, status_payload())
        path = parse_qs(parsed.query).get("path", ["."])[0]
        try:
            if parsed.path == "/v1/files/list":
                return self.respond(200, list_files(path))
            data = download_file(path)
        except (ValueError, OSError, subprocess.TimeoutExpired) as exc:
            return self.respond(400, {"error": str(exc)})
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    if not SECRET:
        raise SystemExit("SANDBOX_INTERNAL_SECRET is required")
    HOME.mkdir(parents=True, exist_ok=True)
    if is_root():
        # A root server without DAC capabilities cannot enter a 0700 phos home to start a
        # command there; let phos itself open it up, which needs no capability.
        subprocess.run(["chmod", "755", str(HOME)], timeout=5, check=False, **as_phos())
    ThreadingHTTPServer((BIND_HOST, BIND_PORT), Handler).serve_forever()
