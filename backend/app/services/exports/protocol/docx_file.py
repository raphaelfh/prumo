"""Blocks to Word bytes. The only importer of ``docx``.

Every string goes through :func:`clean` on its way in (the body's through :func:`_run`), so no
caller can forget it, and nothing here writes raw XML from text: the library escapes what it
is given.
"""

from __future__ import annotations

import io
import itertools
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from docx import Document
from docx.document import Document as DocumentObject
from docx.enum.section import WD_ORIENT, WD_SECTION
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, RGBColor
from docx.table import _Cell
from docx.text.paragraph import Paragraph
from docx.text.run import Run

#: What XML 1.0 cannot hold, and the other control characters; tab and line break stay.
_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff\ufffe\uffff]")
_BLANK_LINES = re.compile(r"\n(?:[ \t]*\n)+")
_A4 = (Mm(210), Mm(297))
#: Paragraphs one Text or one Bullets can make: no section of a protocol needs more, and a file
#: of hundreds of thousands is a heavy one to make and to open.
_MOST_PARAGRAPHS = 500
#: Line breaks and tabs one paragraph is written with; further ones become spaces. Each is an XML
#: element of its own, so millions of them took a gigabyte.
_MOST_BREAKS = 5000
_BREAK = re.compile(r"[\n\t]")


@dataclass(frozen=True, slots=True)
class Heading:
    text: str
    level: Literal[1, 2]


@dataclass(frozen=True, slots=True)
class Text:
    text: str
    label: str | None = None
    muted: bool = False  # italics


@dataclass(frozen=True, slots=True)
class Bullets:
    items: tuple[str, ...]


Cell = tuple[Text | Bullets, ...]


@dataclass(frozen=True, slots=True)
class Table:
    header: tuple[str, ...]
    rows: tuple[tuple[Cell, ...], ...]
    landscape: bool = False


Block = Heading | Text | Bullets | Table

#: Adds the next paragraph, with a style's id, where a block is being written.
_Add = Callable[[str | None], Paragraph]

_TITLE = "Title"
_BULLET = "List Bullet"


def clean(text: str) -> str:
    """``text`` with one kind of line break and nothing XML cannot hold."""
    return _ILLEGAL.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))


def _run(paragraph: Paragraph, text: str) -> Run:
    """``text``, cleaned, as a run of ``paragraph``. Every run is written here."""
    text = clean(text)
    past = next(itertools.islice(_BREAK.finditer(text), _MOST_BREAKS, None), None)
    if past:
        text = text[: past.start()] + _BREAK.sub(" ", text[past.start() :])
    return paragraph.add_run(text)


def _capped(parts: Sequence[str], between: str) -> Sequence[str]:
    """``parts``, with those past the most paragraphs joined into the last one."""
    if len(parts) <= _MOST_PARAGRAPHS:
        return parts
    last = _MOST_PARAGRAPHS - 1
    return [*parts[:last], between.join(parts[last:])]


def _write_text(add: _Add, block: Text) -> None:
    """The label in bold, then a paragraph for each part that a blank line separates."""
    if block.label:
        paragraph = add(None)
        _run(paragraph, block.label).bold = True
        paragraph.paragraph_format.keep_with_next = bool(block.text)
    parts = [part for part in _BLANK_LINES.split(clean(block.text).strip("\n")) if part]
    for part in _capped(parts, "\n\n"):
        run = _run(add(None), part)
        if block.muted:
            run.italic = True


def _write_bullets(add: _Add, block: Bullets, bullet: str) -> None:
    for item in _capped(block.items, "\n"):
        _run(add(bullet), item)


def _styled(paragraph: Paragraph, style_id: str | None) -> Paragraph:
    """By id: ``paragraph.style`` searches the style list by name each time it is set."""
    if style_id:
        paragraph._p.style = style_id
    return paragraph


def _body_adder(document: DocumentObject) -> _Add:
    """Adds at the end of the body, right before the last section's ``w:sectPr``, which is
    looked for once: ``document.add_paragraph`` scans the whole body for it each time, so a
    long text took a minute. It is looked for again after a new section, though python-docx
    keeps the same element as the last one."""
    end = document.element.body.get_or_add_sectPr()

    def add(style: str | None) -> Paragraph:
        element = OxmlElement("w:p")
        end.addprevious(element)
        return _styled(Paragraph(element, document), style)

    return add


def _cell_adder(cell: _Cell) -> _Add:
    """A cell is born with one paragraph, which the first write takes."""
    used = False

    def add(style: str | None) -> Paragraph:
        nonlocal used
        paragraph: Paragraph = cell.add_paragraph() if used else cell.paragraphs[0]
        used = True
        return _styled(paragraph, style)

    return add


def _write_table(document: DocumentObject, block: Table, bullet: str) -> None:
    table = document.add_table(rows=1, cols=len(block.header))
    table.style = "Table Grid"
    first = table.rows[0]
    for cell, title in zip(first.cells, block.header, strict=True):
        _run(cell.paragraphs[0], title).bold = True
    repeat = OxmlElement("w:tblHeader")
    first._tr.get_or_add_trPr().append(repeat)
    for row in block.rows:
        for cell, parts in zip(table.add_row().cells, row, strict=True):
            add = _cell_adder(cell)
            for part in parts:
                if isinstance(part, Bullets):
                    _write_bullets(add, part, bullet)
                else:
                    _write_text(add, part)


def _landscape_from(blocks: Sequence[Block], start: int) -> bool:
    """Whether the heading at ``start`` opens a part that holds a landscape table."""
    for block in blocks[start + 1 :]:
        if isinstance(block, Heading) and block.level == 1:
            break
        if isinstance(block, Table) and block.landscape:
            return True
    return False


def _turn(document: DocumentObject, *, landscape: bool) -> None:
    section = document.add_section(WD_SECTION.NEW_PAGE)
    section.orientation = WD_ORIENT.LANDSCAPE if landscape else WD_ORIENT.PORTRAIT
    width, height = _A4
    section.page_width, section.page_height = (height, width) if landscape else (width, height)


def _new_document() -> DocumentObject:
    """A4, with the title and headings black."""
    document = Document()
    section = document.sections[0]
    section.page_width, section.page_height = _A4
    for name in ("Title", "Heading 1", "Heading 2"):
        document.styles[name].font.color.rgb = RGBColor(0, 0, 0)
    # The template's title carries a coloured rule under it.
    title = document.styles["Title"].element.get_or_add_pPr()
    for border in title.findall(qn("w:pBdr")):
        title.remove(border)
    return document


def render(title: str, blocks: Sequence[Block], *, now: datetime) -> bytes:
    document = _new_document()

    add = _body_adder(document)
    bullet = document.styles[_BULLET].style_id
    _run(add(document.styles[_TITLE].style_id), title)
    landscape = False
    for index, block in enumerate(blocks):
        if isinstance(block, Heading):
            if block.level == 1 and _landscape_from(blocks, index) != landscape:
                landscape = not landscape
                _turn(document, landscape=landscape)
                add = _body_adder(document)
            heading = add(document.styles[f"Heading {block.level}"].style_id)
            if clean(block.text):
                _run(heading, block.text)
        elif isinstance(block, Text):
            _write_text(add, block)
        elif isinstance(block, Bullets):
            _write_bullets(add, block, bullet)
        else:
            _write_table(document, block, bullet)

    properties = document.core_properties
    properties.title = clean(title)[:255]
    properties.author = properties.comments = properties.last_modified_by = ""
    properties.created = properties.modified = now
    output = io.BytesIO()
    document.save(output)
    return output.getvalue()
