"""The one dependency of every route that calls NLM's MeSH service."""

from app.services.mesh_client import MeshClient


def mesh_client() -> MeshClient:
    """Building it sends nothing."""
    return MeshClient()
