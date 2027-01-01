"""
Unit tests for ZoteroService.

Tests Zotero integration functionality:
- Credential encryption
- Communication with the Zotero API
- Attachment downloads
"""

import base64
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.zotero_service import ZoteroService


def _streaming_response(chunks, headers, counter=None):
    """Build a mock httpx streaming response whose ``aiter_bytes`` yields ``chunks``.

    ``counter['count']`` (when provided) is bumped per chunk consumed, so a test
    can assert the body was aborted early instead of fully buffered.
    """
    resp = MagicMock()
    resp.is_success = True
    resp.headers = headers

    async def _aiter():
        for chunk in chunks:
            if counter is not None:
                counter["count"] += 1
            yield chunk

    resp.aiter_bytes = _aiter
    return resp


def _wire_stream(mock_client, mock_response):
    """Wire ``patch('httpx.AsyncClient')`` so ``client.stream(...)`` yields the response."""
    stream_cm = MagicMock()
    stream_cm.__aenter__ = AsyncMock(return_value=mock_response)
    stream_cm.__aexit__ = AsyncMock(return_value=False)
    mock_client.return_value.__aenter__.return_value.stream = MagicMock(return_value=stream_cm)


@pytest.fixture
def mock_db():
    """Mock database session."""
    return AsyncMock(spec=AsyncSession)


@pytest.fixture
def mock_repo():
    """Mock do ZoteroIntegrationRepository."""
    mock = MagicMock()
    return mock


@pytest.fixture
def zotero_service(mock_db, mock_repo):
    """ZoteroService fixture with mocks."""
    with patch("app.services.zotero_service.ZoteroIntegrationRepository") as mock_repo_class:
        mock_repo_class.return_value = mock_repo
        service = ZoteroService(
            db=mock_db,
            user_id="test-user-id-123",
        )
        service._repo = mock_repo
        return service


class TestZoteroServiceEncryption:
    """Credential encryption tests."""

    def test_encrypt_decrypt_roundtrip(self, zotero_service):
        """Test that encrypt/decrypt works correctly."""
        original_text = "my-secret-api-key"

        encrypted = zotero_service._encrypt(original_text)
        decrypted = zotero_service._decrypt(encrypted)

        assert decrypted == original_text
        assert encrypted != original_text

    def test_fernet_is_cached(self, zotero_service):
        """Test that the Fernet instance is cached."""
        fernet1 = zotero_service.fernet
        fernet2 = zotero_service.fernet

        assert fernet1 is fernet2

    def test_different_users_get_different_keys(
        self,
        mock_db,
        mock_repo,  # noqa: ARG002
    ):
        """Test that different users get different keys."""
        with patch("app.services.zotero_service.ZoteroIntegrationRepository"):
            service1 = ZoteroService(db=mock_db, user_id="user-1")
            service2 = ZoteroService(db=mock_db, user_id="user-2")

        text = "same-text"
        encrypted1 = service1._encrypt(text)
        encrypted2 = service2._encrypt(text)

        assert encrypted1 != encrypted2


class TestZoteroServiceCredentials:
    """Credential management tests."""

    @pytest.mark.asyncio
    async def test_save_credentials_success(self, zotero_service, mock_repo):
        """Test saving credentials."""
        # Configure the mock to return the upsert data
        mock_integration = MagicMock()
        mock_integration.id = "integration-uuid"
        mock_repo.upsert = AsyncMock(return_value=mock_integration)

        result = await zotero_service.save_credentials(
            zotero_user_id="12345",
            api_key="zotero-api-key",
            library_type="user",
        )

        assert result["integration_id"] == "integration-uuid"
        mock_repo.upsert.assert_called_once()

    @pytest.mark.asyncio
    async def test_save_credentials_invalid_library_type(self, zotero_service):
        """Test error with an invalid library_type."""
        with pytest.raises(ValueError, match="library_type must be"):
            await zotero_service.save_credentials(
                zotero_user_id="12345",
                api_key="key",
                library_type="invalid",
            )

    @pytest.mark.asyncio
    async def test_get_credentials_success(self, zotero_service, mock_repo):
        """Test fetching credentials."""
        encrypted_key = zotero_service._encrypt("my-api-key")

        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = encrypted_key
        mock_integration.library_type = "user"

        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        result = await zotero_service._get_credentials()

        assert result["zotero_user_id"] == "12345"
        assert result["api_key"] == "my-api-key"
        assert result["library_type"] == "user"

    @pytest.mark.asyncio
    async def test_get_credentials_not_found(self, zotero_service, mock_repo):
        """Test error when credentials are not found."""
        mock_repo.get_by_user = AsyncMock(return_value=None)

        with pytest.raises(ValueError, match="Credentials not found"):
            await zotero_service._get_credentials()


