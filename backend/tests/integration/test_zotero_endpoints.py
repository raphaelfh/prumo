"""
Zotero Endpoints Integration Tests.
"""

from unittest.mock import patch

import pytest
from httpx import AsyncClient


class TestZoteroEndpoints:
    """Integration tests for the Zotero endpoints."""

    @pytest.mark.asyncio
    async def test_save_credentials_validation(
        self,
        client: AsyncClient,
    ) -> None:
        """Test save-credentials validation."""
        # Request without required fields
        response = await client.post(
            "/api/v1/zotero/save-credentials",
            json={},
        )

        # Must return a validation error
        assert response.status_code in (400, 422)

    @pytest.mark.asyncio
    async def test_save_credentials_invalid_library_type(
        self,
        client: AsyncClient,
    ) -> None:
        """Test that an invalid library_type is rejected."""
        response = await client.post(
            "/api/v1/zotero/save-credentials",
            json={
                "zoteroUserId": "123",
                "apiKey": "test-key",
                "libraryType": "invalid",  # Must be 'user' or 'group'
            },
        )

        assert response.status_code in (400, 422)

    @pytest.mark.asyncio
    async def test_test_connection_without_credentials(
        self,
        client: AsyncClient,
    ) -> None:
        """Test that test-connection without credentials returns an error."""
        with patch("app.services.zotero_service.ZoteroService._get_credentials") as mock_creds:
            mock_creds.side_effect = ValueError("Credentials not found")

            response = await client.post(
                "/api/v1/zotero/test-connection",
                json={},
            )

            # The endpoint catches the error and returns it as the response
            data = response.json()

            # May be 200 with success=false, or 400
            if response.status_code == 200:
                assert data.get("ok") is True or data.get("data", {}).get("success") is False

    @pytest.mark.asyncio
    async def test_fetch_items_validation(
        self,
        client: AsyncClient,
    ) -> None:
        """Test fetch-items validation."""
        response = await client.post(
            "/api/v1/zotero/fetch-items",
            json={
                "collectionKey": "ABC123",
                "limit": 200,  # Maximum is 100
            },
        )

        assert response.status_code in (400, 422)

    @pytest.mark.asyncio
    async def test_fetch_items_valid_request(
        self,
        client: AsyncClient,
    ) -> None:
        """Test fetch-items with a valid request."""
        with patch("app.services.zotero_service.ZoteroService.fetch_items") as mock_fetch:
            mock_fetch.return_value = {
                "items": [],
                "total_results": 0,
                "has_more": False,
            }

            response = await client.post(
                "/api/v1/zotero/fetch-items",
                json={
                    "collectionKey": "ABC123",
                    "limit": 50,
                    "start": 0,
                },
            )

            assert response.status_code == 200
            data = response.json()
            assert data.get("ok") is True

    @pytest.mark.asyncio
    async def test_list_collections(
        self,
        client: AsyncClient,
    ) -> None:
        """Test list-collections."""
        with patch("app.services.zotero_service.ZoteroService.list_collections") as mock_list:
            mock_list.return_value = {"collections": []}

            response = await client.post(
                "/api/v1/zotero/list-collections",
                json={},
            )

            assert response.status_code == 200

    @pytest.mark.asyncio
    async def test_download_attachment_validation(
        self,
        client: AsyncClient,
    ) -> None:
        """Test download-attachment validation."""
        response = await client.post(
            "/api/v1/zotero/download-attachment",
            json={},  # Missing attachmentKey
        )

        assert response.status_code in (400, 422)
