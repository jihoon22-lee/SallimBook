"""Optional retry protection for metadata creation by older and current clients."""

import hmac
from collections.abc import Callable
from typing import Annotated, Protocol
from uuid import UUID

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import Header
from pydantic import BaseModel, SecretStr
from sqlalchemy.orm import Session

from sallimbook.accounts.crypto import KeyRing
from sallimbook.core.authorization import Principal
from sallimbook.core.errors import DomainError
from sallimbook.core.idempotency import IdempotentResult, run_idempotent

OptionalCreateKey = Annotated[
    str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128)
]


class Registered(Protocol):
    id: UUID
    version: int


def _fingerprint(payload: BaseModel, key_file):
    data = payload.model_dump(mode="json", exclude_unset=True)
    # SecretStr masks distinct numbers identically. Bind the retry to the number
    # without placing a guessable unkeyed hash or the number in the receipt.
    for field in payload.model_fields_set:
        secret = getattr(payload, field)
        if isinstance(secret, SecretStr):
            ring = KeyRing.load(key_file)
            key = HKDF(
                algorithm=hashes.SHA256(),
                length=32,
                salt=None,
                info=b"SallimBook/metadata-idempotency/v1",
            ).derive(ring.keys[ring.active_key_version])
            data[field] = hmac.digest(key, secret.get_secret_value().encode(), "sha256").hex()
    return data


def register_once[T: Registered](
    session: Session,
    principal: Principal,
    operation: str,
    key: str | None,
    payload: BaseModel,
    create: Callable[[Session], T],
    read: Callable[[Session, Principal, UUID], T],
    *,
    key_file=None,
) -> T:
    if key is None:  # existing v2 clients
        return create(session)
    created: T | None = None

    def execute():
        nonlocal created
        # The individual services own their commit. Here that commit releases
        # only a savepoint, so the reservation and the row commit atomically.
        with Session(bind=session.connection(), join_transaction_mode="create_savepoint") as tx:
            created = create(tx)
        return IdempotentResult(created.id, operation, created.version)

    receipt = run_idempotent(
        session, principal, operation + ".create", key, _fingerprint(payload, key_file), execute
    )
    if created is None:
        # A later correction must never be reported as the original submission.
        created = read(session, principal, receipt.resource_id)
        if created.version != receipt.resource_version:
            raise DomainError(
                "VERSION_CONFLICT",
                "이미 등록한 항목이 변경됐습니다. 목록을 다시 확인해 주세요.",
                409,
            )
    session.commit()
    return created
