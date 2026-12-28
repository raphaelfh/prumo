"""Quotas of the search module and of suggested key terms, per person: every token and browser
of one share them."""

from __future__ import annotations

from math import ceil
from uuid import UUID

from limits import RateLimitItem, parse

from app.core.error_handler import RateLimitError
from app.utils.rate_limiter import hit_shared, retry_after

CHECKS = parse("30/minute")
#: Pages of ten records of a query.
RECORDS = parse("20/minute")
#: Runs of every source and their retries together.
RUNS = parse("5/minute")
#: MeSH headings looked up at NLM.
LOOKUPS = parse("30/minute")
#: Counts of an expression on ClinicalTrials.gov.
REGISTER_CHECKS = parse("10/minute")
#: Words counted alone on ClinicalTrials.gov.
REGISTER_WORDS = parse("30/minute")
#: ESearch calls that count a term or a concept, or test known articles.
TERM_COUNTS = parse("60/minute")
#: New requests for AI-suggested terms; each one is a model call.
SUGGESTIONS = parse("5/minute")
#: Spent with it: a request may use 40,000 tokens of a key the project shares.
SUGGESTIONS_HOURLY = parse("30/hour")
#: The same two for the key terms of screening, counted apart.
KEY_TERMS = parse("5/minute")
KEY_TERMS_HOURLY = parse("30/hour")

_COUNTED = {
    "check": "PubMed checks",
    "records": "record lists",
    "run": "searches",
    "register_check": "ClinicalTrials.gov checks",
    "register_words": "ClinicalTrials.gov word counts",
    "mesh": "MeSH lookups",
    "term": "PubMed term counts",
    "suggest": "term suggestions",
    "key_terms": "key term suggestions",
}


def spend(quota: RateLimitItem, name: str, user_id: UUID) -> None:
    """Consume one unit of the person's ``quota``; 429 with ``retry_after`` when none is left."""
    keys = ("search", name, str(user_id))
    if not hit_shared(quota, *keys):
        seconds = retry_after(quota, *keys)
        minutes = ceil(seconds / 60)
        wait = "a minute" if minutes == 1 else f"{minutes} minutes"
        raise RateLimitError(
            f"Too many {_COUNTED[name]}. Try again in {wait}.", retry_after=seconds
        )
