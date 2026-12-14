"""Small internal command runner. Not a security boundary against kernel/container escapes.

The server process runs as root so it can drop privileges per command: commands
execute as the unprivileged ``phos`` user (uid 10001) unless the payload asks for
``as_root`` *and* the administrator opted in via ``SANDBOX_ALLOW_ROOT=true``.
Root execution stays inside the container hardening (cap_drop ALL, read-only
rootfs, internal network); it is not a host privilege boundary.
"""
import base64
import hmac
import json
import mimetypes
import os
import pwd
import signal
import selectors
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HOME = Path(os.environ.get("SANDBOX_HOME", "/home/phos")).resolve()
SECRET = os.environ.get("SANDBOX_INTERNAL_SECRET", "")


def _env_flag(name):
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


ALLOW_ROOT = _env_flag("SANDBOX_ALLOW_ROOT")


def _phos_ids():
    try:
        entry = pwd.getpwnam("phos")
        return entry.pw_uid, entry.pw_gid
    except KeyError:
        return 10001, 10001


PHOS_UID, PHOS_GID = _phos_ids()
# Payloads carry whole files for write_file (inside argv), so the caps are
# ~1-2 MB rather than the small command-only sizes; the endpoint is internal
# and bearer-authenticated, and output stays bounded at 256 KB per stream.
MAX_REQUEST = 2_200_000
MAX_ARGV_BYTES = 1_100_000
MAX_OUTPUT = 256 * 1024
MAX_FILE_REQUEST = 12_000_000
MAX_FILE_BYTES = 8_000_000
MAX_DOWNLOAD_BYTES = 16_000_000


def execute(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("argv"), list):
        raise ValueError("argv must be a non-empty array of strings")
    argv = payload["argv"]
    if not argv or len(argv) > 128 or any(not isinstance(x, str) or "\0" in x for x in argv):
        raise ValueError("argv must be a non-empty array of strings")
    if sum(len(x.encode()) for x in argv) > MAX_ARGV_BYTES:
        raise ValueError("argv is too large")
    cwd = (HOME / str(payload.get("cwd", "."))).resolve()
    if cwd != HOME and HOME not in cwd.parents:
        raise ValueError("cwd must be inside the persistent home")
    timeout = payload.get("timeout", 30)
    if not isinstance(timeout, (int, float)) or isinstance(timeout, bool) or not 0 < timeout <= 120:
        raise ValueError("timeout must be between 0 and 120 seconds")
    as_root = payload.get("as_root", False)
    if not isinstance(as_root, bool):
        raise ValueError("as_root must be a boolean")
    if as_root and not ALLOW_ROOT:
        raise ValueError("root execution is not enabled (SANDBOX_ALLOW_ROOT is false)")
    euid = os.geteuid()
    if as_root and euid != 0:
        raise ValueError("as_root requires the sandbox server to run as root")
    # A root server drops to phos per command; a non-root server (local dev/tests)
    # simply runs as the invoking user. Root commands may leave root-owned files
    # in HOME, which later unprivileged commands may not be able to overwrite.
    owner = {"user": PHOS_UID, "group": PHOS_GID, "extra_groups": []} if euid == 0 and not as_root else {}
    proc = subprocess.Popen(argv, cwd=cwd, env={"HOME": str(HOME), "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8"}, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True, **owner)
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


def status_payload():
    return {"allow_root": ALLOW_ROOT, "home": str(HOME)}


def _confined_path(path):
    target = Path(str(path))
    resolved = (target if target.is_absolute() else HOME / target).resolve()
    if resolved != HOME and HOME not in resolved.parents:
        raise ValueError("path must be inside the sandbox home")
    return resolved


def _chown_phos(path):
    if os.geteuid() == 0:
        try:
            os.chown(path, PHOS_UID, PHOS_GID)
        except OSError:
            pass


