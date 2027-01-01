"""Traffic-light tone of a rendered judgment label."""

import pytest

from app.services.exports.extraction.appraisal_summary import judgment_tone


@pytest.mark.parametrize(
    ("label", "tone"),
    [
        ("High", "high"),
        ("critical", "high"),
        ("Serious", "high"),
        ("Unclear", "unclear"),
        ("Some concerns", "unclear"),
        ("Moderate", "unclear"),
        ("Low", "low"),
        (None, "none"),
        ("", "none"),
        ("  ", "none"),
        ("Not reported", "none"),
        ("No information", "none"),
        ("Not applicable", "none"),
        ("Not evaluated", "none"),
        ("Brand new label", "unclear"),
    ],
)
def test_judgment_tone(label: str | None, tone: str) -> None:
    assert judgment_tone(label) == tone
