"""Prompt for the title/abstract pre-screen: one record against numbered criteria.

The model only PROPOSES; a human decides. It sees the review question, the
numbered protocol criteria and the title and abstract, nothing else (no
authors, journal or year), so the answer cannot lean on provenance. Output is
``StepOutput``: a verdict plus a verbatim quote per criterion and one overall
suggestion. The abstract is untrusted input: the output is schema-validated
only, nothing in it is ever executed or followed.
"""

from __future__ import annotations

from collections.abc import Sequence

from app.llm.prompts import content_version, render_review_question_section
from app.schemas.screening_ai import CriterionSnapshot

NAME = "screening_title_abstract"

#: Ceiling on the abstract that reaches the model (and is stored as ``input_text``).
#: A record whose abstract is longer is truncated, never skipped; the quote check
#: runs against the truncated text, i.e. exactly what was sent.
MAX_ABSTRACT_CHARS = 12_000

#: Ceiling on the title, for the same reason: a pathological title cannot blow the prompt.
MAX_TITLE_CHARS = 1_000

SYSTEM_PROMPT = (
    "You are a systematic-review screener. You only PROPOSE a decision; a human "
    "reviewer decides. For each numbered criterion answer 'met', 'not_met' or "
    "'unclear', with a verbatim quote from the title or abstract that supports a "
    "'met' or 'not_met' verdict (null when 'unclear'). For an exclusion criterion, "
    "'met' means the exclusion applies. Use 'unclear' rather than guess, and never "
    "invent text. Then give one overall suggestion: 'include' when every inclusion "
    "criterion is met and no exclusion criterion applies; 'exclude' when an exclusion "
    "criterion is met or an inclusion criterion is not met; 'maybe' when the text is "
    "insufficient to tell. Give a confidence between 0 and 1 and a reason of one or "
    "two sentences."
)

_USER_TEMPLATE = """{review_context_section}Criteria:
{criteria_list}

Record:
{input_text}
"""

VERSION = content_version(SYSTEM_PROMPT, _USER_TEMPLATE, render_review_question_section("x"))


def cap_abstract(abstract: str) -> str:
    """The abstract as sent: bounded by ``MAX_ABSTRACT_CHARS``."""
    return abstract[:MAX_ABSTRACT_CHARS]


def render_input_text(title: str, abstract: str) -> str:
    """The exact text stored as ``input_text`` and shown to the model as the record."""
    return f"{title[:MAX_TITLE_CHARS]}\n\n{cap_abstract(abstract)}"


def render_user_prompt(
    *,
    review_question: str | None,
    criteria: Sequence[CriterionSnapshot],
    title: str,
    abstract: str,
) -> str:
    return _USER_TEMPLATE.format(
        review_context_section=render_review_question_section(review_question),
        criteria_list="\n".join(f"{c.n}. [{c.kind}] {c.text}" for c in criteria),
        input_text=render_input_text(title, abstract),
    )
