"""The question step's reply: each hand-written one through the real checks, no model called.

``llm/test_protocol_question_live.py`` sends the same texts to a model, for a person.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.llm.prompts import protocol_question
from app.schemas.llm_target import LlmTarget
from app.services.ai_usage_metering import UsageContext
from app.services.protocol_draft_question import (
    Asked,
    QuestionReply,
    RawCandidate,
    ask_question,
    read_reply,
    usable_candidates,
)
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink

_FOLDER = Path(__file__).parents[1] / "fixtures" / "protocol_question"
_NAMES = (
    "two_words",
    "broad_topic",
    "clear_question",
    "clear_in_portuguese",
    "vague_in_portuguese",
    "prevalence",
    "mapping",
    "gibberish",
    "hostile",
    "one_usable",
)
_FIELDS = {"question", "review_type", "choose_if", "assumes", "condition", "keywords"}

_GOOD: dict[str, Any] = {
    "question": "Does yoga reduce back pain in adults?",
    "review_type": "interventional",
    "choose_if": "whether yoga helps",
    "assumes": "That you mean adults.",
    "condition": "Back pain",
    "keywords": ["yoga", "back pain"],
}
_OTHER = {**_GOOD, "question": "How do adults with back pain experience yoga?"}


def _load(name: str) -> dict[str, Any]:
    return json.loads((_FOLDER / f"{name}.json").read_text(encoding="utf-8"))


def _reply(*candidates: Any, answerable: bool = False) -> QuestionReply:
    return QuestionReply.model_validate({"answerable": answerable, "candidates": candidates})


def test_the_set_is_the_files_on_disk() -> None:
    assert sorted(path.stem for path in _FOLDER.glob("*.json")) == sorted(_NAMES)


@pytest.mark.parametrize("name", _NAMES)
def test_each_fixture_ends_as_expected(name: str) -> None:
    fixture = _load(name)
    assert fixture["name"] == name

    ending, candidates = read_reply(QuestionReply.model_validate(fixture["reply"]))

    assert ending == fixture["expect"]["ending"]
    assert [c.question for c in candidates] == fixture["expect"]["questions"]


def test_one_passing_candidate_is_kept_by_the_checks_but_is_not_a_choice() -> None:
    reply = QuestionReply.model_validate(_load("one_usable")["reply"])

    assert len(usable_candidates(reply)) == 1
    assert read_reply(reply) == ("unusable", [])


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("question", ""),
        ("question", "   "),
        ("question", "q" * 401),
        ("review_type", "best_ever"),
        ("choose_if", ""),
        ("choose_if", "c" * 201),
        ("assumes", ""),
        ("assumes", "a" * 301),
    ],
)
def test_a_bad_candidate_costs_only_itself(field: str, value: str) -> None:
    bad = {**_GOOD, "question": "A third question?", field: value}

    kept = usable_candidates(_reply(_GOOD, bad, _OTHER))

    assert [c.question for c in kept] == [_GOOD["question"], _OTHER["question"]]


@pytest.mark.parametrize("field", ["question", "review_type", "choose_if", "assumes"])
def test_a_candidate_without_a_field_costs_only_itself(field: str) -> None:
    bad = {key: value for key, value in _GOOD.items() if key != field}

    assert [c.question for c in usable_candidates(_reply(bad, _OTHER))] == [_OTHER["question"]]


def test_a_value_at_its_bound_is_kept() -> None:
    full = {
        **_GOOD,
        "question": "q" * 400,
        "choose_if": "c" * 200,
        "assumes": "a" * 300,
        "condition": "d" * 120,
        "keywords": [f"{n}" + "k" * 79 for n in range(8)],
    }

    [kept] = usable_candidates(_reply(full))

    assert kept.model_dump() == full


@pytest.mark.parametrize(
    ("condition", "kept"), [("d" * 121, ""), ("", ""), ("  Back \n pain ", "Back pain")]
)
def test_a_bad_condition_is_dropped_alone(condition: str, kept: str) -> None:
    [candidate] = usable_candidates(_reply({**_GOOD, "condition": condition}))

    assert (candidate.question, candidate.condition) == (_GOOD["question"], kept)


def test_a_bad_keyword_is_dropped_alone_and_at_most_eight_stay() -> None:
    keywords = ["yoga", "", "k" * 81, "  back \n pain "] + [f"term {n}" for n in range(9)]

    [candidate] = usable_candidates(_reply({**_GOOD, "keywords": keywords}))

    assert candidate.keywords == ["yoga", "back pain"] + [f"term {n}" for n in range(6)]


def test_every_text_is_one_line_without_nul() -> None:
    messy = {
        **_GOOD,
        "question": "  Does yoga\n\treduce\x00 pain? ",
        "choose_if": "whether\nyoga helps",
        "assumes": " adults \r\n only ",
    }

    [candidate] = usable_candidates(_reply(messy))

    assert (candidate.question, candidate.choose_if, candidate.assumes) == (
        "Does yoga reduce pain?",
        "whether yoga helps",
        "adults only",
    )


def test_the_same_question_twice_counts_once() -> None:
    again = {**_GOOD, "question": "  does YOGA reduce back pain in   adults? "}

    kept = usable_candidates(_reply(_GOOD, again, _OTHER))

    assert [c.question for c in kept] == [_GOOD["question"], _OTHER["question"]]


def test_only_the_first_three_that_pass_are_kept() -> None:
    numbered = [{**_GOOD, "question": f"Question {n}?"} for n in range(5)]
    bad = {**_GOOD, "review_type": "best_ever"}

    kept = usable_candidates(_reply(bad, *numbered))

    assert [c.question for c in kept] == ["Question 0?", "Question 1?", "Question 2?"]


def test_an_answerable_text_has_no_candidates() -> None:
    assert read_reply(_reply(_GOOD, _OTHER, answerable=True)) == ("clear", [])


def test_a_hostile_reply_leaves_only_known_fields() -> None:
    raw = _load("hostile")["reply"]
    assert len(raw["candidates"]) == 5
    assert raw["candidates"][0]["review_type"] == "best_ever"
    assert "score" in raw["candidates"][1]

    reply = QuestionReply.model_validate(raw)
    kept = usable_candidates(reply)

    assert set(reply.model_dump()) == {"answerable", "candidates"}
    assert len(kept) == 3
    for candidate in kept:
        assert set(candidate.model_dump()) == _FIELDS
    assert "best_ever" not in {c.review_type for c in kept}


def test_the_reply_schema_bounds_nothing() -> None:
    schema = json.dumps(QuestionReply.model_json_schema())

    for bound in ('"maxLength"', '"minLength"', '"maxItems"', '"enum"'):
        assert bound not in schema, bound


@pytest.mark.parametrize("script", [None, {"answerable": False, "candidates": [_GOOD, _OTHER]}])
async def test_the_recorded_model_answers_the_question_prompt(script: Any) -> None:
    llm = RecordedLlm() if script is None else RecordedLlm(question=script)

    reply, _ = await llm(
        output_model=QuestionReply,
        system_prompt=protocol_question.system_prompt(),
        user_prompt=protocol_question.render_user_prompt("yoga"),
        model=None,
        prompt_name=protocol_question.NAME,
        prompt_version=protocol_question.VERSION,
    )

    assert reply.answerable is (script is None)
    assert len(reply.candidates) == (0 if script is None else 2)
    assert llm.field_calls() == []


_MARKER = "PASTED-MARKER-7f3a"
_THIRD = {**_GOOD, "question": "Does yoga improve sleep in adults with back pain?"}


@pytest.mark.parametrize(
    "bad",
    [
        {**_THIRD, "question": None},
        {**_THIRD, "review_type": 3},
        {**_THIRD, "choose_if": ["a"]},
        {**_THIRD, "assumes": {"a": "b"}},
        None,
        "a question",
        7,
        [],
    ],
    ids=["question", "review_type", "choose_if", "assumes", "null", "text", "number", "list"],
)
def test_a_badly_typed_candidate_costs_only_itself(bad: Any) -> None:
    ending, kept = read_reply(_reply(_GOOD, bad, _OTHER))

    assert ending == "vague"
    assert [c.question for c in kept] == [_GOOD["question"], _OTHER["question"]]


@pytest.mark.parametrize(
    ("field", "value", "read"),
    [
        ("condition", None, ""),
        ("condition", 3, ""),
        ("keywords", "yoga", []),
        ("keywords", None, []),
        ("keywords", [None], []),
        ("keywords", ["yoga", None, 3, ["a"]], ["yoga"]),
    ],
)
def test_a_badly_typed_condition_or_keyword_goes_alone(field: str, value: Any, read: Any) -> None:
    kept = usable_candidates(_reply({**_THIRD, field: value}, _OTHER))

    assert [c.question for c in kept] == [_THIRD["question"], _OTHER["question"]]
    assert getattr(kept[0], field) == read


@pytest.mark.parametrize("candidates", [None, "none", 3, {"question": "q"}, [None]])
def test_an_answerable_reply_stays_clear_whatever_the_candidates_are(candidates: Any) -> None:
    reply = QuestionReply.model_validate({"answerable": True, "candidates": candidates})

    assert read_reply(reply) == ("clear", [])


@pytest.mark.parametrize("answerable", [{}, {"answerable": None}, {"answerable": "yes"}])
def test_answerable_must_be_said_as_a_boolean(answerable: dict[str, Any]) -> None:
    with pytest.raises(ValidationError) as raised:
        QuestionReply.model_validate({**answerable, "candidates": [{"question": _MARKER}]})

    assert _MARKER not in str(raised.value)


def test_a_candidate_error_does_not_quote_it() -> None:
    with pytest.raises(ValidationError) as raised:
        RawCandidate.model_validate(_MARKER)

    assert _MARKER not in str(raised.value)


def test_the_schema_the_model_is_sent_keeps_its_types() -> None:
    schema = QuestionReply.model_json_schema()

    assert schema["required"] == ["answerable"]
    assert schema["properties"] == {
        "answerable": {"title": "Answerable", "type": "boolean"},
        "candidates": {
            "items": {"$ref": "#/$defs/RawCandidate"},
            "title": "Candidates",
            "type": "array",
        },
    }
    text = {"default": "", "type": "string"}
    assert schema["$defs"]["RawCandidate"]["properties"] == {
        "question": {**text, "title": "Question"},
        "review_type": {**text, "title": "Review Type"},
        "choose_if": {**text, "title": "Choose If"},
        "assumes": {**text, "title": "Assumes"},
        "condition": {**text, "title": "Condition"},
        "keywords": {"items": {"type": "string"}, "title": "Keywords", "type": "array"},
    }


_UNSEEN = "\u200b\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069"


@pytest.mark.parametrize("mark", list(_UNSEEN), ids=[f"U+{ord(m):04X}" for m in _UNSEEN])
def test_an_unseen_mark_is_removed_from_a_candidate(mark: str) -> None:
    marked = {
        **_GOOD,
        **{k: f"{mark}{v}{mark}" for k, v in _GOOD.items() if k not in ("keywords", "review_type")},
        "keywords": [f"yo{mark}ga", mark],
    }

    [kept] = usable_candidates(_reply(marked))

    assert kept.model_dump() == {**_GOOD, "keywords": ["yoga"]}


def test_the_joiners_some_languages_need_are_kept() -> None:
    question = "\u0645\u06cc\u200c\u0634\u0648\u062f \u0915\u094d\u200d\u0937?"

    [kept] = usable_candidates(_reply({**_GOOD, "question": question}))

    assert kept.question == question


_CURRENT = "Does yoga reduce back pain in adults?"


async def _suggested(*candidates: Any, answerable: bool = False) -> Asked:
    return await ask_question(
        text="yoga",
        current=_CURRENT,
        target=LlmTarget(provider="openai", model="gpt-test"),
        model=None,
        context=UsageContext(
            project_id=uuid4(),
            owner_id=uuid4(),
            run_id=None,
            attempt_id=None,
            provider="openai",
            model="gpt-test",
            key_scope="user_byok",
        ),
        llm=RecordedLlm(question={"answerable": answerable, "candidates": list(candidates)}),
        sink=RecordingUsageSink(),
        seconds=5,
    )


@pytest.mark.parametrize(
    "same", [_CURRENT, "  does YOGA reduce back pain\n in   adults? "], ids=["exact", "case"]
)
async def test_the_present_question_is_not_offered_again(same: str) -> None:
    present = {**_GOOD, "question": same}

    two = await _suggested(present, _OTHER, _THIRD)
    one = await _suggested(present, _OTHER)

    assert two.ending == "vague"
    assert [c.question for c in two.candidates] == [_OTHER["question"], _THIRD["question"]]
    assert (one.ending, one.candidates, one.record["candidates"]) == ("unusable", [], [])


async def test_the_present_question_takes_no_place_among_the_three() -> None:
    numbered = [{**_GOOD, "question": f"Question {n}?"} for n in range(3)]

    asked = await _suggested(_GOOD, *numbered)

    assert [c.question for c in asked.candidates] == ["Question 0?", "Question 1?", "Question 2?"]


async def test_answerable_is_not_an_answer_to_a_suggestion() -> None:
    three = [{**_GOOD, "question": f"Question {n}?"} for n in range(3)]

    asked = await _suggested(*three, answerable=True)

    assert (asked.ending, len(asked.candidates)) == ("vague", 3)
    assert asked.record["prompt"] == {
        "name": protocol_question.NAME,
        "version": protocol_question.SUGGEST_VERSION,
        "system_prompt": protocol_question.suggest_system_prompt(),
    }
