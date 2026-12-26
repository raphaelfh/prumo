"""Blocks to bytes: each test opens the file again, as a reader would."""

from __future__ import annotations

import io
import zipfile
from datetime import UTC, datetime
from xml.etree import ElementTree

import docx
import pytest
from docx.document import Document
from docx.enum.section import WD_ORIENT
from docx.oxml.document import CT_Body
from docx.oxml.ns import qn
from docx.styles.styles import Styles
from docx.text.paragraph import Paragraph

from app.services.exports.protocol.docx_file import (
    Block,
    Bullets,
    Heading,
    Table,
    Text,
    render,
)

_NOW = datetime(2027, 1, 10, 12, 0, tzinfo=UTC)


def _open(blocks: list[Block], title: str = "A review") -> Document:
    return docx.Document(io.BytesIO(render(title, blocks, now=_NOW)))


def _all_text(document: Document) -> str:
    return "\n".join(p.text for p in document.paragraphs)


def test_headings_paragraphs_bullets_and_tables_come_back() -> None:
    table = Table(
        header=("Element", "Include"),
        rows=(((Text("", label="Population"),), (Bullets(("adults", "older")),)),),
    )
    document = _open(
        [
            Heading("Rationale", 1),
            Heading("Sub", 2),
            Text("why", label="Rationale"),
            Text("Not yet decided", muted=True),
            Bullets(("one", "two")),
            table,
        ]
    )

    styles = [(p.style.name, p.text) for p in document.paragraphs]
    assert styles[0] == ("Title", "A review")
    assert ("Heading 1", "Rationale") in styles
    assert ("Heading 2", "Sub") in styles
    assert ("List Bullet", "one") in styles
    muted = next(p for p in document.paragraphs if p.text == "Not yet decided")
    assert muted.runs[0].italic
    label = next(
        p for p in document.paragraphs if p.text == "Rationale" and p.style.name == "Normal"
    )
    assert label.runs[0].bold
    rows = document.tables[0].rows
    assert [c.text for c in rows[0].cells] == ["Element", "Include"]
    assert rows[0]._tr.trPr.find(qn("w:tblHeader")) is not None
    assert rows[0].cells[0].paragraphs[0].runs[0].bold
    assert rows[1].cells[0].text == "Population"
    assert [p.text for p in rows[1].cells[1].paragraphs] == ["adults", "older"]
    assert {p.style.name for p in rows[1].cells[1].paragraphs} == {"List Bullet"}


def test_a_blank_line_is_a_paragraph_and_a_break_is_a_break() -> None:
    document = _open([Text("a\r\nb\r\n\r\nc")])

    body = document.paragraphs[1:]
    assert [p.text for p in body] == ["a\nb", "c"]
    assert len(body[0]._p.findall(".//" + qn("w:br"))) == 1
    assert body[1]._p.findall(".//" + qn("w:br")) == []


@pytest.mark.parametrize(
    ("text", "kept"),
    [
        ("a\x00b", "ab"),
        ("a\x0bb\x1bc", "abc"),
        ("a￾￿b", "ab"),
        ("a\ud800b", "ab"),
        ("]]>", "]]>"),
        ("<w:p/>", "<w:p/>"),
        ("&amp; **bold** # no", "&amp; **bold** # no"),
        ('{ HYPERLINK "http://x" }', '{ HYPERLINK "http://x" }'),
        ("x" * 6000, "x" * 6000),
    ],
    ids=["nul", "controls", "nonchars", "surrogate", "cdata", "xml", "markdown", "field", "long"],
)
def test_hostile_text_is_only_text(text: str, kept: str) -> None:
    blocks: list[Block] = [
        Text(text, label=text),
        Bullets((text,)),
        Heading(text, 1),
        Table(header=(text,), rows=(((Text(text),),),)),
    ]
    data = render(text, blocks, now=_NOW)
    document = docx.Document(io.BytesIO(data))

    assert [p.text for p in document.paragraphs] == [kept] * 5
    assert [c.text for row in document.tables[0].rows for c in row.cells] == [kept, kept]
    body = zipfile.ZipFile(io.BytesIO(data)).read("word/document.xml").decode()
    for forbidden in ("w:hyperlink", "w:instrText", "w:fldSimple", "w:fldChar"):
        assert f"<{forbidden}" not in body


