"""Pure validation tests for ``app.schemas.zotero``.

Wire shapes for SaveCredentialsResponse and TestConnectionResponse are pinned in
``test_typed_envelope_schemas.py``; this file covers request-field constraints,
Literal fields, aliases + populate_by_name round-trips, and light construction
of the remaining response DTOs.

NOTE: ``TestConnection*`` classes carry a ``Test`` prefix, which makes
pytest emit a harmless PytestCollectionWarning on import. That is
expected (see test_typed_envelope_schemas.py) and not worked around.
"""

from datetime import datetime

import pytest
from pydantic import TypeAdapter, ValidationError

from app.schemas.zotero import (
    ListCollectionsResponse,
    SaveCredentialsRequest,
    SaveCredentialsResponse,
    SyncCollectionRequest,
    SyncCollectionResponse,
    SyncCountsResponse,
    SyncItemResultEntry,
    SyncItemResultRequest,
    SyncItemResultsResponse,
    SyncRetryFailedRequest,
    SyncRetryFailedResponse,
    SyncStatusRequest,
    SyncStatusResponse,
    TestConnectionResponse,
    ZoteroActionData,
)

# =================== REQUEST SCHEMAS ===================


class TestSaveCredentialsRequest:
    def test_valid_with_aliases(self) -> None:
        req = SaveCredentialsRequest.model_validate(
            {"zoteroUserId": "12345", "apiKey": "secret", "libraryType": "user"}
        )
        assert req.zotero_user_id == "12345"
        assert req.api_key == "secret"
        assert req.library_type == "user"

    def test_populate_by_name(self) -> None:
        req = SaveCredentialsRequest.model_validate(
            {"zotero_user_id": "1", "api_key": "k", "library_type": "group"}
        )
        assert req.library_type == "group"

    def test_dump_by_alias(self) -> None:
        req = SaveCredentialsRequest.model_validate(
            {"zoteroUserId": "1", "apiKey": "k", "libraryType": "user"}
        )
        wire = req.model_dump(by_alias=True)
        assert wire == {"zoteroUserId": "1", "apiKey": "k", "libraryType": "user"}

    def test_empty_zotero_user_id_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SaveCredentialsRequest.model_validate(
                {"zoteroUserId": "", "apiKey": "k", "libraryType": "user"}
            )

    def test_empty_api_key_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SaveCredentialsRequest.model_validate(
                {"zoteroUserId": "1", "apiKey": "", "libraryType": "user"}
            )

    @pytest.mark.parametrize("library_type", ["user", "group"])
    def test_valid_library_types(self, library_type: str) -> None:
        req = SaveCredentialsRequest.model_validate(
            {"zoteroUserId": "1", "apiKey": "k", "libraryType": library_type}
        )
        assert req.library_type == library_type

    def test_bad_library_type_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SaveCredentialsRequest.model_validate(
                {"zoteroUserId": "1", "apiKey": "k", "libraryType": "shared"}
            )


class TestSyncCollectionRequest:
    def test_defaults(self) -> None:
        req = SyncCollectionRequest.model_validate({"projectId": "p1", "collectionKey": "C1"})
        assert req.max_items == 1000
        assert req.include_attachments is True
        assert req.update_existing is True

    def test_empty_collection_key_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncCollectionRequest.model_validate({"projectId": "p1", "collectionKey": ""})

    def test_max_items_lower_boundary_accepted(self) -> None:
        req = SyncCollectionRequest.model_validate(
            {"projectId": "p1", "collectionKey": "C", "maxItems": 1}
        )
        assert req.max_items == 1

    def test_max_items_upper_boundary_accepted(self) -> None:
        req = SyncCollectionRequest.model_validate(
            {"projectId": "p1", "collectionKey": "C", "maxItems": 10000}
        )
        assert req.max_items == 10000

    def test_max_items_zero_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncCollectionRequest.model_validate(
                {"projectId": "p1", "collectionKey": "C", "maxItems": 0}
            )

    def test_max_items_above_max_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncCollectionRequest.model_validate(
                {"projectId": "p1", "collectionKey": "C", "maxItems": 10001}
            )


class TestSyncStatusRequest:
    def test_construction(self) -> None:
        req = SyncStatusRequest.model_validate({"syncRunId": "s1"})
        assert req.sync_run_id == "s1"


class TestSyncRetryFailedRequest:
    def test_default_limit(self) -> None:
        req = SyncRetryFailedRequest.model_validate({"syncRunId": "s1"})
        assert req.limit == 100

    def test_limit_lower_boundary_accepted(self) -> None:
        assert SyncRetryFailedRequest.model_validate({"syncRunId": "s", "limit": 1}).limit == 1

    def test_limit_upper_boundary_accepted(self) -> None:
        assert (
            SyncRetryFailedRequest.model_validate({"syncRunId": "s", "limit": 1000}).limit == 1000
        )

    def test_limit_zero_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncRetryFailedRequest.model_validate({"syncRunId": "s", "limit": 0})

    def test_limit_above_max_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncRetryFailedRequest.model_validate({"syncRunId": "s", "limit": 1001})


