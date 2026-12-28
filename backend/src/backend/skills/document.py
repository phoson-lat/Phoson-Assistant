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
