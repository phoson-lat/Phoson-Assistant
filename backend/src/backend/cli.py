"""Colorful interactive CLI installer and setup-code helper for Phoson Assistant."""
from __future__ import annotations

import argparse
import os
import sys

from backend.api.onboarding import issue_setup_code

# Phoson ASCII logo from Phoson-Web/frontend/lib/pieces/phoson.ts (trimmed braille).
PHOSON_ASCII = (
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣀⣀⣀⣀⣀⣀⣀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⣀⣤⠴⠖⠒⠛⠋⠉⠉⠀⠀⠀⠀⠈⠉⠙⠛⠒⠲⠦⣤⣀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⣴⠖⠋⠉⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠉⠙⠳⣦⣄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⡴⠟⠉⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠉⠻⢦⣀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⢀⣠⠞⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⠳⣄⡀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⣠⠞⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠄⠂⡂⠄⠄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠳⣄⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⢀⡼⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡠⠐⠈⠀⠀⠀⡂⠀⠈⠈⠠⠠⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⢧⡀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⣠⡟⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠄⠂⠁⠀⠀⠀⠀⠀⠐⡀⠀⠀⠀⠀⠀⠁⠨⠠⠀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⢻⣄⠀⠀⠀⠀",
    "⠀⠀⠀⣰⠟⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡀⠔⠈⠀⠀⠀⠀⠀⣠⣤⣤⣦⣆⢢⣦⣦⢤⣄⠀⠀⠀⠀⠀⠐⠠⢀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠻⣆⠀⠀⠀",
    "⠀⠀⢰⡏⠀⠀⠀⠀⠀⠀⠀⠀⢀⠠⠐⠁⠀⠀⠀⠀⢀⣰⡶⣿⣿⣿⣿⣿⣇⢿⣿⣿⣿⣿⣿⣶⣄⣀⠀⠀⠀⠀⠈⠐⠠⠀⠀⠀⠀⠀⠀⠀⠀⠀⢹⡆⠀⠀",
    "⠀⢀⡟⠀⠀⠀⠀⠀⠀⠀⠀⢀⠁⠄⡀⠀⠀⠀⢀⢶⣿⣻⣿⣿⣿⣿⣽⣾⡷⣽⣿⣿⣿⣿⣾⣿⣿⣻⣖⡄⠀⠀⠀⡀⠐⠈⠂⠀⠀⠀⠀⠀⠀⠀⠀⢻⡀⠀",
    "⠀⢸⠁⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠁⠐⡐⠾⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣽⣿⣿⣿⡿⣿⣿⣽⣿⣯⢷⠠⠀⠁⠀⠀⠀⠅⠀⠀⠀⠀⠀⠀⠀⠀⠈⣧⠀",
    "⠀⡿⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⣠⣿⣿⣮⣝⢿⣾⣿⣯⣿⣿⣿⣷⣿⣿⣿⣿⣿⣿⣿⢟⣏⣮⣾⣿⣄⠀⠀⠀⠀⠂⠀⠀⠀⠀⠀⠀⠀⠀⠀⢿⡀",
    "⢸⡇⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⣿⡿⣟⣿⣿⣿⣾⣽⣿⢿⣿⣿⣿⣽⣿⣿⣿⣻⣽⣾⣿⣿⣿⣿⣿⣯⠀⠀⠀⠀⡁⠀⠀⠀⠀⠀⠀⠀⠀⠀⢸⡇",
    "⢸⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠨⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⡿⣯⣿⢿⣿⣾⣿⣿⣿⣿⣿⣿⣿⣿⣽⠂⠀⠀⠀⠄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡇",
    "⢸⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⢐⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣟⣿⣿⣿⣿⣿⣿⣿⣿⣿⣿⣟⣯⣿⠁⠀⠀⠀⠂⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⡇",
    "⢸⡆⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⣿⣷⣿⣿⣿⡿⣟⣯⣿⣾⣿⣿⡿⣿⣿⣿⣷⣿⣻⢿⢿⣿⣷⣿⣿⣻⠁⠀⠀⠀⡁⠀⠀⠀⠀⠀⠀⠀⠀⠀⢸⡇",
    "⠈⣷⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⠀⠙⣾⡿⣛⣽⣾⣿⣿⣿⣿⣿⣿⡿⣿⣿⣿⣿⣿⣿⣿⣷⣝⡻⢿⣯⠋⠀⠀⠀⠀⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣾⠁",
    "⠀⢸⡀⠀⠀⠀⠀⠀⠀⠀⠀⢀⠀⠀⠀⢀⠀⠢⢾⣿⣽⣷⣿⣿⣿⣿⣿⣿⡿⣽⣿⣿⣿⣽⣿⣿⢿⣿⢿⡷⠐⢀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⡟⠀",
    "⠀⠈⣧⠀⠀⠀⠀⠀⠀⠀⠀⢀⠠⠐⠈⠀⠀⠀⠘⠳⣿⣻⣿⣿⣻⣽⣾⣿⡯⣾⣿⣿⣿⢿⣟⣿⣟⡿⡏⠁⠀⠀⠀⠁⠄⠄⡁⠀⠀⠀⠀⠀⠀⠀⠀⣼⠁⠀",
    "⠀⠀⠸⣇⠀⠀⠀⠀⠀⠀⠀⠀⠈⠐⢀⠀⠀⠀⠀⠀⠈⠙⠿⣽⣿⣿⣿⣿⡏⢾⣿⢿⣾⣿⢿⠿⠙⠁⠀⠀⠀⠀⢀⠠⠐⠀⠀⠀⠀⠀⠀⠀⠀⠀⣸⠇⠀⠀",
    "⠀⠀⠀⠹⣦⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠐⠠⡀⠀⠀⠀⠀⠀⠙⠓⠛⠝⠇⠝⠛⠛⠙⠃⠁⠀⠀⠀⠀⢀⠐⠈⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣴⠏⠀⠀⠀",
    "⠀⠀⠀⠀⠙⣧⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠁⠡⠠⠀⠀⠀⠀⠀⠀⠀⠅⠀⠀⠀⠀⠀⠀⡠⠐⠈⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⣼⠋⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠈⢳⣄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠁⠡⠠⠀⠀⠀⠈⠄⠀⠀⡀⠄⠂⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢠⡞⠁⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠙⢦⡀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠈⠠⠠⠡⠐⠈⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⢀⡴⠋⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠈⠙⢦⣄⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣠⡴⠋⠁⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠉⠳⣦⣀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣴⠞⠉⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠙⠻⠦⣄⣀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⣀⣠⡴⠟⠋⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠉⠛⠲⠦⣤⣤⣄⣀⣀⠀⠀⠀⠀⣀⣀⣠⣤⣤⠴⠖⠛⠉⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
    "⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠈⠉⠉⠉⠉⠉⠉⠉⠉⠁⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀⠀",
)

