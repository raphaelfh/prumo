import pytest

from app.services.screening_ai_quotes import verify_quote

TITLE = "Early warning scores in  emergency departments"
ABSTRACT = "We enrolled adults\nwith suspected sepsis and measured lactate."


@pytest.mark.parametrize(
    ("quote", "expected"),
    [
        ("adults with suspected sepsis", True),  # newline in the source, one space in the quote
        ("Early warning scores in emergency departments", True),  # double space in the title
        ("measured lactate.", True),
        ("Adults with suspected sepsis", False),  # case-sensitive
        ("children", False),
        ("", False),
        ("   ", False),
        (None, False),
    ],
)
def test_verify_quote(quote: str | None, expected: bool) -> None:
    assert verify_quote(quote, title=TITLE, abstract=ABSTRACT) is expected


def test_quote_may_come_from_the_title_only() -> None:
    assert verify_quote("warning scores", title=TITLE, abstract=None) is True
