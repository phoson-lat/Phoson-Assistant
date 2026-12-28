"""Downloading a skill's folder from a public GitHub repository."""
from __future__ import annotations

import json
import re
from urllib.parse import urlsplit

import httpx

from backend.skills.document import MAX_ALL_FILES, MAX_DOCUMENT, MAX_FILE, MAX_FILES

RAW = "https://raw.githubusercontent.com"
API = "https://api.github.com/repos"
# A listing of a whole repository.
MAX_LISTING = 5_000_000
_SEGMENT = re.compile(r"[A-Za-z0-9_.-]+\Z")
_COMMIT = re.compile(r"[0-9a-f]{40}\Z")
_HELP = "Give the address of a skill on github.com: a repository, a folder or a SKILL.md file"


def locate(address: str) -> tuple[str, str, str, list[str]]:
    """(owner, repository, ref, folder) of a GitHub address. Only GitHub is ever contacted."""
    parts = urlsplit(address.strip())
    host = (parts.hostname or "").lower()
    path = [item for item in parts.path.split("/") if item]
    plain = parts.scheme == "https" and not (parts.username or parts.password or parts.port or parts.query or parts.fragment)
    if not plain or len(path) < 2 or not all(_SEGMENT.match(item) and item not in (".", "..") for item in path):
        raise ValueError(_HELP)
    owner, repository, rest = path[0], path[1].removesuffix(".git"), path[2:]
    if host == "github.com":
        if not rest:
            ref = "HEAD"
        elif len(rest) >= 2 and rest[0] in ("tree", "blob"):
            ref, rest = rest[1], rest[2:]
        else:
            raise ValueError(_HELP)
    elif host == "raw.githubusercontent.com" and rest:
        ref, rest = rest[0], rest[1:]
    else:
        raise ValueError(_HELP)
    if rest and rest[-1] == "SKILL.md":
        rest = rest[:-1]
    return owner, repository, ref, rest


def _get(url: str, limit: int, accept: str = "*/*") -> bytes:
    try:
        with httpx.stream("GET", url, timeout=15, follow_redirects=False, headers={"Accept": accept}) as response:
            if response.status_code in (404, 422):
                raise ValueError("No skill there. The repository must be public")
            if response.status_code in (403, 429):
                raise ValueError("GitHub is limiting requests from this server; try again in an hour")
            if response.status_code != 200:
                raise ValueError(f"GitHub answered {response.status_code}; try again later")
            data = bytearray()
            for chunk in response.iter_bytes():
                data += chunk
                if len(data) > limit:
                    raise ValueError("That skill is too large")
            return bytes(data)
    except httpx.HTTPError:
        raise ValueError("Could not reach GitHub") from None


def _text(data: bytes, name: str) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError(f"{name} is not text, so it cannot be reviewed; that skill cannot be imported") from None


def download(address: str) -> tuple[str, str, dict[str, str]]:
    """(where SKILL.md came from, its text, the other files of its folder), all from one commit."""
    owner, repository, ref, folder = locate(address)
    api = f"{API}/{owner}/{repository}"
    # Pinned to a commit, so the files belong together and the source says which version this is.
    commit = _get(f"{api}/commits/{ref}", 100, "application/vnd.github.sha").decode("ascii", "replace").strip()
    if not _COMMIT.match(commit):
        raise ValueError("GitHub gave no version for that address")
    try:
        listing = json.loads(_get(f"{api}/git/trees/{commit}?recursive=1", MAX_LISTING, "application/vnd.github+json"))
        entries = {entry["path"]: entry for entry in listing["tree"] if entry["type"] != "tree"}
        incomplete = listing.get("truncated")
    except (ValueError, KeyError, TypeError):
        raise ValueError("Could not list the files of that skill") from None
    if incomplete:
        raise ValueError("That repository is too large to list")
    prefix = "".join(f"{item}/" for item in folder)
    inside = {path[len(prefix):]: entry for path, entry in entries.items() if path.startswith(prefix)}
    main = inside.pop("SKILL.md", None)
    if main is None:
        raise ValueError("No SKILL.md there. Give the folder of one skill")
    if len(inside) > MAX_FILES:
        raise ValueError(f"A skill can have at most {MAX_FILES} files; give the folder of one skill")
    if sum(entry.get("size", 0) for entry in inside.values()) > MAX_ALL_FILES * 4:
        raise ValueError("That skill is too large")
    base = f"{RAW}/{owner}/{repository}/{commit}/{prefix}"

    def fetch(name: str, entry: dict, limit: int) -> str:
        # Links and submodules point somewhere the user would not be reviewing.
        if entry.get("mode") not in ("100644", "100755") or entry.get("type") != "blob":
            raise ValueError(f"{name} is a link or a submodule, so that skill cannot be imported")
        if not all(_SEGMENT.match(part) and part not in (".", "..") for part in name.split("/")):
            raise ValueError(f"{name[:80]!r} is not a file name a skill can use")
        return _text(_get(base + name, limit), name)

    skill = fetch("SKILL.md", main, MAX_DOCUMENT)
    # Four bytes at most per character; the character limits are checked on the text.
    files = {name: fetch(name, entry, MAX_FILE * 4) for name, entry in sorted(inside.items())}
    return base + "SKILL.md", skill, files
