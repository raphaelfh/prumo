"""A fact reaches the protocol only when its words stand in the person's text."""

from __future__ import annotations

import pytest

from app.services.protocol_draft_quotes import quoted_fact

F = "protocol_metadata.funding"
C = "protocol_metadata.named_contact"
E = "protocol_metadata.named_contact_email"
U = "protocol_metadata.published_protocol_url"
D = "protocol_metadata.start_date"
R_ID = "protocol_metadata.registration_id"
STATUS = "protocol_metadata.review_status"

CASES = {
    "present, across a line break": (
        F,
        "Grant 12/345 of the Health Fund",
        "Funding: grant 12/345 of the\nHealth Fund.",
        "Grant 12/345 of the Health Fund",
    ),
    "absent": (F, "National Science Fund", "Funding: Health Fund.", None),
    "reworded": (F, "Funded by the Health Fund", "The Health Fund pays for it.", None),
    "part of other words": (C, "Ana Lima", "Contact: Mariana Limalde", None),
    "curly quotes and full width": (
        F,
        'The "A" Fund',
        "the \u201cA\u201d \uff26und",
        'The "A" Fund',
    ),
    "after an em dash": (F, "Health Fund", "One funder\u2014Health Fund\u2014paid.", "Health Fund"),
    "stored stripped": (C, "  Ana Lima ", "Contact: Ana Lima.", "Ana Lima"),
    "two characters": (C, "Li", "Contact: Li", None),
    "nothing": (C, "  ", "Contact: Li", None),
    "a registration number": (
        R_ID,
        "CRD42026000001",
        "PROSPERO CRD42026000001.",
        "CRD42026000001",
    ),
    "one digit off": (R_ID, "CRD42026000009", "PROSPERO CRD42026000001.", None),
    "a number cut at a hyphen": (R_ID, "ACTRN126", "Number ACTRN126-22000.", None),
    "a number cut at a comma": (F, "500 thousand", "A grant of 1,500 thousand.", None),
    "a number cut at a soft hyphen": (R_ID, "CRD4202", "CRD4202\u00ad6000001", None),
    "a number cut at a zero width joiner": (R_ID, "CRD4202", "CRD4202\u200d6000001", None),
    "an address cut at its start": (E, "lima@uni.br", "Mail ana.lima@uni.br today", None),
    "an address cut at its end": (E, "ana@uni.br", "Mail ana@uni.br.au today", None),
    "a whole address": (E, "ana.lima@uni.br", "(ana.lima@uni.br).", "ana.lima@uni.br"),
    "a link cut at its path": (U, "https://x.org/p", "See https://x.org/p/12", None),
    "a link cut at its query": (U, "https://x.org/p", "See https://x.org/p?id=12", None),
    "half of a double surname": (C, "Lima", "Contact: Ana Silva-Lima", None),
    "words written": (D, "3 April 2026", "Start: 3 April 2026", "2026-04-03"),
    "another form, one reading": (D, "2026-04-03", "Start: April 3rd, 2026", "2026-04-03"),
    "a short month": (D, "2026-09-03", "Start: 3rd Sept. 2026", "2026-09-03"),
    "ambiguous in the text": (D, "2026-04-03", "Start: 03/04/2026", None),
    "ambiguous, the other order": (D, "2026-03-04", "Start: 03/04/2026", None),
    "ambiguous in the value": (D, "03/04/2026", "Start: 3 April 2026", None),
    "ambiguous, word for word": (D, "03/04/2026", "Start: 03/04/2026", "03/04/2026"),
    "day first": (D, "2026-04-13", "Start: 13/04/2026", "2026-04-13"),
    "month first": (D, "2026-04-13", "Start: 04.13.2026", "2026-04-13"),
    "day and month equal": (D, "2026-04-04", "Start: 04-04-2026", "2026-04-04"),
    "the second date of a range": (D, "2026-12-31", "13/01/2026-31/12/2026", "2026-12-31"),
    "a month only": (D, "January 2026", "Start: January 2026", "January 2026"),
    "a day the text does not give": (D, "2026-01-01", "Start: January 2026", None),
    "an impossible day": (D, "2026-02-30", "Start: 30 February 2026", None),
    "a two digit year": (D, "2026-04-13", "Start: 13/04/26", None),
    "a day cut from another": (D, "2026-04-03", "Start: 13 April 2026", None),
    "a numeric date cut short": (D, "4/2026", "Start: 13/4/2026", None),
    "inside a longer number": (D, "2026-04-03", "Ref 7.13.04.2026-04-031", None),
    "a status": (STATUS, "ongoing", "The review is ongoing.", "ongoing"),
    "a status with its lead": (STATUS, "Review in progress", "Review in progress", "ongoing"),
    "a longer status": (
        STATUS,
        "completed but not published",
        "It is completed but not published",
        "completed_not_published",
    ),
    "a status the text does not state": (STATUS, "discontinued", "The review is ongoing.", None),
    "completed alone": (STATUS, "completed", "Screening was completed.", None),
}


@pytest.mark.parametrize(("key", "value", "text", "stored"), CASES.values(), ids=CASES.keys())
def test_a_quoted_fact(key: str, value: str, text: str, stored: str | None) -> None:
    assert quoted_fact(key, value, text) == stored
