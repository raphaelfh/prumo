"""The limits of a strategy written as the protocol's three text fields."""

from typing import Any

import pytest

from app.services.search.render.protocol_fields import limit_fields
from tests.integration.helpers.search_strategy import blocks, document, text_mode


def _limited(**limits: dict[str, Any]) -> dict[str, Any]:
    return blocks("sepsis", limits={name: {"reason": "why", **own} for name, own in limits.items()})


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (blocks("sepsis"), (None, None, None)),
        (_limited(humans={}, types={"types": ["Review"]}), (None, None, None)),
        (_limited(dates={"from_date": "2010-01-31"}), ("2010-01-31", None, None)),
        (_limited(dates={"to_date": "2020-02-01"}), (None, "2020-02-01", None)),
        (
            _limited(
                dates={"from_date": "2010-01-01", "to_date": "2020-12-31"},
                languages={"languages": ["english", "portuguese"]},
            ),
            ("2010-01-01", "2020-12-31", "English, Portuguese"),
        ),
        (text_mode("sepsis AND english[la]"), (None, None, None)),
    ],
    ids=["no-limits", "other-limits", "from-only", "to-only", "two-languages", "text"],
)
def test_limit_fields(raw: dict[str, Any], expected: tuple[str | None, ...]) -> None:
    fields = limit_fields(document(raw))

    assert fields.model_dump() == {
        "search_date_from": expected[0],
        "search_date_to": expected[1],
        "language_restrictions": expected[2],
    }
