"""Contract checks for ambiguous payments, stock projections, and historical premium estimates."""

from datetime import UTC, date, datetime
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.orm import Session
from test_accounts import account_payload, asset_payload

from sallimbook.accounts.schemas import AccountCreate, AccountPatch
from sallimbook.core.database import get_session, make_engine, readonly_snapshot
from sallimbook.core.errors import DomainError
from sallimbook.homecare.purchase_calculations import (
    MAX_AGGREGATE_QUANTITY,
    projected_replacements,
    purchase_quantities,
)
from sallimbook.insurance.event_schemas import (
    ActualPayment,
    AllocationInput,
    AllocationLinkPatch,
    ClaimCreate,
    ClaimPatch,
    QuickVisitInput,
)
from sallimbook.insurance.summary_service import _estimate, _in_effect, _index


@pytest.mark.parametrize(
    ("unit", "count"), [("weeks", 1), ("manual", 1), ("months", 121), ("days", True), ("days", 0)]
)
def test_purchase_plan_rejects_an_unrepresentable_schedule(unit, count):
    day = date(2024, 2, 29)
    with pytest.raises(ValueError):
        projected_replacements(day, day, day, unit, count)


def test_purchase_projection_cannot_mix_time_instants_or_overflow_the_quantity():
    day = date(2024, 2, 29)
    with pytest.raises(ValueError):
        projected_replacements(datetime(2024, 2, 29), day, day, "manual", None)
    with pytest.raises(ValueError):
        purchase_quantities([1], True, 0, 0)
    with pytest.raises(ValueError):
        purchase_quantities([MAX_AGGREGATE_QUANTITY, 1], 0, 0, 0)


def test_medical_amounts_have_one_payment_method_and_unique_claim_evidence():
    actor = uuid4()
    item = uuid4()
    day = date(2025, 1, 1)
    with pytest.raises(ValidationError):
        ActualPayment(occurred_on=day, amount_krw="1", card_id=actor, account_id=item)
    for prefix in ("hospital", "pharmacy"):
        with pytest.raises(ValidationError):
            QuickVisitInput(
                occurred_on=day,
                hospital_name="합성 기관",
                **{prefix + "_account_id": actor, prefix + "_card_id": item},
            )
    with pytest.raises(ValidationError):
        ClaimCreate(case_id=actor, policy_id=uuid4(), expense_ids=[item, item])
    with pytest.raises(ValidationError):
        ClaimPatch(expense_ids=[item, item])
    with pytest.raises(ValidationError):
        ClaimPatch(reason="수정 사유만 있음")
    with pytest.raises(ValidationError):
        AllocationInput(case_id=actor, amount_krw="0", benefit_type="fixed")
    with pytest.raises(ValidationError):
        AllocationInput(
            case_id=actor, amount_krw="100", claim_id=item, benefit_type="reimbursement"
        )
    with pytest.raises(ValidationError):
        AllocationLinkPatch(reason="수정 사유만 있음")


def test_prior_paid_month_inactive_links_and_gaps_do_not_double_count_premiums():
    def terms(start, end, amount):
        return SimpleNamespace(
            effective_from=start,
            effective_until=end,
            expected_amount_krw=amount,
            frequency="monthly",
            interval_count=1,
        )

    policy = SimpleNamespace(
        payment_start=None,
        payment_end=None,
        status="active",
        premium_paid_through=date(2024, 1, 31),
    )
    link = SimpleNamespace(rule_id="first", ended_at=datetime(2024, 5, 31, 16, tzinfo=UTC))
    unknown = SimpleNamespace(rule_id="unknown", ended_at=None)
    history = [
        terms(date(2024, 1, 1), date(2024, 3, 1), 100),
        terms(date(2024, 4, 1), date(2024, 5, 1), None),
        terms(date(2024, 5, 1), None, 200),
    ]
    assert _in_effect(history, date(2024, 3, 1)) is None
    assert _estimate(policy, [link, unknown], {"first": history}, date(2024, 9, 30)) == (
        500,
        _index(date(2024, 2, 1)),
        3,
        1,
    )


def test_accounts_refuse_contribution_dates_without_principal_and_invalid_lifecycle():
    with pytest.raises(ValidationError):
        AccountCreate.model_validate(
            account_payload(account_number=None, contributed_as_of="2025-01-01")
        )
    with pytest.raises(ValidationError):
        AccountCreate.model_validate(
            account_payload(
                account_number=None,
                opened_on="2025-02-15",
                asset=asset_payload(ended_on="2025-02-01"),
            )
        )
    with pytest.raises(ValidationError):
        AccountPatch(contributed_krw=None, contributed_as_of="2025-01-01")
    assert AccountPatch(institution_name="합성 기관").institution_name == "합성 기관"


def test_database_setup_rejects_missing_and_non_isolated_targets():
    with pytest.raises(ValueError):
        make_engine("sqlite://")
    with pytest.raises(ValueError):
        make_engine("postgresql+psycopg://", schema="public")
    app = SimpleNamespace(state=SimpleNamespace(engine=None))
    with pytest.raises(DomainError, match="DATABASE_UNAVAILABLE"):
        next(get_session(SimpleNamespace(app=app)))


@pytest.mark.database
def test_read_only_snapshots_release_their_own_transaction_and_preserve_the_caller(db_engine):
    with Session(db_engine) as session:
        with readonly_snapshot(session):
            assert session.scalar(text("SHOW transaction_read_only")) == "on"
            assert session.scalar(text("SHOW transaction_isolation")) == "repeatable read"
        assert not session.in_transaction()
        with session.begin():
            with readonly_snapshot(session):
                assert session.scalar(text("SHOW transaction_read_only")) == "off"
            assert session.in_transaction()
        with readonly_snapshot(session):
            session.rollback()
        assert not session.in_transaction()