class TestSyncItemResultRequest:
    def test_defaults(self) -> None:
        req = SyncItemResultRequest.model_validate({"syncRunId": "s1"})
        assert req.offset == 0
        assert req.limit == 50
        assert req.status_filter is None

    def test_offset_lower_boundary_accepted(self) -> None:
        assert SyncItemResultRequest.model_validate({"syncRunId": "s", "offset": 0}).offset == 0

    def test_offset_negative_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncItemResultRequest.model_validate({"syncRunId": "s", "offset": -1})

    def test_limit_lower_boundary_accepted(self) -> None:
        assert SyncItemResultRequest.model_validate({"syncRunId": "s", "limit": 1}).limit == 1

    def test_limit_upper_boundary_accepted(self) -> None:
        assert SyncItemResultRequest.model_validate({"syncRunId": "s", "limit": 200}).limit == 200

    def test_limit_zero_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncItemResultRequest.model_validate({"syncRunId": "s", "limit": 0})

    def test_limit_above_max_rejected(self) -> None:
        with pytest.raises(ValidationError):
            SyncItemResultRequest.model_validate({"syncRunId": "s", "limit": 201})


# =================== RESPONSE / DATA SCHEMAS ===================


class TestResponseDTOs:
    def test_save_credentials_response(self) -> None:
        assert (
            SaveCredentialsResponse.model_validate({"integration_id": "i1"}).integration_id == "i1"
        )

    def test_test_connection_response_defaults(self) -> None:
        resp = TestConnectionResponse.model_validate({"success": True})
        assert resp.user_name is None
        assert resp.problem is None

    def test_list_collections_response(self) -> None:
        resp = ListCollectionsResponse.model_validate({"collections": [{"key": "C"}]})
        assert resp.collections[0]["key"] == "C"

    def test_sync_collection_response_alias(self) -> None:
        resp = SyncCollectionResponse.model_validate(
            {"syncRunId": "s1", "status": "queued", "message": "ok", "searchRunId": None}
        )
        assert resp.sync_run_id == "s1"
        assert resp.model_dump(by_alias=True)["syncRunId"] == "s1"

    def test_sync_counts_response_aliases(self) -> None:
        counts = SyncCountsResponse.model_validate(
            {
                "totalReceived": 10,
                "persisted": 5,
                "updated": 2,
                "skipped": 1,
                "failed": 1,
                "removedAtSource": 1,
                "reactivated": 0,
            }
        )
        assert counts.total_received == 10
        assert counts.removed_at_source == 1
        wire = counts.model_dump(by_alias=True)
        assert wire["totalReceived"] == 10
        assert wire["removedAtSource"] == 1

    def test_sync_status_response_with_datetimes(self) -> None:
        resp = SyncStatusResponse.model_validate(
            {
                "syncRunId": "s1",
                "status": "completed",
                "counts": {
                    "totalReceived": 0,
                    "persisted": 0,
                    "updated": 0,
                    "skipped": 0,
                    "failed": 0,
                    "removedAtSource": 0,
                    "reactivated": 0,
                },
                "startedAt": "2026-06-13T00:00:00Z",
                "traceId": "t1",
            }
        )
        assert isinstance(resp.started_at, datetime)
        assert resp.completed_at is None
        assert isinstance(resp.counts, SyncCountsResponse)

    def test_sync_retry_failed_response_aliases(self) -> None:
        resp = SyncRetryFailedResponse.model_validate(
            {"syncRunId": "s2", "retryOfSyncRunId": "s1", "queuedItems": 3}
        )
        assert resp.retry_of_sync_run_id == "s1"
        assert resp.queued_items == 3

    def test_sync_item_result_entry_aliases(self) -> None:
        entry = SyncItemResultEntry.model_validate(
            {
                "zoteroItemKey": "Z",
                "articleId": "a1",
                "status": "persisted",
                "errorCode": None,
                "errorMessage": None,
                "authorityRuleApplied": None,
                "processedAt": "2026-06-13T00:00:00Z",
            }
        )
        assert entry.zotero_item_key == "Z"
        assert isinstance(entry.processed_at, datetime)

    def test_sync_item_results_response(self) -> None:
        resp = SyncItemResultsResponse.model_validate(
            {"items": [], "total": 0, "offset": 0, "limit": 50}
        )
        assert resp.items == []
        assert resp.limit == 50


class TestZoteroActionDataUnion:
    def test_union_narrows_to_save_credentials(self) -> None:
        adapter = TypeAdapter(ZoteroActionData)
        parsed = adapter.validate_python({"integration_id": "i1"})
        assert isinstance(parsed, SaveCredentialsResponse)
