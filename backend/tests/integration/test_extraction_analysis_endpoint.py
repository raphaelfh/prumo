"""``GET /projects/{id}/extraction-analysis``: published values only, with evidence and gaps."""

from __future__ import annotations

from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers import engine_setup
from tests.integration.helpers.analysis_fixtures import build_prediction_fixture
from tests.integration.helpers.template_fixtures import fresh_charms

client_as_manager = engine_setup.client_as_manager
client_as_reviewer = engine_setup.client_as_reviewer
client_as_outsider = engine_setup.client_as_outsider

pytestmark = pytest.mark.asyncio

#: Keys that would name who extracted or decided something, anywhere in the payload.
BANNED = (
    "actor",
    "created_by",
    "attribution",
    "reviewer",
    "profile",
    "full_name",
    "email",
    "reviewer secret label",
)


def _url(project_id: UUID, template_id: UUID, scope: str = "all") -> str:
    return (
        f"/api/v1/projects/{project_id}/extraction-analysis?template_id={template_id}&scope={scope}"
    )


async def test_unmapped_template_reports_the_setup_state(client_as_manager: AsyncClient) -> None:
    res = await client_as_manager.get(_url(SEED.primary_project, SEED.primary_template))
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["mapped"] is False
    assert data["rows"] == [] and data["omitted"] == [] and data["roles_present"] == []


async def test_outsider_is_403_and_a_foreign_template_is_one_404(
    client_as_manager: AsyncClient, client_as_outsider: AsyncClient, db_session: AsyncSession
) -> None:
    _, foreign_template, _ = await fresh_charms(db_session)
    outsider = await client_as_outsider.get(_url(SEED.primary_project, SEED.primary_template))
    assert outsider.status_code == 403
    foreign = await client_as_manager.get(_url(SEED.primary_project, foreign_template))
    missing = await client_as_manager.get(
        _url(SEED.primary_project, UUID("00000000-0000-0000-0000-00000000dead"))
    )
    assert foreign.status_code == missing.status_code == 404
    assert foreign.json()["error"]["message"] == missing.json()["error"]["message"]


async def test_unknown_scope_is_422(client_as_manager: AsyncClient) -> None:
    res = await client_as_manager.get(_url(SEED.primary_project, SEED.primary_template, "nonsense"))
    assert res.status_code == 422


async def test_finalized_rows_carry_evidence_gaps_and_no_authorship(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session)
    res = await client_as_manager.get(_url(fx.project_id, fx.template_id))
    assert res.status_code == 200, res.text
    data = res.json()["data"]
    assert data["mapped"] is True
    assert {"estimate", "lower", "upper", "outcome", "timepoint", "model", "cohort"} <= set(
        data["roles_present"]
    )
    rows = {r["model"]: r for r in data["rows"]}
    assert set(rows) == {"Logistic", "Forest"}

    logistic = rows["Logistic"]
    assert (logistic["estimate"], logistic["lower"], logistic["upper"]) == (0.81, 0.77, 0.85)
    assert logistic["outcome"] == "Mortality" and logistic["timepoint"] == "1 year"
    assert logistic["cohort"] == "UK Biobank" and logistic["measure"] == "c-statistic"
    assert logistic["se"] is None and logistic["gaps"] == []
    estimate = next(v for v in logistic["values"] if v["role"] == "estimate")
    assert estimate["evidence"]["article_id"] == str(fx.article_id)
    assert estimate["evidence"]["page"] == 4
    assert 0 < len(estimate["evidence"]["quote"]) <= 300
    assert fx.evidence_text.startswith(estimate["evidence"]["quote"])

    forest = rows["Forest"]
    assert forest["upper"] is None and forest["se"] is None
    assert [(g["role"], g["reason"]) for g in forest["gaps"]] == [("upper", "not_extracted")]
    assert "missing_uncertainty" in forest["flags"]
    assert data["missing"]["rows"] == 2 and data["missing"]["rows_with_gaps"] == 1
    assert data["missing"]["by_role"] == [{"role": "upper", "rows": 1}]

    # The third entry has only a reviewer's unpublished value: omitted, and the value never shown.
    assert [o["reason"] for o in data["omitted"]] == ["no_estimate"]
    assert "7654.321" not in res.text
    lowered = res.text.lower()
    assert not [b for b in BANNED if b in lowered]
    assert data["facets"]["models"] == ["Forest", "Logistic"]


