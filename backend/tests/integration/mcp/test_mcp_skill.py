"""The guide served as a skill (``io.modelcontextprotocol/skills``): one
``SKILL.md``, listed, fetched and read with the same bytes, at 2026-07-28 only.

Requests are raw JSON-RPC: the SDK client has no ``skills/*`` calls."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

import yaml
from httpx import AsyncClient, Response

from app.api.mcp import server
from tests.integration.mcp.conftest import SeededPat
from tests.integration.mcp.rpc import INIT_PARAMS, rpc

_V = "2026-07-28"
_EXTENSION = "io.modelcontextprotocol/skills"
_URI = "skill://prumo/SKILL.md"
_FILE = Path(server.__file__).parent / "skill" / "SKILL.md"
_META = {
    "io.modelcontextprotocol/protocolVersion": _V,
    "io.modelcontextprotocol/clientInfo": {"name": "pytest", "version": "0"},
    "io.modelcontextprotocol/clientCapabilities": {},
}
_CACHE = {"resultType": "complete", "ttlMs": 300_000, "cacheScope": "private"}


async def _modern(
    client: AsyncClient,
    method: str,
    params: dict[str, Any] | None = None,
    pat: SeededPat | None = None,
) -> Response:
    params = params or {}
    headers = {"MCP-Protocol-Version": _V, "Mcp-Method": method}
    if method == "resources/read":
        headers["Mcp-Name"] = params["uri"]
    if pat is not None:
        headers.update(pat.headers)
    return await rpc(client, method, {**params, "_meta": _META}, headers=headers)


async def _result(
    client: AsyncClient, pat: SeededPat, method: str, params: dict[str, Any] | None = None
) -> dict[str, Any]:
    response = await _modern(client, method, params, pat)
    assert response.status_code == 200, response.text
    return response.json()["result"]


def _assert_cache_fields(result: dict[str, Any]) -> None:
    assert {key: result[key] for key in _CACHE} == _CACHE


async def test_discover_advertises_skills_and_resources(
    mcp_http_client: AsyncClient, pat_primary_read: SeededPat
) -> None:
    result = await _result(mcp_http_client, pat_primary_read, "server/discover")

    assert result["capabilities"]["extensions"][_EXTENSION] == {}
    assert "resources" in result["capabilities"]


async def test_list_get_and_read_agree(
    mcp_http_client: AsyncClient, pat_primary_read: SeededPat
) -> None:
    raw = _FILE.read_bytes()
    listed = await _result(mcp_http_client, pat_primary_read, "skills/list")
    got = await _result(mcp_http_client, pat_primary_read, "skills/get", {"uri": _URI})
    read = await _result(mcp_http_client, pat_primary_read, "resources/read", {"uri": _URI})

    assert len(listed["skills"]) == 1
    skill = listed["skills"][0]
    assert skill["uri"] == _URI
    assert skill["resources"] == [
        {"uri": _URI, "digest": f"sha256:{hashlib.sha256(raw).hexdigest()}", "size": len(raw)}
    ]
    assert got["skill"] == skill
    _assert_cache_fields(listed)
    _assert_cache_fields(got)
    # The SDK adds these on resources/read; Claude's contract requires them.
    assert {"resultType", "ttlMs", "cacheScope"} <= read.keys()

    assert len(read["contents"]) == 1
    content = read["contents"][0]
    assert content["mimeType"] == "text/markdown"
    assert content["text"].encode("utf-8") == raw

    # A cursor or a param the server does not know changes nothing.
    extra = await _result(
        mcp_http_client, pat_primary_read, "skills/list", {"cursor": "next", "other": 1}
    )
    assert extra["skills"] == listed["skills"]


async def test_frontmatter_is_the_file_s(
    mcp_http_client: AsyncClient, pat_primary_read: SeededPat
) -> None:
    opening, block, _body = _FILE.read_text(encoding="utf-8").split("---\n", 2)
    listed = await _result(mcp_http_client, pat_primary_read, "skills/list")
    skill = listed["skills"][0]

    assert opening == ""
    assert skill["frontmatter"] == yaml.safe_load(block)
    assert skill["frontmatter"]["name"] == "prumo"
    assert skill["uri"].split("/")[-2] == skill["frontmatter"]["name"]


async def test_unknown_uri_is_invalid_params(
    mcp_http_client: AsyncClient, pat_primary_read: SeededPat
) -> None:
    response = await _modern(
        mcp_http_client, "skills/get", {"uri": "skill://prumo/other.md"}, pat_primary_read
    )

    assert response.json()["error"]["code"] == -32602


async def test_older_protocol_has_no_skills_method(
    mcp_http_client: AsyncClient, pat_primary_read: SeededPat
) -> None:
    listed = await rpc(mcp_http_client, "skills/list", headers=pat_primary_read.headers)
    got = await rpc(mcp_http_client, "skills/get", {"uri": _URI}, headers=pat_primary_read.headers)
    initialized = await rpc(
        mcp_http_client, "initialize", INIT_PARAMS, headers=pat_primary_read.headers
    )

    assert listed.json()["error"]["code"] == -32601
    assert got.json()["error"]["code"] == -32601
    assert initialized.json()["result"]["instructions"] == server.INSTRUCTIONS


async def test_skills_need_a_token(mcp_http_client: AsyncClient) -> None:
    assert (await _modern(mcp_http_client, "skills/list")).status_code == 401
    assert (await _modern(mcp_http_client, "skills/get", {"uri": _URI})).status_code == 401


async def test_same_text_for_every_credential(
    mcp_http_client: AsyncClient,
    pat_primary_read: SeededPat,
    pat_primary_rw_ai_run: SeededPat,
) -> None:
    read_only = await _result(mcp_http_client, pat_primary_read, "skills/list")
    everything = await _result(mcp_http_client, pat_primary_rw_ai_run, "skills/list")

    assert read_only == everything


def test_guide_fits() -> None:
    assert len(_FILE.read_text(encoding="utf-8")) <= 8_000