class TestZoteroServiceAPI:
    """Zotero API communication tests."""

    @staticmethod
    def _answers(mock_client, *answers):
        """Zotero answers the key check, then the library read. An exception is raised."""
        replies = []
        for answer in answers:
            if isinstance(answer, Exception):
                replies.append(answer)
                continue
            status, body = answer
            reply = MagicMock()
            reply.status_code = status
            reply.is_success = status < 400
            reply.json.return_value = body
            replies.append(reply)
        get = AsyncMock(side_effect=replies)
        mock_client.return_value.__aenter__.return_value.get = get
        mock_client.return_value.__aexit__ = AsyncMock(return_value=False)
        return get

    @staticmethod
    def _save(zotero_service, mock_repo, library_type="user"):
        integration = MagicMock()
        integration.zotero_user_id = "12345"
        integration.encrypted_api_key = zotero_service._encrypt("api-key")
        integration.library_type = library_type
        mock_repo.get_by_user = AsyncMock(return_value=integration)

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        ("library_type", "path"),
        [("user", "/users/12345/collections"), ("group", "/groups/12345/collections")],
    )
    async def test_connection_reads_the_library_not_only_the_key(
        self, zotero_service, mock_repo, library_type, path
    ):
        self._save(zotero_service, mock_repo, library_type)
        with patch("httpx.AsyncClient") as mock_client:
            get = self._answers(mock_client, (200, {"userID": 12345, "username": "ana"}), (200, []))
            result = await zotero_service.test_connection()

        assert result == {"success": True, "user_name": "ana"}
        assert [
            call.args[0].removeprefix("https://api.zotero.org") for call in get.call_args_list
        ] == [
            "/keys/current",
            path,
        ]

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        ("library_type", "answers", "problem"),
        [
            pytest.param("user", [(403, None)], "key_refused", id="wrong-key"),
            pytest.param("user", [(404, None)], "key_refused", id="unknown-key"),
            pytest.param("user", [(503, None)], "no_answer", id="zotero-down"),
            pytest.param("user", [httpx.ConnectTimeout("slow")], "no_answer", id="no-network"),
            pytest.param(
                "user", [(200, {"userID": 9}), (403, None)], "other_user", id="other-user"
            ),
            pytest.param(
                "user", [(200, {"userID": 12345}), (403, None)], "no_library_access", id="no-access"
            ),
            pytest.param(
                "group", [(200, {"userID": 9}), (404, None)], "no_library_access", id="no-group"
            ),
            pytest.param(
                "user", [(200, {"userID": 12345}), (500, None)], "no_answer", id="down-later"
            ),
        ],
    )
    async def test_connection_names_the_problem(
        self, zotero_service, mock_repo, library_type, answers, problem
    ):
        self._save(zotero_service, mock_repo, library_type)
        with patch("httpx.AsyncClient") as mock_client:
            self._answers(mock_client, *answers)
            result = await zotero_service.test_connection()

        assert result == {"success": False, "problem": problem}

    @pytest.mark.asyncio
    async def test_connection_without_credentials(self, zotero_service, mock_repo):
        mock_repo.get_by_user = AsyncMock(return_value=None)

        assert await zotero_service.test_connection() == {
            "success": False,
            "problem": "not_configured",
        }

    @pytest.mark.asyncio
    async def test_list_collections(self, zotero_service, mock_repo):
        """Test listing collections."""
        encrypted_key = zotero_service._encrypt("api-key")

        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = encrypted_key
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = MagicMock()
            mock_response.is_success = True
            mock_response.json.return_value = [
                {"key": "ABC123", "data": {"name": "My Collection"}},
            ]
            mock_response.headers = {"Total-Results": "1", "Link": ""}

            mock_client.return_value.__aenter__.return_value.get = AsyncMock(
                return_value=mock_response
            )

            result = await zotero_service.list_collections()

        assert len(result["collections"]) == 1
        assert result["collections"][0]["key"] == "ABC123"

    @pytest.mark.asyncio
    async def test_list_collections_reads_every_page(self, zotero_service, mock_repo):
        """Zotero gives at most 100 collections a page; a large library has more."""
        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = zotero_service._encrypt("api-key")
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)
        library = [{"key": f"K{n}", "data": {"name": f"C{n}"}} for n in range(130)]

        async def page(url, *, params, **_kwargs):  # noqa: ARG001
            start = int(params.get("start", 0))
            limit = int(params.get("limit", 25))
            response = MagicMock(is_success=True)
            response.json.return_value = library[start : start + limit]
            more = start + limit < len(library)
            response.headers = {"Link": '<https://next>; rel="next"' if more else ""}
            return response

        with patch("httpx.AsyncClient") as mock_client:
            mock_client.return_value.__aenter__.return_value.get = AsyncMock(side_effect=page)
            result = await zotero_service.list_collections()

        assert [c["key"] for c in result["collections"]] == [c["key"] for c in library]

    @pytest.mark.asyncio
    async def test_fetch_items(self, zotero_service, mock_repo):
        """Test fetching items."""
        encrypted_key = zotero_service._encrypt("api-key")

        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = encrypted_key
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = MagicMock()
            mock_response.is_success = True
            mock_response.json.return_value = [
                {"key": "ITEM1", "data": {"title": "Paper 1"}},
                {"key": "ITEM2", "data": {"title": "Paper 2"}},
            ]
            mock_response.headers = {
                "Total-Results": "100",
                "Link": '<url>; rel="next"',
            }

            mock_client.return_value.__aenter__.return_value.get = AsyncMock(
                return_value=mock_response
            )

            result = await zotero_service.fetch_items(
                collection_key="COL123",
                limit=50,
                start=0,
            )

        assert len(result["items"]) == 2
        assert result["total_results"] == 100
        assert result["has_more"] is True

    @pytest.mark.asyncio
    async def test_fetch_items_excludes_notes_and_attachments(self, zotero_service, mock_repo):
        """Only bibliographic records come back.

        A collection returns notes and attachments as items of their own, and
        neither carries a ``title`` — mapping one persists an "Untitled" ghost
        article. The API-side filter takes a single negated type, so the
        adapter drops the rest itself.
        """
        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = zotero_service._encrypt("api-key")
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = MagicMock()
            mock_response.is_success = True
            mock_response.json.return_value = [
                {"key": "ITEM1", "data": {"itemType": "journalArticle", "title": "Paper 1"}},
                {"key": "NOTE1", "data": {"itemType": "note", "note": "<p>a note</p>"}},
                {"key": "ATT1", "data": {"itemType": "attachment", "title": "paper.pdf"}},
            ]
            mock_response.headers = {"Total-Results": "3"}
            get_mock = AsyncMock(return_value=mock_response)
            mock_client.return_value.__aenter__.return_value.get = get_mock

            result = await zotero_service.fetch_items(collection_key="COL123")

        assert [item["key"] for item in result["items"]] == ["ITEM1"]
        # The server-side half of the same rule still has to be requested.
        url, kwargs = get_mock.call_args[0][0], get_mock.call_args[1]
        assert url.endswith("/users/12345/collections/COL123/items")
        assert kwargs["params"]["itemType"] == "-attachment"

    @pytest.mark.asyncio
    async def test_fetch_items_reads_in_a_stable_order(self, zotero_service, mock_repo):
        """Offset paging needs an order that an edit does not reshuffle."""
        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = zotero_service._encrypt("api-key")
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = MagicMock()
            mock_response.is_success = True
            mock_response.json.return_value = []
            mock_response.headers = {"Total-Results": "0"}
            get_mock = AsyncMock(return_value=mock_response)
            mock_client.return_value.__aenter__.return_value.get = get_mock

            await zotero_service.fetch_items(collection_key="COL123")

        params = get_mock.call_args[1]["params"]
        assert (params["sort"], params["direction"]) == ("dateAdded", "asc")


