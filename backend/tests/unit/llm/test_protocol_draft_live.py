"""Opt-in: the evaluation texts sent to the default engine, for a person to read.

Run with: PRUMO_LLM_SMOKE=1 OPENAI_API_KEY=sk-... uv run pytest -m llm -s
It spends money. Never runs in CI (deselected by addopts; skipped without the env var)."""

import json
import os
from pathlib import Path

import pytest

pytestmark = [
    pytest.mark.llm,
    pytest.mark.skipif(
        not os.getenv("PRUMO_LLM_SMOKE"),
        reason="live LLM smoke test; set PRUMO_LLM_SMOKE=1 and OPENAI_API_KEY to run",
    ),
]

_FOLDER = Path(__file__).parents[2] / "fixtures" / "protocol_draft"
# ``gibberish`` has no topic: the right draft of it has no title.
_NAMES = sorted(path.stem for path in _FOLDER.glob("*.json") if path.stem != "gibberish")


@pytest.mark.parametrize("name", _NAMES)
async def test_live_draft(name: str):
    import pydantic_ai.models as pai_models
    from pydantic_ai import UsageLimits

    from app.core.config import settings
    from app.llm.extractor import CallOptions, extract_structured
    from app.llm.prompts import protocol_draft as prompt
    from app.llm.provider import build_model
    from app.services.protocol_draft_fields import accepted_values, output_model, source_of

    text = json.loads((_FOLDER / f"{name}.json").read_text(encoding="utf-8"))["text"]
    source = source_of(text)

    previous = pai_models.ALLOW_MODEL_REQUESTS
    pai_models.ALLOW_MODEL_REQUESTS = True
    try:
        output, usage = await extract_structured(
            output_model=output_model(source, prompt.FIELD_HINTS),
            system_prompt=prompt.system_prompt(source),
            user_prompt=prompt.render_user_prompt(text),
            model=build_model(settings.LLM_PROVIDER, settings.LLM_DEFAULT_MODEL),
            prompt_name=prompt.NAME,
            prompt_version=prompt.VERSION,
            usage_limits=UsageLimits(request_limit=3),
            options=CallOptions(max_output_tokens=20_000, timeout_seconds=240, private=True),
        )
    finally:
        pai_models.ALLOW_MODEL_REQUESTS = previous

    values, skipped = accepted_values(source, text, output)
    print(f"\n=== {name} ({source}, {settings.LLM_DEFAULT_MODEL}) ===")
    print(json.dumps(values, ensure_ascii=False, indent=2))
    print(f"skipped: {[(s.key, s.reason) for s in skipped]}")
    print(f"tokens: {usage.prompt_tokens} in, {usage.completion_tokens} out")

    assert values.get("review_title")
