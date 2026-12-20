"""``roles_from_schema``: roles read off the active snapshot tree by field id (R2)."""

from __future__ import annotations

from uuid import uuid4

from app.services.analysis.roles import FieldRole, roles_from_schema


def test_roles_are_read_depth_agnostic_and_none_is_excluded() -> None:
    est, low, unmapped, none_role = uuid4(), uuid4(), uuid4(), uuid4()
    schema = {
        "entity_types": [
            {
                "id": str(uuid4()),
                "name": "models",
                "fields": [
                    {"id": str(est), "name": "c", "analysis_role": "estimate", "measure": "c-stat"},
                    {"id": str(low), "name": "lo", "analysis_role": "lower"},
                    {"id": str(unmapped), "name": "free"},
                    {"id": str(none_role), "name": "skip", "analysis_role": "none"},
                ],
            },
            {"id": str(uuid4()), "name": "empty", "fields": []},
        ]
    }
    assert roles_from_schema(schema) == {
        est: FieldRole(est, "estimate", "c-stat"),
        low: FieldRole(low, "lower", None),
    }


def test_a_snapshot_without_roles_reads_as_unmapped() -> None:
    assert roles_from_schema({"entity_types": [{"id": str(uuid4()), "fields": []}]}) == {}
    assert roles_from_schema({}) == {}
