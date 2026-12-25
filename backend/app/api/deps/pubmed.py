"""The one dependency of every route that calls PubMed."""

from app.services.search.preview import OpenPubMed, web_pubmed_client


def pubmed_opener() -> OpenPubMed:
    """An opener, not a client: a missing ``NCBI_EMAIL`` is told only after 404 and 403."""
    return web_pubmed_client