@pytest.mark.parametrize(
    "text",
    ["مراجعة‏ منهجية‎؜", "系统评价", "व्यवस्थित समीक्षा", "🧪 👩‍⚕️"],
    ids=["arabic", "chinese", "devanagari", "emoji"],
)
def test_other_scripts_are_kept(text: str) -> None:
    document = _open([Text(text)])

    assert document.paragraphs[1].text == text
    assert document.paragraphs[1]._p.findall(".//" + qn("w:bidi")) == []


def test_every_part_of_the_file_is_well_formed() -> None:
    data = render("t", [Text("a\x00]]>")], now=_NOW)
    archive = zipfile.ZipFile(io.BytesIO(data))

    assert archive.testzip() is None
    parts = [n for n in archive.namelist() if n.endswith((".xml", ".rels"))]
    assert parts
    for name in parts:
        ElementTree.fromstring(archive.read(name))


def test_the_files_properties_say_nothing_of_the_library() -> None:
    data = render("t" * 300, [], now=_NOW)
    properties = docx.Document(io.BytesIO(data)).core_properties

    assert (properties.author, properties.comments, properties.last_modified_by) == ("", "", "")
    assert properties.title == "t" * 255
    assert properties.created == _NOW == properties.modified
    assert b"python-docx" not in zipfile.ZipFile(io.BytesIO(data)).read("docProps/core.xml")


def test_amendments_turn_the_page_and_the_next_heading_turns_it_back() -> None:
    document = _open(
        [
            Heading("Use of AI", 1),
            Text("before"),
            Heading("Amendments", 1),
            Text("lead"),
            Table(header=("No.",), rows=(), landscape=True),
            Heading("Registration", 1),
            Text("after"),
        ]
    )

    assert [s.orientation for s in document.sections] == [
        WD_ORIENT.PORTRAIT,
        WD_ORIENT.LANDSCAPE,
        WD_ORIENT.PORTRAIT,
    ]
    first, wide, _ = document.sections
    assert first.page_width < first.page_height
    assert wide.page_width == first.page_height
    assert round(first.page_width.mm) == 210
    # Each break closes the section before the heading that turns the page.
    paragraphs = document.paragraphs
    texts = [p.text for p in paragraphs]
    ends = [
        i for i, p in enumerate(paragraphs) if p._p.pPr is not None and p._p.pPr.sectPr is not None
    ]
    assert len(ends) == 2
    assert texts.index("before") < ends[0] < texts.index("Amendments")
    assert texts.index("lead") < ends[1] < texts.index("Registration")


_PARTS = [f"part {n}" for n in range(60_000)]


def _read(paragraph: Paragraph) -> str:
    """``paragraph.text`` for a run of many breaks, where python-docx's XPath union takes a
    minute. ``str`` of a ``w:t`` or ``w:br`` element is the text it stands for."""
    kept = (qn("w:t"), qn("w:br"), qn("w:tab"))
    return "".join(str(e) for e in paragraph._p.iter(*kept))


@pytest.mark.parametrize(
    ("block", "rest"),
    [(Text("\n\n".join(_PARTS)), "\n\n"), (Bullets(tuple(_PARTS)), "\n")],
    ids=["text", "list"],
)
def test_past_500_paragraphs_the_rest_shares_the_last(block: Text | Bullets, rest: str) -> None:
    document = _open([block, Table(("A",), (((block,),),))])

    for paragraphs in (
        document.paragraphs[1:],
        document.tables[0].rows[1].cells[0].paragraphs,
    ):
        texts = [_read(p) for p in paragraphs]
        assert len(texts) == 500
        # The last one is itself past the most breaks a paragraph is written with.
        lines = rest.join(_PARTS[499:]).split("\n")
        last = "\n".join(lines[:5_001]) + " " + " ".join(lines[5_001:])
        assert texts == [*_PARTS[:499], last]


