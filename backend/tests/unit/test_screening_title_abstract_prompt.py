import pytest
from pydantic import ValidationError

from app.llm.pass_kinds import PASS_KIND_BY_PROMPT
from app.llm.prompts import screening_title_abstract as prompt
from app.schemas.screening_ai import CriterionSnapshot, RunPrompt, StepOutput

CRITERIA = [
    CriterionSnapshot(n=1, kind="inclusion", text="Adults"),
    CriterionSnapshot(n=2, kind="inclusion", text="Sepsis"),
    CriterionSnapshot(n=3, kind="exclusion", text="Animal study"),
]


def test_prompt_is_registered_as_the_screen_pass() -> None:
    assert PASS_KIND_BY_PROMPT[prompt.NAME] == "screen"


def test_version_is_a_content_hash_that_follows_the_prompt_text() -> None:
    assert len(prompt.VERSION) == 12
    assert prompt.content_version("other", prompt._USER_TEMPLATE) != prompt.VERSION


def test_run_prompt_demands_continuous_numbering_inclusion_first() -> None:
    base = {
        "name": prompt.NAME,
        "version": prompt.VERSION,
        "protocol_revision": 1,
        "review_question": "q",
        "system_prompt": prompt.SYSTEM_PROMPT,
    }
    RunPrompt(**base, criteria=CRITERIA)
    with pytest.raises(ValidationError):
        RunPrompt(**base, criteria=[CRITERIA[0], CRITERIA[2].model_copy(update={"n": 3})])
    with pytest.raises(ValidationError):
        RunPrompt(
            **base,
            criteria=[
                CRITERIA[2].model_copy(update={"n": 1}),
                CRITERIA[0].model_copy(update={"n": 2}),
            ],
        )


def test_step_output_bounds_confidence() -> None:
    ok = {"criteria": [], "suggestion": "maybe", "reason": "r"}
    StepOutput(**ok, confidence=1)
    with pytest.raises(ValidationError):
        StepOutput(**ok, confidence=1.2)
