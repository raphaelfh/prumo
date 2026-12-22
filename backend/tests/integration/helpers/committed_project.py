"""A throwaway project and sessions that really commit, for race tests.

Real sessions, built like the app's (``autoflush=False``), on a project the test
inserts and deletes: the seeded projects are shared with every other suite.
Deleting the project also removes its ``protocol_versions``, which refuse every
other DELETE.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any
from uuid import UUID, uuid4

import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import settings
from tests.integration.conftest import SEED

#: A project row before any manager saved a setting: the column's server
#: default, which existing rows still carry. A save of another key keeps it.
_UNTOUCHED = {"blind_mode": False}

Write = Callable[[AsyncSession], Awaitable[Any]]


@pytest_asyncio.fixture
async def session_factory() -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    engine = create_async_engine(settings.async_database_url, echo=False, pool_pre_ping=True)
    # Mirrors ``app.core.deps.AsyncSessionLocal``.
    yield async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False, autoflush=False)
    await engine.dispose()


@pytest_asyncio.fixture
async def project_id(
    session_factory: async_sessionmaker[AsyncSession],
) -> AsyncGenerator[UUID, None]:
    pid = uuid4()
    async with session_factory() as db:
        await db.execute(
            text(
                "INSERT INTO public.projects (id, name, created_by_id, settings) "
                "VALUES (:id, 'settings-writer-race', :uid, CAST(:settings AS jsonb))"
            ),
            {"id": str(pid), "uid": str(SEED.primary_profile), "settings": json.dumps(_UNTOUCHED)},
        )
        await db.commit()
    try:
        yield pid
    finally:
        async with session_factory() as db:
            await db.execute(text("DELETE FROM public.projects WHERE id = :id"), {"id": str(pid)})
            await db.commit()


async def race(
    session_factory: async_sessionmaker[AsyncSession], first: Write, second: Write
) -> None:
    """``first`` saves and keeps its transaction open; ``second`` must wait on
    the project row until ``first`` commits, then save and commit."""
    async with session_factory() as session_a, session_factory() as session_b:
        await first(session_a)
        task_b = asyncio.create_task(second(session_b))
        try:
            await asyncio.sleep(0.2)
            assert not task_b.done(), "the second save did not wait for the first one's row lock"
            await session_a.commit()
            await asyncio.wait_for(task_b, timeout=10)
            await session_b.commit()
        finally:
            if not task_b.done():
                task_b.cancel()
