"""Where a query stands in the protocol's text, and the text after a save (pure rules)."""

from __future__ import annotations

import time

import pytest

from app.services.search.protocol_query import (
    MAX_SCANNED_CHARS,
    Placement,
    block_of,
    blocks_of,
    pick_query,
    protocol_text_after,
    same_query,
    stands_alone,
)


@pytest.mark.parametrize(
    ("text", "query", "expected"),
    [
        ("asthma", "asthma", (0, 6)),
        ("asthma\nnote", "asthma", (0, 6)),
        ("note\nasthma\nnote", "asthma", (5, 11)),
        ("note\nasthma", "asthma", (5, 11)),
        ("note\r\nasthma\r\nnote", "asthma", (6, 12)),
        ("severe asthma\nasthma attack", "asthma", None),
        ("asthma\n\nasthma", "asthma", None),
        ("severe asthma\nasthma", "asthma", (14, 20)),
        ("asthma\n\n", "", None),
        ("asthma\n \n", " ", None),
        ("asthma\nnote", "asthma\n", (0, 6)),
        ("asthma", "asthma\r\n", (0, 6)),
        ("asthma\n\n\nnote", "asthma\n", (0, 6)),
        ("note\nasthma\nnote", "\n\nasthma\n\n", (5, 11)),
        ("a\nb\na\nb\na", "a\nb\na", None),
        ("asthma\nAND child\r\nnote", "asthma\nAND child\n", (0, 16)),
        ("asthma\r\nx\nasthma", "asthma", None),
    ],
    ids=[
        "whole",
        "first",
        "middle",
        "last",
        "crlf",
        "inside-a-line",
        "twice",
        "twice-once-inside-a-line",
        "empty-query",
        "blank-query",
        "break-then-a-note",
        "break-removed",
        "break-and-blank-lines",
        "breaks-at-both-ends",
        "overlapping",
        "break-inside-stays",
        "twice-with-two-line-ends",
    ],
)
def test_block_of(text: str, query: str, expected: tuple[int, int] | None) -> None:
    assert block_of(text, query) == expected


@pytest.mark.parametrize(
    ("text", "queries", "expected"),
    [
        ("sepsis\n\nasthma", ["asthma", "sepsis"], 0),
        ("asthma\nAND child", ["asthma", "asthma\nAND child"], 1),
        ("asthma\nAND adult", ["asthma", "asthma\nAND child"], 0),
        ("asthma", ["asthma", "asthma"], 0),
        ("a\nb\nc", ["b", "a\nb", "a\nb\nc"], 2),
        ("only prose", ["asthma"], None),
        ("asthma", [], None),
        ("asthma\nnote", ["asthma\n", "asthma"], 0),
    ],
    ids=[
        "unrelated",
        "nested",
        "longer-absent",
        "same-twice",
        "three-levels",
        "none",
        "no-query",
        "same-but-for-a-break",
    ],
)
def test_pick_query(text: str, queries: list[str], expected: int | None) -> None:
    assert pick_query(blocks_of(text, queries)) == expected


