"""The classifier behind "likely relevant first": naive Bayes on words, for one person's list.

Pure: no database, no settings. It learns only from the texts it is given, one person's own
answers: kept (Include or Maybe) and excluded. A record is the set of its words, and only a
word that tells the two groups apart counts. A record that shares few words with the answered
ones, in another language or without an abstract, scores near zero: undecided. While few
records are kept, most telling words speak for keeping, so it stands behind the many records
that have one of them, until the person answers some like it.

The same answers always give the same list. The tests show on made-up records that relevant
ones come earlier; they say nothing of the gain in a real review.

Any change of the rule raises ``SORTING_VERSION``: answers store it, and Methods names it.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from itertools import chain, pairwise
from typing import TypeVar

SORTING_VERSION = 1
# The first order needs this many kept and this many excluded; then one more every so many answers.
MIN_EACH = 5
AGAIN_EVERY = 25
# How many standard errors apart a word's shares in the two groups must be.
MIN_Z = 2.0

_LETTERS = re.compile(r"[^\W\d_]+")
# Written without spaces between words: Thai, Lao, Myanmar, Khmer, Japanese and Chinese.
_UNSPACED = re.compile(
    "([\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff\u3005-\u3007\u3040-\u30ff"
    "\u3400-\u4dbf\u4e00-\u9fff\U00020000-\U0003ffff]+)"
)

_T = TypeVar("_T")


def _plain(text: str) -> str:
    """Compatibility forms unified, accents and other marks dropped, case folded."""
    if text.isascii():
        return text.casefold()
    split = unicodedata.normalize("NFKD", text)
    return "".join(c for c in split if not unicodedata.category(c).startswith("M")).casefold()


def _words_of(letters: str) -> Iterable[str]:
    """One run of letters: a word, or pairs of neighbours where no space parts the words."""
    if letters.isascii():
        return (letters,)
    # ``split`` with a group puts the unspaced runs at the odd places.
    return chain.from_iterable(
        map("".join, pairwise(part)) if i % 2 else (part,)
        for i, part in enumerate(_UNSPACED.split(letters))
    )


def words(
    title: str | None,
    abstract: str | None,
    keywords: Sequence[str] | None,
    mesh_terms: Sequence[str] | None,
) -> frozenset[str]:
    """The record's words of two or more letters, in any alphabet; digits are left out."""
    text = _plain("\n".join((title or "", abstract or "", *(keywords or ()), *(mesh_terms or ()))))
    return frozenset(
        word for run in _LETTERS.findall(text) for word in _words_of(run) if len(word) > 1
    )


def learn_weights(
    kept: Collection[Collection[str]], excluded: Collection[Collection[str]]
) -> dict[str, float]:
    """Each telling word's weight: above zero where it speaks for keeping a record.

    Each item is one answered record's words, each word once.
    """
    if not kept or not excluded:
        return {}
    in_kept = Counter(chain.from_iterable(kept))
    in_excluded = Counter(chain.from_iterable(excluded))
    weights = {}
    for word in in_kept.keys() | in_excluded.keys():
        k, e = in_kept[word], in_excluded[word]
        share = (k + e) / (len(kept) + len(excluded))
        if k + e < 2 or share == 1:
            continue
        error = math.sqrt(share * (1 - share) * (1 / len(kept) + 1 / len(excluded)))
        if abs(k / len(kept) - e / len(excluded)) >= MIN_Z * error:
            weights[word] = math.log((k + share) / (len(kept) + 1)) - math.log(
                (e + share) / (len(excluded) + 1)
            )
    return weights


def score(weights: Mapping[str, float], words: Collection[str]) -> float:
    """The sum of the words' weights. ``fsum``, because a set has another order in each process
    and a plain sum would differ in its last digits."""
    return math.fsum(weights[word] for word in words if word in weights)


def likely_first(scored: Iterable[tuple[_T, float]]) -> list[_T]:
    """The records by score, highest first; equal scores keep the order they come in."""
    return [record for record, _ in sorted(scored, key=lambda pair: pair[1], reverse=True)]
