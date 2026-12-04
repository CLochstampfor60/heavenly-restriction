"""Leak guard: fail when a staged change adds a private string.

The strings live in internal_docs/private-strings.txt, which is gitignored and never committed:
one per line, matched case-insensitively as substrings, # starts a comment. Without the file
(a fresh clone, CI) the check is skipped with a note.

A line "#: allowed in <path>" lets that one file contain the entries below it, down to the next
blank line. It exists for the travel routine the repo ships on purpose (see CLAUDE.md); entries
without it (machine names, file locations, ...) are blocked there too.

    python scripts/check_private_strings.py          # staged added lines (the pre-commit hook)
    python scripts/check_private_strings.py --all    # every tracked file, for an audit
    python scripts/check_private_strings.py --history  # every commit message and every line
                                                       # ever added, on every ref

Matches are reported by file and line with the string masked, so the output is safe to share.
Binary files (images, .xlsx) are not text-scanned; check those by eye.
"""

import argparse
import subprocess
import sys
from pathlib import Path

DEFAULT_LIST = Path("internal_docs/private-strings.txt")
ALLOWED = "#: allowed in "


def load(path: Path) -> list[tuple[str, str | None]]:
    """(string, the one file allowed to contain it) for every entry."""
    out: list[tuple[str, str | None]] = []
    allowed = None
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            allowed = None
        elif line.startswith(ALLOWED):
            allowed = line.removeprefix(ALLOWED).strip()
        elif not line.startswith("#"):
            out.append((line.lower(), allowed))
    return out


def mask(s: str) -> str:
    return s[:2] + "*" * max(3, len(s) - 2)


def git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, text=True, encoding="utf-8",
        errors="replace",
    ).stdout  # fmt: skip


def staged_lines() -> list[tuple[str, int, str]]:
    """(file, new line number, text) for every line a staged change adds."""
    diff = git("diff", "--cached", "-U0", "--no-color", "--no-ext-diff")
    out, path, line_no = [], None, 0
    for raw in diff.splitlines():
        if raw.startswith("+++ "):
            path = raw[6:] if raw.startswith("+++ b/") else None
        elif raw.startswith("@@"):
            # @@ -a,b +c,d @@
            plus = raw.split("+", 1)[1].split(" ", 1)[0]
            line_no = int(plus.split(",")[0])
        elif raw.startswith("+") and path:
            out.append((path, line_no, raw[1:]))
            line_no += 1
    return out


def history_lines() -> list[tuple[str, int, str]]:
    """(commit:file or commit:message, line, text) for every message line and added line."""
    # -m: merge commits too, diffed against each parent, so a conflict resolution is scanned.
    log = git(
        "log", "--all", "-m", "-p", "--no-color", "--no-ext-diff", "--format=@@@COMMIT %H%n%B"
    )
    out, where, line_no = [], "", 0
    for raw in log.splitlines():
        if raw.startswith("@@@COMMIT "):
            commit = raw.split()[1][:9]
            where, line_no = f"{commit}:message", 0
        elif raw.startswith("diff --git "):
            where, line_no = "", 0
        elif raw.startswith("+++ "):
            where = f"{commit}:{raw[6:]}" if raw.startswith("+++ b/") else ""
        elif raw.startswith("@@") and where and not where.endswith(":message"):
            line_no = int(raw.split("+", 1)[1].split(" ", 1)[0].split(",")[0]) - 1
        elif where.endswith(":message"):
            line_no += 1
            out.append((where, line_no, raw))
        elif raw.startswith("+") and where:
            line_no += 1
            out.append((where, line_no, raw[1:]))
        elif raw.startswith(" ") and where:
            line_no += 1
    return out


def tracked_lines() -> list[tuple[str, int, str]]:
    out = []
    for path in git("ls-files", "-z").split("\0"):
        if not path:
            continue
        try:
            text = Path(path).read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue  # binary or unreadable
        out.extend((path, k, line) for k, line in enumerate(text.splitlines(), start=1))
    return out


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--list", type=Path, default=DEFAULT_LIST)
    parser.add_argument("--all", action="store_true", help="scan every tracked file")
    parser.add_argument("--history", action="store_true", help="scan all history, every ref")
    args = parser.parse_args(argv)
    if not args.list.is_file():
        print(f"private-strings: no {args.list}; skipped.")
        return 0
    needles = load(args.list)
    if args.history:
        lines = history_lines()
    elif args.all:
        lines = tracked_lines()
    else:
        lines = staged_lines()
    hits = [
        (path, n, needle)
        for path, n, text in lines
        for needle, allowed in needles
        # In --history a path reads "<commit>:<path>".
        if needle in text.lower() and (allowed is None or path.split(":")[-1] != allowed)
    ]
    for path, n, needle in hits:
        print(f"{path}:{n}: contains a private string ({mask(needle)})")
    if hits:
        print(
            f"private-strings: {len(hits)} match(es). Remove them, or if a line is a false "
            f"positive, narrow the entry in {args.list}."
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