# Dark-theme palette from Phoson-Web/frontend/lib/pieces/phoson.ts:
# sparse outline (#8a76c9), inner chords (#a892e6), dense core (#d4c6f7).
_OUTLINE_RGB = (0x8A, 0x76, 0xC9)
_CHORDS_RGB = (0xA8, 0x92, 0xE6)
_CORE_RGB = (0xD4, 0xC6, 0xF7)
_MUTED_RGB = (0x9A, 0x90, 0xB8)
_SUCCESS_RGB = (0x4A, 0xDE, 0x80)
_ERROR_RGB = (0xF8, 0x71, 0x71)
_BLANK = "\u2800"


def _use_color(stream=None) -> bool:
    if os.environ.get("NO_COLOR"):
        return False
    if os.environ.get("FORCE_COLOR"):
        return True
    target = stream if stream is not None else sys.stdout
    return bool(getattr(target, "isatty", lambda: False)())


def _fg(rgb: tuple[int, int, int], text: str, *, bold: bool = False, enabled: bool = True) -> str:
    if not enabled:
        return text
    r, g, b = rgb
    prefix = f"\033[{'1;' if bold else ''}38;2;{r};{g};{b}m"
    return f"{prefix}{text}\033[0m"


def _braille_rgb(ch: str) -> tuple[int, int, int] | None:
    code = ord(ch)
    if not (0x2800 <= code <= 0x28FF) or ch == _BLANK:
        return None
    dots = (code - 0x2800).bit_count()
    if dots <= 2:
        return _OUTLINE_RGB
    if dots <= 5:
        return _CHORDS_RGB
    return _CORE_RGB


