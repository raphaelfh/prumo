"""A create that is sent again because its answer was lost finds what it made the first time.

The client names each thing it asks for with a ``request_id`` and sends the same one again. The
row's id is derived from it and from the scope the row goes into, so it can never name a row
elsewhere, and the lock makes the second request wait for the first. Call it before any other
lock the create takes of its own, then look for the row in its scope.
"""

from uuid import UUID, uuid4, uuid5

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.advisory_locks import take_advisory_xact_lock


async def hold_new_id(db: AsyncSession, request_id: UUID | None, *scope: UUID) -> UUID:
    """The id of the row to create, held until the end of the transaction."""
    if request_id is None:
        return uuid4()
    row_id = uuid5(request_id, ":".join(map(str, scope)))
    await take_advisory_xact_lock(db, request_id, row_id)
    return row_id
