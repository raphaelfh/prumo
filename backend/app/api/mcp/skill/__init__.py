"""The guide on how to work in prumo, served as a skill
(`io.modelcontextprotocol/skills`): one ``SKILL.md``, the same for every
credential.

The extension is built here at import, before ``server.py`` builds the server
with ``extensions=[apps, skills]``. This module imports only the SDK, PyYAML and
the standard library, never ``app.api.mcp.server``. The digest, the size and the
served text all come from one read of the file's bytes, so they cannot differ.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import yaml
from mcp.server.context import ServerRequestContext
from mcp.server.extension import Extension, MethodBinding, ResourceBinding
from mcp.server.mcpserver.resources import TextResource
from mcp.shared.exceptions import MCPError
from mcp.types import INVALID_PARAMS, PaginatedRequestParams, RequestParams

SKILL_URI = "skill://prumo/SKILL.md"

_BYTES = Path(__file__).with_name("SKILL.md").read_bytes()
_TEXT = _BYTES.decode("utf-8")
_FRONTMATTER: dict[str, Any] = yaml.safe_load(_TEXT.split("---\n", 2)[1])
_SKILL: dict[str, Any] = {
    "uri": SKILL_URI,
    "frontmatter": _FRONTMATTER,
    "resources": [
        {
            "uri": SKILL_URI,
            "digest": f"sha256:{hashlib.sha256(_BYTES).hexdigest()}",
            "size": len(_BYTES),
        }
    ],
}
_PROTOCOL_VERSIONS = frozenset({"2026-07-28"})


def _complete(payload: dict[str, Any]) -> dict[str, Any]:
    return {"resultType": "complete", "ttlMs": 300_000, "cacheScope": "private", **payload}


class _GetSkillParams(RequestParams):
    uri: str


async def _list_skills(
    _ctx: ServerRequestContext[Any, Any], _params: PaginatedRequestParams
) -> dict[str, Any]:
    return _complete({"skills": [_SKILL]})


async def _get_skill(
    _ctx: ServerRequestContext[Any, Any], params: _GetSkillParams
) -> dict[str, Any]:
    if params.uri != SKILL_URI:
        raise MCPError(INVALID_PARAMS, f"Unknown skill: {params.uri}")
    return _complete({"skill": _SKILL})


class Skills(Extension):
    identifier = "io.modelcontextprotocol/skills"

    def resources(self) -> Sequence[ResourceBinding]:
        resource = TextResource(
            uri=SKILL_URI,
            name=_FRONTMATTER["name"],
            title="Working in prumo",
            description=_FRONTMATTER["description"],
            mime_type="text/markdown",
            text=_TEXT,
        )
        return (ResourceBinding(resource),)

    def methods(self) -> Sequence[MethodBinding]:
        return (
            MethodBinding("skills/list", PaginatedRequestParams, _list_skills, _PROTOCOL_VERSIONS),
            MethodBinding("skills/get", _GetSkillParams, _get_skill, _PROTOCOL_VERSIONS),
        )


skills = Skills()
