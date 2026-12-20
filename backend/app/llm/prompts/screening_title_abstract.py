"""Prompt for the title/abstract pre-screen: one record against numbered criteria.

The model only PROPOSES; a human decides. It sees the review question, the
numbered protocol criteria and the title and abstract, nothing else (no
authors, journal or year), so the answer cannot lean on provenance. Output is
``StepOutput``: a verdict plus a verbatim quote per criterion and one overall
suggestion. The renderer and the quote check land with their first caller, the
runner.
"""

from __future__ import annotations

from app.llm.prompts import content_version, render_review_question_section

NAME = "screening_title_abstract"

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
