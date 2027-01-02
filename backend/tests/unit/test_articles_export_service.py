"""What the reference files of the Articles export hold, and how its parts are named."""

import csv
import io
import uuid
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from app.services.articles_export_service import _sanitize_folder_name, _screening_status
from app.services.exports.article_references import (
    ExportedArticle,
    build_csv,
    build_rdf,
    build_ris,
)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def make_article(
    *,
    title: str = "Test Article",
    authors: list[str] | None = None,
    publication_year: int | None = 2024,
    journal_title: str | None = "Nature",
    doi: str | None = "10.1234/test",
    pmid: str | None = "12345678",
    keywords: list[str] | None = None,
    abstract: str | None = "Test abstract",
    volume: str | None = None,
    issue: str | None = None,
    pages: str | None = None,
    article_type: str | None = None,
    source_payload: dict | None = None,
    url_landing: str | None = None,
    ingestion_source: str | None = None,
    files: list | None = None,
) -> MagicMock:
    art = MagicMock()
    art.id = uuid.uuid4()
    art.title = title
    art.authors = authors or ["Smith, J", "Doe, A"]
    art.publication_year = publication_year
    art.journal_title = journal_title
    art.doi = doi
    art.pmid = pmid
    art.keywords = ["ml", "nlp"] if keywords is None else keywords
    art.abstract = abstract
    art.volume, art.issue, art.pages = volume, issue, pages
    art.article_type = article_type
    art.source_payload = source_payload
    art.url_landing, art.ingestion_source = url_landing, ingestion_source
    art.files = files or []
    return art


def _csv(*arts: MagicMock, **told: object) -> bytes:
    return build_csv([ExportedArticle(a, **told) for a in arts], with_files=False)


def _table(content: bytes) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(content.decode("utf-8-sig"))))


def _ris(*arts: MagicMock, **told: object) -> list[str]:
    return build_ris([ExportedArticle(a, **told) for a in arts]).decode().split("\r\n")


def _rdf(*arts: MagicMock, **told: object) -> bytes:
    return build_rdf([ExportedArticle(a, **told) for a in arts])


# ---------------------------------------------------------------------------
# _sanitize_folder_name
# ---------------------------------------------------------------------------


class TestSanitizeFolderName:
    def test_a_long_title_is_cut(self) -> None:
        aid = uuid.UUID("12345678-0000-0000-0000-000000000000")
        assert len(_sanitize_folder_name("word " * 60, aid)) <= 36 + 1 + 40

    def test_returns_id_prefix_and_sanitized_title(self) -> None:
        aid = uuid.UUID("12345678-0000-0000-0000-000000000000")
        result = _sanitize_folder_name("Hello World", aid)
        assert result == f"{aid}_Hello_World"

    def test_strips_invalid_chars(self) -> None:
        aid = uuid.UUID("12345678-0000-0000-0000-000000000000")
        result = _sanitize_folder_name('My<>:"/\\|?*Title', aid)
        assert "<" not in result and ">" not in result and ":" not in result

    def test_empty_title_falls_back_to_article(self) -> None:
        aid = uuid.UUID("12345678-0000-0000-0000-000000000000")
        result = _sanitize_folder_name("", aid)
        assert result == f"{aid}_article"

    def test_none_title_falls_back_to_article(self) -> None:
        aid = uuid.UUID("12345678-0000-0000-0000-000000000000")
        result = _sanitize_folder_name(None, aid)  # type: ignore[arg-type]
        assert result == f"{aid}_article"

    def test_collapses_whitespace_to_underscore(self) -> None:
        aid = uuid.UUID("12345678-0000-0000-0000-000000000000")
        result = _sanitize_folder_name("A  B   C", aid)
        assert "A_B_C" in result


# ---------------------------------------------------------------------------
# build_csv
# ---------------------------------------------------------------------------


class TestBuildCsv:
    def test_header_row_present(self) -> None:
        content = _csv()
        assert content.decode("utf-8-sig").startswith("title,authors,")

    def test_excel_reads_the_accents(self) -> None:
        content = _csv(make_article(title="Predição de risco"))
        assert content.startswith(b"\xef\xbb\xbf")
        assert "Predição de risco" in content.decode("utf-8-sig")

    def test_article_row_included(self) -> None:
        art = make_article(title="My Title", authors=["Alice", "Bob"])
        content = _csv(art)
        assert b"My Title" in content
        assert b"Alice; Bob" in content

    def test_missing_optional_fields_are_empty(self) -> None:
        art = make_article(
            doi=None,
            pmid=None,
            journal_title=None,
            keywords=None,
            abstract=None,
        )
        content = _csv(art)
        # Should not raise and header still present
        assert b"title" in content

    def test_newlines_in_abstract_replaced(self) -> None:
        art = make_article(abstract="line1\nline2")
        content = _csv(art)
        assert b"line1 line2" in content

    def test_text_that_looks_like_a_formula_stays_text(self) -> None:
        art = make_article(title='=HYPERLINK("http://x","y")')
        row = _csv(art).decode("utf-8-sig").splitlines()[1]
        assert row.startswith("\"'=HYPERLINK(")

    def test_a_range_is_no_date_to_excel(self) -> None:
        [row] = _table(_csv(make_article(pages="3-12", issue="3-4")))
        assert (row["pages"], row["issue"]) == ("3–12", "3–4")
        [row] = _table(_csv(make_article(pages="e10-x", issue="Suppl-A")))
        assert (row["pages"], row["issue"]) == ("e10-x", "Suppl-A")

    def test_multiple_articles(self) -> None:
        arts = [make_article(title=f"Article {i}") for i in range(5)]
        content = _csv(*arts)
        assert content.count(b"Article") == 5


