"""The model seam of the worker's single-call runs (screening pre-screen, protocol draft,
search term suggestions)."""

from __future__ import annotations

from uuid import UUID

from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.llm_target import LlmTarget
from app.services.screening_ai_runner import ModelFor


def model_for(db: AsyncSession, *, allow_global_key: bool = True) -> ModelFor:
    """The runner's model seam: credentials resolved at execution time, never at start.

    ``allow_global_key=False`` never resolves to the deployment's key; the suggestion job
    passes it.
    """

    async def build(
        target: LlmTarget, *, user_id: UUID, project_id: UUID
    ) -> tuple[Model, str | None]:
        from app.llm.provider import build_model
        from app.services.engine_credentials import resolve_engine_credentials

        credentials = await resolve_engine_credentials(
            db,
            user_id=user_id,
            project_id=project_id,
            engine=target,
            allow_global_key=allow_global_key,
        )
        model = build_model(
            target.provider,
            target.model,
            api_key=credentials.api_key,
            base_url=credentials.base_url,
            output_mode=credentials.output_mode,
            allow_global_key=allow_global_key,
        )
        return model, credentials.key_scope.value if credentials.key_scope else None

    return build
