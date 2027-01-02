"""The articles as reference files: CSV, RIS and RDF. Pure: no DB, no storage."""

from __future__ import annotations

import csv
import io
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final
from xml.sax.saxutils import escape

from app.models.article import Article
from app.services.exports.csv_cell import csv_cell

#: The ``screening_status`` of a removed duplicate, and its note in RIS and RDF.
REMOVED_DUPLICATE: Final = "removed_duplicate"
_REMOVED_NOTE: Final = "Removed in prumo as a duplicate."


@dataclass(frozen=True, slots=True)
class ExportedArticle:
    """An article as the files of one export tell it."""

    article: Article
    #: Where it stands in screening for the person who exports, and in which step; None while
    #: nothing is known.
    screening_status: str | None = None
    screening_phase: str | None = None
    removed_duplicate: bool = False
    #: Its main file, named as in the zip; None when the zip holds none.
    pdf_file: str | None = None


_RANGE_HYPHEN: Final = re.compile(r"(?<=\d)(\s*)-(?=\s*\d)")


def _range(text: str | None) -> str | None:
    """With an en dash between two numbers: ``3-12`` is a date to Excel."""
    return _RANGE_HYPHEN.sub(r"\1–", text) if text else None


_CSV_COLUMNS: Final[Mapping[str, Callable[[Article], object]]] = {
    "title": lambda a: a.title,
    "authors": lambda a: "; ".join(a.authors or []),
    "publication_year": lambda a: a.publication_year,
    "journal_title": lambda a: a.journal_title,
    "volume": lambda a: a.volume,
    "issue": lambda a: _range(a.issue),
    "pages": lambda a: _range(a.pages),
    "article_type": lambda a: article_type(a),
    "doi": lambda a: a.doi,
    "pmid": lambda a: a.pmid,
    "url": lambda a: a.url_landing,
    "keywords": lambda a: "; ".join(a.keywords or []),
    "abstract": lambda a: (a.abstract or "").replace("\n", " "),
}


def build_csv(rows: Sequence[ExportedArticle], *, with_files: bool) -> bytes:
    """One line per article; ``pdf_file`` only in a zip that carries the files."""
    buf = io.StringIO()
    writer = csv.writer(buf, quoting=csv.QUOTE_MINIMAL)
    screening = ["screening_phase", "screening_status"]
    writer.writerow([*_CSV_COLUMNS, *screening, *(["pdf_file"] if with_files else [])])
    for row in rows:
        phase, status = row.screening_phase, row.screening_status
        if row.removed_duplicate:
            phase, status = None, REMOVED_DUPLICATE
        writer.writerow(
            [
                *(csv_cell(read(row.article)) for read in _CSV_COLUMNS.values()),
                csv_cell(phase),
                csv_cell(status),
                *([csv_cell(row.pdf_file)] if with_files else []),
            ]
        )
    # The byte order mark: without it Excel reads the accents as other letters.
    return buf.getvalue().encode("utf-8-sig")


_RIS_TYPES: Final = frozenset(
    [
        "ABST",
        "ADVS",
        "AGGR",
        "ANCIENT",
        "ART",
        "BILL",
        "BLOG",
        "BOOK",
        "CASE",
        "CHAP",
        "CHART",
        "CLSWK",
        "COMP",
        "CONF",
        "CPAPER",
        "CTLG",
        "DATA",
        "DBASE",
        "DICT",
        "EBOOK",
        "ECHAP",
        "EDBOOK",
        "EJOUR",
        "ELEC",
        "ENCYC",
        "EQUA",
        "FIGURE",
        "GEN",
        "GOVDOC",
        "GRANT",
        "HEAR",
        "ICOMM",
        "INPR",
        "JFULL",
        "JOUR",
        "LEGAL",
        "MANSCPT",
        "MAP",
        "MGZN",
        "MPCT",
        "MULTI",
        "MUSIC",
        "NEWS",
        "PAMP",
        "PAT",
        "PCOMM",
        "RPRT",
        "SER",
        "SLIDE",
        "SOUND",
        "STAND",
        "STAT",
        "THES",
        "UNBILL",
        "UNPB",
        "VIDEO",
        "WEB",
    ]
)
#: The item types of Zotero, and PubMed's words for the same, that are no journal article.
_RIS_TYPE_OF: Final[Mapping[str, str]] = {
    "artwork": "ART",
    "audiorecording": "SOUND",
    "bill": "BILL",
    "blogpost": "BLOG",
    "book": "BOOK",
    "booksection": "CHAP",
    "case": "CASE",
    "computerprogram": "COMP",
    "conferencepaper": "CONF",
    "congress": "CONF",
    "dataset": "DATA",
    "dictionaryentry": "DICT",
    "document": "GEN",
    "encyclopediaarticle": "ENCYC",
    "film": "MPCT",
    "hearing": "HEAR",
    "magazinearticle": "MGZN",
    "manuscript": "UNPB",
    "map": "MAP",
    "newspaperarticle": "NEWS",
    "patent": "PAT",
    "preprint": "UNPB",
    "presentation": "SLIDE",
    "report": "RPRT",
    "standard": "STAND",
    "statute": "STAT",
    "technicalreport": "RPRT",
    "thesis": "THES",
    "academicdissertation": "THES",
    "videorecording": "VIDEO",
    "webpage": "ELEC",
}


