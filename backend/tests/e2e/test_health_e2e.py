"""Backend E2E smoke against a live FastAPI stack at ``E2E_API_URL``."""

import os

import httpx
import pytest


@pytest.mark.e2e
def test_health_endpoint_e2e_live_stack() -> None:
    api_url = os.environ.get("E2E_API_URL", "http://127.0.0.1:8000").rstrip("/")

    response = httpx.get(f"{api_url}/health", timeout=5.0)

    assert response.status_code == 200, response.text
