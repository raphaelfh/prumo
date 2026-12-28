"""Every route of the search module has a rate limit of its own."""

from app.api.v1.endpoints import (
    pubmed_searches,
    register_searches,
    search_runs,
    search_strategies,
    search_suggestions,
)
from app.services.search.quotas import (
    CHECKS,
    LOOKUPS,
    RECORDS,
    REGISTER_CHECKS,
    REGISTER_WORDS,
    RUNS,
    SUGGESTIONS,
)
from app.utils.rate_limiter import limiter


def _name(endpoint) -> str:  # type: ignore[no-untyped-def]
    return f"{endpoint.__module__}.{endpoint.__name__}"


def test_every_search_route_has_a_limit() -> None:
    routes = [
        *search_runs.router.routes,
        *pubmed_searches.router.routes,
        *search_strategies.router.routes,
        *register_searches.router.routes,
        *search_suggestions.router.routes,
    ]
    assert routes
    unlimited = [
        route.path  # type: ignore[attr-defined]
        for route in routes
        if not limiter._route_limits.get(_name(route.endpoint))  # type: ignore[attr-defined]
    ]
    assert unlimited == []


def test_the_check_limit_is_above_the_quota() -> None:
    (limit,) = limiter._route_limits[_name(pubmed_searches.check_pubmed_query)]
    assert limit.limit.amount == 60 > CHECKS.amount


def test_the_records_limit_is_above_the_quota() -> None:
    (limit,) = limiter._route_limits[_name(pubmed_searches.read_pubmed_records)]
    assert limit.limit.amount == 60 > RECORDS.amount


def test_the_run_limits_are_above_the_quota() -> None:
    for endpoint in (pubmed_searches.run_pubmed_query, pubmed_searches.retry_pubmed_import):
        (limit,) = limiter._route_limits[_name(endpoint)]
        assert limit.limit.amount == 30 > RUNS.amount


def test_the_register_limits_are_above_the_quotas() -> None:
    for endpoint, quota in (
        (register_searches.check_register_search, REGISTER_CHECKS),
        (register_searches.run_register_query, RUNS),
    ):
        (limit,) = limiter._route_limits[_name(endpoint)]
        assert limit.limit.amount == 30 > quota.amount


def test_the_register_word_limit_is_above_the_quota() -> None:
    (limit,) = limiter._route_limits[_name(register_searches.count_register_words)]
    assert limit.limit.amount == 60 > REGISTER_WORDS.amount


def test_the_lookup_limits_are_above_the_quota() -> None:
    for endpoint in (search_strategies.search_mesh_headings, search_strategies.read_mesh_heading):
        (limit,) = limiter._route_limits[_name(endpoint)]
        assert limit.limit.amount == 60 > LOOKUPS.amount


def test_the_suggestion_limit_is_above_the_quota() -> None:
    (limit,) = limiter._route_limits[_name(search_suggestions.start_search_suggestion)]
    assert limit.limit.amount == 30 > SUGGESTIONS.amount


def test_the_protocols_query_is_read_120_times_a_minute() -> None:
    (limit,) = limiter._route_limits[_name(search_strategies.read_search_strategy_protocol)]
    assert limit.limit.amount == 120


def test_concepts_are_counted_60_times_a_minute() -> None:
    (limit,) = limiter._route_limits[_name(search_strategies.count_search_concept)]
    assert limit.limit.amount == 60
