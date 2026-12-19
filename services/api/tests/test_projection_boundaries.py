"""Negative and boundary fixtures for exact money and manual inventory projections."""

from datetime import date, datetime
from decimal import Decimal

import pytest

from sallimbook.assets.calculations import AssetMonth, AssetValue, asset_totals, owned_valuation
from sallimbook.cashflow.calculations import IncomeValue
from sallimbook.cashflow.scheduling import occurrence_dates, payment_breakdown, settlement_totals
from sallimbook.homecare.calculations import (
    StockMovement,
    consumable_status,
    next_check_on,
    stock_balance,
)
from sallimbook.insurance.calculations import (
    Allocation,
    InsuranceReturn,
    MedicalPayment,
    MedicalRefund,
    Payout,
    insurance_summary,
)


@pytest.mark.parametrize(
    "change",
    [
        {"asset_id": ""},
        {"kind": "deposit"},
        {"verification_state": "assumed"},
        {"included": 1},
        {"household_share": Decimal("NaN")},
        {"household_share": Decimal("1.001")},
        {"household_share": 1},
        {"amount_krw": None},
        {"amount_krw": -1},
    ],
)
def test_asset_sources_must_keep_exact_identity_scope_and_precision(change):
    with pytest.raises(ValueError):
        AssetValue(**({"asset_id": "house", "amount_krw": 0} | change))


def test_no_unknown_source_types_or_unrecognized_asset_basis():
    with pytest.raises(ValueError):
        owned_valuation(10, household_share=Decimal("0.5"), basis="household")
    with pytest.raises(ValueError):
        asset_totals([{"asset_id": "house", "amount_krw": 1}])
    with pytest.raises(ValueError):
        AssetMonth("2025-01", (), state="unconfirmed")
    with pytest.raises(ValueError):
        IncomeValue("", "salary", 10)
    with pytest.raises(ValueError):
        IncomeValue("income", "medical_payment", 10)


def test_month_end_anchor_produces_no_payment_outside_window():
    anchor = date(2024, 1, 31)
    with pytest.raises(ValueError):
        occurrence_dates(datetime(2024, 1, 31), anchor, anchor, frequency="monthly")
    with pytest.raises(ValueError):
        occurrence_dates(anchor, anchor, date(2023, 1, 1), frequency="annual")
    assert occurrence_dates(anchor, date(2024, 2, 1), date(2024, 3, 27), frequency="monthly") == (
        date(2024, 2, 29),
    )
    with pytest.raises(ValueError):
        payment_breakdown(0, economic_type="loan", principal_krw=0)
    with pytest.raises(ValueError):
        payment_breakdown(5, economic_type="unknown")
    with pytest.raises(ValueError):
        settlement_totals(0, [0])


def test_insurance_rejects_ambiguous_originals_and_invalid_cross_references():
    row = Allocation("alloc", "case", 15, "fixed")
    paid = Payout("first", 15, (row,))
    with pytest.raises(ValueError):
        MedicalPayment("", "case", 1)
    with pytest.raises(ValueError):
        MedicalPayment("cost", "case", 0)
    with pytest.raises(ValueError):
        Allocation("id", "case", 15, "unsupported")
    with pytest.raises(ValueError):
        Payout("bad", 15, ("alloc",))
    with pytest.raises(ValueError):
        Payout("twice", 30, (row, row))
    with pytest.raises(ValueError):
        Payout("short", 16, (row,))
    with pytest.raises(ValueError):
        insurance_summary([row], [])
    with pytest.raises(ValueError):
        insurance_summary([], [], refunds=[MedicalRefund("refund", "unknown", 10)])
    with pytest.raises(ValueError):
        insurance_summary([], [paid, Payout("second", 15, (row,))])
    with pytest.raises(ValueError):
        insurance_summary([], [paid], returns=[InsuranceReturn("return", "other", "alloc", 1)])


@pytest.mark.parametrize(
    "data",
    [
        ("", "receipt", 1),
        ("r", "receipt", 0),
        ("r", "receipt", True),
        ("r", "receipt", -1),
        ("r", "return_out", 1),
        ("r", "replacement", 1),
        ("r", "reversal", -1),
        ("r", "adjustment", 2, None, "  "),
        ("r", "other", 1),
        ("r", "receipt", 2, "prior"),
    ],
)
def test_inventory_rejects_wrong_sign_unexplained_changes_and_dangling_ids(data):
    with pytest.raises(ValueError):
        StockMovement(*data)


def test_inventory_never_counts_conflicting_sources_and_reversal_of_reversal():
    count = StockMovement("count", "adjustment", 3, reason="합성 재고 확인")
    undo = StockMovement("undo", "reversal", -3, reversal_of="count")
    assert stock_balance([count, count, undo]) == 0
    for sources in [
        [object()],
        [count, StockMovement("count", "receipt", 3)],
        [undo],
        [count, undo, StockMovement("again", "reversal", 3, reversal_of="undo")],
    ]:
        with pytest.raises(ValueError):
            stock_balance(sources)


def test_homecare_requires_seoul_calendar_dates():
    stamp = datetime(2026, 1, 1)
    with pytest.raises(ValueError):
        next_check_on(None, interval_unit="weeks", interval_count=1)
    with pytest.raises(ValueError):
        next_check_on(stamp, interval_unit="months", interval_count=1)
    with pytest.raises(ValueError):
        consumable_status(today=stamp, stock=1, next_check=None)
    with pytest.raises(ValueError):
        consumable_status(today=date(2026, 1, 1), stock=1, next_check=stamp)
