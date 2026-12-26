"""The record id of a RIS row, and when a row is a record the project already has."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

import pytest

from app.repositories.article_repository import StoredArticle
from app.repositories.record_id_repository import FileEvent, HeldId, StrongId
from app.schemas.article_import import RisArticleRecord
from app.services.search.record_ids import (
    IdentityIndex,
    SeenRecords,
    has_another_number,
    ids_to_look_up,
    is_same_study,
    known_titles,
    record_id,
    renamed_ids,
    title_key,
)

Tags = dict[str, list[str]]

EMBASE = {"UR": ["https://www.embase.com/search/results?id=L1"]}
SCOPUS_URL = "https://www.scopus.com/inward/record.uri?eid=2-s2.0-85000&doi=10.1%2fx&partnerID=40"
OVID_LINK = "http://ovidsp.ovid.com/ovidweb.cgi?T=JS&PAGE=fulltext&D=med5&AN=30001"


def _record(title: str = "A study", tags: Tags | None = None, **fields: Any) -> RisArticleRecord:
    return RisArticleRecord(title=title, ris_fields=tags or {}, **fields)


def _held(
    article_id: UUID,
    record_id: str = "L1",
    *,
    article_title: str = "A study",
    event_title_key: str | None = None,
    event_id: UUID | None = None,
    is_doubtful: bool = False,
    **article: Any,
) -> HeldId:
    values: dict[str, Any] = {"pmid": None, "doi": None, **article}
    stored = StoredArticle(article_id, article_title, **values)
    return HeldId(record_id, event_title_key, stored, event_id, is_doubtful)


def _seen(
    *held: HeldId,
    in_run: list[tuple[str, UUID | None, int]] | None = None,
    matched: list[StoredArticle] | None = None,
) -> SeenRecords:
    return SeenRecords(
        file_events=[],
        held=held,
        in_run=in_run or [],
        matched=matched or [],
        titles=known_titles([*(one.article for one in held), *(matched or [])], []),
    )


def _at(position: int, article: StoredArticle, *, is_doubtful: bool = False) -> FileEvent:
    return FileEvent(uuid4(), uuid4(), position, None, None, is_doubtful, article)


@pytest.mark.parametrize(
    ("tags", "expected"),
    [
        ({**EMBASE, "U2": ["L1"]}, "L1"),
        ({"UR": ["https://doi.org/10.1/x", SCOPUS_URL]}, "2-s2.0-85000"),
        ({"AN": ["WOS:000100"]}, "WOS:000100"),
        ({"DP": ["EBSCOhost"], "DB": ["cin20"], "AN": ["123"]}, "cin20:123"),
        ({"DB": ["Ovid MEDLINE(R)"], "AN": ["30001"], "ID": ["9"]}, "30001"),
        ({"DB": ["Ovid MEDLINE(R)"], "ID": ["9"], "L2": [OVID_LINK]}, "9"),
        ({"L2": [OVID_LINK]}, "30001"),
        ({"DP": ["http://pesquisa.bvsalud.org/portal"], "ID": ["lil-7"]}, "lil-7"),
        ({"SF": ["ClinicalTrials.gov"], "AN": ["NCT00000001"]}, "NCT00000001"),
        ({"AN": ["123"], "ID": ["9"]}, "55"),  # no site known
        (EMBASE, "55"),  # the site is known, its tag is missing
        ({**EMBASE, "U2": [" "]}, "55"),
        ({"DP": ["EBSCOhost"], "AN": ["123"]}, "55"),
        ({"UR": ["https://example.org/embase.com"], "U2": ["L1"]}, "55"),
    ],
)
def test_record_id_by_layout(tags: Tags, expected: str) -> None:
    assert record_id(_record(tags=tags, pmid="55"), "ris") == expected


def test_only_in_pubmed_the_pmid_comes_before_the_sites_number() -> None:
    record = _record(tags={**EMBASE, "U2": ["L1"]}, pmid=" 55 ")

    assert record_id(record, "pubmed") == "55"
    assert record_id(record, "embase") == "L1"
    assert record_id(_record(tags={**EMBASE, "U2": ["L1"]}), "pubmed") == "L1"


def test_an_id_that_cannot_be_kept_falls_to_the_next_choice() -> None:
    def of(raw: str, **fields: Any) -> str:
        return record_id(_record(tags={**EMBASE, "U2": [raw]}, **fields), "embase")

    assert of("a#2") == "a%232"
    assert of("x" * 200) == "x" * 200
    assert of("x" * 201, pmid="55") == "55"
    assert of("#" * 100, pmid="55") == "55"  # 300 characters once escaped
    assert of("a\x00b", pmid="55") == "55"
    assert of("fp:abc", pmid="55") == "55"  # would pass for an id made here
    assert of("x" * 201).startswith("fp:")


def test_the_fingerprint() -> None:
    fields: dict[str, Any] = {
        "publication_year": 2020,
        "authors": ["Doe, J", "Roe, R"],
        "journal_title": "A Journal",
        "pages": "1-25",
    }
    base = record_id(_record("Editorial", **fields), "ris")

    assert base.startswith("fp:") and len(base) == 35
    assert record_id(_record(" EDITORIAL. ", **fields), "ris") == base
    assert record_id(_record("Editorial", **{**fields, "authors": ["Doe, J"]}), "ris") == base
    for other in (
        {"publication_year": None},
        {"authors": ["Roe, R"]},
        {"authors": None},
        {"journal_title": "B"},
        {"pages": "12-5"},
    ):
        assert record_id(_record("Editorial", **{**fields, **other}), "ris") != base


def test_title_key() -> None:
    assert title_key("A study") == title_key(" a STUDY. ") == title_key("Ａ study")
    assert len(title_key("A study")) == 16
    assert title_key("???") == title_key(" ??? ") != title_key("!!!")


ARTICLE = uuid4()


@pytest.mark.parametrize(
    ("record", "held", "same"),
    [
        (_record("Other", pmid="5"), {"pmid": "5"}, True),
        (_record("Other", doi="https://doi.org/10.1/X"), {"doi": "10.1/x"}, True),
        (_record("Other", pmid="5", doi="10.1/a"), {"pmid": "5", "doi": "10.1/b"}, True),
        (_record("Other"), {}, False),
        (_record("Other", pmid="5"), {}, False),
        (_record("a STUDY."), {}, True),
        (_record("A study", pmid="5"), {"doi": "10.1/x"}, True),
        (_record("A study", doi="10.1/a"), {"doi": "10.1/b"}, False),
        (_record("A study", pmid="5"), {"pmid": "6"}, False),
        (
            _record("A study"),
            {"article_title": "Edited", "event_title_key": title_key("A study")},
            True,
        ),
        (_record("???"), {"article_title": "???"}, True),
        (_record("???"), {"article_title": "!!!"}, False),
    ],
)
def test_same_record(record: RisArticleRecord, held: dict[str, Any], same: bool) -> None:
    found = _seen(_held(ARTICLE, **held)).find(0, record, "L1")

    assert found == (ARTICLE if same else None)


def test_an_equal_identifier_wins_over_an_equal_title() -> None:
    by_title, by_doi = uuid4(), uuid4()
    seen = _seen(_held(by_title), _held(by_doi, "L1#2", article_title="Other", doi="10.1/x"))

    assert seen.find(0, _record("A study", doi="10.1/x"), "L1") == by_doi


def test_the_position_answers_first() -> None:
    there = StoredArticle(uuid4(), "Edited", None, None)
    seen = SeenRecords(
        file_events=[_at(3, there)],
        held=[_held(ARTICLE)],
        in_run=[],
        matched=[],
        titles=known_titles([there, _held(ARTICLE).article], []),
    )

    assert seen.find(3, _record(), "L1") == there.id
    assert seen.find(4, _record(), "L1") == ARTICLE


def test_the_id_to_store() -> None:
    record, second, third = _record("New"), uuid4(), uuid4()
    seen = _seen(_held(ARTICLE))

    assert seen.store(0, record, "L1", ARTICLE) == ("L1", False)
    assert seen.store(1, record, "L1", second) == ("L1#2", False)
    assert seen.store(2, record, "L1", second) == ("L1#2", True)  # keeps the id it has
    assert seen.store(3, record, "L1", third) == ("L1#3", False)
    assert seen.store(4, record, "L2", third) == ("L2", False)


def test_an_id_this_run_holds_for_another_article_is_not_a_repeat() -> None:
    seen = _seen(_held(ARTICLE), in_run=[("L1", ARTICLE, 0)])

    assert seen.store(5, _record("Other"), "L1", uuid4()) == ("L1#2", False)
    assert seen.store(6, _record(), "L1", ARTICLE) == ("L1", True)


def _nine_holders() -> list[HeldId]:
    ids = ["L1", *(f"L1#{n}" for n in range(2, 10))]
    return [_held(uuid4(), held, article_title=f"Title {held}") for held in ids]


def test_a_tenth_holder_gets_a_fingerprint_and_is_found_by_it() -> None:
    record, tenth = _record("New"), uuid4()
    seen = _seen(*_nine_holders())

    assert seen.find(0, record, "L1") is None
    new_id, repeated = seen.store(0, record, "L1", tenth)

    assert new_id.startswith("fp:") and len(new_id) == 35 and not repeated
    # Repeated in the file, and in another file that reads what the first one stored.
    assert seen.find(7, record, "L1") == tenth
    assert seen.store(7, record, "L1", tenth) == (new_id, True)
    stored = _held(tenth, new_id, article_title="Edited", event_title_key=title_key("New"))
    later = _seen(*_nine_holders(), stored)
    assert new_id in ids_to_look_up([(3, record, "L1")], [])
    assert later.find(3, record, "L1") == tenth
    # It keeps its id when one of the nine is free again.
    assert _seen(stored).store(3, record, "L1", tenth) == (new_id, False)


def test_the_fingerprint_of_a_tenth_holder_names_its_number() -> None:
    record, tenth = _record("Editorial"), uuid4()
    others = [
        _held(uuid4(), f"L2{one.record_id[2:]}", article_title="x") for one in _nine_holders()
    ]
    seen = _seen(*_nine_holders(), *others)
    new_id, _ = seen.store(0, record, "L1", tenth)

    # The same text under another number, or under none, is another record.
    assert seen.find(1, record, "L2") is None
    assert seen.store(1, record, "L2", uuid4())[0] != new_id
    plain = record_id(record, "ris")
    assert plain != new_id
    assert seen.find(2, record, plain) is None
    assert seen.store(2, record, plain, uuid4()) == (plain, False)


def test_tenth_holders_that_contradict_each_other_have_their_own_ids() -> None:
    one, other = _record("New", doi="10.1/a"), _record("New", doi="10.1/b")
    seen = _seen(*_nine_holders())
    new_id, _ = seen.store(0, one, "L1", uuid4())

    assert seen.find(1, other, "L1") is None
    assert seen.store(1, other, "L1", uuid4()) == (f"{new_id}#2", False)
    assert f"{new_id}#2" in ids_to_look_up([(0, other, "L1")], [])


def test_equal_fingerprints_are_told_apart_by_their_order_in_the_file() -> None:
    record = _record("Editorial")
    base = record_id(record, "ris")
    first, second = uuid4(), uuid4()
    # Another file brought two; this run holds the one at position 0, and one further on.
    seen = _seen(
        _held(first, base, article_title="Editorial"),
        _held(second, f"{base}#2", article_title="Editorial"),
        in_run=[(base, first, 0), (f"{base}#3", uuid4(), 9)],
    )

    assert seen.find(0, record, base) == first
    assert seen.find(4, record, base) == second
    assert seen.store(4, record, base, second) == (f"{base}#2", False)
    assert seen.find(5, record, base) is None


def test_a_fingerprint_skips_what_the_run_holds_further_on() -> None:
    record = _record("Editorial")
    base = record_id(record, "ris")
    first, second = uuid4(), uuid4()
    # Another file brought two; this run wrote position 5 before position 2.
    seen = _seen(
        _held(first, base, article_title="Editorial"),
        _held(second, f"{base}#2", article_title="Editorial"),
        in_run=[(base, first, 5)],
    )

    assert f"{base}#2" in ids_to_look_up([(2, record, base)], [(base, first, 5)])
    assert seen.find(2, record, base) == second
    assert seen.store(2, record, base, second) == (f"{base}#2", False)
    # Between the two, both ids are taken: one below it, one above.
    assert seen.find(3, record, base) is None
    assert seen.store(3, record, base, uuid4()) == (f"{base}#3", False)


@pytest.mark.parametrize("by_position", [True, False])
def test_a_matched_article_is_held_with_its_own_identity(by_position: bool) -> None:
    own = StoredArticle(ARTICLE, "Its own title", "5", "10.1/own")
    seen = SeenRecords(
        file_events=[_at(0, own)] if by_position else [],
        held=[],
        in_run=[],
        matched=[] if by_position else [own],
        titles=known_titles([own], []),
    )
    seen.store(0, _record("A study", doi="10.1/row"), "L1", ARTICLE)

    # The row's title came with the id, but another PMID or DOI contradicts the article's.
    assert seen.find(1, _record("A study"), "L1") == ARTICLE
    assert seen.find(1, _record("Its own title"), "L1") == ARTICLE
    assert seen.find(1, _record("A study", pmid="6"), "L1") is None
    assert seen.find(1, _record("A study", doi="10.1/row"), "L1") is None
    assert seen.find(1, _record("Other", doi="10.1/own"), "L1") == ARTICLE


def test_a_new_article_is_held_with_the_rows_identity() -> None:
    seen = _seen()
    seen.store(0, _record("A study", pmid="5"), "L1", ARTICLE)

    assert seen.find(1, _record("A study", pmid="6"), "L1") is None
    assert seen.find(1, _record("Other", pmid="5"), "L1") == ARTICLE


def _strong(record_id: str, article_id: UUID, *, to_rename: bool = True) -> StrongId:
    return StrongId(uuid4(), record_id, article_id, to_rename)


def test_renamed_ids() -> None:
    here, other, third = uuid4(), uuid4(), uuid4()
    taken = _strong("L1", other, to_rename=False)
    own = _strong("L2#3", here, to_rename=False)
    first, repeat = _strong("L1", here), _strong("L1", here)
    known = _strong("L2", here)
    freed, kept = _strong("L3#2", here), _strong("L4", third)

    changed = renamed_ids([first, repeat, known, freed, kept, taken, own])

    # A later holder counts too, and an id of the target source is never the one to change.
    assert changed == {
        first.event_id: "L1#2",
        repeat.event_id: "L1#2",
        known.event_id: "L2#3",
        freed.event_id: "L3",
    }


def test_renaming_goes_on_after_the_ninth_holder() -> None:
    held = [_strong(one.record_id, one.article.id, to_rename=False) for one in _nine_holders()]
    tenth, eleventh = _strong("L1", uuid4()), _strong("L1#2", uuid4())

    assert renamed_ids([*held, tenth, eleventh]) == {
        tenth.event_id: "L1#10",
        eleventh.event_id: "L1#11",
    }


@pytest.mark.parametrize(
    ("held_id", "base", "expected"),
    [
        ("mdl-100", "100", True),
        ("mdl-100#2", "100", True),
        ("100", "100", False),
        ("100#2", "100", False),
        (None, "100", False),
        ("fp:aa", "100", False),
        ("mdl-100", "fp:aa", False),
    ],
)
def test_has_another_number(held_id: str | None, base: str, expected: bool) -> None:
    assert has_another_number(held_id, base) is expected


def test_renumber_keeps_one_id_per_article() -> None:
    own, taken_from = uuid4(), uuid4()
    seen = _seen(_held(taken_from, "100", article_title="Other"))
    record = _record("A study", pmid="100")

    def renumber(article_id: UUID, *, in_this_run: bool) -> str:
        return seen.renumber(record, "100", article_id, in_this_run=in_this_run)

    assert [renumber(own, in_this_run=False) for _ in range(2)] == ["100#2", "100#2"]
    # It is another run's event: the row of this one is not a repeat.
    assert seen.store(0, record, "100", own) == ("100#2", False)
    # Of this run, it is one.
    another = uuid4()
    assert renumber(another, in_this_run=True) == "100#3"
    assert seen.store(1, record, "100", another) == ("100#3", True)


LINK = "https://example.org/congress.pdf"
OTHER_LINK = "https://example.org/other"


def _article(title: str = "A study", **fields: Any) -> StoredArticle:
    values: dict[str, Any] = {"pmid": None, "doi": None, "url_landing": LINK, **fields}
    return StoredArticle(uuid4(), title, **values)


@pytest.mark.parametrize(
    ("one", "other", "same"),
    [
        ("Silva, Maria", "Silva, M", True),
        ("Silva, Maria", "Souza, Maria", False),
        ("Conceição, A", "CONCEICAO, Ana", True),
        ("O'Brien, K", "OBrien, K", True),
        ("Smith-Jones, K", "Smith Jones, K", True),
        ("Santos, M", "Silva Santos, M", False),
        ("Silva JA", "Silva, Maria", True),
        ("J. A. Silva", "Silva, Maria", True),
        ("Maria Silva", "Silva, Maria", True),
        ("Maria Silva", "Souza, Maria", False),
        ("Maria Silva", "Maria Souza", False),
        ("Silva JA", "Silva Maria", True),
        ("LI Wei", "Li, Wei", True),
        ("LI Wei", "Wu, Jun", False),
        ("", "Silva, M", True),
        (", M", "Silva, M", True),
        (None, "Silva, M", True),
        # The parser once left character references as they are written.
        ("M&uuml;ller, K", "Müller, K", True),
        ("K. M&#252;ller", "Müller, K", True),
        ("M&uuml;ller, K", "Möller, K", False),
    ],
)
def test_the_family_name_of_the_first_author(one: str | None, other: str, same: bool) -> None:
    for first, second in ((one, other), (other, one)):
        record = _record(authors=None if first is None else [first, "Other, X"], url_landing=LINK)
        article = _article(first_author=second)

        assert is_same_study(record, article, {title_key("A study")}) is same


@pytest.mark.parametrize("field", ["volume", "issue", "pages"])
@pytest.mark.parametrize(
    ("one", "other", "same"),
    [
        ("12", "13", False),
        ("12", "Vol. 12", True),
        ("v12", "V 012", True),
        ("n. 3", "No 03", True),
        ("nº 3", "3", True),
        ("p. 7", "pp. 7", True),
        ("12 Suppl 1", "12(suppl. 1)", True),
        ("12 Suppl 1", "12", False),
        ("S12", "12", False),
        ("12p", "12", False),  # a prefix stands in front
        ("Nov", "v", False),  # a word is not a prefix
        ("V", "N", False),  # nor is all there is
        ("0", "3", False),
        ("0", "00", True),
        (None, "3", True),
        ("", "3", True),
        (" - ", "3", True),
        ("N/A", "3", True),  # says that there is none
        ("n.a.", "3", True),
        ("[s.n.]", "3", True),
        ("S/N", "3", True),
        ("NA12", "12", False),
    ],
)
def test_the_volume_the_issue_and_the_start_page(
    field: str, one: str | None, other: str, same: bool
) -> None:
    for first, second in ((one, other), (other, one)):
        record = _record(url_landing=LINK, **{field: first})

        assert is_same_study(record, _article(**{field: second}), {title_key("A study")}) is same


@pytest.mark.parametrize(
    ("one", "other", "same"),
    [
        ("123-30", "123-130", True),
        ("123", "123\u2013130", True),
        ("123-130", "124-130", False),
        ("S12-S14", "s12", True),
        ("P-123", "P-124", False),
        ("P-123-P-125", "P-123", True),
        ("ix-xii", "ix", True),
        ("ix-xii", "x-xii", False),
        # The parser once took LILACS's link in SP for a page.
        ("https://bvs.example/a.pdf-12", "12", True),
        (" WWW.bvs.example/a1.pdf-12", "12", True),
        ("https://bvs.example/a.pdf", "https://bvs.example/b.pdf", True),
        ("12-https://bvs.example/a.pdf", "13", False),
    ],
)
def test_only_the_start_page_is_compared(one: str, other: str, same: bool) -> None:
    for first, second in ((one, other), (other, one)):
        record = _record(url_landing=LINK, pages=first)

        assert is_same_study(record, _article(pages=second), {title_key("A study")}) is same


@pytest.mark.parametrize(
    ("url", "same"),
    [
        ("https://clinicaltrials.gov/study/NCT00000001", True),
        ("http://www.clinicaltrials.gov/ct2/show/NCT00000001", True),
        ("https://clinicaltrials.gov/ct2/show/results/NCT00000001?term=x", True),
        ("https://clinicaltrials.gov/show/NCT00000001", True),
        ("https://clinicaltrials.gov/search?term=NCT00000001", False),
        ("https://clinicaltrials.gov/study/NCT000000012", False),
        ("https://clinicaltrials.gov", False),
        ("https://example.org/clinicaltrials.gov/study/NCT00000001", False),
        ("https://notclinicaltrials.gov/study/NCT00000001", False),
    ],
)
def test_the_page_of_a_registered_study(url: str, same: bool) -> None:
    record = _record("Brief title", url_landing=url)
    article = _article("Official title", url_landing=url)

    assert is_same_study(record, article, {title_key("Official title")}) is same
    # Of the study at that address only.
    assert not is_same_study(record, _article("Official title"), {title_key("Official title")})


def test_a_link_leads_to_the_first_article_that_agrees() -> None:
    other = _article("Other")
    contradicts = _article(publication_year=1999)
    agrees, too_late = _article(), _article()
    articles = [other, contradicts, agrees, too_late]
    index = IdentityIndex(articles, known_titles(articles, []))

    assert index.find(_record(url_landing=LINK, publication_year=2020)) == agrees.id
    assert index.find(_record("Unknown", url_landing=LINK)) is None
    # A title learned later does not change who is first.
    index.learn(other.id, title_key("A study"))
    assert index.find(_record(url_landing=LINK, publication_year=2020)) == other.id


def test_a_title_stored_with_character_references_is_known_decoded_too() -> None:
    article = _article("Caf&eacute; &amp; sleep")
    # What an event stored is still the key of the title as it was written.
    as_written = title_key("Caf&eacute; &amp; sleep")
    assert as_written != title_key("Café & sleep")

    titles = known_titles([article], [(article.id, as_written)])
    assert titles[article.id] == {as_written, title_key("Café & sleep")}
    for index in (IdentityIndex([article], titles), IdentityIndex([article], known_titles([], []))):
        assert index.find(_record("Café & sleep", url_landing=LINK)) == article.id
        assert index.find(_record("Caf&eacute; &amp; sleep", url_landing=LINK)) == article.id
        assert index.find(_record("Cafe & sleep", url_landing=LINK)) is None


def test_a_doubtful_join_is_kept_only_for_the_same_study() -> None:
    article = StoredArticle(ARTICLE, "Kept", "5", "10.1/a", LINK, 2020, "Silva, M")
    titles = known_titles([article], [(ARTICLE, title_key("Its first title"))])
    event = _at(0, article, is_doubtful=True)
    seen = SeenRecords(file_events=[event], held=[], in_run=[], matched=[], titles=titles)

    for record, kept in (
        (_record("Other", pmid="5"), True),
        (_record("Other", doi="10.1/A"), True),
        (_record("Its first title"), True),
        (_record("Kept", publication_year=2019), False),
        (_record("Other", url_landing=LINK), False),
        (_record("Kept", url_landing=LINK), True),
        (_record("Kept", url_landing=OTHER_LINK), False),
        (_record("Other", pmid="5", url_landing=OTHER_LINK), True),
        (_record("Other", doi="10.1/a", url_landing=OTHER_LINK), True),
    ):
        base = record_id(record, "ris")
        assert seen.find(0, record, base) == (ARTICLE if kept else None)
        assert seen.release(0, record, base, uuid4()) == ({} if kept else {event.event_id: False})


def test_a_released_id_is_free_for_the_record_it_names() -> None:
    lost = title_key("Lost")
    wrong = _held(
        ARTICLE, article_title="Kept", event_title_key=lost, event_id=uuid4(), is_doubtful=True
    )
    seen, record, own = _seen(wrong), _record("Lost"), uuid4()

    assert seen.find(0, record, "L1") is None
    assert seen.release(0, record, "L1", own) == {wrong.event_id: True}
    assert seen.store(0, record, "L1", own) == ("L1", False)

    # Another record with that number does not take the id away.
    seen = _seen(wrong)
    assert seen.release(0, _record("Third"), "L1", own) == {}
    assert seen.store(0, _record("Third"), "L1", own) == ("L1#2", False)


@pytest.mark.parametrize(
    ("article", "record"),
    [
        ({"publication_year": 2001}, {"publication_year": 2002}),
        ({"first_author": "Silva, M"}, {"authors": ["Souza, M"]}),
        ({"issue": "1"}, {"issue": "2"}),
        ({"url_landing": LINK}, {"url_landing": OTHER_LINK}),
    ],
    ids=["year", "author", "issue", "link"],
)
def test_a_doubtful_id_does_not_confirm_what_the_link_rule_refuses(
    article: dict[str, Any], record: dict[str, Any]
) -> None:
    held = {"event_title_key": title_key("A study"), "event_id": uuid4(), **article}
    row = _record(**record)
    doubtful, sure = _held(ARTICLE, is_doubtful=True, **held), _held(ARTICLE, **held)

    assert _seen(doubtful).find(0, row, "L1") is None
    assert _seen(doubtful).release(0, row, "L1", uuid4()) == {doubtful.event_id: True}
    assert _seen(doubtful).find(0, _record(), "L1") == ARTICLE
    # An id that is surely the article's needs no more than the title.
    assert _seen(sure).find(0, row, "L1") == ARTICLE
    assert _seen(sure).release(0, row, "L1", uuid4()) == {}
