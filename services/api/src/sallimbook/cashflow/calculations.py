"""Income projections count each limited cash source once and never mutate snapshots."""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Protocol
from uuid import UUID

from sallimbook.cashflow.models import PROJECTED_INCOME_KINDS
from sallimbook.core.types import krw_string


@dataclass(frozen=True)
class IncomeValue:
    source_id: str
    kind: str
    amount_krw: int | Decimal
    state: str = "active"

    def __post_init__(self):
        if (
            not isinstance(self.source_id, str)
            or not self.source_id
            or self.kind not in PROJECTED_INCOME_KINDS
        ):
            raise ValueError("An income source and supported kind are required")
        if self.state not in {"active", "void"} or int(krw_string(self.amount_krw)) <= 0:
            raise ValueError("A cash fact requires positive exact KRW and a known state")


def income_totals(values: Iterable[IncomeValue]) -> dict[str, str | int]:
    sources = {}
    for value in values:
        if value.source_id in sources and sources[value.source_id] != value:
            raise ValueError("Conflicting projections of the same cash source")
        sources[value.source_id] = value
    sums = dict.fromkeys(PROJECTED_INCOME_KINDS, 0)
    count = 0
    for value in sources.values():
        if value.state == "active":
            sums[value.kind] += int(krw_string(value.amount_krw))
            count += 1
    earned = sums["salary"] + sums["bonus"] + sums["other_income"] - sums["income_return"]
    insurance = sums["insurance_receipt"] - sums["insurance_return"]
    return {
        "salary_krw": krw_string(sums["salary"]),
        "bonus_krw": krw_string(sums["bonus"]),
        "other_income_krw": krw_string(sums["other_income"]),
        "income_returns_krw": krw_string(sums["income_return"]),
        "insurance_receipts_krw": krw_string(sums["insurance_receipt"]),
        "insurance_returns_krw": krw_string(sums["insurance_return"]),
        "earned_net_krw": krw_string(earned),
        "insurance_net_krw": krw_string(insurance),
        "net_inflow_krw": krw_string(earned + insurance),
        "record_count": count,
    }


class ExpectedItem(Protocol):
    id: UUID
    member_id: UUID
    label: str
    amount_krw: Decimal | None


class ReceivedItem(Protocol):
    id: UUID
    member_id: UUID | None
    kind: str
    amount_krw: Decimal
    occurred_on: date | None
    note: str | None


def expected_kind(label: str) -> str:
    """The income kind an expected item's name implies; the item itself stores no kind."""
    if "급여" in label or "월급" in label:
        return "salary"
    if "상여" in label or "성과급" in label:
        return "bonus"
    return "other_income"


def match_receipts[E: ExpectedItem, R: ReceivedItem](
    expected: Iterable[E], records: Iterable[R]
) -> dict[UUID, R]:
    """Pair expected incomes with one month's active manual income of the same member.

    A record noted with an expected item's name belongs to that item. The rest pair by the
    kind the name implies, with the same amount; a salary pairs with any amount, the nearest
    first, because the actual pay varies. One record settles at most one expected item.
    """
    expected = sorted(expected, key=lambda item: (item.label, str(item.id)))
    records = sorted(records, key=lambda row: (row.occurred_on or date.max, str(row.id)))
    named = {}
    for row in records:
        named.setdefault((row.member_id, row.note), row)
    pairs = {
        item.id: named[(item.member_id, item.label)]
        for item in expected
        if (item.member_id, item.label) in named
    }
    labels = {(item.member_id, item.label) for item in expected}
    candidates = []
    for item in expected:
        if item.id in pairs:
            continue
        kind = expected_kind(item.label)
        for row in records:
            if (row.member_id, row.kind) != (item.member_id, kind) or (
                (row.member_id, row.note) in labels
            ):
                continue
            unknown = item.amount_krw is None
            difference = 0 if unknown else abs(int(item.amount_krw) - int(row.amount_krw))
            if kind == "salary" or (not unknown and difference == 0):
                candidates.append((unknown, difference, item, row))
    used = set()
    for _, _, item, row in sorted(candidates, key=lambda pair: pair[:2]):
        if item.id not in pairs and row.id not in used:
            pairs[item.id] = row
            used.add(row.id)
    return pairs