class TestZoteroServiceDownload:
    """Attachment download tests."""

    @pytest.mark.asyncio
    async def test_download_attachment_success(self, zotero_service, mock_repo):
        """Test successful download."""
        encrypted_key = zotero_service._encrypt("api-key")

        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = encrypted_key
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        pdf_content = b"%PDF-1.4 fake pdf content"

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = _streaming_response(
                chunks=[pdf_content],
                headers={
                    "Content-Type": "application/pdf",
                    "Content-Disposition": 'attachment; filename="paper.pdf"',
                },
            )
            _wire_stream(mock_client, mock_response)

            result = await zotero_service.download_attachment("ATT123")

        assert result["filename"] == "paper.pdf"
        assert result["content_type"] == "application/pdf"
        assert result["size"] == len(pdf_content)

        # Verify that the base64 decodes correctly
        decoded = base64.b64decode(result["base64"])
        assert decoded == pdf_content

    @pytest.mark.asyncio
    async def test_download_attachment_too_large_aborts_early(self, zotero_service, mock_repo):
        """#90: a body without a trustworthy Content-Length must abort the moment
        the running total crosses 50MB — not after buffering the whole thing."""
        encrypted_key = zotero_service._encrypt("api-key")

        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = encrypted_key
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        # A lazy generator of 10MB chunks; if fully drained it would be 1GB.
        def chunk_stream():
            for _ in range(100):
                yield b"x" * (10 * 1024 * 1024)

        counter = {"count": 0}

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = _streaming_response(
                chunks=chunk_stream(),
                headers={"Content-Type": "application/pdf"},  # no Content-Length
                counter=counter,
            )
            _wire_stream(mock_client, mock_response)

            with pytest.raises(ValueError, match="too large"):
                await zotero_service.download_attachment("ATT123")

        # Crossed 50MB after the 6th 10MB chunk; must not have drained all 100.
        assert counter["count"] <= 7

    @pytest.mark.asyncio
    async def test_download_attachment_rejects_oversize_content_length(
        self, zotero_service, mock_repo
    ):
        """#90: an advertised oversize Content-Length is rejected before a single
        byte of the body is streamed."""
        encrypted_key = zotero_service._encrypt("api-key")

        mock_integration = MagicMock()
        mock_integration.zotero_user_id = "12345"
        mock_integration.encrypted_api_key = encrypted_key
        mock_integration.library_type = "user"
        mock_repo.get_by_user = AsyncMock(return_value=mock_integration)

        counter = {"count": 0}

        with patch("httpx.AsyncClient") as mock_client:
            mock_response = _streaming_response(
                chunks=[b"x"],
                headers={
                    "Content-Type": "application/pdf",
                    "Content-Length": str(60 * 1024 * 1024),
                },
                counter=counter,
            )
            _wire_stream(mock_client, mock_response)

            with pytest.raises(ValueError, match="too large"):
                await zotero_service.download_attachment("ATT123")

        assert counter["count"] == 0  # rejected before streaming the body
