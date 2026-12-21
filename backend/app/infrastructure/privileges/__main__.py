"""``python -m app.infrastructure.privileges apply | check | regenerate``.

``apply`` repairs a database to the manifest (deploy and restore). ``check`` is
the same plan, printed and never executed, in a read-only transaction: run it
before the first deploy after a restore, against production if need be.
``regenerate`` rewrites ``manifest.json`` from the live ACLs: run it only
against a database built by the migrations, never against a restored one.
"""

from __future__ import annotations

import argparse
import asyncio
import sys

from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.infrastructure.privileges import acl
from app.infrastructure.privileges.plan import Plan


def _print_plan(planned: Plan) -> None:
    if planned.changes:
        print(f"privileges: {len(planned.changes)} change(s) would be made")
        for change in planned.changes:
            print(f"  {change}")
    for blocker in planned.blockers:
        print(f"privileges: BLOCKED: {blocker}", file=sys.stderr)
    if not planned.changes and not planned.blockers:
        print("privileges: no changes")


async def _regenerate(conn: AsyncConnection) -> int:
    await acl.require_environment(conn)
    await conn.exec_driver_sql("SET search_path = public, pg_catalog")
    live = await acl.read_live(conn)
    if live.blockers:
        raise acl.PrivilegeManifestError("cannot regenerate:\n  " + "\n  ".join(live.blockers))
    path = acl.manifest_path()
    path.write_text(acl.dump_manifest(live.privileges), encoding="utf-8")
    print(f"wrote {path}")
    return 0


async def _apply(conn: AsyncConnection) -> int:
    changes = await acl.apply(conn)
    print(f"privileges: {len(changes)} change(s)" if changes else "privileges: no changes")
    for change in changes:
        print(f"  {change}")
    return 0


async def _check(conn: AsyncConnection) -> int:
    planned = await acl.check(conn)
    _print_plan(planned)
    return 1 if planned.changes or planned.blockers else 0


_COMMANDS = {"apply": _apply, "check": _check, "regenerate": _regenerate}


async def _run(command: str) -> int:
    engine = create_async_engine(settings.migration_database_url, poolclass=NullPool)
    try:
        async with engine.begin() as conn:
            return await _COMMANDS[command](conn)
    except acl.PrivilegeManifestError as exc:
        print(f"privileges: {exc}", file=sys.stderr)
        return 1
    finally:
        await engine.dispose()


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m app.infrastructure.privileges")
    parser.add_argument("command", choices=sorted(_COMMANDS))
    return asyncio.run(_run(parser.parse_args().command))


if __name__ == "__main__":
    sys.exit(main())
