"""Agent replies (Markdown) as Telegram messages.

Telegram's HTML mode accepts only a few tags and rejects a message with anything
malformed, so this converts the common Markdown forms (code, bold, italic, links,
headings, lists) and escapes everything else. Tables are the exception: HTML mode has
none, so they go as rich messages (see segments and table_html). Long replies are split at paragraph or
line boundaries, never inside a code block, into messages Telegram accepts.
"""
from __future__ import annotations

import html
import re
from dataclasses import dataclass

# Under Telegram's 4096 limit, leaving room for the tags conversion adds.
CHUNK = 3500

_FENCE = re.compile(r"^```")
_INLINE = re.compile(
    r"`(?P<code>[^`\n]+)`"
    r"|!\[(?P<alt>[^\]\n]*)\]\((?P<src>[^)\s]+)\)"
    r"|\[(?P<text>[^\]\n]+)\]\((?P<href>[^)\s]+)\)"
    r"|\*\*(?P<bold>[^*\n]+)\*\*"
    r"|__(?P<bold2>[^_\n]+)__"
    r"|(?<![\w*])\*(?P<italic>[^*\n]+)\*(?![\w*])"
    r"|(?<![\w_])_(?P<italic2>[^_\n]+)_(?![\w_])"
    r"|~~(?P<strike>[^~\n]+)~~"
)

# The group that tells each form apart (links and images also capture a target).
_KINDS = ("code", "alt", "text", "bold", "bold2", "italic", "italic2", "strike")


def _esc(text: str) -> str:
    return html.escape(text, quote=False)


def _inline(text: str) -> str:
    out, last = [], 0
    for match in _INLINE.finditer(text):
        out.append(_esc(text[last:match.start()]))
        last = match.end()
        group = next(name for name in _KINDS if match.group(name) is not None)
        value = match.group(group)
        if group == "code":
            out.append(f"<code>{_esc(value)}</code>")
        elif group == "alt":
            # Files the agent shows inline live in the web app; name them here.
            src = match.group("src")
            label = value or src.rsplit("/", 1)[-1]
            out.append(f"🖼 {_esc(label)}")
        elif group == "text":
            href = match.group("href")
            if re.match(r"^https?://", href, re.IGNORECASE):
                out.append(f'<a href="{html.escape(href, quote=True)}">{_esc(value)}</a>')
            else:
                out.append(f"{_esc(value)} (<code>{_esc(href)}</code>)" if href != value else f"<code>{_esc(value)}</code>")
        elif group in ("bold", "bold2"):
            out.append(f"<b>{_esc(value)}</b>")
        elif group in ("italic", "italic2"):
            out.append(f"<i>{_esc(value)}</i>")
        else:
            out.append(f"<s>{_esc(value)}</s>")
    out.append(_esc(text[last:]))
    return "".join(out)


def _line(line: str) -> str:
    heading = re.match(r"^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$", line)
    if heading:
        return f"<b>{_inline(heading.group(1))}</b>"
    bullet = re.match(r"^(\s*)[-*+]\s+(.*)$", line)
    if bullet:
        return f"{bullet.group(1)}• {_inline(bullet.group(2))}"
    quote = re.match(r"^\s*>\s?(.*)$", line)
    if quote:
        return f"▎{_inline(quote.group(1))}"
    if re.fullmatch(r"\s*([-*_])(\s*\1){2,}\s*", line):
        return "———"
    return _inline(line)


def to_html(markdown: str) -> str:
    out, code, language = [], None, ""
    for line in markdown.split("\n"):
        if _FENCE.match(line.strip()):
            if code is None:
                code, language = [], line.strip()[3:].strip()
            else:
                cls = f' class="language-{_esc(language)}"' if re.fullmatch(r"[\w+#.-]{1,30}", language) else ""
                out.append(f"<pre><code{cls}>{_esc(chr(10).join(code))}</code></pre>")
                code = None
            continue
        if code is not None:
            code.append(line)
        else:
            out.append(_line(line))
    if code is not None:  # An unclosed block still shows as code.
        out.append(f"<pre><code>{_esc(chr(10).join(code))}</code></pre>")
    return "\n".join(out).strip()