async def test_a_reviewer_member_reads_the_same_published_values(
    client_as_manager: AsyncClient, client_as_reviewer: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session)
    as_manager = await client_as_manager.get(_url(fx.project_id, fx.template_id))
    as_reviewer = await client_as_reviewer.get(_url(fx.project_id, fx.template_id))
    assert as_reviewer.status_code == 200, as_reviewer.text
    assert as_reviewer.json()["data"]["rows"] == as_manager.json()["data"]["rows"]
    assert "7654.321" not in as_reviewer.text


async def test_unfinalized_article_is_omitted_and_its_values_are_not_leaked(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    fx = await build_prediction_fixture(db_session, finalize=False)
    res = await client_as_manager.get(_url(fx.project_id, fx.template_id))
    data = res.json()["data"]
    assert data["rows"] == []
    assert data["omitted"] == [
        {
            "article_id": str(fx.article_id),
            "article_label": data["omitted"][0]["article_label"],
            "unit_key": None,
            "detail": None,
            "reason": "not_finalized",
        }
    ]
    assert "0.81" not in res.text and "Logistic" not in res.text


async def test_facets_and_missing_describe_the_same_rows_under_the_cap(
    client_as_manager: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Both are computed over the rows RETURNED: at a cap of one, the dropped row's model
    is not a facet and its gap is not counted."""
    from app.services.analysis import service

    fx = await build_prediction_fixture(db_session)
    full = (await client_as_manager.get(_url(fx.project_id, fx.template_id))).json()["data"]
    assert [r["model"] for r in full["rows"]] == ["Logistic", "Forest"]
    monkeypatch.setattr(service, "ROW_CAP", 1)
    capped = (await client_as_manager.get(_url(fx.project_id, fx.template_id))).json()["data"]
    assert capped["truncated"] is True
    assert [r["model"] for r in capped["rows"]] == ["Logistic"]
    assert capped["facets"]["models"] == ["Logistic"]
    assert capped["missing"] == {"rows": 1, "rows_with_gaps": 0, "by_role": []}


async def test_row_and_omitted_order_is_deterministic(
    client_as_manager: AsyncClient, db_session: AsyncSession
) -> None:
    """Section walk, then article, then record order; the same request returns the same
    ``rows`` and ``omitted`` in the same order."""
    fx = await build_prediction_fixture(db_session, second_estimate=True)
    url = _url(fx.project_id, fx.template_id)
    first = (await client_as_manager.get(url)).json()["data"]
    second = (await client_as_manager.get(url)).json()["data"]
    assert first["rows"] == second["rows"] and first["omitted"] == second["omitted"]
    keys = [r["unit_key"] for r in first["rows"]]
    assert len(keys) == len(set(keys)) == 4
    assert [(r["model"], r["measure"]) for r in first["rows"]] == [
        ("Logistic", "c-statistic"),
        ("Logistic", "AUC"),
        ("Forest", "c-statistic"),
        ("Forest", "AUC"),
    ]


@pytest.mark.parametrize(
    ("stored", "sent"),
    [
        (12345678901234567890, "12345678901234567890"),  # beyond 2**53: JSON.parse would round
        (-9007199254740993, "-9007199254740993"),
        (9007199254740991, 9007199254740991),  # the last safe integer stays a number
        (0.00001, 0.00001),  # an ordinary double: JS reads the same value back
    ],
)
async def test_a_stored_number_reaches_the_client_without_losing_digits(
    client_as_manager: AsyncClient, db_session: AsyncSession, stored: object, sent: object
) -> None:
    fx = await build_prediction_fixture(db_session, forest_estimate=stored)
    res = await client_as_manager.get(_url(fx.project_id, fx.template_id))
    assert res.status_code == 200, res.text
    forest = next(r for r in res.json()["data"]["rows"] if r["model"] == "Forest")
    assert forest["estimate"] == sent and type(forest["estimate"]) is type(sent)
    value = next(v for v in forest["values"] if v["role"] == "estimate")
    assert value["value"] == sent and type(value["value"]) is type(sent)


@pytest.mark.parametrize(
    ("typed", "stored"),
    [("1e-5", 0.00001), ("-0", 0), ("0.50", 0.5)],
)
async def test_the_spelling_typed_into_a_number_field_is_not_stored(
    client_as_manager: AsyncClient, db_session: AsyncSession, typed: str, stored: object
) -> None:
    """Storage limit, pinned: the write contract (``value_contract._number``) turns a typed
    number into a JSON number before it is saved, so the spelling is gone before any read.
    The read side can only be faithful to what is stored."""
    fx = await build_prediction_fixture(db_session, forest_estimate=typed)
    res = await client_as_manager.get(_url(fx.project_id, fx.template_id))
    forest = next(r for r in res.json()["data"]["rows"] if r["model"] == "Forest")
    assert forest["estimate"] == stored and type(forest["estimate"]) is type(stored)
