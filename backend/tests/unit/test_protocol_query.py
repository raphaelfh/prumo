"""Where a query stands in the protocol's text, and the text after a save (pure rules)."""

from __future__ import annotations

import pytest

from app.services.search.protocol_query import (
    Placement,
    block_of,
    pick_query,
    protocol_text_after,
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
    ],
    ids=["unrelated", "nested", "longer-absent", "same-twice", "three-levels", "none", "no-query"],
)
def test_pick_query(text: str, queries: list[str], expected: int | None) -> None:
    assert pick_query(text, queries) == expected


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
    ],
    ids=["beside", "twice", "inside", "inside-and-beside", "other-spacing"],
)
def test_stands_alone(text: str, others: list[str], expected: bool) -> None:
    assert stands_alone(text, "asthma", others) is expected


def test_only_the_query_block_changes() -> None:
    text = "Note.\n\nold\n\nEmbase:\n'x'/exp"

    after = protocol_text_after(text, "old", "new", None)

    assert after == "Note.\n\nnew\n\nEmbase:\n'x'/exp"
