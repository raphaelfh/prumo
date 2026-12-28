"""The classifier behind "likely relevant first", on made-up records.

This proves the mechanism, not the gain in a real review: how much earlier the relevant
records come depends on how ``sorting_records`` makes them up. Everything is seeded.
"""

from __future__ import annotations

import math
import os
import random
import subprocess
import sys
from pathlib import Path

import pytest

from app.services.screening_sorting import learn_weights, likely_first, score, words
from tests.unit.sorting_records import (
    KINDS,
    Kind,
    first_order,
    made_up_records,
    mean_over,
    mean_place,
    reading,
    share_read,
    sort_rest,
    with_random_labels,
)

SEEDS = (1, 2, 3, 4, 5)
BACKEND = Path(__file__).resolve().parents[2]


@pytest.mark.parametrize("kind", KINDS)
def test_relevant_records_come_earlier_than_at_random(kind: Kind) -> None:
    lists = {seed: made_up_records(seed, kind) for seed in SEEDS}
    at_random = mean_over(SEEDS, lambda seed: share_read(lists[seed]))
    as_read = mean_over(SEEDS, lambda seed: share_read(reading(lists[seed])))

    assert as_read <= 0.75
    assert as_read <= at_random - 0.15


@pytest.mark.parametrize("kind", KINDS)
def test_the_first_order_alone_helps(kind: Kind) -> None:
    place = mean_over(SEEDS, lambda seed: mean_place(first_order(made_up_records(seed, kind))))

    assert place <= 0.35  # 0.5 is random


def test_labels_given_at_random_bring_no_gain() -> None:
    seeds = range(1, 9)
    lists = {s: with_random_labels(made_up_records(s, "frequent"), s) for s in seeds}
    at_random = mean_over(seeds, lambda seed: share_read(lists[seed]))
    as_read = mean_over(seeds, lambda seed: share_read(reading(lists[seed])))

    assert as_read == pytest.approx(at_random, abs=0.1)


def test_a_word_as_common_in_both_groups_gets_no_weight() -> None:
    kept = [{"trial", "sepsis"}] * 5
    excluded = [{"trial", "mice"}] * 5

    weights = learn_weights(kept, excluded)

    assert set(weights) == {"sepsis", "mice"}
    assert weights["sepsis"] > 0 > weights["mice"]


def test_the_weight_is_the_log_of_the_smoothed_shares() -> None:
    """Another formula is another ``SORTING_VERSION``."""
    weights = learn_weights([{"sepsis"}] * 5, [{"mice"}] * 9 + [{"sepsis"}])

    share = 6 / 15
    assert weights["sepsis"] == pytest.approx(
        math.log((5 + share) / (5 + 1)) - math.log((1 + share) / (10 + 1))
    )


def test_a_word_of_one_answered_record_gets_no_weight() -> None:
    """Even where it would tell the groups apart: one kept record against many excluded."""
    assert learn_weights([{"sepsis"}], [{"mice"}] * 30).keys() == {"mice"}


def test_one_group_alone_teaches_nothing() -> None:
    assert learn_weights([{"sepsis"}] * 9, []) == {}
    assert learn_weights([], [{"mice"}] * 9) == {}


def test_the_same_answers_in_another_order_give_the_same_list() -> None:
    records = made_up_records(6, "frequent")
    answered, rest = records[:200], records[200:]
    shuffled = random.Random(6).sample(answered, len(answered))

    assert sort_rest(shuffled, rest) == sort_rest(answered, rest)


