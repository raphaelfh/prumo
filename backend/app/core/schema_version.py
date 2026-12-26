"""Which Alembic revisions the database holds, against those this image ships."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, create_engine

_BACKEND_DIR = Path(__file__).resolve().parents[2]
#: A host that does not answer must not hold a boot.
_CONNECT_TIMEOUT_S = 10


@dataclass(frozen=True)
class SchemaVersion:
    #: Heads of this image that the database is not at.
    pending: frozenset[str]
    #: Revisions of the database that this image does not have: a newer image migrated it.
    unknown: frozenset[str]


@dataclass(frozen=True)
class ImageRevisions:
    heads: frozenset[str]
    known: frozenset[str]

    def compare(self, current: frozenset[str]) -> SchemaVersion:
        """These revisions against the ones a database is at: the one rule of web and worker."""
        return SchemaVersion(pending=self.heads - current, unknown=current - self.known)


def alembic_config() -> Config:
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic").replace("%", "%%"))
    return config


@lru_cache(maxsize=1)
def image_revisions() -> ImageRevisions:
    script = ScriptDirectory.from_config(alembic_config())
    return ImageRevisions(
        heads=frozenset(script.get_heads()),
        known=frozenset(revision.revision for revision in script.walk_revisions()),
    )


def current_revisions(connection: Connection) -> frozenset[str]:
    return frozenset(MigrationContext.configure(connection).get_current_heads())


def read_schema_version(database_url: str) -> SchemaVersion:
    """Web's read, before its event loop serves: a psycopg connection, closed on return."""
    engine = create_engine(
        database_url.replace("postgresql://", "postgresql+psycopg://", 1),
        connect_args={"connect_timeout": _CONNECT_TIMEOUT_S},
    )
    try:
        with engine.connect() as connection:
            return image_revisions().compare(current_revisions(connection))
    finally:
        engine.dispose()
