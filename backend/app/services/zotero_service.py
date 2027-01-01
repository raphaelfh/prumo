"""
Zotero Service.

Manages the Zotero API integration:
- Secure credential storage
- Zotero API requests
- Attachment downloads
"""

import base64
from typing import Any

import httpx
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import LoggerMixin
from app.core.security import derive_encryption_key
from app.repositories.integration_repository import ZoteroIntegrationRepository
from app.schemas.zotero import ZoteroConnectionProblem

ZOTERO_API_BASE = "https://api.zotero.org"
ZOTERO_API_VERSION = "3"
# The most raw entries Zotero returns in one page.
ZOTERO_PAGE_SIZE = 100

# How Zotero says no: to the key itself, or to a library the key does not reach.
ZOTERO_REFUSALS = frozenset({401, 403, 404})

# A collection holds more than bibliographic records: notes and attachments are
# items of their own. Neither carries a ``title``, so normalization falls back
# to "Untitled" and persists a ghost article with no authors, journal, year or
# DOI. The API-side ``itemType=-attachment`` filter drops only half of that —
# the documented negation syntax takes a single type — so the rest is dropped
# here, where the Zotero item taxonomy already lives.
NON_ARTICLE_ITEM_TYPES = frozenset({"attachment", "note"})


def is_article_item(item: dict[str, Any]) -> bool:
    """True when a Zotero item is a bibliographic record, not a note/attachment."""
    return (item.get("data") or {}).get("itemType") not in NON_ARTICLE_ITEM_TYPES


def _library_prefix(credentials: dict[str, Any]) -> str:
    """The path of the saved library, a person's or a group's."""
    kind = "users" if credentials["library_type"] == "user" else "groups"
    return f"/{kind}/{credentials['zotero_user_id']}"


def _not_connected(problem: ZoteroConnectionProblem) -> dict[str, Any]:
    return {"success": False, "problem": problem}


