"""A browser the agent drives, running inside the sandbox.

Run with a JSON request on stdin, it prints a JSON answer. The first request starts a
background process that keeps Chromium and one isolated session per conversation, so
pages stay open between calls. Every step is captured, and `video` turns the captures into
an MP4 of what was done.

Chromium reaches the network only through the proxy below, which refuses any address that
is not public, redirects and WebSockets included.
"""
from __future__ import annotations

import base64
import fcntl
import ipaddress
import json
import os
import re
import select
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

HOME = Path(os.environ.get("HOME", "/home/phos")).resolve()
STATE = HOME / ".phoson" / "browser"
# Captures hold what was on screen, so they live outside the home and do not last.
FRAMES = Path("/tmp/phoson-browser")
FRAMES_SECONDS = 2 * 60 * 60
MAX_VIDEO = 15 * 1024 * 1024
SOCKET = os.environ.get("PHOSON_BROWSER_SOCKET", "/tmp/phoson-browser.sock")
VIEWPORT = {"width": 1024, "height": 640}
IDLE_SECONDS = 30 * 60
MAX_SESSIONS = 3
MAX_FRAMES = 150
MAX_TEXT = 6000
MAX_ELEMENTS = 80
# The captures sent back for the user to watch; the sandbox cuts a longer answer.
MAX_LIVE = 200_000
# How long each captured step stays on screen in the video.
FRAME_SECONDS = 1.4


# --- Network ------------------------------------------------------------------------

def public_address(host: str, port: int) -> str:
    """The IP to connect to for a host, only when every address it has is public."""
    try:
        found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise ValueError(f"Cannot resolve {host}") from None
    addresses = [ipaddress.ip_address(item[4][0].split("%")[0]) for item in found]
    if not addresses or not all(address.is_global and not address.is_multicast for address in addresses):
        raise ValueError(f"{host} is not a public address")
    # The checked address is the one connected to, so the name cannot change in between.
    return str(addresses[0])


def _pipe(left: socket.socket, right: socket.socket) -> None:
    sockets = [left, right]
    while True:
        ready, _, broken = select.select(sockets, [], sockets, 120)
        if broken or not ready:
            return
        for source in ready:
            data = source.recv(65536)
            if not data:
                return
            (right if source is left else left).sendall(data)