def write_binary(payload):
    """Write a base64 file into the home (attachments, generated files)."""
    import binascii

    path = payload.get("path")
    encoded = payload.get("content_base64")
    if not isinstance(path, str) or not path or not isinstance(encoded, str):
        raise ValueError("path and content_base64 are required")
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("content_base64 is not valid base64") from None
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("file exceeds the sandbox size limit")
    target = _confined_path(path)
    if os.geteuid() == 0:
        # The cap-dropped root server cannot write into the phos-owned home
        # itself (no DAC_OVERRIDE), so the write runs as phos via a child
        # process fed on stdin (no argv size limits for binary content).
        code = (
            "import pathlib, sys; "
            "p = pathlib.Path(sys.argv[1]); "
            "p.parent.mkdir(parents=True, exist_ok=True); "
            "p.write_bytes(sys.stdin.buffer.read())"
        )
        completed = subprocess.run(
            ["python3", "-c", code, str(target)], input=data,
            user=PHOS_UID, group=PHOS_GID, extra_groups=[], capture_output=True, timeout=30,
        )
        if completed.returncode != 0:
            raise OSError(completed.stderr.decode("utf-8", "replace").strip() or "sandbox write failed")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    return {"path": target.relative_to(HOME).as_posix(), "bytes": len(data)}


def download_file(path):
    target = _confined_path(path)
    if not target.is_file():
        raise ValueError("file not found in the sandbox home")
    if target.stat().st_size > MAX_DOWNLOAD_BYTES:
        raise ValueError("file exceeds the download size limit")
    mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    return target.name, mime, target.read_bytes()


def list_all(path):
    root = _confined_path(path)
    if root.is_file():
        return {"entries": [{"path": root.relative_to(HOME).as_posix(), "is_dir": False, "size_bytes": root.stat().st_size}]}
    if not root.is_dir():
        raise ValueError("path not found in the sandbox home")
    entries = []
    for current, dirs, files in sorted(os.walk(root)):
        dirs[:] = sorted(name for name in dirs if name not in {".git", "node_modules", "__pycache__"})
        current_path = Path(current)
        for name in dirs:
            entry = current_path / name
            entries.append({"path": entry.relative_to(HOME).as_posix(), "is_dir": True, "size_bytes": None})
        for name in sorted(files):
            entry = current_path / name
            entries.append({"path": entry.relative_to(HOME).as_posix(), "is_dir": False, "size_bytes": entry.stat().st_size})
        if len(entries) >= 500:
            break
    return {"entries": entries[:500]}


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

    def _read_json(self, limit):
        length = int(self.headers.get("Content-Length", "-1"))
        if length < 0 or length > limit:
            self.respond(413, {"error": "request too large"})
            return None
        return json.loads(self.rfile.read(length))

    def do_POST(self):
        route = urlsplit(self.path).path
        if route not in ("/v1/execute", "/v1/files/write-binary"):
            return self.respond(404, {"error": "not found"})
        if not self._authorized():
            return self.respond(401, {"error": "unauthorized"})
        try:
            if route == "/v1/files/write-binary":
                payload = self._read_json(MAX_FILE_REQUEST)
                if payload is None:
                    return
                self.respond(200, write_binary(payload))
            else:
                payload = self._read_json(MAX_REQUEST)
                if payload is None:
                    return
                self.respond(200, execute(payload))
        except (ValueError, json.JSONDecodeError) as exc:
            self.respond(400, {"error": str(exc)})
        except OSError as exc:
            self.respond(400, {"error": str(exc)})

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path not in ("/v1/status", "/v1/files/download", "/v1/files/list-all"):
            return self.respond(404, {"error": "not found"})
        if not self._authorized():
            return self.respond(401, {"error": "unauthorized"})
        if parsed.path == "/v1/status":
            return self.respond(200, status_payload())
        path = parse_qs(parsed.query).get("path", ["."])[0]
        try:
            if parsed.path == "/v1/files/list-all":
                self.respond(200, list_all(path))
                return
            filename, mime, data = download_file(path)
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.end_headers()
            self.wfile.write(data)
        except (ValueError, OSError) as exc:
            self.respond(400, {"error": str(exc)})

    def log_message(self, *_args):
        pass


if __name__ == "__main__":
    if not SECRET:
        raise SystemExit("SANDBOX_INTERNAL_SECRET is required")
    HOME.mkdir(parents=True, exist_ok=True)
    if os.geteuid() == 0:
        # useradd creates the home as 0700 owned by phos. The root server
        # (started without DAC_OVERRIDE/FOWNER caps) cannot chdir into it
        # before dropping privileges, which fails every execute with EACCES.
        # Let the owner itself relax the mode, which needs no extra caps.
        try:
            subprocess.run(["chmod", "755", str(HOME)], user=PHOS_UID, group=PHOS_GID, timeout=5, check=False)
        except OSError:
            pass
    ThreadingHTTPServer(("0.0.0.0", 8765), Handler).serve_forever()
