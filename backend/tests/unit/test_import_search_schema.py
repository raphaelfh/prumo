"""What an import may say about its search, and what only the server says."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.schemas.article_import import RisImportRequest
from app.schemas.search_run import ImportSearch, SearchCorrection, SearchLog

NEW: dict[str, Any] = {"source": "embase", "searched_on": "2026-03-01"}
OTHER: dict[str, Any] = {**NEW, "source": "other", "source_label": "CINAHL", "kind": "database"}


def _today_plus(days: int) -> str:
    return (datetime.now(UTC).date() + timedelta(days=days)).isoformat()


@pytest.mark.parametrize(
    "body",
    [
        NEW,
        {**NEW, "query_text": "'heart failure'/exp"},
        {**NEW, "query_text": "x" * 50_000},
        {**NEW, "searched_on": _today_plus(1)},
        OTHER,
        {**OTHER, "source_label": "x" * 200, "kind": "register"},
        {"id": str(uuid4())},
        {"id": str(uuid4()), "source": "embase"},
        {**NEW, "reported_count": 1},
        {**NEW, "reported_count": 2_147_483_647},
    ],
)
def test_accepted(body: dict[str, Any]) -> None:
    ImportSearch.model_validate(body)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"source": "embase"},
        {"searched_on": "2026-03-01"},
        {**NEW, "source": "google"},
        {**NEW, "query_text": ""},
        {**NEW, "query_text": " \n "},
        {**NEW, "query_text": "x" * 50_001},
        {**NEW, "query_text": "a\x00b"},
        {**NEW, "query_text": "a\ud800b"},
        {**NEW, "source_label": "CINAHL"},
        {**NEW, "kind": "database"},
        {k: v for k, v in OTHER.items() if k != "source_label"},
        {k: v for k, v in OTHER.items() if k != "kind"},
        {**OTHER, "source_label": "  "},
        {**OTHER, "source_label": "x" * 201},
        {**OTHER, "source_label": "a\x00b"},
        {**OTHER, "kind": "website"},
        {"id": str(uuid4()), "searched_on": "2026-03-01"},
        {"id": str(uuid4()), "query_text": "q"},
        {"id": str(uuid4()), "source": "other", "source_label": "CINAHL"},
        {"id": str(uuid4()), "kind": "database"},
        {"id": str(uuid4()), "reported_count": 812},
        {**NEW, "reported_count": 0},
        {**NEW, "reported_count": 2_147_483_648},
    ],
)
def test_refused(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ImportSearch.model_validate(body)


def test_a_day_that_is_nowhere_yet_is_refused() -> None:
    # Not a parameter: those are made at collection, and a run can cross midnight UTC.
    with pytest.raises(ValidationError, match="searched_on"):
        ImportSearch.model_validate({**NEW, "searched_on": _today_plus(2)})
    with pytest.raises(ValidationError, match="searched_on"):
        SearchCorrection.model_validate({"searched_on": _today_plus(2)})


def test_the_label_is_trimmed_and_the_query_is_kept_as_it_is() -> None:
    search = ImportSearch.model_validate(
        {**OTHER, "source_label": "  CINAHL ", "query_text": " a\n AND b\n"}
    )

    assert (search.source_label, search.query_text) == ("CINAHL", " a\n AND b\n")


@pytest.mark.parametrize(
    "field",
    [
        "query_origin",
        "created_by",
        "withdrawn_at",
        "corrections",
        "source_detail",
        "strategy_snapshot",
        "found_ids",
        "project_id",
    ],
)
def test_forged_fields_are_refused(field: str) -> None:
    with pytest.raises(ValidationError, match=field):
        ImportSearch.model_validate({**NEW, field: None})


def test_a_search_comes_only_with_the_file() -> None:
    record = {"title": "t", "ris_fields": {}}
    file = {
        "name": "search.ris",
        "sha256": "a" * 64,
        "total_records": 1,
        "import_id": str(uuid4()),
    }
    first = {"records": [record], "first_index": 0, "file": file}
    later = {"records": [record], "first_index": 1, "sync_run_id": str(uuid4())}

    assert RisImportRequest.model_validate({**first, "search": NEW}).search is not None
    assert RisImportRequest.model_validate(first).search is None
    with pytest.raises(ValidationError, match="search"):
        RisImportRequest.model_validate({**later, "search": NEW})


@pytest.mark.parametrize(
    "body",
    [
        {"source": "scopus"},
        {"searched_on": _today_plus(1)},
        {"query_text": "x" * 50_000},
        {"query_text": None},
        {"platform": "x" * 200},
        {"limits_note": "x" * 2_000},
        {"reported_count": 0},
        {"reported_count": 2_147_483_647},
        {"source_label": None, "kind": None, "platform": None, "limits_note": None},
    ],
)
def test_a_correction_is_accepted(body: dict[str, Any]) -> None:
    assert SearchCorrection.model_validate(body).model_fields_set == set(body)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"source": None},
        {"source": "google"},
        {"searched_on": None},
        {"query_text": " \n "},
        {"query_text": "x" * 50_001},
        {"query_text": "a\x00b"},
        {"source_label": "  "},
        {"source_label": "x" * 201},
        {"source_label": "a\x00b"},
        {"kind": "website"},
        {"platform": " "},
        {"platform": "x" * 201},
        {"platform": "a\x00b"},
        {"limits_note": ""},
        {"limits_note": "x" * 2_001},
        {"limits_note": "a\x00b"},
        {"reported_count": -1},
        {"reported_count": 2_147_483_648},
    ],
)
def test_a_correction_is_refused(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SearchCorrection.model_validate(body)


@pytest.mark.parametrize(
    "body",
    [
        {"reported_count": 0},
        {"reported_count": 0, "query_text": "q"},
        {"not_imported_reason": "no export"},
        {"not_imported_reason": "no export", "reported_count": 1},
    ],
)
def test_a_log_is_accepted(body: dict[str, Any]) -> None:
    SearchLog.model_validate({**NEW, **body})


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"reported_count": 5},
        {"reported_count": 0, "not_imported_reason": "no export"},
        {"not_imported_reason": " "},
        {"not_imported_reason": "x" * 2_001},
        {"reported_count": 0, "found_ids": []},
        {"reported_count": 0, "run_here": True},
        {"reported_count": 0, "id": str(uuid4())},
    ],
)
def test_a_log_is_refused(body: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SearchLog.model_validate({**NEW, **body})