def test_two_processes_give_the_same_list() -> None:
    """A set of strings has another order under each hash seed."""
    code = (
        "from tests.unit.sorting_records import made_up_records, sort_rest\n"
        "from app.services.screening_sorting import score, learn_weights\n"
        "r = made_up_records(7, 'scattered')\n"
        "w = learn_weights([x.words for x in r[:200] if x.relevant],"
        " [x.words for x in r[:200] if not x.relevant])\n"
        "print([(x.number, score(w, x.words).hex()) for x in sort_rest(r[:200], r[200:])])\n"
    )
    printed = {
        subprocess.run(
            [sys.executable, "-c", code],
            cwd=BACKEND,
            env={**os.environ, "PYTHONHASHSEED": seed},
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        for seed in ("1", "2", "3")
    }

    assert len(printed) == 1
    assert printed != {""}


def test_equal_scores_keep_the_starting_order() -> None:
    scored = [("a", 0.0), ("b", 1.5), ("c", 0.0), ("d", 1.5), ("e", -2.0)]

    assert likely_first(scored) == ["b", "d", "a", "c", "e"]


def test_an_empty_text_scores_zero() -> None:
    weights = learn_weights([{"sepsis"}] * 5, [{"mice"}] * 5)

    assert words("", None, None, []) == frozenset()
    assert score(weights, words("", None, None, [])) == 0


def test_a_record_is_the_words_of_its_title_abstract_keywords_and_mesh_terms() -> None:
    assert words("Sepsis in ICU", "A sepsis model, 2020.", ["Machine learning"], ["Humans"]) == {
        *("sepsis", "in", "icu", "model", "machine", "learning", "humans")
    }


@pytest.mark.parametrize(
    ("text", "found"),
    [
        ("Revisão SISTEMÁTICA", {"revisao", "sistematica"}),
        ("Straße", {"strasse"}),
        ("ΣΉΨΗ σήψης", {"σηψη", "σηψησ"}),
        ("Сепсис Ёлка", {"сепсис", "елка"}),
        ("il-6, IL6 and p", {"il", "and"}),
        ("敗血症の", {"敗血", "血症", "症の"}),
        ("COVID患者 癌", {"covid", "患者"}),
        ("ไทย", {"ไท", "ทย"}),
        ("हिन्दी", {"हनद"}),
    ],
)
def test_words_of_every_alphabet(text: str, found: set[str]) -> None:
    assert words(text, None, None, None) == found


def test_a_text_is_the_same_composed_or_decomposed() -> None:
    assert words("revis\u00e3o", None, None, None) == words("revisa\u0303o", None, None, None)


_PT_TOPIC = ("sepse", "mortalidade", "previsão", "aprendizado")
_PT_OTHER = ("ratos", "fígado", "dieta", "receptor")
_PT_FILLER = ("estudo", "pacientes", "resultados", "análise", "dados", "grupo", "tempo", "risco")


def _portuguese(relevant: bool, rng: random.Random) -> frozenset[str]:
    topic = _PT_TOPIC if relevant else _PT_OTHER
    return words(" ".join(rng.sample(topic, 3) + rng.sample(_PT_FILLER, 4)), None, None, None)


def test_a_portuguese_group_is_sorted_once_answers_in_portuguese_exist() -> None:
    """Before that it stands in one block, late in the list but not at its end: the records
    that words speak against come after it. With as many kept as excluded; with few kept
    hardly any word speaks against a record, and the block is nearly last."""
    rng = random.Random(8)
    english = made_up_records(8, "frequent")
    relevant, others = ([r for r in english if r.relevant is side] for side in (True, False))
    kept, excluded = ([r.words for r in group[:20]] for group in (relevant, others))
    rest = [(str(r.number), r.words) for r in others[20:]]
    group = [(f"pt{i}", i % 2 == 0, _portuguese(i % 2 == 0, rng)) for i in range(20)]
    rest[100:100] = [(name, found) for name, _, found in group]

    def places(weights: dict[str, float]) -> dict[str, int]:
        order = likely_first((name, score(weights, found)) for name, found in rest)
        return {name: order.index(name) for name, _, _ in group}

    before = places(learn_weights(kept, excluded))
    assert max(before.values()) < 0.9 * len(rest)

    kept += [_portuguese(True, rng) for _ in range(6)]
    excluded += [_portuguese(False, rng) for _ in range(6)]
    after = places(learn_weights(kept, excluded))
    assert max(after[name] for name, wanted, _ in group if wanted) < min(
        after[name] for name, wanted, _ in group if not wanted
    )