# ---------------------------------------------------------------------------
# build_ris
# ---------------------------------------------------------------------------


class TestBuildRis:
    def test_a_reference_comes_back_with_its_details(self) -> None:
        art = make_article(
            title="Telemonitoring and\nreadmission",
            authors=["Alpha, A", "  ", "Beta, B"],
            volume="22",
            issue="3",
            pages="220-228",
            keywords=["heart failure", "telehealth"],
        )
        assert _ris(art) == [
            "TY  - JOUR",
            "TI  - Telemonitoring and readmission",
            "AU  - Alpha, A",
            "AU  - Beta, B",
            "PY  - 2024",
            "JO  - Nature",
            "VL  - 22",
            "IS  - 3",
            "SP  - 220",
            "EP  - 228",
            "KW  - heart failure",
            "KW  - telehealth",
            "AB  - Test abstract",
            "DO  - 10.1234/test",
            "AN  - 12345678",
            "ER  - ",
        ]

    def test_what_is_not_known_has_no_line(self) -> None:
        art = make_article(publication_year=None, doi=None, pages=None, keywords=[])
        tags = {line[:2] for line in _ris(art)}
        assert not tags & {"PY", "DO", "VL", "IS", "SP", "EP", "KW", "N1", "L1"}

    def test_abstract_exported_in_full(self) -> None:
        assert f"AB  - {'X' * 3000}" in _ris(make_article(abstract="X" * 3000))

    @pytest.mark.parametrize(
        ("pages", "lines"),
        [
            ("1204-8", ["SP  - 1204", "EP  - 1208"]),
            ("S12–S18", ["SP  - S12", "EP  - S18"]),
            ("e1021", ["SP  - e1021"]),
            ("100-5, 108", ["SP  - 100-5, 108"]),
        ],
    )
    def test_pages(self, pages: str, lines: list[str]) -> None:
        assert [x for x in _ris(make_article(pages=pages)) if x[:2] in ("SP", "EP")] == lines

    @pytest.mark.parametrize(
        ("stored", "payload", "ris"),
        [
            ("CONF", {}, "CONF"),
            ("conferencePaper", {}, "CONF"),
            ("bookSection", {}, "CHAP"),
            ("Randomized Controlled Trial", {}, "JOUR"),
            ("Journal Article", {}, "JOUR"),
            (None, {"data": {"itemType": "thesis"}}, "THES"),
            (None, {}, "JOUR"),
        ],
    )
    def test_type(self, stored: str | None, payload: dict, ris: str) -> None:
        art = make_article(article_type=stored, source_payload=payload)
        assert _ris(art)[0] == f"TY  - {ris}"

    def test_a_study_of_a_register_keeps_its_link(self) -> None:
        link = "https://clinicaltrials.gov/study/NCT01234567"
        study = make_article(journal_title=None, doi=None, pmid=None, url_landing=link)
        study.ingestion_source = "clinicaltrials"
        lines = _ris(study)
        assert lines[0] == "TY  - ELEC"
        assert f"UR  - {link}" in lines
        assert _table(_csv(study))[0]["url"] == link

    def test_a_removed_duplicate_says_so(self) -> None:
        assert "N1  - Removed in prumo as a duplicate." in _ris(
            make_article(), removed_duplicate=True
        )
        assert b"duplicate" not in _rdf(make_article())
        assert b"<dc:description>Removed in prumo as a duplicate." in _rdf(
            make_article(), removed_duplicate=True
        )


# ---------------------------------------------------------------------------
# build_rdf
# ---------------------------------------------------------------------------


class TestBuildRdf:
    def test_valid_xml_structure(self) -> None:
        art = make_article()
        content = _rdf(art)
        assert b"<?xml version" in content
        assert b"rdf:RDF" in content
        assert b"</rdf:RDF>" in content

    def test_article_id_in_rdf(self) -> None:
        art = make_article()
        content = _rdf(art)
        assert art.id.hex.encode() in content

    def test_escapes_special_chars_in_title(self) -> None:
        art = make_article(title="A & B < C")
        content = _rdf(art)
        assert b"&amp;" in content
        assert b"&lt;" in content

    def test_no_creator_for_empty_author(self) -> None:
        art = make_article(authors=["  "])
        content = _rdf(art)
        assert b"dc:creator" not in content


# ---------------------------------------------------------------------------
# _screening_status
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("row", "told"),
    [
        ({"status": "conflict"}, "conflict"),
        ({"status": "excluded", "outcome": "exclude", "outcome_kind": "ai"}, "excluded_by_ai"),
        ({"status": "included", "outcome": "include", "outcome_kind": "ai"}, "kept_by_ai"),
        ({"status": "to_screen", "held_as_duplicate": True}, "possible_duplicate"),
        ({"status": "excluded", "held_as_duplicate": True}, "excluded"),
        ({"status": "to_screen", "selected_elsewhere": True}, "selected_elsewhere"),
    ],
)
def test_screening_status(row: dict, told: str) -> None:
    base = {
        "outcome": None,
        "outcome_kind": None,
        "held_as_duplicate": False,
        "selected_elsewhere": False,
    }
    assert _screening_status(SimpleNamespace(**{**base, **row})) == told
