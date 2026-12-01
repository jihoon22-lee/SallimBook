from typing import Literal
from uuid import UUID

from pydantic import BaseModel

type SearchItemKind = Literal[
    "asset",
    "account",
    "card",
    "expense_plan",
    "insurance_policy",
    "insurance_case",
    "appliance",
    "consumable",
]


class SearchHit(BaseModel):
    kind: SearchItemKind
    id: UUID
    title: str
    subtitle: str | None = None
    route: str


class GlobalSearchResponse(BaseModel):
    query: str
    total: int
    items: list[SearchHit]
