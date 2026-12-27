"""Made-up records for the tests of ``screening_sorting``: no real title or abstract.

Every word is built from syllables. A record is 80 draws of filler, half from a short list
of common words and half from a long list of rare ones, plus topic words that a relevant
record has more often.
"""

from __future__ import annotations

import math
import random
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, replace
from itertools import product
from typing import Literal

from app.services.screening_sorting import (
    AGAIN_EVERY,
    MIN_EACH,
    learn_weights,
    likely_first,
    score,
    words,
)

Kind = Literal["frequent", "scattered"]
KINDS: tuple[Kind, ...] = ("frequent", "scattered")

RECORDS, RELEVANT = 600, 40
_SYLLABLES = ("ba", "ce", "di", "fo", "gu", "la", "me", "ni", "po", "ru", "sa", "te", "vi", "zo")
_WORDS = ["".join(parts) for parts in product(_SYLLABLES, repeat=3)]
_TOPIC, _COMMON, _RARE = _WORDS[:25], _WORDS[25:225], _WORDS[225:]


@dataclass(frozen=True, slots=True)
class MadeUp:
    number: int
    relevant: bool
    words: frozenset[str]


def _topic_words(rng: random.Random, kind: Kind, relevant: bool) -> list[str]:
    if kind == "frequent":
        return [word for word in _TOPIC[:8] if rng.random() < (0.6 if relevant else 0.12)]
    if relevant:
        return rng.sample(_TOPIC, 6)
    return rng.sample(_TOPIC, 3) if rng.random() < 0.25 else []


def made_up_records(seed: int, kind: Kind) -> list[MadeUp]:
    """600 records in their starting order, 40 of them relevant."""
    rng = random.Random(f"{seed} {kind}")
    records = []
    for number in range(RECORDS):
        relevant = number < RELEVANT
        text = rng.choices(_COMMON, k=40) + rng.choices(_RARE, k=40)
        text += _topic_words(rng, kind, relevant)
        rng.shuffle(text)
        found = words(" ".join(text[:10]), " ".join(text[10:]), None, None)
        records.append(MadeUp(number, relevant, found))
    rng.shuffle(records)
    return records


def with_random_labels(records: Sequence[MadeUp], seed: int) -> list[MadeUp]:
    """The same texts, with the relevant ones drawn at random."""
    rng = random.Random(f"labels {seed}")
    drawn = set(rng.sample(range(len(records)), RELEVANT))
    return [replace(record, relevant=i in drawn) for i, record in enumerate(records)]


def sort_rest(answered: Sequence[MadeUp], rest: Sequence[MadeUp]) -> list[MadeUp]:
    """``rest``, in its starting order, sorted by what the answers teach."""
    weights = learn_weights(
        [r.words for r in answered if r.relevant], [r.words for r in answered if not r.relevant]
    )
    return likely_first((record, score(weights, record.words)) for record in rest)


def _orders(records: Sequence[MadeUp]) -> Iterator[tuple[list[MadeUp], list[MadeUp]]]:
    """Each new order while one person reads the whole list: what was read, and what comes."""
    read: list[MadeUp] = []
    rest = list(records)
    learned_from = 0
    while rest:
        read.append(rest.pop(0))
        kept = sum(record.relevant for record in read)
        enough = min(kept, len(read) - kept) >= MIN_EACH
        if enough and (not learned_from or len(read) - learned_from >= AGAIN_EVERY):
            unread = {record.number for record in rest}
            rest = sort_rest(read, [r for r in records if r.number in unread])
            learned_from = len(read)
            yield list(read), list(rest)


def first_order(records: Sequence[MadeUp]) -> list[MadeUp]:
    """What is still unread right after 5 kept and 5 excluded, as the first order lists it."""
    return next(_orders(records))[1]


def reading(records: Sequence[MadeUp]) -> list[MadeUp]:
    """The records in the order one person reads them, sorted again every 25 answers."""
    *_, (read, rest) = _orders(records)
    return read + rest


def share_read(order: Sequence[MadeUp]) -> float:
    """How much of the list is read to find 95% of the relevant records."""
    places = [place for place, record in enumerate(order, start=1) if record.relevant]
    return places[math.ceil(0.95 * len(places)) - 1] / len(order)


def mean_place(order: Sequence[MadeUp]) -> float:
    """The mean place of the relevant records in the list: 0 is the start, 1 the end."""
    places = [place for place, record in enumerate(order) if record.relevant]
    return sum(places) / len(places) / (len(order) - 1)


def mean_over(seeds: Sequence[int], figure: Callable[[int], float]) -> float:
    return sum(figure(seed) for seed in seeds) / len(seeds)
