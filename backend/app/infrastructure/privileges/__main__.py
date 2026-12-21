"""``python -m app.infrastructure.privileges apply | regenerate``.

``apply`` repairs a database to the manifest (deploy and restore). ``regenerate``
rewrites ``manifest.json`` from the live ACLs: run it only against a database
built by the migrations, never against a restored one.
"""

from __future__ import annotations

import argparse
import asyncio
import sys

from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.infrastructure.privileges import acl


async def _run(command: str) -> int:
    engine = create_async_engine(settings.migration_database_url, poolclass=NullPool)
    try:
        if command == "regenerate":
            async with engine.connect() as conn:
                await conn.exec_driver_sql("SET search_path = public, pg_catalog")
                text = acl.dump_manifest(await acl.read_live(conn))
            path = acl.manifest_path()
            path.write_text(text, encoding="utf-8")
            print(f"wrote {path}")
            return 0
        async with engine.begin() as conn:
            changes = await acl.apply(conn)
    except acl.PrivilegeManifestError as exc:
        print(f"privileges: {exc}", file=sys.stderr)
        return 1
    finally:
        await engine.dispose()
    if not changes:
        print("privileges: no changes")
    else:
        print(f"privileges: {len(changes)} change(s)")
        for change in changes:
            print(f"  {change}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m app.infrastructure.privileges")
    parser.add_argument("command", choices=("apply", "regenerate"))
    return asyncio.run(_run(parser.parse_args().command))


if __name__ == "__main__":
    sys.exit(main())
