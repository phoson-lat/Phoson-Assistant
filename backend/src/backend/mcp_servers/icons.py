"""The icon that stands for a connected server: its site's favicon, or an image the user picks.

Icons are kept as data URLs, so showing one asks nothing of any other site.
"""
from __future__ import annotations

import base64
import binascii
import ipaddress
import socket
from contextlib import contextmanager
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit

import httpx

MAX_ICON = 100_000
MAX_PAGE = 200_000
TIMEOUT = 5.0
MAX_REDIRECTS = 3


def _sniff(data: bytes) -> str | None:
    """The type of an image, from its bytes: what a server calls it does not count."""
    for start, kind in ((b"\x89PNG", "png"), (b"\xff\xd8\xff", "jpeg"), (b"GIF8", "gif"), (b"\x00\x00\x01\x00", "x-icon")):
        if data.startswith(start):
            return kind
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    head = data[:1000].lstrip().lower()
    # Shown only as an image, where an SVG runs no script.
    if head.startswith(b"<svg") or (head.startswith((b"<?xml", b"<!--")) and b"<svg" in head):
        return "svg+xml"
    return None


def data_url(data: bytes) -> str | None:
    kind = _sniff(data)
    if kind is None or len(data) > MAX_ICON:
        return None
    return f"data:image/{kind};base64,{base64.b64encode(data).decode('ascii')}"


def check(value: str) -> str:
    """An icon the user uploaded, rebuilt from its bytes. Raises ValueError."""
    head, _, body = value.partition(",")
    if not (head.startswith("data:image/") and head.endswith(";base64")):
        raise ValueError("The icon must be an image")
    try:
        data = base64.b64decode(body, validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("The icon must be an image") from None
    found = data_url(data)
    if found is None:
        raise ValueError(f"The icon must be a PNG, JPEG, GIF, WebP, ICO or SVG image up to {MAX_ICON // 1000} KB")
    return found


def _addresses(host: str) -> list:
    found = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    addresses = [ipaddress.ip_address(item[4][0].split("%")[0]) for item in found]
    return [getattr(address, "ipv4_mapped", None) or address for address in addresses]


@contextmanager
def _open(url: str, parts, address):
    """A GET to the address already checked, so a second name lookup cannot send it elsewhere.

    The host name still goes in the request and is what the certificate must name.
    """
    host = f"[{address}]" if address.version == 6 else str(address)
    port = f":{parts.port}" if parts.port else ""
    pinned = parts._replace(netloc=host + port).geturl()
    with httpx.Client(timeout=TIMEOUT, trust_env=False) as client:
        with client.stream("GET", pinned, headers={"Host": parts.netloc},
                           extensions={"sni_hostname": parts.hostname}) as response:
            yield response


def _get(url: str, limit: int, public: bool) -> tuple[bytes, str]:
    """(body, final address), or empty. A public server's icon never comes from a private address."""
    try:
        for _ in range(MAX_REDIRECTS + 1):
            parts = urlsplit(url)
            if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password:
                break
            found = _addresses(parts.hostname)
            if any(address.is_link_local or address.is_unspecified or (public and not address.is_global) for address in found):
                break
            with _open(url, parts, found[0]) as response:
                if response.is_redirect:
                    url = urljoin(url, response.headers.get("location", ""))
                    continue
                if response.status_code != 200:
                    break
                data = bytearray()
                for chunk in response.iter_bytes():
                    data += chunk
                    if len(data) > limit:
                        break
                return bytes(data), url
    except (httpx.HTTPError, OSError, ValueError, UnicodeError):
        pass
    return b"", url


class _Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.found: list[str] = []

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "link" and "icon" in (values.get("rel") or "").lower() and values.get("href"):
            self.found.append(values["href"])


def _of_site(origin: str, public: bool) -> str | None:
    page, address = _get(origin + "/", MAX_PAGE, public)
    links = _Links()
    links.feed(page[:MAX_PAGE].decode("utf-8", "replace"))
    for href in [*links.found[:3], "/favicon.ico"]:
        url = urljoin(address, href)
        if url.startswith("data:"):
            continue
        data, _ = _get(url, MAX_ICON, public)
        icon = data_url(data)
        if icon:
            return icon
    return None


def find(server_url: str) -> str | None:
    """The favicon of the server's site; None when there is none to be had."""
    try:
        parts = urlsplit(server_url)
        host = parts.hostname or ""
        public = any(address.is_global for address in _addresses(host))
    except (OSError, ValueError, UnicodeError):
        return None
    origins = [f"{parts.scheme}://{parts.netloc}"]
    # mcp.example.com and api.example.com seldom have one of their own.
    name, _, parent = host.partition(".")
    if name in ("mcp", "api") and "." in parent:
        origins.append(f"{parts.scheme}://{parent}")
    return next((icon for icon in (_of_site(origin, public) for origin in origins) if icon), None)
