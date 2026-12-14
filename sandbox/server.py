"""Small internal command runner. Not a security boundary against kernel/container escapes.

The server process runs as root so it can drop privileges per command: commands
execute as the unprivileged ``phos`` user (uid 10001) unless the payload asks for
``as_root`` *and* the administrator opted in via ``SANDBOX_ALLOW_ROOT=true``.
Root execution stays inside the container hardening (cap_drop ALL, read-only
rootfs, internal network); it is not a host privilege boundary.
"""
import hmac
import json
import os
import pwd
import signal
import selectors
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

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


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/v1/execute":
            return self.respond(404, {"error": "not found"})
        if not SECRET or not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + SECRET):
            return self.respond(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("Content-Length", "-1"))
            if length < 0 or length > MAX_REQUEST:
                return self.respond(413, {"error": "request too large"})
            result = execute(json.loads(self.rfile.read(length)))
            self.respond(200, result)
        except (ValueError, json.JSONDecodeError) as exc:
            self.respond(400, {"error": str(exc)})
        except OSError as exc:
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
