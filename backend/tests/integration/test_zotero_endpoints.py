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
        """Without credentials the answer is 200 and says it is not connected."""
        with patch("app.services.zotero_service.ZoteroService._get_credentials") as mock_creds:
            mock_creds.side_effect = ValueError("Credentials not found")

            response = await client.post(
                "/api/v1/zotero/test-connection",
                json={},
            )

            assert response.status_code == 200
            assert response.json()["data"]["success"] is False
            assert response.json()["data"]["problem"] == "not_configured"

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
