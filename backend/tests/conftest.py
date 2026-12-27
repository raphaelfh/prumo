"""
Pytest Configuration.

Shared fixtures for all tests.
Supports mock-based tests and integration tests against a real database.
"""

import asyncio
import logging
from collections.abc import AsyncGenerator, Generator
from unittest.mock import AsyncMock, MagicMock, patch

import logfire
import pydantic_ai.models
import pytest
import pytest_asyncio
import structlog
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

# These guards must execute before any `app.*` import:
# - logfire: disable the exporter so tests never emit spans, even when
#   LOGFIRE_TOKEN is set in the developer's environment.
# - pydantic-ai: block real model requests; tests use TestModel/FunctionModel.
logfire.configure(send_to_logfire=False, console=False)
pydantic_ai.models.ALLOW_MODEL_REQUESTS = False

from app.core.config import settings  # noqa: E402
from app.core.deps import get_db, get_supabase  # noqa: E402
from app.core.logging import configure_logging  # noqa: E402
from app.core.security import TokenPayload, get_current_user  # noqa: E402
from app.main import app  # noqa: E402
from tests.unit.helpers.log_privacy import QUIET_LOGGERS  # noqa: E402

# =================== LOGGING ===================


@pytest.fixture(params=[False, True], ids=["info", "debug"])
def logging_set_up(
    request: pytest.FixtureRequest,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> Generator[None, None, None]:
    """``configure_logging`` as the app runs it, undone afterwards."""
    levels = {
        name: logging.getLogger(name).level for name in (*QUIET_LOGGERS, "openai", "anthropic")
    }
    structlog_config = structlog.get_config()
    monkeypatch.delenv("LOGFIRE_TOKEN", raising=False)
    monkeypatch.setattr(settings, "DEBUG", request.param)
    for name in QUIET_LOGGERS:
        logging.getLogger(name).setLevel(logging.NOTSET)
    configure_logging()
    # A logger cached under this set-up would keep it after the test, past ``capture_logs``.
    structlog.configure(cache_logger_on_first_use=False)
    # The root may already have pytest's handlers, so basicConfig set no level.
    caplog.set_level(logging.DEBUG if request.param else logging.INFO)
    yield
    structlog.configure(**structlog_config)
    for name, level in levels.items():
        logging.getLogger(name).setLevel(level)


# =================== MOCK-BASED FIXTURES (for lightweight tests) ===================


@pytest_asyncio.fixture
async def client() -> AsyncGenerator[AsyncClient, None]:
    """
    Fixture that provides an HTTP client for API tests.

    Overrides database and authentication dependencies with mocks.
    Use for tests that do not need a real database.
    """

    # Mock database session
    mock_db = AsyncMock(spec=AsyncSession)
    # A mocked session holds no rows: ``get`` must answer None, not a mock
    # object that every ``is None`` check reads as a real row.
    mock_db.get = AsyncMock(return_value=None)

    async def override_get_db() -> AsyncGenerator[AsyncSession, None]:
        yield mock_db

    async def override_get_current_user() -> TokenPayload:
        return TokenPayload(
            sub="test-user-id",
            email="test@example.com",
            role="authenticated",
            aal="aal1",
        )

    # Mock do Supabase client
    mock_supabase = MagicMock()
    mock_supabase.table.return_value.select.return_value.eq.return_value.execute.return_value = (
        MagicMock(data=[])
    )

    def override_get_supabase() -> MagicMock:
        return mock_supabase

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = override_get_current_user
    app.dependency_overrides[get_supabase] = override_get_supabase

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as ac:
        yield ac

    app.dependency_overrides.clear()


# =================== ENGINE (session-scoped, async-loop-agnostic) ===================


@pytest.fixture(scope="session")
def _engine() -> Generator[AsyncEngine, None, None]:
    """
    Single async engine reused across the test session.

    Intentionally a SYNC fixture: ``create_async_engine`` is a sync
    constructor, and ``NullPool`` means no connections are held between
    calls — each ``engine.connect()`` opens a fresh connection bound to
    the calling loop. This sidesteps pytest-asyncio 1.x loop-scope rules
    that would otherwise forbid a session-scoped async fixture being
    consumed by function-scoped tests.

    ``engine.dispose()`` is async; we run it under a fresh ``asyncio.run``
    at teardown — safe because there are no live connections to evict
    (NullPool).
    """
    engine = create_async_engine(
        settings.async_database_url,
        echo=False,
        poolclass=NullPool,
    )
    yield engine
    asyncio.run(engine.dispose())


# =================== FIXTURES WITH REAL DATABASE ===================


@pytest_asyncio.fixture(scope="function")
async def db_session(_engine: AsyncEngine) -> AsyncGenerator[AsyncSession, None]:
    """
    SAVEPOINT-isolated session for integration tests. The DEFAULT db fixture.

    Inner commits (test code, endpoints under test, services) land in a
    SAVEPOINT that is rolled back at teardown — zero cross-test pollution
    by construction. The ``after_transaction_end`` hook re-opens a fresh
    SAVEPOINT every time an inner commit closes the current one, so the
    outer transaction stays alive until ``finally``.

    Use ``db_session_real`` when you need:
      - Genuine cross-session visibility (test spins its own parallel
        connection and expects to read its own writes).
      - DEFERRED triggers to actually fire (commit-time constraint checks);
        see ``backend/tests/integration/smoke_constraints/``.
    """
    async with _engine.connect() as conn:
        outer_trans = await conn.begin()
        Session = async_sessionmaker(bind=conn, expire_on_commit=False)
        async with Session() as session:
            await session.begin_nested()  # initial SAVEPOINT

            @event.listens_for(session.sync_session, "after_transaction_end")
            def _restart_savepoint(sess, trans):  # type: ignore[no-redef]
                if trans.nested and not trans._parent.nested:
                    sess.begin_nested()

            try:
                yield session
            finally:
                if outer_trans.is_active:
                    await outer_trans.rollback()


@pytest_asyncio.fixture(scope="function")
async def db_session_real(_engine: AsyncEngine) -> AsyncGenerator[AsyncSession, None]:
    """
    Real-commit session — explicit opt-out from SAVEPOINT isolation.

    Commits made through this session persist for the rest of the test
    session unless the test cleans up after itself. Prefer ``db_session``
    unless you specifically need:
      - Cross-session visibility (concurrency tests).
      - DEFERRED trigger coverage.

    Tests using this fixture are responsible for their own teardown
    (``DELETE`` what they ``INSERT``). The 3 existing concurrency tests
    already open their own ``async_sessionmaker`` and do not need this
    fixture; this is for new tests that want a single real-commit session
    without re-implementing the boilerplate.
    """
    async with _engine.connect() as conn:
        Session = async_sessionmaker(bind=conn, expire_on_commit=False)
        async with Session() as session:
            yield session


@pytest_asyncio.fixture
async def db_client(db_session: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    """
    Fixture that provides an HTTP client backed by a REAL database.

    Use for integration tests that need the database.
    """

    async def override_get_db() -> AsyncGenerator[AsyncSession, None]:
        yield db_session

    async def override_get_current_user() -> TokenPayload:
        return TokenPayload(
            sub="test-user-id",
            email="test@example.com",
            role="authenticated",
            aal="aal1",
        )

    # Mock Supabase client (still mocked for Storage)
    mock_supabase = MagicMock()
    mock_supabase.table.return_value.select.return_value.eq.return_value.execute.return_value = (
        MagicMock(data=[])
    )

    def override_get_supabase() -> MagicMock:
        return mock_supabase

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = override_get_current_user
    app.dependency_overrides[get_supabase] = override_get_supabase

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as ac:
        yield ac

    app.dependency_overrides.clear()


# =================== TEST DATA FIXTURES ===================


@pytest.fixture(autouse=True)
def _queue_answers() -> Generator[MagicMock, None, None]:
    """An upload asks the queue before it publishes; the tests run without a broker."""
    with patch("app.services.article_file_service.is_queue_available", return_value=True) as probe:
        yield probe


@pytest.fixture(autouse=True)
def _no_storage_sweep_enqueue() -> Generator[MagicMock, None, None]:
    """A registration queues a storage sweep: never reach a broker from a test.

    Tests of the enqueue itself read this mock or patch the name again.
    """
    with patch("app.services.article_file_service.enqueue_storage_sweep") as enqueue:
        yield enqueue