class ZoteroService(LoggerMixin):
    """
    Service for the Zotero integration.

    Manages encrypted credentials and API communication.
    Migrated to use SQLAlchemy via the Repository Pattern.
    """

    def __init__(
        self,
        db: AsyncSession,
        user_id: str,
    ):
        """
        Initialize the service.

        Args:
            db: SQLAlchemy async session.
            user_id: Authenticated user ID.
        """
        self.db = db
        self.user_id = user_id
        self._fernet: Fernet | None = None
        self._repo = ZoteroIntegrationRepository(db)

    @property
    def fernet(self) -> Fernet:
        """Return the Fernet instance used for encryption."""
        if self._fernet is None:
            key = derive_encryption_key(self.user_id)
            # Fernet requires a 32-byte base64 key
            fernet_key = base64.urlsafe_b64encode(key)
            self._fernet = Fernet(fernet_key)
        return self._fernet

    def _encrypt(self, text: str) -> str:
        """Encrypt sensitive text."""
        return self.fernet.encrypt(text.encode()).decode()

    def _decrypt(self, encrypted: str) -> str:
        """Decrypt text."""
        return self.fernet.decrypt(encrypted.encode()).decode()

    async def save_credentials(
        self,
        zotero_user_id: str,
        api_key: str,
        library_type: str,
    ) -> dict[str, Any]:
        """
        Save Zotero credentials.

        Args:
            zotero_user_id: Zotero user ID.
            api_key: Zotero API key.
            library_type: Library type (user or group).

        Returns:
            Dict with the created integration.
        """
        if library_type not in ("user", "group"):
            raise ValueError("library_type must be 'user' or 'group'")

        encrypted_api_key = self._encrypt(api_key)

        # Upsert via repository
        integration = await self._repo.upsert(
            user_id=self.user_id,
            zotero_user_id=zotero_user_id,
            encrypted_api_key=encrypted_api_key,
            library_type=library_type,
        )

        self.logger.info(
            "zotero_credentials_saved",
            user_id=self.user_id,
            zotero_user_id=zotero_user_id,
        )

        return {"integration_id": str(integration.id)}

    async def _get_credentials(self) -> dict[str, Any]:
        """Fetch and decrypt user credentials."""
        integration = await self._repo.get_by_user(self.user_id, active_only=True)

        if not integration:
            raise ValueError("Credentials not found. Configure integration first.")

        api_key = self._decrypt(integration.encrypted_api_key)

        return {
            "zotero_user_id": integration.zotero_user_id,
            "api_key": api_key,
            "library_type": integration.library_type,
        }

    async def _make_zotero_request(
        self,
        endpoint: str,
        credentials: dict[str, Any],
        params: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        """
        Send request to Zotero API.

        Args:
            endpoint: API endpoint.
            credentials: User credentials.
            params: Query parameters.

        Returns:
            Dict with data, total_results and has_more.
        """
        url = f"{ZOTERO_API_BASE}{endpoint}"

        async with httpx.AsyncClient() as client:
            response = await client.get(
                url,
                params=params,
                headers={
                    "Zotero-API-Key": credentials["api_key"],
                    "Zotero-API-Version": ZOTERO_API_VERSION,
                    "User-Agent": "prumo/1.0",
                },
                timeout=30.0,
            )

            if not response.is_success:
                self.logger.error(
                    "zotero_api_error",
                    status=response.status_code,
                    endpoint=endpoint,
                )
                raise ValueError(f"Zotero API error: {response.status_code}")

            data = response.json()
            total_results = response.headers.get("Total-Results")
            link_header = response.headers.get("Link", "")

            return {
                "data": data,
                "total_results": int(total_results) if total_results else None,
                "has_more": 'rel="next"' in link_header,
            }

    async def test_connection(self) -> dict[str, Any]:
        """
        Tell whether the saved credentials can read the saved library.

        A key Zotero accepts is not enough: it may belong to somebody else, or
        not reach the library. So the library itself is read too, as
        ``list_collections`` reads it.

        Returns:
            Dict with ``success``, and either ``user_name`` or the ``problem``.
        """
        try:
            credentials = await self._get_credentials()
        except ValueError:
            return _not_connected("not_configured")

        headers = {
            "Zotero-API-Key": credentials["api_key"],
            "Zotero-API-Version": ZOTERO_API_VERSION,
        }
        try:
            async with httpx.AsyncClient() as client:
                key = await client.get(
                    f"{ZOTERO_API_BASE}/keys/current", headers=headers, timeout=10.0
                )
                if key.status_code in ZOTERO_REFUSALS:
                    return _not_connected("key_refused")
                if not key.is_success:
                    return _not_connected("no_answer")
                key_info = key.json()

                library = await client.get(
                    f"{ZOTERO_API_BASE}{_library_prefix(credentials)}/collections",
                    params={"limit": "1"},
                    headers=headers,
                    timeout=10.0,
                )
        except (httpx.HTTPError, ValueError):
            return _not_connected("no_answer")

        if library.status_code in ZOTERO_REFUSALS:
            other_user = credentials["library_type"] == "user" and (
                str(key_info.get("userID")) != credentials["zotero_user_id"]
            )
            return _not_connected("other_user" if other_user else "no_library_access")
        if not library.is_success:
            return _not_connected("no_answer")
        return {"success": True, "user_name": key_info.get("username")}

    async def list_collections(self) -> dict[str, Any]:
        """
        List every Zotero collection, page after page.

        Returns:
            Dict with collection list.
        """
        credentials = await self._get_credentials()

        collections: list[dict[str, Any]] = []
        has_more = True
        while has_more:
            page = await self._make_zotero_request(
                f"{_library_prefix(credentials)}/collections",
                credentials,
                {
                    "format": "json",
                    "limit": str(ZOTERO_PAGE_SIZE),
                    "start": str(len(collections)),
                },
            )
            collections.extend(page["data"])
            has_more = page["has_more"] and bool(page["data"])

        return {"collections": collections}

    async def fetch_items(
        self,
        collection_key: str,
        limit: int = 100,
        start: int = 0,
    ) -> dict[str, Any]:
        """
        Fetch items from a collection.

        Args:
            collection_key: Collection key.
            limit: Maximum number of items.
            start: Offset for pagination.

        Returns:
            Dict with items and pagination info. Notes and attachments are
            excluded — only bibliographic records come back.
        """
        credentials = await self._get_credentials()

        result = await self._make_zotero_request(
            f"{_library_prefix(credentials)}/collections/{collection_key}/items",
            credentials,
            {
                "format": "json",
                "limit": str(limit),
                "start": str(start),
                "itemType": "-attachment",
                # Offset paging needs an order an edit does not reshuffle.
                "sort": "dateAdded",
                "direction": "asc",
            },
        )

        return {
            "items": [item for item in result["data"] if is_article_item(item)],
            "total_results": result["total_results"],
            "has_more": result["has_more"],
        }

    async def fetch_attachments(self, item_key: str) -> dict[str, Any]:
        """
        Fetch attachments for an item.

        Args:
            item_key: Item key.

        Returns:
            Dict with the list of attachments.
        """
        credentials = await self._get_credentials()

        result = await self._make_zotero_request(
            f"{_library_prefix(credentials)}/items/{item_key}/children",
            credentials,
            {"format": "json", "itemType": "attachment"},
        )

        return {"attachments": result["data"]}

    async def download_attachment(self, attachment_key: str) -> dict[str, Any]:
        """
        Download an attachment.

        Args:
            attachment_key: Attachment key.

        Returns:
            Dict with base64, filename, content_type and size.
        """
        credentials = await self._get_credentials()

        url = f"{ZOTERO_API_BASE}{_library_prefix(credentials)}/items/{attachment_key}/file"

        max_bytes = 50 * 1024 * 1024  # 50 MB

        async with (
            httpx.AsyncClient() as client,
            client.stream(
                "GET",
                url,
                headers={
                    "Zotero-API-Key": credentials["api_key"],
                    "Zotero-API-Version": ZOTERO_API_VERSION,
                },
                timeout=60.0,
                follow_redirects=True,
            ) as response,
        ):
            if not response.is_success:
                raise ValueError(f"Download failed: {response.status_code}")

            # Reject early when the server advertises an oversize body, before
            # streaming a single byte.
            declared = response.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                raise ValueError(
                    f"File too large: {int(declared) / (1024 * 1024):.1f}MB. Maximum: 50MB"
                )

            # Stream with a running-total cap so a missing/dishonest
            # Content-Length can't OOM the worker — abort the moment we cross
            # the limit instead of buffering the whole body first (#90).
            chunks: list[bytes] = []
            total = 0
            async for chunk in response.aiter_bytes():
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError("File too large: larger than 50MB. Maximum: 50MB")
                chunks.append(chunk)
            content = b"".join(chunks)

            # Extract the filename from the header
            content_disposition = response.headers.get("Content-Disposition", "")
            filename = f"attachment_{attachment_key}.pdf"

            if "filename=" in content_disposition:
                import re

                match = re.search(r'filename[^;=\n]*=["\']?([^"\';\n]*)', content_disposition)
                if match:
                    filename = match.group(1)

            content_type = response.headers.get("Content-Type", "application/pdf")

            return {
                "base64": base64.b64encode(content).decode(),
                "filename": filename,
                "content_type": content_type,
                "size": len(content),
            }
