"""Downloading a SKILL.md from a public GitHub repository."""
from __future__ import annotations

import re
from urllib.parse import urlsplit

import httpx

from backend.skills.document import MAX_DOCUMENT

RAW = "https://raw.githubusercontent.com"
_SEGMENT = re.compile(r"[A-Za-z0-9_.-]+\Z")
_HELP = "Give the address of a skill on github.com: a repository, a folder or a SKILL.md file"


def raw_url(address: str) -> str:
    """The file to download for a GitHub address. Only GitHub's file host is ever contacted."""
    parts = urlsplit(address.strip())
    host = (parts.hostname or "").lower()
    path = [item for item in parts.path.split("/") if item]
    plain = parts.scheme == "https" and not (parts.username or parts.password or parts.port or parts.query or parts.fragment)
    if not plain or len(path) < 2 or not all(_SEGMENT.match(item) and item not in (".", "..") for item in path):
        raise ValueError(_HELP)
    owner, repository, rest = path[0], path[1].removesuffix(".git"), path[2:]
    if host == "github.com":
        if not rest:
            ref, rest = "HEAD", []
        elif len(rest) >= 2 and rest[0] in ("tree", "blob"):
            ref, rest = rest[1], rest[2:]
        else:
            raise ValueError(_HELP)
    elif host == "raw.githubusercontent.com" and rest:
        ref, rest = rest[0], rest[1:]
    else:
        raise ValueError(_HELP)
    if not rest or rest[-1] != "SKILL.md":
        rest = [*rest, "SKILL.md"]
    return "/".join((RAW, owner, repository, ref, *rest))


def download(address: str) -> tuple[str, str]:
    """(the address it came from, its text)."""
    url = raw_url(address)
    try:
        with httpx.stream("GET", url, timeout=15, follow_redirects=False) as response:
            if response.status_code == 404:
                raise ValueError("No SKILL.md there. The repository must be public")
            if response.status_code != 200:
                raise ValueError(f"GitHub answered {response.status_code}; try again later")
            data = bytearray()
            for chunk in response.iter_bytes():
                data += chunk
                if len(data) > MAX_DOCUMENT:
                    raise ValueError("That SKILL.md is too large")
    except httpx.HTTPError:
        raise ValueError("Could not reach GitHub") from None
    try:
        return url, data.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("That SKILL.md is not UTF-8 text") from None
