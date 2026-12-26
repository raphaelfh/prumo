"""The dependency of the routes that call ClinicalTrials.gov."""

from app.services.search.register_run import OpenRegister, web_clinicaltrials_client


def clinicaltrials_opener() -> OpenRegister:
    """An opener, not a client: nothing is opened before the refusals that cost nothing."""
    return web_clinicaltrials_client
