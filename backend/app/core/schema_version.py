"""Which Alembic revisions the database holds, against those this image ships."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine
from sqlalchemy.engine import URL, make_url

_BACKEND_DIR = Path(__file__).resolve().parents[2]
#: A host that does not answer must not hold a boot, or a waiting worker's next look.
_CONNECT_TIMEOUT_S = 10


@dataclass(frozen=True)
class SchemaVersion:
    #: Heads of this image that the database is not at.
    pending: frozenset[str]
    #: Revisions of the database that this image does not have: a newer image migrated it.
    unknown: frozenset[str]


def alembic_config() -> Config:
    config = Config(str(_BACKEND_DIR / "alembic.ini"))
    config.set_main_option("script_location", str(_BACKEND_DIR / "alembic").replace("%", "%%"))
    return config


@lru_cache(maxsize=1)
def _image_script() -> ScriptDirectory:
    return ScriptDirectory.from_config(alembic_config())


def image_heads() -> frozenset[str]:
    return frozenset(_image_script().get_heads())


def _psycopg_url(database_url: str) -> URL:
    """The URL for psycopg. asyncpg's ``ssl`` option is ``sslmode`` there, with the same values."""
    url = make_url(database_url).set(drivername="postgresql+psycopg")
    if "ssl" not in url.query:
        return url
    return url.set(query={"sslmode": url.query["ssl"], **url.query}).difference_update_query(
        ["ssl"]
    )


def read_schema_version(database_url: str) -> SchemaVersion:
    """Read the database's revisions over a connection of its own, closed on return."""
    heads = image_heads()
    known = {script.revision for script in _image_script().walk_revisions()}
    engine = create_engine(
        _psycopg_url(database_url),
        connect_args={"connect_timeout": _CONNECT_TIMEOUT_S},
    )
    try:
        with engine.connect() as conn:
            current = frozenset(MigrationContext.configure(conn).get_current_heads())
    finally:
        engine.dispose()
    return SchemaVersion(pending=heads - current, unknown=current - known)
