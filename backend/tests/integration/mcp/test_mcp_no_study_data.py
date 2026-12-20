"""The MCP surface gains no study data: no study tool, no study key on an article tool."""

import json

from app.schemas.mcp_articles import McpArticleDetail, McpArticleList
from tests.integration.conftest import SEED
from tests.integration.mcp.tool_calls import call_tool, structured

_STUDY_WORDS = ("stud", "overlap", "reconcil", "related")


def _mentions_study(key: str) -> bool:
    return any(word in key.lower() for word in _STUDY_WORDS)


async def test_no_mcp_tool_is_about_studies(mcp_client, pat_primary_read):
    async with mcp_client(pat_primary_read) as client:
        tools = (await client.list_tools()).tools
    assert not [t.name for t in tools if _mentions_study(t.name)]


async def test_article_tools_carry_no_study_key(mcp_client, pat_primary_rw):
    body = structured(
        await call_tool(
            mcp_client, pat_primary_rw, "list_articles", {"project_id": str(SEED.primary_project)}
        )
    )
    McpArticleList.model_validate(body)
    assert not _walk_keys(body, _mentions_study)
    assert not [name for name in McpArticleDetail.model_fields if _mentions_study(name)]
    assert not [name for name in McpArticleList.model_fields if _mentions_study(name)]


def _walk_keys(value, predicate) -> list[str]:
    found: list[str] = []
    if isinstance(value, dict):
        for key, inner in value.items():
            if predicate(key):
                found.append(key)
            found.extend(_walk_keys(inner, predicate))
    elif isinstance(value, list):
        for inner in value:
            found.extend(_walk_keys(inner, predicate))
    return found


def test_the_walker_sees_nested_keys():
    assert _walk_keys(json.loads('{"a": [{"study_id": 1}]}'), _mentions_study) == ["study_id"]
