"""The guide (``app/api/mcp/skill/SKILL.md``) keeps up with the tools (spec G5).

``scripts/mcp_guide_surface.json`` records a hash of each registered tool and
prompt. A change to one fails here until somebody rewrites the file, which is
the moment to read the guide. A probe left registered by another test shows up
as an added name.
"""

from __future__ import annotations

import json
import re

import mcp_guide_surface
import pytest
from mcp_guide_surface import SURFACE_FILE, changes, surface

from app.api.mcp import server

_GUIDE = mcp_guide_surface.BACKEND / "app" / "api" / "mcp" / "skill" / "SKILL.md"
# Fields of a tool result that the guide tells the agent to read.
_RESULT_FIELDS = {"peer_values_hidden", "next_step", "next_cursor"}
_BACKTICKED = re.compile(r"`([^`\n]+)`")
_SNAKE = re.compile(r"\b\w*[A-Za-z0-9]_+[A-Za-z0-9]\w*")


def _unknown_names(guide: str, registered: set[str]) -> set[str]:
    named = set(_BACKTICKED.findall(guide)) | set(_SNAKE.findall(guide))
    return named - registered - _RESULT_FIELDS


async def test_guide_was_checked_after_the_last_change() -> None:
    changed = changes(json.loads(SURFACE_FILE.read_text(encoding="utf-8")), await surface())

    assert not any(changed.values()), (
        f"Tools or prompts changed: {changed}. Read app/api/mcp/skill/SKILL.md, fix it if "
        "needed, then run `uv run python -m scripts.mcp_guide_surface`."
    )


async def test_a_changed_description_is_noticed(monkeypatch: pytest.MonkeyPatch) -> None:
    before = await surface()
    tool = server.mcp._tool_manager.get_tool("list_projects")
    assert tool is not None
    monkeypatch.setattr(tool, "description", f"{tool.description} Changed.")

    assert changes(before, await surface()) == {
        "added": [],
        "removed": [],
        "changed": ["tool:list_projects"],
    }


async def test_a_changed_prompt_description_is_noticed(monkeypatch: pytest.MonkeyPatch) -> None:
    before = await surface()
    prompt = server.mcp._prompt_manager.get_prompt("run_ai_extraction")
    assert prompt is not None
    monkeypatch.setattr(prompt, "description", f"{prompt.description} Changed.")

    assert changes(before, await surface()) == {
        "added": [],
        "removed": [],
        "changed": ["prompt:run_ai_extraction"],
    }


async def test_guide_names_only_what_exists() -> None:
    registered = {key.split(":", 1)[1] for key in await surface()}

    assert _unknown_names(_GUIDE.read_text(encoding="utf-8"), registered) == set()


def test_a_made_up_name_in_the_guide_is_noticed() -> None:
    guide = "Call `get_project`, then `frobnicate`, then delete_everything (see next_cursor)."

    assert _unknown_names(guide, {"get_project"}) == {"frobnicate", "delete_everything"}


@pytest.mark.parametrize("name", ["get__article", "mcp__prumo__get_projct", "_get_projct"])
def test_a_misspelled_name_outside_backticks_is_noticed(name: str) -> None:
    assert _unknown_names(f"Call {name} first.", {"get_article", "get_project"}) == {name}