def render_banner(*, color: bool = True) -> str:
    """Render the Phoson-Web braille ASCII logo with its violet density palette."""
    lines: list[str] = []
    for row in PHOSON_ASCII:
        if not color:
            lines.append(row)
            continue
        parts: list[str] = []
        current_rgb: tuple[int, int, int] | None = None
        buf: list[str] = []
        for ch in row:
            rgb = _braille_rgb(ch)
            if rgb != current_rgb:
                if buf:
                    chunk = "".join(buf)
                    parts.append(_fg(current_rgb, chunk) if current_rgb else chunk)
                    buf = []
                current_rgb = rgb
            buf.append(ch)
        if buf:
            chunk = "".join(buf)
            parts.append(_fg(current_rgb, chunk) if current_rgb else chunk)
        lines.append("".join(parts))

    title = _fg(_CORE_RGB, "Phoson Assistant", bold=True, enabled=color)
    subtitle = _fg(_MUTED_RGB, "Self-hosted setup CLI", enabled=color)
    lines.append("")
    lines.append(f"  {title}  ·  {subtitle}")
    return "\n".join(lines)


def format_setup_output(code: str, ttl_hours: int, *, color: bool = True) -> str:
    """Format the issued setup code with colored labels and expiry info."""
    bar = _fg(_OUTLINE_RGB, "─" * 58, enabled=color)
    status = _fg(_SUCCESS_RGB, "✓", bold=True, enabled=color)
    label = _fg(_CHORDS_RGB, "One-time setup code issued", bold=True, enabled=color)
    code_styled = _fg(_CORE_RGB, code, bold=True, enabled=color)
    unit = "hour" if ttl_hours == 1 else "hours"
    meta = _fg(_MUTED_RGB, f"Expires in {ttl_hours} {unit} · Open your instance and paste it in Setup.", enabled=color)
    return "\n".join([
        "",
        bar,
        f"  {status} {label}",
        "",
        f"    {code_styled}",
        "",
        f"  {meta}",
        bar,
        "",
    ])


def main() -> None:
    parser = argparse.ArgumentParser(description="Issue a one-time initial setup code")
    parser.add_argument("--ttl-hours", type=int, default=1)
    parser.add_argument("--raw", action="store_true", help="Print only the setup code (for scripts)")
    parser.add_argument("--no-banner", action="store_true", help="Hide the ASCII banner")
    parser.add_argument("--no-color", action="store_true", help="Disable ANSI colors")
    args = parser.parse_args()
    if args.ttl_hours < 1 or args.ttl_hours > 168:
        parser.error("ttl-hours must be between 1 and 168")

    color = False if args.no_color else _use_color(sys.stdout)
    if args.raw:
        print(issue_setup_code(args.ttl_hours))
        return

    if not args.no_banner:
        print(render_banner(color=color))
    try:
        code = issue_setup_code(args.ttl_hours)
    except Exception as exc:
        err = _fg(_ERROR_RGB, "✗", bold=True, enabled=color)
        print(f"\n  {err} {exc}\n", file=sys.stderr)
        raise SystemExit(1) from None
    print(format_setup_output(code, args.ttl_hours, color=color))


if __name__ == "__main__":
    main()
