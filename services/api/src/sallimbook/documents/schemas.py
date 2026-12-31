import unicodedata
from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, model_validator

from sallimbook.cashflow.schemas import InputModel, Reason
from sallimbook.documents.models import MAX_DOCUMENT_BYTES, MAX_IMAGE_BYTES
from sallimbook.insurance.schemas import EntityResponse

type DocumentKind = Literal[
    "policy",
    "case",
    "medical_node",
    "expense",
    "claim",
    "appliance",
    "asset",
    "recurring_rule",
    "cash_record",
]
type DocumentState = Literal["pending", "ready", "deleted"]
type DocumentMime = Literal["application/pdf", "image/jpeg", "image/png", "image/webp"]
type UploadMime = DocumentMime | Literal["image/heic", "image/heif"]
Checksum = Annotated[str, StringConstraints(strict=True, pattern=r"^[0-9a-f]{64}$")]

MAX_NAME_LENGTH = 255
_EXTENSIONS: dict[str, tuple[str, ...]] = {
    "application/pdf": ("pdf",),
    "image/jpeg": ("jpg", "jpeg"),
    "image/png": ("png",),
    "image/webp": ("webp",),
}
# Endings that name a picture or PDF format. Anything else after a dot is part of the title.
_FORMAT_ENDINGS = frozenset(
    {"pdf", "jpg", "jpeg", "jpe", "jfif", "png", "webp", "heic", "heif", "hif"}
)


class DocumentTarget(InputModel):
    kind: DocumentKind
    id: UUID


class DocumentCreate(InputModel):
    original_name: Annotated[
        str, StringConstraints(strict=True, min_length=1, max_length=MAX_NAME_LENGTH)
    ]
    mime_type: UploadMime
    size_bytes: Annotated[int, Field(strict=True, ge=1, le=MAX_DOCUMENT_BYTES)]
    checksum_sha256: Checksum
    target: DocumentTarget
    contains_no_card_data: Annotated[bool, Field(strict=True)] = True

    @model_validator(mode="after")
    def filename(self) -> Self:
        if self.contains_no_card_data is not True:
            raise ValueError("Card images or card secrets cannot be attached")
        name = self.original_name
        if (
            name != name.strip()
            or name in {".", ".."}
            or any(c in "/\\" or unicodedata.category(c) in {"Cc", "Cf"} for c in name)
        ):
            raise ValueError("Use a filename without path or control characters")
        if self.mime_type != "application/pdf" and self.size_bytes > MAX_IMAGE_BYTES:
            raise ValueError("Image attachments must be 15 MiB or smaller")
        return self

    @property
    def stored_mime_type(self) -> DocumentMime:
        """HEIC photos are kept as JPEG, which every browser and viewer opens."""
        return "image/jpeg" if self.mime_type in ("image/heic", "image/heif") else self.mime_type

    @property
    def stored_name(self) -> str:
        """The given name with the ending of the type it is kept as, so a download opens."""
        endings = _EXTENSIONS[self.stored_mime_type]
        title, _, ending = self.original_name.rpartition(".")
        if title and ending.lower() in endings:
            return self.original_name
        if not title.strip() or ending.lower() not in _FORMAT_ENDINGS:
            title = self.original_name
        return f"{title[: MAX_NAME_LENGTH - len(endings[0]) - 1].rstrip(' .')}.{endings[0]}"


class DocumentResponse(EntityResponse):
    original_name: str
    mime_type: DocumentMime
    size_bytes: int
    checksum_sha256: str
    state: DocumentState
    pending_expires_at: datetime
    stored_at: datetime | None
    orphaned_at: datetime | None
    deleted_at: datetime | None
    active_link_count: int = Field(ge=0)


class DocumentListResponse(BaseModel):
    items: list[DocumentResponse]
    next_cursor: UUID | None


class DocumentLinkCreate(InputModel):
    document_id: UUID
    target: DocumentTarget


class DocumentLinkResponse(EntityResponse):
    document_id: UUID
    target: DocumentTarget
    active: bool
    ended_at: datetime | None
    end_reason: str | None


class DocumentLinkListResponse(BaseModel):
    items: list[DocumentLinkResponse]
    next_cursor: UUID | None


class DocumentReason(InputModel):
    reason: Reason = Field(default="사용자 삭제", repr=False)


class DocumentMutationReference(BaseModel):
    id: UUID
    version: int = Field(ge=1)
