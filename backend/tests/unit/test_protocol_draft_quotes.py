"""A fact reaches the protocol only when its words stand in the person's text."""

from __future__ import annotations

import time

import pytest

from app.services.protocol_draft_quotes import quoted_fact

F = "protocol_metadata.funding"
C = "protocol_metadata.named_contact"
E = "protocol_metadata.named_contact_email"
U = "protocol_metadata.published_protocol_url"
D = "protocol_metadata.start_date"
R_ID = "protocol_metadata.registration_id"
STATUS = "protocol_metadata.review_status"
COUNTRY = "protocol_metadata.country"
SEARCH_URL = "protocol_metadata.published_search_url"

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
        "The review is completed but not published",
        "completed_not_published",
    ),
    "a status the text does not state": (STATUS, "discontinued", "The review is ongoing.", None),
    "completed alone": (STATUS, "completed", "Screening was completed.", None),
    "status: review is": (STATUS, "ongoing", "The review is ongoing.", "ongoing"),
    "status: after the label": (STATUS, "ongoing", "Review status: ongoing", "ongoing"),
    "status: table cell": (
        STATUS,
        "Review Ongoing",
        "Review status\tReview Ongoing\tCountry",
        "ongoing",
    ),
    "status: bare lead": (STATUS, "Review in progress", "Review in progress", "ongoing"),
    "status: this review": (STATUS, "This review is ongoing", "This review is ongoing", "ongoing"),
    "status: value with a dot": (STATUS, "ongoing.", "Status: ongoing.", "ongoing"),
    "status: after a dash": (STATUS, "ongoing", "Status - ongoing", "ongoing"),
    "status: with a comma": (
        STATUS,
        "completed, not published",
        "The review is completed, not published",
        "completed_not_published",
    ),
    "status: was": (STATUS, "discontinued", "This review was discontinued", "discontinued"),
    "status: has been": (
        STATUS,
        "discontinued",
        "The review has been discontinued.",
        "discontinued",
    ),
    "status: being updated": (
        STATUS,
        "published and being updated",
        "Review published and being updated",
        "completed_published_being_updated",
    ),
    "status: negated": (STATUS, "ongoing", "The review is not ongoing.", None),
    "status: negated before": (STATUS, "ongoing", "No review is ongoing.", None),
    "status: negated value": (STATUS, "not ongoing", "The review is not ongoing.", None),
    "status: ongoing trials": (
        STATUS,
        "ongoing",
        "We will search registers for ongoing trials.",
        None,
    ),
    "status: review as a verb": (STATUS, "ongoing", "We will review ongoing trials", None),
    "status: review clinical trials": (
        STATUS,
        "ongoing",
        "We review ongoing clinical trials",
        None,
    ),
    "status: before a noun": (STATUS, "ongoing", "Trial status: ongoing studies were listed", None),
    "status: ongoing and completed": (
        STATUS,
        "ongoing",
        "Aim of the review: ongoing and completed work",
        None,
    ),
    "status: treatment": (STATUS, "discontinued", "participants who discontinued treatment", None),
    "status: trials in progress": (STATUS, "in progress", "trials in progress", None),
    "status: trials completed": (
        STATUS,
        "completed and published",
        "Trials completed and published before 2020",
        None,
    ),
    "status: cut before updated": (
        STATUS,
        "completed published",
        "Review Completed published and being updated",
        None,
    ),
    "status: cut before updated, and": (
        STATUS,
        "completed and published",
        "The review is completed and published and being updated",
        None,
    ),
    "status: not completed": (
        STATUS,
        "completed and published",
        "The review is not completed and published",
        None,
    ),
    "status: pt": (STATUS, "em andamento", "Status: em andamento", "ongoing"),
    "status: pt review": (STATUS, "em andamento", "A revisão está em andamento.", "ongoing"),
    "status: pt label": (STATUS, "Em andamento", "Situação da revisão: Em andamento", "ongoing"),
    "status: pt stopped": (STATUS, "interrompida", "A revisão foi interrompida.", "discontinued"),
    "status: pt published": (
        STATUS,
        "concluída e publicada",
        "Situação: concluída e publicada",
        "completed_published",
    ),
    "status: pt unpublished": (
        STATUS,
        "concluída, não publicada",
        "A revisão está concluída, não publicada.",
        "completed_not_published",
    ),
    "status: pt negated": (STATUS, "em andamento", "A revisão não está em andamento.", None),
    "status: pt none": (STATUS, "em andamento", "Não há revisão em andamento sobre o tema.", None),
    "status: pt studies": (STATUS, "em andamento", "Buscaremos estudos em andamento.", None),
    "status: pt treatment": (STATUS, "interrompida", "pacientes com terapia interrompida", None),
    "status: pt completed alone": (STATUS, "concluída", "A revisão foi concluída.", None),
    "status: pt not started": (STATUS, "não iniciada", "Situação: não iniciada", None),
    "status: es": (STATUS, "en curso", "La revisión está en curso.", "ongoing"),
    "status: es label": (STATUS, "en curso", "Estado de la revisión: en curso", "ongoing"),
    "status: es stopped": (STATUS, "interrumpida", "La revisión fue interrumpida.", "discontinued"),
    "status: es published": (
        STATUS,
        "finalizada y publicada",
        "Estado: finalizada y publicada",
        "completed_published",
    ),
    "status: es unpublished": (
        STATUS,
        "concluida pero no publicada",
        "La revisión está concluida pero no publicada",
        "completed_not_published",
    ),
    "status: es negated": (STATUS, "en curso", "La revisión no está en curso.", None),
    "status: es studies": (STATUS, "en curso", "Buscaremos estudios en curso.", None),
    "status: es completed alone": (STATUS, "concluida", "La revisión fue concluida.", None),
    "status: es not started": (STATUS, "no iniciada", "Estado: no iniciada", None),
    "a right-to-left mark in a name": (C, "Ana Lima", "Contact: Ana\u200f Lima", "Ana Lima"),
    "a byte order mark inside": (C, "Ana Lima", "Ana\ufeff Lima", "Ana Lima"),
    "a soft hyphen in a word": (
        F,
        "Health Foundation",
        "Health Foun\xaddation",
        "Health Foundation",
    ),
    "a number cut at a mark": (R_ID, "CRD4202", "CRD4202\u200e6000001", None),
    "an id after a slash": (
        R_ID,
        "CRD42026000001",
        "https://x.org/view/CRD42026000001",
        "CRD42026000001",
    ),
    "an id after an equals sign": (
        R_ID,
        "CRD42026000001",
        "https://x.org/r?ID=CRD42026000001",
        "CRD42026000001",
    ),
    "an id before a slash": (R_ID, "CRD42026000001", "x.org/CRD42026000001/v2", None),
    "two capitals": (COUNTRY, "UK", "Country: UK", "UK"),
    "two letters not in capitals": (COUNTRY, "Uk", "Country: Uk", None),
    "capitals are not a common word": (F, "WHO", "we include people who smoke", None),
    "capitals as written": (F, "AIDS", "Funding: AIDS trust", "AIDS"),
    "capitals not as written": (F, "AIDS", "hearing aids", None),
    "a date without a digit": (D, "Start", "Start: soon", None),
    "an id without a digit": (R_ID, "PROSPERO", "PROSPERO registration pending", None),
    "an email without an at sign": (E, "Ana Lima", "Contact: Ana Lima", None),
    "a short fact on one line": (C, "Ana Maria\n  Lima", "Ana Maria\nLima", "Ana Maria Lima"),
    "a long fact keeps its lines": (
        F,
        "Health Fund.\nGrant 1.",
        "Health Fund.\nGrant 1.",
        "Health Fund.\nGrant 1.",
    ),
    "a link before a slash and a dot": (
        U,
        "https://x.org/abcd",
        "at https://x.org/abcd/.",
        "https://x.org/abcd",
    ),
    "a link then a new line": (
        U,
        "https://x.org/p",
        "https://x.org/p\nThe search",
        "https://x.org/p",
    ),
    "a link before a list": (U, "https://x.org/p", "https://x.org/p\n- Embase", "https://x.org/p"),
    "a link cut before a slash and query": (U, "https://x.org/p", "https://x.org/p/?id=12", None),
    "a link cut before a port": (U, "https://x.org", "https://x.org:80/p", None),
    "a link cut before a tilde": (U, "https://x.org/a", "https://x.org/a~b", None),
    "a link cut at a wrap": (U, "https://x.org/", "https://x.org/\npath", None),
    "a link cut before its wrapped slash": (U, "https://x.org", "https://x.org/\npath", None),
    "a link cut where the next line goes on": (
        SEARCH_URL,
        "https://x.org/a",
        "https://x.org/a\n/b",
        None,
    ),
}


@pytest.mark.parametrize(("key", "value", "text", "stored"), CASES.values(), ids=CASES.keys())
def test_a_quoted_fact(key: str, value: str, text: str, stored: str | None) -> None:
    assert quoted_fact(key, value, text) == stored


def test_an_absent_fact_in_a_long_repetitive_text_is_cheap() -> None:
    text, value = "a " * 30_000, "a " * 15_000 + "b"
    started = time.perf_counter()
    assert quoted_fact(F, value, text) is None
    assert time.perf_counter() - started < 0.25
