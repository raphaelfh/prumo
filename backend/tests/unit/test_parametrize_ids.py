"""A long parameter never becomes the test's printed name.

pytest prints the name of every test, and the GitHub runner takes many minutes
to process a line of a megabyte: two such names added up to half an hour to CI.
"""

import pytest


@pytest.mark.parametrize("value", ["a" * 1_000_000, "b" * 1_000_000, b"c" * 1_000_000])
def test_a_long_value_is_named_by_its_length(
    request: pytest.FixtureRequest, value: str | bytes
) -> None:
    assert len(request.node.name) < 100
    assert f"value-{len(value)}-long" in request.node.name


@pytest.mark.parametrize("value", ["short"])
def test_a_short_value_keeps_its_own_name(request: pytest.FixtureRequest, value: str) -> None:
    assert f"[{value}]" in request.node.name