def split(markdown: str, size: int = CHUNK) -> list[str]:
    """Pieces of at most about `size` characters, cut between blocks or lines."""
    blocks, current, fence = [], [], False
    for line in markdown.split("\n"):
        if _FENCE.match(line.strip()):
            fence = not fence
        current.append(line)
        if not fence and line.strip() == "":
            blocks.append("\n".join(current))
            current = []
    if current:
        blocks.append("\n".join(current))
    pieces, piece = [], ""
    for block in blocks:
        while len(block) > size:  # A single huge block: cut it by lines, then hard.
            cut = block.rfind("\n", 0, size)
            # Cutting right after an opening fence would move no code, and never end.
            opener = block.find("\n") if _FENCE.match(block) else 0
            cut = cut if cut > opener else size
            if piece:
                pieces.append(piece)
                piece = ""
            head, block = block[:cut], block[cut:].lstrip("\n")
            if head.count("```") % 2:
                head, block = head + "\n```", "```\n" + block
            pieces.append(head)
        if len(piece) + len(block) + 1 > size and piece:
            pieces.append(piece)
            piece = block
        else:
            piece = f"{piece}\n{block}" if piece else block
    if piece.strip():
        pieces.append(piece)
    return [item.strip("\n") for item in pieces if item.strip()]


# A table's delimiter row, such as |:---|---:|
_DELIMITER = re.compile(r"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$")
# Telegram's limit for a table in a rich message.
MAX_COLUMNS = 20


@dataclass(frozen=True)
class Table:
    header: list[str]
    aligns: list[str]
    rows: list[list[str]]


def _cells(line: str) -> list[str]:
    line = line.strip().removeprefix("|")
    if line.endswith("|") and not line.endswith("\\|"):
        line = line[:-1]
    return [cell.strip().replace("\\|", "|") for cell in re.split(r"(?<!\\)\|", line)]


def _align(delimiter: str) -> str:
    if delimiter.endswith(":"):
        return "center" if delimiter.startswith(":") else "right"
    return "left"


def segments(markdown: str) -> list[str | Table]:
    """The reply as runs of Markdown and the tables between them, in order."""
    lines = markdown.split("\n")
    out: list[str | Table] = []
    text: list[str] = []
    fence, index = False, 0
    while index < len(lines):
        line = lines[index]
        if _FENCE.match(line.strip()):
            fence = not fence
        elif not fence and "|" in line and index + 1 < len(lines):
            delimiter = lines[index + 1]
            header = _cells(line)
            if "|" in delimiter and _DELIMITER.match(delimiter) and len(_cells(delimiter)) == len(header):
                index += 2
                rows = []
                while index < len(lines) and "|" in lines[index] and not _FENCE.match(lines[index].strip()):
                    cells = _cells(lines[index])
                    rows.append((cells + [""] * len(header))[:len(header)])
                    index += 1
                if "\n".join(text).strip():
                    out.append("\n".join(text))
                text = []
                out.append(Table(header, [_align(cell) for cell in _cells(delimiter)], rows))
                continue
        text.append(line)
        index += 1
    if "\n".join(text).strip():
        out.append("\n".join(text))
    return out


def table_html(table: Table) -> str:
    """The table in the HTML of rich messages."""
    def row(cells: list[str], tag: str) -> str:
        return "<tr>" + "".join(f'<{tag} align="{align}">{_inline(cell)}</{tag}>'
                                for cell, align in zip(cells, table.aligns)) + "</tr>"

    body = "".join(row(cells, "td") for cells in table.rows)
    return f"<table bordered striped>{row(table.header, 'th')}{body}</table>"


def table_text(table: Table) -> str:
    """The table as aligned monospace text, for when Telegram refuses the rich message."""
    plain = [[re.sub(r"\*\*|__|~~|`", "", cell) for cell in row] for row in (table.header, *table.rows)]
    widths = [max(len(row[column]) for row in plain) for column in range(len(table.header))]
    lines = [" | ".join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip() for row in plain]
    lines.insert(1, "-+-".join("-" * width for width in widths))
    return "```\n" + "\n".join(lines) + "\n```"