def _serve_proxy_client(client: socket.socket) -> None:
    upstream = None
    try:
        client.settimeout(30)
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = client.recv(65536)
            if not chunk or len(head) > 65536:
                return
            head += chunk
        line, rest = head.split(b"\r\n", 1)
        method, target, version = line.decode("latin-1").split(" ", 2)
        if method == "CONNECT":
            host, _, port = target.rpartition(":")
            host, port = host.strip("[]"), int(port)
        else:
            parts = urlsplit(target)
            if parts.scheme != "http" or not parts.hostname:
                raise ValueError("Only http and https are allowed")
            host, port = parts.hostname, parts.port or 80
        try:
            address = public_address(host, port)
        except ValueError:
            client.sendall(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            return
        upstream = socket.create_connection((address, port), timeout=15)
        if method == "CONNECT":
            client.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            leftover = head.split(b"\r\n\r\n", 1)[1]
            if leftover:
                upstream.sendall(leftover)
        else:
            path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
            # One request per connection, so a second one cannot go to another host unchecked.
            headers, body = rest.split(b"\r\n\r\n", 1)
            kept = [item for item in headers.split(b"\r\n")
                    if not item.lower().startswith((b"connection:", b"proxy-connection:"))]
            if any(item.lower().startswith(b"upgrade:") for item in kept):
                kept.append(b"Connection: Upgrade")
            else:
                kept.append(b"Connection: close")
            upstream.sendall(f"{method} {path} {version}".encode("latin-1") + b"\r\n" + b"\r\n".join(kept) + b"\r\n\r\n" + body)
        client.settimeout(None)
        upstream.settimeout(None)
        _pipe(client, upstream)
    except (OSError, ValueError):
        pass
    finally:
        client.close()
        if upstream is not None:
            upstream.close()


def start_proxy() -> int:
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen(64)

    def accept():
        while True:
            client, _ = server.accept()
            threading.Thread(target=_serve_proxy_client, args=(client,), daemon=True).start()

    threading.Thread(target=accept, daemon=True).start()
    return server.getsockname()[1]


def check_url(url: str) -> str:
    url = str(url).strip()
    if "://" not in url:
        url = "https://" + url
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("Give an http or https address")
    if parts.username or parts.password:
        raise ValueError("The address cannot carry a user or password")
    public_address(parts.hostname, parts.port or (443 if parts.scheme == "https" else 80))
    return url


# --- Page ---------------------------------------------------------------------------

# Numbers the visible things a person could use, and describes them.
ELEMENTS_JS = """
(limit) => {
  document.querySelectorAll('[data-phoson-ref]').forEach(el => el.removeAttribute('data-phoson-ref'))
  const found = []
  const query = 'a[href], button, input, textarea, select, summary, [role=button], [role=link], [role=tab], [role=checkbox], [role=menuitem], [contenteditable=true], [onclick]'
  for (const el of document.querySelectorAll(query)) {
    if (found.length >= limit) break
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    if (!box.width || !box.height || style.visibility === 'hidden' || style.display === 'none' || el.disabled || el.type === 'hidden') continue
    if (box.bottom < 0 || box.top > innerHeight) continue
    const ref = found.length + 1
    el.setAttribute('data-phoson-ref', ref)
    const label = (el.getAttribute('aria-label') || el.innerText || el.placeholder || el.value || el.name || el.title || el.getAttribute('href') || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
    const kind = el.tagName.toLowerCase() + (el.type && el.tagName === 'INPUT' ? `:${el.type}` : '')
    found.push(`[${ref}] ${kind} ${label}`)
  }
  return found
}
"""

# What an element is, to notice that the number now points at something else.
SIGNATURE_JS = """
el => [el.tagName, el.type, el.name, el.id, el.getAttribute('href'), el.getAttribute('aria-label'), el.placeholder,
       ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) ? '' : (el.innerText || '').slice(0, 200)].join('|')
"""

# Text goes only into the field itself: a label or wrapper would pass it on to a field not checked.
EDITABLE_JS = "el => el.matches('input, textarea') || el.isContentEditable"

# Whether typing there would hand over a secret.
SECRET_FIELD_JS = """
el => {
  const told = [el.name, el.id, el.title, el.placeholder, el.getAttribute('aria-label'),
    ...[...(el.labels || [])].map(label => label.innerText),
    ...(el.getAttribute('aria-labelledby') || '').split(' ').map(id => document.getElementById(id)?.innerText)].join(' ')
  return el.type === 'password' || /(password|cc-|one-time-code)/i.test(el.getAttribute('autocomplete') || '') ||
    /(passw|contrase|cvv|cvc|card.?(number|no\\b)|tarjeta|secret|token|api.?key|one.?time|\\botp\\b|\\bpin\\b)/i.test(told)
}
"""

OVERLAY_JS = """
([caption, ref]) => {
  const layer = document.createElement('div')
  layer.id = 'phoson-overlay'
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647'
  const target = ref && document.querySelector(`[data-phoson-ref="${ref}"]`)
  if (target) {
    const box = target.getBoundingClientRect()
    const mark = document.createElement('div')
    mark.style.cssText = `position:fixed;left:${box.left - 4}px;top:${box.top - 4}px;width:${box.width + 8}px;height:${box.height + 8}px;border:3px solid #7c3aed;border-radius:6px;box-shadow:0 0 0 4px rgba(124,58,237,.3)`
    layer.appendChild(mark)
  }
  const note = document.createElement('div')
  note.textContent = caption
  note.style.cssText = 'position:fixed;left:12px;bottom:12px;max-width:90%;padding:6px 12px;border-radius:8px;background:rgba(17,17,17,.88);color:#fff;font:14px/1.4 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis'
  layer.appendChild(note)
  document.documentElement.appendChild(layer)
}
"""


class Session:
    def __init__(self, browser, name: str):
        self.folder = FRAMES / name
        self.folder.mkdir(parents=True, exist_ok=True)
        self.context = browser.new_context(viewport=VIEWPORT, accept_downloads=False, service_workers="block")
        self.context.set_default_timeout(10_000)
        self.page = self.context.new_page()
        # A session closed to make room keeps its captures; a new one carries on after them.
        self.frames = len(list(self.folder.glob("frame-*.jpg")))
        self.listed: dict[int, tuple[object, str]] = {}
        self.used = time.monotonic()
        # What this call captured.
        self.new: list[Path] = []
        # A link that opens a new tab moves the session to it.
        self.context.on("page", lambda page: setattr(self, "page", page))

    def settle(self) -> None:
        try:
            self.page.wait_for_load_state("domcontentloaded", timeout=10_000)
            self.page.wait_for_load_state("networkidle", timeout=2_500)
        except Exception:  # noqa: BLE001 - a busy page is still shown as it is
            pass

    def capture(self, caption: str, ref: int | None = None) -> None:
        if self.frames >= MAX_FRAMES:
            return
        try:
            self.page.evaluate(OVERLAY_JS, [caption[:160], ref])
            frame = self.folder / f"frame-{self.frames:04d}.jpg"
            self.page.screenshot(path=str(frame), type="jpeg", quality=60)
            self.new.append(frame)
            self.frames += 1
        except Exception:  # noqa: BLE001 - the video misses a frame, the work goes on
            pass
        finally:
            try:
                self.page.evaluate("document.getElementById('phoson-overlay')?.remove()")
            except Exception:  # noqa: BLE001
                pass

    def describe(self, offset: int = 0) -> dict:
        elements = self.page.evaluate(ELEMENTS_JS, MAX_ELEMENTS)
        self.listed = {}
        for ref in range(1, len(elements) + 1):
            handle = self.page.query_selector(f'[data-phoson-ref="{ref}"]')
            if handle is not None:
                self.listed[ref] = (handle, handle.evaluate(SIGNATURE_JS))
        text = self.page.evaluate("document.body ? document.body.innerText : ''")
        text = re.sub(r"\n\s*\n+", "\n\n", text).strip()
        end = offset + MAX_TEXT
        more = f"\n[... call read with offset={end} for more]" if end < len(text) else ""
        return {"url": self.page.url[:2000], "title": self.page.title()[:300], "text": text[offset:end] + more,
                "elements": elements}

    def element(self, ref) -> tuple[object, int]:
        """The very element the last listing numbered, and only while it is still what it was."""
        if isinstance(ref, bool) or not isinstance(ref, int):
            raise ValueError("element is the number shown in brackets")
        handle, was = self.listed.get(ref, (None, ""))
        try:
            same = handle is not None and handle.is_visible() and handle.evaluate(SIGNATURE_JS) == was
        except Exception:  # noqa: BLE001 - the page it belonged to is gone
            same = False
        if not same:
            raise ValueError("That element is not on the page as listed; read the page again")
        return handle, ref

    def current_page(self) -> None:
        """A popup that closed leaves the session on whichever page remains."""
        if self.page.is_closed():
            open_pages = [page for page in self.context.pages if not page.is_closed()]
            self.page = open_pages[-1] if open_pages else self.context.new_page()
            self.listed = {}

    def live(self) -> list[str]:
        """This call's captures as base64, oldest first; the newest are kept when not all fit."""
        kept, size = [], 0
        for frame in reversed(self.new):
            try:
                data = base64.b64encode(frame.read_bytes()).decode("ascii")
            except OSError:
                continue
            size += len(data)
            if size > MAX_LIVE:
                break
            kept.append(data)
        return kept[::-1]

    def act(self, request: dict) -> dict:
        self.new = []
        action = request.get("action")
        self.current_page()
        if action == "open":
            url = check_url(request.get("url", ""))
            self.page.goto(url, wait_until="domcontentloaded", timeout=30_000)
            self.settle()
            self.capture(f"Open {url}")
        elif action == "click":
            target, ref = self.element(request.get("element"))
            label = (target.get_attribute("aria-label") or target.inner_text() or "").strip()[:60]
            self.capture(f"Click {label or 'here'}", ref)
            target.click()
            self.settle()
            self.capture("After the click")
        elif action == "type":
            target, ref = self.element(request.get("element"))
            if not target.evaluate(EDITABLE_JS):
                raise ValueError("That is not a text field; give the number of the field itself")
            if target.evaluate(SECRET_FIELD_JS):
                raise ValueError("That field takes a password, card or key. The agent never types secrets")
            text = str(request.get("text", ""))
            target.fill(text)
            self.capture(f"Type “{text[:80]}”", ref)
            if request.get("submit"):
                target.press("Enter")
                self.settle()
                self.capture("After sending")
        elif action == "scroll":
            direction = -1 if request.get("direction") == "up" else 1
            self.page.mouse.wheel(0, direction * int(VIEWPORT["height"] * 0.85))
            self.page.wait_for_timeout(500)
            self.capture("Scroll " + ("up" if direction < 0 else "down"))
        elif action == "back":
            self.page.go_back(wait_until="domcontentloaded")
            self.settle()
            self.capture("Back")
        elif action == "screenshot":
            path = inside_home(request.get("path"), ".png")
            self.page.screenshot(path=str(path))
            return {"path": path.relative_to(HOME).as_posix()}
        elif action == "read":
            offset = request.get("offset", 0)
            return self.describe(max(0, offset) if isinstance(offset, int) else 0)
        else:
            raise ValueError("Unknown action")
        return {**self.describe(), "live": self.live()}

    def close(self) -> None:
        self.context.close()


def make_video(folder: Path, path: Path) -> dict:
    frames = sorted(folder.glob("frame-*.jpg"))
    if not frames:
        raise ValueError("Nothing to show yet: open a page first")
    listing = folder / "frames.txt"
    # The last frame is named twice, or the player cuts it short.
    listing.write_text("".join(f"file '{frame}'\nduration {FRAME_SECONDS}\n" for frame in frames) + f"file '{frames[-1]}'\n")
    done = subprocess.run(
        ["ffmpeg", "-n", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing),
         "-vf", "fps=10,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "30",
         "-movflags", "+faststart", str(path)],
        capture_output=True, timeout=90)
    if done.returncode:
        raise ValueError("Could not make the video: " + done.stderr.decode("utf-8", "replace")[-300:])
    size = path.stat().st_size
    if size > MAX_VIDEO:
        path.unlink()
        raise ValueError("The video came out too large to send")
    return {"path": path.relative_to(HOME).as_posix(), "bytes": size, "steps": len(frames)}


