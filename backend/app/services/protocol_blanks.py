"""The blanks of the starting texts of the methods: what a person replaces, in [brackets].

Exactly the blanks of ``frontend/lib/copy/protocolTexts.ts`` (``test_protocol_needs.py``
holds the two together), so a citation or a search field in brackets is never one.
"""

from __future__ import annotations

from app.schemas.protocol import ProtocolFieldValue

BLANKS: tuple[str, ...] = (
    "[a third reviewer]",
    "[agreement, for example 80%]",
    "[number]",
    "[the main data items]",
    "[contacting the authors, or another plan]",
    "[the most relevant items]",
    "[outcomes]",
    "[assignment to the intervention, or adherence to it]",
    "[for example, a sensitivity analysis without studies at high risk of bias]",
    "[2016 version or version 2]",
    "[list]",
    "[list, 2016 version only]",
    "[tests and target condition]",
    "[description]",
    "[how]",
    "[for example, testing the themes without the weaker studies]",
    "[random-effects or common-effect]",
    "[effect measure]",
    "[tau², I² and a prediction interval]",
    "[Randomised and non-randomised studies will be analysed separately.]",
    "[intervention, population or outcome]",
    "[time horizon, if any]",
    "[c-statistic]",
    "[observed to expected ratio]",
    "[model or outcome]",
    "[bivariate or HSROC]",
    "[test or threshold]",
    "[adjusted hazard ratios or odds ratios]",
    "[factor or outcome]",
    "[reason]",
    "[population, topic or outcome]",
    "[the measure used to compare results]",
    "[charts]",
    "[concept, population, context, design and year]",
    "[Number]",
    "[name the two]",
    "[the reference lists of the included studies]",
)


def holds_blank(value: ProtocolFieldValue) -> bool:
    """Whether a starting text still waits for the person's own words in ``value``."""
    return isinstance(value, str) and any(blank in value for blank in BLANKS)
