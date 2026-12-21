"""Storage keys against the REAL storage3 path helper: a key must address what it says."""

from uuid import uuid4

import pytest
from storage3._sync.file_api import relative_path_to_parts

from app.infrastructure.storage.keys import is_plain_key, round_trips
from app.services.article_file_service import key_in_article_path

P, A = uuid4(), uuid4()
OTHER = f"{uuid4()}/{uuid4()}"

TRAVERSAL = [
    f"{P}/{A}/%2e%2e/%2e%2e/{OTHER}/x.pdf",
    f"{P}/{A}/%2E%2E/%2E%2E/{OTHER}/x.pdf",
    f"{P}/{A}/..%2f..%2f{OTHER}/x.pdf",
    f"{P}/{A}/a%2Fb.pdf",
    f"{P}/{A}/x.pdf?y=1",
    f"{P}/{A}/x.pdf#frag",
    f"{P}/{A}/x%00.pdf",
    f"{P}/{A}/x.pdf\x00",
    f"{P}/{A}/x\\y.pdf",
    f"{P}//{A}/x.pdf",
    f"{P}/{A}//x.pdf",
    f"{P}/{A}/../{A}/x.pdf",
    f"{P}/{A}/./x.pdf",
    f"{P}/{A}/",
    f"/{P}/{A}/x.pdf",
    f"{P}/{A}/x\ny.pdf",
]


def test_storage3_still_rewrites_these_keys() -> None:
    """Pins the behaviour the validator guards against: if an upgrade stops doing
    this, the premise of the check changed and this test says so."""
    assert relative_path_to_parts(f"{P}/{A}/%2e%2e/%2e%2e/{OTHER}/x.pdf") == (
        str(P),
        str(A),
        "..",
        "..",
        *OTHER.split("/"),
        "x.pdf",
    )
    assert relative_path_to_parts(f"{P}/{A}/a%2Fb") == (str(P), str(A), "a/b")
    assert relative_path_to_parts(f"{P}/{A}/x?y") == (str(P), str(A), "x")
    assert relative_path_to_parts(f"{P}/{A}/x#y") == (str(P), str(A), "x")


@pytest.mark.parametrize("key", TRAVERSAL)
def test_a_rewritten_or_unsafe_key_is_refused_for_registration(key: str) -> None:
    assert not key_in_article_path(key, P, A)


@pytest.mark.parametrize("key", [k for k in TRAVERSAL if "%" in k or "?" in k or "#" in k])
def test_the_adapter_level_check_catches_what_yarl_rewrites(key: str) -> None:
    assert not round_trips(key)


@pytest.mark.parametrize(
    "key",
    [
        f"{P}/{A}/1700000000000-k3j2h1g0f.pdf",
        f"{P}/{A}/Relatório final (2).pdf",
        f"{P}/{A}/a b.pdf",
    ],
)
def test_a_plain_key_under_the_article_is_accepted(key: str) -> None:
    assert key_in_article_path(key, P, A) and round_trips(key) and is_plain_key(key)


def test_another_articles_prefix_is_refused() -> None:
    assert not key_in_article_path(f"{P}/{uuid4()}/x.pdf", P, A)
    assert not key_in_article_path(f"{uuid4()}/{A}/x.pdf", P, A)


@pytest.mark.parametrize(
    "filename",
    [
        "../../x.pdf",
        "%2e%2e/%2e%2e/q/b/x.pdf",
        "a/b.pdf",
        "x?y#z.pdf",
        "é.pdf",
        "n" * 500,
        None,
        "",
    ],
)
def test_a_built_key_is_plain_and_inside_the_article(filename) -> None:
    from app.infrastructure.storage.keys import build_article_object_key

    key = build_article_object_key(P, A, filename)
    assert key_in_article_path(key, P, A) and key.count("/") == 2
    assert len(key.rsplit(".", 1)[-1]) <= 10