def sweep(folder: Path, seconds: float, keep: set[str]) -> None:
    """Drop the captures of conversations that stopped browsing a while ago."""
    for item in folder.glob("*"):
        if item.name not in keep and time.time() - item.stat().st_mtime > seconds:
            shutil.rmtree(item, ignore_errors=True)


def inside_home(path, suffix: str) -> Path:
    """A new file in the home. Never an existing one: it could be the user's, or another chat's."""
    if not isinstance(path, str) or not path.strip() or not path.strip().endswith(suffix):
        raise ValueError(f"path must be a {suffix} file in the sandbox home")
    path = path.strip()
    # The same spellings the chat accepts when it copies the file.
    for prefix in ("/home/phos/", "~/", "./"):
        if path.startswith(prefix):
            path = path[len(prefix):]
    target = (HOME / path).resolve()
    if HOME not in target.parents:
        raise ValueError("path must be inside the sandbox home")
    if target.exists():
        raise ValueError(f"{path} already exists; choose another name")
    target.parent.mkdir(parents=True, exist_ok=True)
    return target


# --- Background process ----------------------------------------------------------------

def serve() -> None:
    from playwright.sync_api import sync_playwright

    STATE.mkdir(parents=True, exist_ok=True)
    # Held for as long as this process lives, so two first requests cannot start two browsers.
    lock = open(f"{SOCKET}.lock", "w")  # noqa: SIM115
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    listener = socket.socket(socket.AF_UNIX)
    Path(SOCKET).unlink(missing_ok=True)
    listener.bind(SOCKET)
    os.chmod(SOCKET, 0o600)
    listener.listen(8)
    listener.settimeout(30)
    proxy = start_proxy()
    sessions: dict[str, Session] = {}
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            # The container is the boundary: Chromium's own sandbox needs privileges it does not have.
            chromium_sandbox=False,
            proxy={"server": f"http://127.0.0.1:{proxy}", "bypass": "<-loopback>"},
            args=["--disable-dev-shm-usage", "--disable-quic",
                  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"])
        idle_since = time.monotonic()
        while True:
            sweep(FRAMES, FRAMES_SECONDS, set(sessions))
            for name, session in list(sessions.items()):
                if time.monotonic() - session.used > IDLE_SECONDS:
                    sessions.pop(name).close()
            try:
                client, _ = listener.accept()
            except TimeoutError:
                if not sessions and time.monotonic() - idle_since > IDLE_SECONDS:
                    break
                continue
            with client:
                client.settimeout(120)
                try:
                    request = json.loads(client.makefile("rb").readline())
                    name = str(request.get("session", ""))
                    if not re.fullmatch(r"[A-Za-z0-9_-]{1,40}", name):
                        raise ValueError("Bad session")
                    if request.get("action") == "video":
                        answer = make_video(FRAMES / name, inside_home(request.get("path"), ".mp4"))
                    else:
                        if name not in sessions:
                            if request.get("action") != "open":
                                raise ValueError("No page is open: open one first")
                            while len(sessions) >= MAX_SESSIONS:
                                oldest = min(sessions, key=lambda key: sessions[key].used)
                                sessions.pop(oldest).close()
                            sessions[name] = Session(browser, name)
                        session = sessions[name]
                        session.used = idle_since = time.monotonic()
                        answer = session.act(request)
                except Exception as exc:  # noqa: BLE001 - told to the agent
                    answer = {"error": str(exc).split("\nCall log:")[0][:500]}
                try:
                    client.sendall(json.dumps(answer).encode() + b"\n")
                except OSError:
                    pass
        browser.close()


def _connect() -> socket.socket:
    client = socket.socket(socket.AF_UNIX)
    try:
        client.connect(SOCKET)
        return client
    except OSError:
        client.close()
        raise


def ask(request: dict) -> dict:
    try:
        client = _connect()
    except OSError:
        STATE.mkdir(parents=True, exist_ok=True)
        with open(STATE / "browser.log", "ab") as log:
            subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "serve"], stdin=subprocess.DEVNULL,
                             stdout=log, stderr=log, start_new_session=True)
        for _ in range(200):
            time.sleep(0.1)
            try:
                client = _connect()
                break
            except OSError:
                continue
        else:
            return {"error": "The browser did not start"}
    try:
        with client:
            client.settimeout(115)
            client.sendall(json.dumps(request).encode() + b"\n")
            answer = client.makefile("rb").readline()
        return json.loads(answer) if answer else {"error": "The browser stopped unexpectedly"}
    except (OSError, ValueError):
        return {"error": "The browser stopped answering"}


if __name__ == "__main__":
    # Where the image installs Chromium.
    if os.path.isdir("/ms-playwright"):
        os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", "/ms-playwright")
    if sys.argv[1:] == ["serve"]:
        serve()
    else:
        print(json.dumps(ask(json.loads(sys.stdin.read()))))
