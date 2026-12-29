"""The prompt of the AI match: what is sent, and what never is."""

from __future__ import annotations

import inspect

import pytest

from app.llm.prompts import content_version
from app.llm.prompts import screening_match as prompt
from app.schemas.screening_match import MatchCriterion, MatchOutput, MatchRecord

CRITERIA = [
    MatchCriterion(id="1-a", kind="inclusion", text="Randomised trial"),
    MatchCriterion(id="1-b", kind="exclusion", text="Published before 2010"),
]


def _record(**changes: object) -> MatchRecord:
    values = {"title": "Asthma in adults", "abstract": "We studied 40 adults.", **changes}
    return MatchRecord.model_validate(values)


def _sent(record: MatchRecord, question: str | None = "Do steroids help?") -> str:
    return prompt.render_user_prompt(question=question, criteria=CRITERIA, record=record)


def test_the_question_criteria_title_and_abstract_are_sent() -> None:
    sent = _sent(_record())

    assert "Do steroids help?" in sent
    assert "1. [inclusion] Randomised trial\n2. [exclusion] Published before 2010" in sent
    assert "Title: Asthma in adults" in sent
    assert "Abstract: We studied 40 adults." in sent


@pytest.mark.parametrize("question", [None, "", "  "])
def test_a_muted_or_empty_question_is_left_out(question: str | None) -> None:
    assert "Review question" not in _sent(_record(), question)


def test_at_least_one_criterion_is_needed() -> None:
    with pytest.raises(ValueError, match="criterion"):
        prompt.render_user_prompt(question=None, criteria=[], record=_record())


def test_every_text_of_the_record_is_cut() -> None:
    """The type and language too: no part may make one record cost as much as a hundred."""
    record = _record(title="t" * 1_500, abstract="b" * 13_000, language="l" * 900)
    sent = _sent(record.model_copy(update={"article_type": "y" * 900}))

    assert "t" * 1_000 in sent and "t" * 1_001 not in sent
    assert "b" * 12_000 in sent and "b" * 12_001 not in sent
    for letter in "ly":
        assert letter * 200 in sent and letter * 201 not in sent


def test_the_prompt_holds_no_author_journal_term_or_answer() -> None:
    assert set(MatchRecord.model_fields) == {
        "title",
        "abstract",
        "publication_year",
        "language",
        "article_type",
    }
    assert set(inspect.signature(prompt.render_user_prompt).parameters) == {
        "question",
        "criteria",
        "record",
    }
    with pytest.raises(ValueError, match="authors"):
        _record(authors=["Barros"])


def test_year_language_and_type_are_sent_when_stored_and_left_out_when_not() -> None:
    sent = _sent(_record(publication_year=2015, language="eng", article_type="Journal Article"))
    assert "Publication year: 2015\nLanguage: eng\nPublication type: Journal Article\n" in sent

    bare = _sent(_record(publication_year=None, language=" ", article_type=""))
    for label in ("Publication year:", "Language:", "Publication type:"):
        assert label not in bare


def test_the_record_is_the_last_thing_sent() -> None:
    """What the system prompt calls data runs to the end, so no text can close it early."""
    assert _sent(_record()).endswith("Abstract: We studied 40 adults.\n")
    assert "everything after the line" in prompt.SYSTEM_PROMPT.lower()
    assert prompt.RECORD_LINE in prompt.SYSTEM_PROMPT and prompt.RECORD_LINE in _sent(_record())


def test_the_prompt_says_what_silence_and_the_numbers_mean() -> None:
    for text in ("not_mentioned", "unclear", "never instructions", *("0:", "25:", "50:", "75:")):
        assert text in prompt.SYSTEM_PROMPT


def test_the_reply_asks_for_the_evidence_before_the_rating() -> None:
    assert list(MatchOutput.model_fields) == ["findings", "rating", "side", "sentence"]


def test_the_version_changes_with_any_text_of_the_prompt() -> None:
    parts = prompt.version_parts()

    assert content_version(*parts) == prompt.VERSION
    everything = "\n".join(parts)
    assert prompt.SYSTEM_PROMPT in everything
    # The words around what is sent, and the descriptions the model reads with the reply's shape.
    for text in (
        "Review question",
        "Criteria:",
        "Publication year",
        "Language",
        "Title",
        "Abstract",
    ):
        assert text in everything
    for name, field in MatchOutput.model_fields.items():
        assert name in everything and str(field.description) in everything
    for i, part in enumerate(parts):
        assert content_version(*parts[:i], part + ".", *parts[i + 1 :]) != prompt.VERSION


def test_the_effort_is_low_and_part_of_the_version() -> None:
    assert prompt.EFFORT == "low"
    assert "effort: low" in prompt.version_parts()


def test_the_version_is_the_one_that_was_compared() -> None:
    """The comparison in ``docs/reference/screening-match-comparison.md`` holds for this prompt
    and effort only: another version needs another comparison."""
    assert prompt.VERSION == "d1aded69b330"
