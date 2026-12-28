"""Reading and checking a skill's text."""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

import yaml

NAME = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*\Z")
MAX_NAME = 64
MAX_DESCRIPTION = 1024
# Under what the history keeps of a tool result (20,000), so a loaded skill is never cut short.
MAX_INSTRUCTIONS = 19_000
MAX_DOCUMENT = 100_000
MAX_FILES = 30
MAX_FILE = 60_000
MAX_ALL_FILES = 200_000
# A path inside the skill: no leading dot, nothing that could leave its folder.
FILE_PATH = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*){0,5}\Z")
_FRONTMATTER = re.compile(r"\A---[ \t]*\n(.{0,4000}?)\n---[ \t]*(?:\n|\Z)", re.DOTALL)


@dataclass(frozen=True)
class Document:
    name: str
    description: str
    instructions: str


# Code points that draw nothing although their category says otherwise (Unicode's "default ignorable").
_IGNORABLE = ((0x034F, 0x034F), (0x115F, 0x1160), (0x17B4, 0x17B5), (0x180B, 0x180F), (0x2065, 0x2065),
              (0x3164, 0x3164), (0xFE00, 0xFE0E), (0xFFA0, 0xFFA0), (0xFFF0, 0xFFF8), (0xE0000, 0xE0FFF))


def _hidden(text: str) -> bool:
    """Characters that do not show on screen: an approval must cover everything the agent reads."""
    # U+200D and U+FE0F build emoji.
    return any(char not in "\n\t\u200d\ufe0f" and (
        unicodedata.category(char) in ("Cc", "Cf", "Co", "Cn")
        or any(first <= ord(char) <= last for first, last in _IGNORABLE)) for char in text)


def check(name: str, description: str, instructions: str) -> Document:
    """The skill, tidied. Raises ValueError with a user-safe message."""
    name = str(name).strip()
    description = " ".join(str(description).split())
    instructions = str(instructions).replace("\r\n", "\n").strip()
    if len(name) > MAX_NAME or not NAME.match(name):
        raise ValueError("A skill's name uses lowercase letters, numbers and single dashes, at most 64 characters")
    if not description or len(description) > MAX_DESCRIPTION:
        raise ValueError(f"A skill needs a description of at most {MAX_DESCRIPTION} characters")
    if not instructions or len(instructions) > MAX_INSTRUCTIONS:
        raise ValueError(f"A skill needs instructions of at most {MAX_INSTRUCTIONS} characters")
    if _hidden(description) or _hidden(instructions):
        raise ValueError("The skill contains invisible or control characters, so it cannot be reviewed")
    return Document(name, description, instructions)


def check_files(files: dict[str, str]) -> dict[str, str]:
    """The files that go with a skill, tidied. Raises ValueError with a user-safe message."""
    if len(files) > MAX_FILES:
        raise ValueError(f"A skill can have at most {MAX_FILES} files")
    checked = {}
    for path, content in sorted(files.items()):
        if len(path) > 200 or not FILE_PATH.match(path) or path == "SKILL.md":
            raise ValueError(f"{path[:80]!r} is not a file name a skill can use")
        content = str(content).replace("\r\n", "\n")
        if len(content) > MAX_FILE:
            raise ValueError(f"{path} is larger than {MAX_FILE} characters")
        if _hidden(content):
            raise ValueError(f"{path} has invisible or control characters, or is not text, so it cannot be reviewed")
        checked[path] = content
    if sum(map(len, checked.values())) > MAX_ALL_FILES:
        raise ValueError(f"A skill's files can add up to {MAX_ALL_FILES} characters")
    folders = {"/".join(path.split("/")[:depth]) for path in checked for depth in range(1, path.count("/") + 1)}
    if folders & checked.keys():
        raise ValueError("A skill cannot have a file and a folder with the same name")
    return checked


def parse(text: str) -> Document:
    """A SKILL.md file: YAML frontmatter with name and description, then the instructions."""
    text = text.lstrip("\ufeff").replace("\r\n", "\n")
    found = _FRONTMATTER.match(text)
    if found is None:
        raise ValueError("A SKILL.md starts with a --- block that gives its name and description")
    try:
        header = yaml.safe_load(found.group(1))
    except (yaml.YAMLError, RecursionError):
        raise ValueError("The --- block of that SKILL.md is not valid YAML") from None
    if not isinstance(header, dict) or not all(isinstance(header.get(key), str) for key in ("name", "description")):
        raise ValueError("That SKILL.md needs a name and a description")
    return check(header["name"], header["description"], text[found.end():])
