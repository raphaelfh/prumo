"""Opens a downloaded file: its tables as rows with names, or what a json file holds.

A file that cannot be read rightly stops the command with a sentence that names it. Nothing in
a file is ever run, and a formula is only read as the value it last had.
"""

from __future__ import annotations

import codecs
import csv
import io
import json
import re
import sys
from collections import Counter
from collections.abc import Iterable, Iterator, Mapping, Sequence
from itertools import chain, islice
from pathlib import Path
from typing import Any, NamedTuple

KINDS = (".csv", ".tsv", ".xlsx", ".json", ".jsonl")
#: A title, a note or a merged group name may stand above the names of the columns.
_LINES_BEFORE_NAMES = 20
_END = "\x00end"


class UnreadableError(Exception):
    """Why a file cannot be read rightly, and what to do about it."""


class Part(NamedTuple):
    """A sheet, or a whole file. ``rows`` holds dicts, or whatever a json file holds."""

    place: str
    sheet: str | None
    rows: Any
    lines: list[int] | None  # where each row stands, for a table


def plain_name(text: object) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(text).lower()).strip("_")


def is_blank(cell: object) -> bool:
    return cell is None or (isinstance(cell, str) and not cell.strip())


def read(path: Path, known: frozenset[str], notes: list[str]) -> list[Part]:
    """Each part of the file that holds something. ``known`` are the column names looked for."""
    kind = path.suffix.lower()
    try:
        if kind == ".xlsx":
            return _workbook(path, known)
        text = _text(path, notes)
        if kind in (".csv", ".tsv"):
            return _csv(path.name, text, known, notes)
        return [Part(path.name, None, _json(text, lines=kind == ".jsonl"), None)]
    except UnreadableError as reason:
        raise UnreadableError(f"{path.name}: {reason}") from None
    except Exception as exc:  # noqa: BLE001 - a damaged file fails in as many ways as there are
        raise UnreadableError(
            f"{path.name} could not be opened ({type(exc).__name__}). It may be damaged or have a "
            "password: delete it, and unzip or download it again."
        ) from None


def _text(path: Path, notes: list[str]) -> str:
    raw = path.read_bytes()
    if raw.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return raw.decode("utf-16")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("utf-8-sig", errors="replace")
    if all(letter < "\x80" or letter == "\ufffd" for letter in set(text)):
        notes.append(f"{path.name} is not UTF-8: read as Windows text (cp1252).")
        return raw.decode("cp1252", errors="replace")
    notes.append(f"{path.name}: {text.count(chr(0xFFFD))} letters are damaged and shown as \ufffd.")
    return text


def _json(text: str, *, lines: bool) -> Any:
    if not lines:
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            pass  # one value on each line, under the name of the other kind
    return [json.loads(line) for line in text.split("\n") if line.strip()]


def _head(top: Sequence[Sequence[Any]], at: int) -> list[str]:
    """The names in line ``at``. One that is merged over two lines stands in an upper one."""
    names = []
    for column in range(max((len(line) for line in top[: at + 1]), default=0)):
        above = (line[column] for line in top[at::-1] if column < len(line))
        names.append(next((str(cell).strip() for cell in above if not is_blank(cell)), ""))
    return names


def _fits(top: Sequence[Sequence[Any]], known: frozenset[str]) -> list[int]:
    """How many known names each of the first lines would give."""
    return [len({plain_name(n) for n in _head(top, at)} & known) for at in range(len(top))]


def _csv(name: str, text: str, known: frozenset[str], notes: list[str]) -> list[Part]:
    csv.field_size_limit(sys.maxsize)

    def lines(mark: str) -> Any:
        return csv.reader(io.StringIO(f"{text.rstrip()}\n{_END}\n", newline=""), delimiter=mark)

    def fit(mark: str) -> int:
        return max(_fits(list(islice(lines(mark), _LINES_BEFORE_NAMES)), known))

    rows, at, longer = _table(_to_the_end(lines(max(",;\t|", key=fit))), known)
    if longer:
        notes.append(f"{name}: {longer} lines have more cells than the names above: left out.")
    return [Part(name, None, rows, at)] if rows else []


def _to_the_end(lines: Iterable[list[str]]) -> Iterator[list[str]]:
    """The lines before the end mark. An open quotation mark would have swallowed it."""
    last: list[str] = []
    for number, line in enumerate(lines):
        if number:
            yield last
        last = line
    if last != [_END]:
        raise UnreadableError(
            "a quotation mark is opened and never closed, so the lines after it cannot be told "
            "apart. Download it again; if it stays, send this text to whoever helps you with prumo."
        )


def _workbook(path: Path, known: frozenset[str]) -> list[Part]:
    from openpyxl import load_workbook

    book = load_workbook(path, read_only=True, data_only=True)
    parts = []
    try:
        for sheet in book.worksheets:
            sheet.reset_dimensions()  # some programs write a wrong size, and lines would be lost
            try:
                rows, at, _ = _table(sheet.iter_rows(values_only=True), known, shifts=False)
            except UnreadableError as reason:
                raise UnreadableError(f"sheet {sheet.title}: {reason}") from None
            if rows:
                parts.append(Part(f"{path.name}, sheet {sheet.title}", sheet.title, rows, at))
    finally:
        book.close()
    return parts


def _table(
    lines: Iterable[Sequence[Any]], known: frozenset[str], *, shifts: bool = True
) -> tuple[list[dict[str, Any]], list[int], int]:
    """Rows by name, the line of each, and how many were left out because their cells shifted."""
    rest = iter(lines)
    top = list(islice(rest, _LINES_BEFORE_NAMES))
    fits = _fits(top, known)
    best = max(fits, default=0)
    if best >= 2:
        head_at = fits.index(best)
    else:  # no line of names: the first one with text is shown to the person
        head_at = next((n for n, line in enumerate(top) if not all(map(is_blank, line))), 0)
    head = _head(top, head_at)
    twice = [n for n, times in Counter(map(plain_name, head)).items() if times > 1 and n in known]
    if twice:
        raise UnreadableError(
            f"two columns are called {twice[0]}, and which one is meant is not known. Give one of "
            "them another name in a copy of the file, or send this text to whoever helps you."
        )

    rows: list[dict[str, Any]] = []
    at: list[int] = []
    longer = 0
    for number, line in enumerate(chain(top[head_at + 1 :], rest), start=head_at + 2):
        if all(map(is_blank, line)):
            continue
        if shifts and not all(map(is_blank, line[len(head) :])):
            longer += 1
            continue
        rows.append({name: cell for name, cell in zip(head, line, strict=False) if name})
        at.append(number)
    return rows, at, longer


def columns(part: Part) -> str:
    """The names a part uses, cut: a file without names has text in their place."""
    node = part.rows
    while isinstance(node, list) and node:
        node = node[0]
    names = [str(key)[:40] for key in node][:20] if isinstance(node, Mapping) else []
    return f"{part.place}: {', '.join(names) or 'no names'}"
