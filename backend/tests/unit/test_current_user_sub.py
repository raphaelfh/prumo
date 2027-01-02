"""``get_current_user_sub``: the signed-in person's id, or 401."""

from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.api.deps.security import get_current_user_sub
from app.core.security import TokenPayload


@pytest.mark.asyncio
async def test_the_subject_is_the_persons_id() -> None:
    person = uuid4()
    assert await get_current_user_sub(TokenPayload(sub=str(person))) == person


@pytest.mark.asyncio
@pytest.mark.parametrize("subject", ["", "not-a-uuid"])
async def test_a_subject_that_is_no_uuid_is_refused(subject: str) -> None:
    with pytest.raises(HTTPException) as refused:
        await get_current_user_sub(TokenPayload(sub=subject))
    assert refused.value.status_code == 401
