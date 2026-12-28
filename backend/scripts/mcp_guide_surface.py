"""A hash of each MCP tool and prompt, so a change cannot skip the guide.

``app/api/mcp/skill/SKILL.md`` tells an agent how to use these tools. When one
changes, ``tests/integration/mcp/test_mcp_guide_current.py`` fails until this
command rewrites ``mcp_guide_surface.json``. Read the guide first::

    uv run python -m scripts.mcp_guide_surface
"""

from __future__ import annotations

import asyncio
import hashlib
import importlib
import json
from pathlib import Path
from typing import Any

from mcp.server import MCPServer

from app.api.mcp.server import mcp

BACKEND = Path(__file__).resolve().parents[1]
SURFACE_FILE = Path(__file__).with_suffix(".json")


def _digest(value: dict[str, Any]) -> str:
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


async def surface() -> dict[str, str]:
    """``tool:<name>`` / ``prompt:<name>`` to the hash of what a client is told."""
    # Importing registers every @agent_tool and @agent_prompt.
    importlib.import_module("app.api.mcp.tools")
    importlib.import_module("app.api.mcp.prompts")
    # The SDK's own lists: ours filter by the caller's scope.
    hashes = {
        f"tool:{tool.name}": _digest(
            {
                "name": tool.name,
                "title": tool.title,
                "description": tool.description,
                "input_schema": tool.input_schema,
            }
        )
        for tool in await MCPServer.list_tools(mcp)
    }
    for prompt in await MCPServer.list_prompts(mcp):
        hashes[f"prompt:{prompt.name}"] = _digest(
            {
                "name": prompt.name,
                "title": prompt.title,
                "description": prompt.description,
                "arguments": [a.model_dump(mode="json") for a in prompt.arguments or []],
            }
        )
    return hashes


def changes(old: dict[str, str], new: dict[str, str]) -> dict[str, list[str]]:
    return {
        "added": sorted(new.keys() - old.keys()),
        "removed": sorted(old.keys() - new.keys()),
        "changed": sorted(name for name in old.keys() & new.keys() if old[name] != new[name]),
    }


def main() -> None:
    old = json.loads(SURFACE_FILE.read_text(encoding="utf-8")) if SURFACE_FILE.exists() else {}
    new = asyncio.run(surface())
    SURFACE_FILE.write_text(json.dumps(new, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    for kind, names in changes(old, new).items():
        for name in names:
            print(f"{kind}: {name}")


if __name__ == "__main__":
    main()