@pytest.mark.parametrize(
    ("text", "held", "query", "placement", "longer", "expected"),
    [
        ("", None, "new", None, [], "new"),
        (" \n", "old", "new", None, [], "new"),
        ("old", "old", "new", None, [], "new"),
        ("prose", None, "new", "replace", [], "new"),
        ("prose", None, "new", "append", [], "prose\n\nPubMed strategy:\nnew"),
        ("prose", None, "new", None, [], None),
        ("old\n\nnew", "old", "new", None, [], None),
        ("old\n\nnew", "old", "new", "append", [], None),
        ("old\n\nnew", "old", "new", "replace", [], "new"),
        (
            "Current:\nQ2\n\nPrevious:\nQ1",
            "Q2",
            "Q3",
            None,
            ["Q1"],
            "Current:\nQ3\n\nPrevious:\nQ1",
        ),
        ("old\nAND child", "old", "asthma", None, ["asthma\nAND child"], None),
        (
            "old\nAND child",
            "old",
            "asthma",
            "append",
            ["asthma\nAND child"],
            "old\nAND child\n\nPubMed strategy:\nasthma",
        ),
        ("old\nAND child", "old", "asthma", "replace", ["asthma\nAND child"], "asthma"),
        ("", None, "new\n", None, [], "new"),
        ("old\nEmbase: x", "old\n", "new\n", None, [], "new\nEmbase: x"),
        ("old\n\n\nEmbase: x", "old\n", "new", None, [], "new\n\n\nEmbase: x"),
        ("prose", None, "\nnew\n", "append", [], "prose\n\nPubMed strategy:\nnew"),
        ("prose", None, "new\n", "replace", [], "new"),
    ],
    ids=[
        "empty",
        "blank",
        "block",
        "typed-replace",
        "typed-append",
        "typed-ask",
        "elsewhere-ask",
        "elsewhere-append",
        "elsewhere-replace",
        "older-query-stays",
        "completes-a-longer-ask",
        "completes-a-longer-append",
        "completes-a-longer-replace",
        "break-empty",
        "break-then-a-note",
        "break-removed-notes-after",
        "break-append",
        "break-replace",
    ],
)
def test_protocol_text_after(
    text: str,
    held: str | None,
    query: str,
    placement: Placement | None,
    longer: list[str],
    expected: str | None,
) -> None:
    assert protocol_text_after(text, held, query, placement, longer) == expected


@pytest.mark.parametrize(
    ("text", "others", "expected"),
    [
        ("asthma\n\nsepsis", ["sepsis"], True),
        ("asthma\n\nasthma", [], True),
        ("asthma\nAND child", ["asthma\nAND child"], False),
        ("asthma\nAND child\n\nasthma", ["asthma\nAND child"], True),
        (" asthma", [], False),
        ("asthma\nasthma\nend\nasthma", ["asthma\nasthma\nend"], True),
        ("asthma\nasthma\nend\nthe asthma", ["asthma\nasthma\nend"], False),
        ("asthma\nend", ["asthma\n"], True),
    ],
    ids=[
        "beside",
        "twice",
        "inside",
        "inside-and-beside",
        "other-spacing",
        "after-two-inside",
        "two-inside",
        "same-query",
    ],
)
def test_stands_alone(text: str, others: list[str], expected: bool) -> None:
    assert stands_alone(text, "asthma", blocks_of(text, others)) is expected


def test_only_the_query_block_changes() -> None:
    text = "Note.\n\nold\n\nEmbase:\n'x'/exp"

    after = protocol_text_after(text, "old", "new", None)

    assert after == "Note.\n\nnew\n\nEmbase:\n'x'/exp"


@pytest.mark.parametrize(
    ("one", "other", "same"),
    [("asthma\n", "asthma", True), ("\r\nasthma", "asthma", True), ("asthma ", "asthma", False)],
    ids=["after", "before", "space"],
)
def test_same_query(one: str, other: str, same: bool) -> None:
    assert same_query(one, other) is same


_PERIODIC = "a\n" * 24_999 + "a"


@pytest.mark.parametrize(
    "query",
    [_PERIODIC, "a", "b\n" + _PERIODIC[2:], _PERIODIC[:-1] + "b", "a\n" * 12_500 + "a"],
    ids=["whole-lines", "one-line", "differs-first", "differs-last", "half"],
)
def test_a_periodic_text_is_read_fast(query: str) -> None:
    """One slow call stops every request: the scan runs on the event loop."""
    text = "a\n" * (MAX_SCANNED_CHARS // 2)
    inside = _PERIODIC + "\nend"
    started = time.perf_counter()

    assert pick_query(blocks_of(text, [query] * 50)) is None
    stands_alone(text, query, [None])
    stands_alone(inside, query, blocks_of(inside, [inside] * 50))
    protocol_text_after(text, query, query, "append", [query] * 50)

    assert time.perf_counter() - started < 0.5


def test_a_text_over_the_ceiling_is_typed() -> None:
    text = "asthma\n" + "x" * (MAX_SCANNED_CHARS - 7)

    assert block_of(text, "asthma") == (0, 6)
    assert block_of(text + "x", "asthma") is None
    assert stands_alone(text + "x", "asthma", []) is False
    assert protocol_text_after(text + "x", "asthma", "new", "append") is None
    assert protocol_text_after(text + "x", "asthma", "new", "replace") == "new"
