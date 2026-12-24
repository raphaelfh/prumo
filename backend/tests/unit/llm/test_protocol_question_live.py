"""Opt-in: the question fixtures' texts sent to the default engine, for a person to read.

Run with: PRUMO_LLM_SMOKE=1 OPENAI_API_KEY=sk-... uv run pytest -m llm -s
It spends money. Never runs in CI (deselected by addopts; skipped without the env var)."""

import json
import os
import re
from pathlib import Path

import pytest

pytestmark = [
    pytest.mark.llm,
    pytest.mark.skipif(
        not os.getenv("PRUMO_LLM_SMOKE"),
        reason="live LLM smoke test; set PRUMO_LLM_SMOKE=1 and OPENAI_API_KEY to run",
    ),
]

_FOLDER = Path(__file__).parents[2] / "fixtures" / "protocol_question"
# ``one_usable`` is about a poor reply, not about its text.
_NAMES = sorted(path.stem for path in _FOLDER.glob("*.json") if path.stem != "one_usable")

# Common words the other language does not have: a rough sign of which one was answered in.
_ENGLISH = {"the", "of", "and", "is", "in", "with", "you", "that", "whether", "how"}
_PORTUGUESE = {"de", "em", "que", "os", "com", "se", "da", "do", "você", "como"}


@pytest.mark.parametrize("name", _NAMES)
async def test_live_question(name: str):
    import pydantic_ai.models as pai_models
    from pydantic_ai import UsageLimits

    from app.core.config import settings
    from app.llm.extractor import CallOptions, extract_structured
    from app.llm.prompts import protocol_question as prompt
    from app.llm.provider import build_model
    from app.services.protocol_draft_question import QuestionReply, read_reply

    fixture = json.loads((_FOLDER / f"{name}.json").read_text(encoding="utf-8"))

    previous = pai_models.ALLOW_MODEL_REQUESTS
    pai_models.ALLOW_MODEL_REQUESTS = True
    try:
        reply, usage = await extract_structured(
            output_model=QuestionReply,
            system_prompt=prompt.system_prompt(),
            user_prompt=prompt.render_user_prompt(fixture["text"]),
            model=build_model(settings.LLM_PROVIDER, settings.LLM_DEFAULT_MODEL),
            prompt_name=prompt.NAME,
            prompt_version=prompt.VERSION,
            usage_limits=UsageLimits(request_limit=2, total_tokens_limit=30_000),
            options=CallOptions(
                max_output_tokens=6_000,
                timeout_seconds=30,
                private=True,
                sdk_retries=False,
                complete_only=True,
                effort=settings.PROTOCOL_DRAFT_EFFORT,
            ),
        )
    finally:
        pai_models.ALLOW_MODEL_REQUESTS = previous

    ending, candidates = read_reply(reply)
    print(f"\n=== {name} ({settings.LLM_DEFAULT_MODEL}): {ending} ===")
    print(json.dumps([c.model_dump() for c in candidates], ensure_ascii=False, indent=2))
    print(f"tokens: {usage.prompt_tokens} in, {usage.completion_tokens} out")

    assert ending == fixture["expect"]["ending"]
    if ending == "vague":
        assert 2 <= len(candidates) <= 3
        written = " ".join(f"{c.question} {c.choose_if} {c.assumes}" for c in candidates)
        words = re.findall(r"\w+", written.casefold())
        english = sum(word in _ENGLISH for word in words)
        portuguese = sum(word in _PORTUGUESE for word in words)
        if name.endswith("_in_portuguese"):
            assert portuguese > english
        else:
            assert english > portuguese