_MANY = 5_003  # breaks and tabs: three past the most one paragraph is written with


@pytest.mark.parametrize("mark", ["\n", "\t"], ids=["breaks", "tabs"])
@pytest.mark.parametrize("where", ["text", "item", "label", "heading", "title", "cell", "header"])
def test_past_5000_breaks_or_tabs_a_paragraph_is_written_with_spaces(mark: str, where: str) -> None:
    long = mark.join(f"w{n}" for n in range(_MANY + 1))
    blocks: dict[str, list[Block]] = {
        "text": [Text(long)],
        "item": [Bullets((long,))],
        "label": [Text("", label=long)],
        "heading": [Heading(long, 1)],
        "title": [],
        "cell": [Table(("A",), (((Text(long),),),))],
        "header": [Table((long,), ())],
    }

    document = _open(blocks[where], title=long if where == "title" else "A review")

    written = [
        _read(Paragraph(p, document))
        for p in document.element.body.iter(qn("w:p"))
        if next(p.iter(qn("w:t")), None) is not None
    ]
    cut = long.split(mark)
    expected = mark.join(cut[:5_001]) + " " + " ".join(cut[5_001:])
    assert max(written, key=len) == expected


def test_breaks_and_tabs_are_counted_together_up_to_5000() -> None:
    kept = "a\n\t" * 2_500
    document = _open([Text(kept + "b"), Text(kept + "\tc")])

    assert [_read(p) for p in document.paragraphs[1:]] == [kept + "b", kept + " c"]


def test_the_order_of_blocks_holds_around_a_landscape_section() -> None:
    document = _open(
        [
            Text("one"),
            Table(("first",), ()),
            Heading("Amendments", 1),
            Bullets(("two",)),
            Table(("second",), (), landscape=True),
            Text("three"),
            Heading("Registration", 1),
            Text("four"),
        ]
    )

    body = document.element.body
    order = [
        "".join(t.text or "" for t in child.iter(qn("w:t")))
        for child in body
        if child.tag != qn("w:sectPr")
    ]
    # An empty one is the paragraph that ends a section.
    assert order == [
        "A review",
        "one",
        "first",
        "",
        "Amendments",
        "two",
        "second",
        "three",
        "",
        "Registration",
        "four",
    ]
    assert body[-1].tag == qn("w:sectPr")


def test_the_body_is_not_searched_once_per_paragraph(monkeypatch: pytest.MonkeyPatch) -> None:
    """python-docx finds the body's ``w:sectPr`` by a scan of the body for each paragraph it
    adds, which made a long text take a minute."""
    searches: list[object] = []
    real = CT_Body.first_child_found_in

    def counted(self: CT_Body, *tags: str) -> object:
        searches.append(tags)
        return real(self, *tags)

    monkeypatch.setattr(CT_Body, "first_child_found_in", counted)

    def made(items: int) -> int:
        searches.clear()
        render(
            "A review",
            [Heading("H", 1), Bullets(("x",) * items), Text("a\n\n" * items)],
            now=_NOW,
        )
        return len(searches)

    assert made(1) == made(40)


def test_the_styles_are_not_searched_once_per_bullet(monkeypatch: pytest.MonkeyPatch) -> None:
    """python-docx searches the style list each time a style is set by name, which made a
    long table take most of a minute."""
    searches: list[object] = []
    real = Styles.get_style_id

    def counted(self: Styles, *args: object) -> str | None:
        searches.append(args)
        return real(self, *args)  # type: ignore[arg-type]

    monkeypatch.setattr(Styles, "get_style_id", counted)

    def made(items: int) -> int:
        searches.clear()
        bullets = Bullets(tuple(f"item {n}" for n in range(items)))
        render("A review", [bullets, Table(("A",), (((bullets,),),))], now=_NOW)
        return len(searches)

    assert made(1) == made(40)