def article_type(article: Article) -> str | None:
    """The type as its source gave it. An item of Zotero keeps it in the payload."""
    if article.article_type:
        return article.article_type
    payload: dict[str, Any] = article.source_payload or {}
    data = payload.get("data")
    item_type = data.get("itemType") if isinstance(data, dict) else None
    return item_type if isinstance(item_type, str) else None


def ris_type(article: Article) -> str:
    """The RIS type: a record of a RIS file keeps its own, and a study design that PubMed
    names as the type is a journal article. A study of a register is a page of its site."""
    stored = (article_type(article) or "").strip()
    if not stored and article.ingestion_source == "clinicaltrials":
        return "ELEC"
    if stored.upper() in _RIS_TYPES and stored == stored.upper():
        return stored
    return _RIS_TYPE_OF.get(re.sub(r"[^a-z]", "", stored.lower()), "JOUR")


_PAGE_RANGE = re.compile(r"([^\s,;–-]+)\s*[–-]+\s*([^\s,;–-]+)")


def _pages(pages: str | None) -> tuple[str | None, str | None]:
    """First and last page. PubMed shortens the last one: ``1204-8`` ends on 1208."""
    text = (pages or "").strip()
    found = _PAGE_RANGE.fullmatch(text)
    if found is None:
        return text or None, None
    first, last = found.groups()
    if first.isdigit() and last.isdigit() and len(last) < len(first):
        last = first[: -len(last)] + last
    return first, last


def build_ris(rows: Sequence[ExportedArticle]) -> bytes:
    lines: list[str] = []
    for row in rows:
        a = row.article
        first_page, last_page = _pages(a.pages)
        fields: list[tuple[str, object]] = [
            ("TY", ris_type(a)),
            ("TI", a.title or "Untitled"),
            *(("AU", author) for author in a.authors or []),
            ("PY", a.publication_year),
            ("JO", a.journal_title),
            ("VL", a.volume),
            ("IS", a.issue),
            ("SP", first_page),
            ("EP", last_page),
            *(("KW", keyword) for keyword in a.keywords or []),
            ("AB", a.abstract),
            ("DO", a.doi),
            ("AN", a.pmid),
            ("UR", a.url_landing),
            ("N1", _REMOVED_NOTE if row.removed_duplicate else None),
            ("L1", row.pdf_file),
        ]
        for tag, value in fields:
            # A value is one line: what follows a line break would be read as another tag.
            text = " ".join(str(value or "").split())
            if text:
                lines.append(f"{tag}  - {text}")
        lines.append("ER  - ")
    return "\r\n".join(lines).encode("utf-8")


def _xml(text: str) -> str:
    return escape(text, {'"': "&quot;"})


def build_rdf(rows: Sequence[ExportedArticle]) -> bytes:
    """Minimal RDF compatible with Zotero (Bibliontology-style)."""
    parts = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"',
        '  xmlns:dc="http://purl.org/dc/elements/1.1/"',
        '  xmlns:bibo="http://purl.org/ontology/bibo/">',
    ]
    for row in rows:
        a = row.article
        aid = a.id.hex
        parts.append(f'  <rdf:Description rdf:about="#{aid}">')
        parts.append('    <rdf:type rdf:resource="http://purl.org/ontology/bibo/AcademicArticle"/>')
        parts.append(f"    <dc:title>{_xml(a.title or '')}</dc:title>")
        for author in a.authors or []:
            if (author or "").strip():
                parts.append(f"    <dc:creator>{_xml(author.strip())}</dc:creator>")
        if a.journal_title:
            parts.append(f'    <bibo:Journal rdf:resource="#journal_{aid}"/>')
        if a.publication_year:
            parts.append(f"    <bibo:issued>{a.publication_year}</bibo:issued>")
        if a.abstract:
            parts.append(f"    <bibo:abstract>{_xml(a.abstract[:2000])}</bibo:abstract>")
        if a.doi:
            parts.append(f"    <bibo:doi>{_xml(a.doi)}</bibo:doi>")
        if row.removed_duplicate:
            parts.append(f"    <dc:description>{_REMOVED_NOTE}</dc:description>")
        parts.append("  </rdf:Description>")
    parts.append("</rdf:RDF>")
    return "\n".join(parts).encode("utf-8")
