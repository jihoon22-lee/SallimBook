"""Idempotent planning facts, immutable receipts, and atomic bonus cash linkage."""

from datetime import UTC, datetime

from sqlalchemy import or_, select

from sallimbook.accounts.models import FinancialAccount
from sallimbook.assets.models import Asset
from sallimbook.cashflow import service as cash
from sallimbook.cashflow.calculations import expected_kind, match_receipts
from sallimbook.cashflow.planning_models import BonusAward, ExpectedIncome, IncomePlanningRevision
from sallimbook.cashflow.planning_schemas import BonusResponse, ExpectedResponse
from sallimbook.cashflow.schemas import CashInput
from sallimbook.core.audit import record_event
from sallimbook.core.authorization import require_version, scoped_entity
from sallimbook.core.errors import DomainError
from sallimbook.core.idempotency import IdempotentResult, run_idempotent
from sallimbook.core.types import SEOUL, decimal_krw, krw_string, month_start
from sallimbook.identity.auth_models import HouseholdMember


def response(row):
    schema = BonusResponse if isinstance(row, BonusAward) else ExpectedResponse
    values = {key: getattr(row, key) for key in schema.model_fields}
    for key, value in values.items():
        if key.endswith("_krw") and value is not None:
            values[key] = krw_string(value)
    if values.get("payment_month") is not None:
        values["payment_month"] = values["payment_month"].strftime("%Y-%m")
    return schema(**values)


def _cash_link(session, principal, payload, previous):
    old_id = previous.cash_record_id if previous else None
    wants_cash = payload.active and payload.received and int(payload.net_cash_krw or "0") > 0
    if (
        old_id
        and wants_cash
        and all(
            getattr(previous, key) == value
            for key, value in (
                ("member_id", payload.member_id),
                ("net_cash_krw", decimal_krw(payload.net_cash_krw)),
                ("payment_month", month_start(payload.payment_month)),
            )
        )
    ):
        return old_id
    if old_id:
        original = scoped_entity(session, cash.CashRecord, old_id, principal, for_update=True)
        cash._no_returns(session, principal, original)
        if original.state != "active":
            raise DomainError("SOURCE_DOMAIN_REQUIRED", "연결된 수입 상태를 확인해 주세요.", 409)
        cash._void(session, principal, original, payload.reason)
    if wants_cash:
        # Importing a detail must not create a second fact for an already recorded bonus.
        duplicate = session.scalar(
            select(cash.CashRecord.id)
            .where(
                cash.CashRecord.household_id == principal.household_id,
                cash.CashRecord.member_id == payload.member_id,
                cash.CashRecord.kind == "bonus",
                cash.CashRecord.state == "active",
                cash.CashRecord.period_month == month_start(payload.payment_month),
            )
            .limit(1)
        )
        if duplicate is not None:
            raise DomainError(
                "INCOME_DUPLICATE_SUSPECTED",
                "같은 지급월에 상여 수입이 있어요. 기존 기록을 확인해 주세요.",
                409,
            )
        row = cash.prepare_cash_record(
            session,
            principal,
            CashInput(
                member_id=payload.member_id,
                amount_krw=payload.net_cash_krw,
                period_month=payload.payment_month,
                date_precision="month",
                note=(
                    f"성과연도 {payload.performance_year} · {payload.award_kind}"
                    " · 상여 상세에 연결됨"
                ),
            ),
            kind="bonus",
        )
        return row.id
    return None


def _write(session, principal, payload, key, *, model, kind, record_id=None, if_match=None):
    cash.lock_cash_household(session, principal)
    body = payload.model_dump(mode="json")

    def execute():
        member = scoped_entity(session, HouseholdMember, payload.member_id, principal)
        if member.status != "active":
            raise DomainError("MEMBER_UNAVAILABLE", "현재 가계 구성원을 선택해 주세요.", 422)
        row = (
            scoped_entity(session, model, record_id, principal, for_update=True)
            if record_id
            else None
        )
        if row:
            require_version(row, if_match)
        if (
            kind == "bonus"
            and payload.received
            and month_start(payload.payment_month)
            > datetime.now(UTC).astimezone(SEOUL).date().replace(day=1)
        ):
            raise DomainError("INVALID_OCCURRED_DATE", "실제 수령한 지급월을 확인해 주세요.", 422)
        unique = (
            ("member_id", "label")
            if kind == "expected"
            else ("member_id", "performance_year", "award_kind")
        )
        query = select(model).where(
            model.household_id == principal.household_id,
            *(getattr(model, name) == getattr(payload, name) for name in unique),
        )
        if record_id:
            query = query.where(model.id != record_id)
        same = session.scalar(query)
        if same is not None and same.active:
            raise DomainError(
                "INCOME_PLANNING_DUPLICATE",
                "같은 구성원의 수입 항목이 이미 있어요. 기존 항목을 수정해 주세요.",
                409,
            )
        if same is not None and row is not None:
            raise DomainError(
                "INCOME_PLANNING_DUPLICATE",
                "전에 지운 항목과 같아요. 이 항목을 지우고 새로 추가하면 다시 쓸 수 있어요.",
                409,
            )
        # One added again after it was deleted continues its earlier record.
        revived = same is not None
        row = row or same
        values = payload.model_dump(exclude={"reason"})
        for name, value in values.items():
            if name.endswith("_krw") and value is not None:
                values[name] = decimal_krw(value)
        if kind == "bonus":
            values["payment_month"] = (
                month_start(payload.payment_month) if payload.payment_month else None
            )
            values["cash_record_id"] = _cash_link(session, principal, payload, row)
        before = row.version if row else None
        if row is None:
            row = model(
                **values,
                household_id=principal.household_id,
                created_by_member_id=principal.member_id,
                updated_by_member_id=principal.member_id,
            )
            session.add(row)
        else:
            for name, value in values.items():
                setattr(row, name, value)
            row.version += 1
            row.updated_at = datetime.now(UTC)
            row.updated_by_member_id = principal.member_id
        session.flush()
        snapshot = response(row)
        session.add(
            IncomePlanningRevision(
                household_id=principal.household_id,
                resource_id=row.id,
                version=row.version,
                kind=kind,
                actor_member_id=principal.member_id,
                reason=getattr(payload, "reason", None),
                snapshot=snapshot.model_dump(mode="json"),
                created_at=row.updated_at,
            )
        )
        record_event(
            session,
            principal,
            entity_type=f"{kind}_income" if kind == "expected" else "bonus_award",
            entity_id=row.id,
            action="create" if before is None or revived else "correct",
            before_version=before,
            after_version=row.version,
            changed_fields=values.keys(),
        )
        session.flush()
        return IdempotentResult(row.id, "income_planning", row.version, 200 if record_id else 201)

    result = run_idempotent(
        session,
        principal,
        f"income.{kind}.{'change' if record_id else 'create'}",
        key,
        {"body": body, "id": str(record_id) if record_id else None, "if_match": if_match},
        execute,
    )
    revision = session.get(
        IncomePlanningRevision,
        (principal.household_id, result.resource_id, result.resource_version),
    )
    schema = BonusResponse if kind == "bonus" else ExpectedResponse
    receipt = schema.model_validate(revision.snapshot)
    session.commit()
    return receipt


def create_expected(session, principal, payload, key):
    return _write(session, principal, payload, key, model=ExpectedIncome, kind="expected")


def change_expected(session, principal, record_id, payload, if_match, key):
    return _write(
        session,
        principal,
        payload,
        key,
        model=ExpectedIncome,
        kind="expected",
        record_id=record_id,
        if_match=if_match,
    )


def _previous_account(session, principal, expected, kind, payload):
    """The account of the latest matching record, while it can still take this one."""
    record = cash.CashRecord
    named = record.note.is_not_distinct_from(expected.label)
    previous = session.execute(
        select(record.account_id, FinancialAccount.opened_on, Asset.ended_on)
        .outerjoin(
            FinancialAccount,
            (FinancialAccount.household_id == record.household_id)
            & (FinancialAccount.id == record.account_id),
        )
        .outerjoin(
            Asset,
            (Asset.household_id == FinancialAccount.household_id)
            & (Asset.id == FinancialAccount.asset_id),
        )
        .where(
            record.household_id == principal.household_id,
            record.member_id == expected.member_id,
            record.state == "active",
            record.kind.in_(cash.INCOME_KINDS),
            or_(named, record.kind == kind),
        )
        .order_by(
            named.desc(),
            record.period_month.desc(),
            record.occurred_on.desc().nulls_last(),
            record.created_at.desc(),
            record.id.desc(),
        )
        .limit(1)
    ).first()
    if (
        previous is None
        or previous.ended_on is not None
        or cash._before_start(
            payload.occurred_on, month_start(payload.period_month), previous.opened_on
        )
    ):
        return None
    return previous.account_id


def receive_expected(session, principal, record_id, payload, key):
    """Record the month's actual receipt of an expected income, once for the household."""
    cash.lock_cash_household(session, principal)

    def execute():
        expected = scoped_entity(session, ExpectedIncome, record_id, principal)
        if not expected.active:
            raise DomainError(
                "EXPECTED_INCOME_INACTIVE",
                "사용을 멈춘 예상 수입이에요. 수입 기록에서 직접 입력해 주세요.",
                409,
            )
        month = month_start(payload.period_month)
        if month > cash.utcnow().astimezone(SEOUL).date().replace(day=1):
            raise DomainError(
                "INVALID_OCCURRED_DATE", "아직 오지 않은 달의 수입은 기록할 수 없어요.", 422
            )
        # The household lock is held, so a spouse's receipt is either visible here or waits.
        records = session.scalars(
            select(cash.CashRecord).where(
                cash.CashRecord.household_id == principal.household_id,
                cash.CashRecord.member_id == expected.member_id,
                cash.CashRecord.period_month == month,
                cash.CashRecord.kind.in_(cash.INCOME_KINDS),
                cash.CashRecord.state == "active",
            )
        )
        if expected.id in match_receipts(cash.active_expected(session, principal), records):
            raise DomainError(
                "EXPECTED_ALREADY_RECEIVED", "이 달에 받은 것으로 이미 기록돼 있어요.", 409
            )
        amount = payload.amount_krw
        if amount is None and expected.amount_krw is not None:
            amount = krw_string(expected.amount_krw)
        if amount is None or amount == "0":
            raise DomainError("EXPECTED_AMOUNT_REQUIRED", "받은 금액을 입력해 주세요.", 422)
        kind = expected_kind(expected.label)
        row = cash.prepare_cash_record(
            session,
            principal,
            CashInput(
                member_id=expected.member_id,
                amount_krw=amount,
                period_month=payload.period_month,
                date_precision="month" if payload.occurred_on is None else "day",
                occurred_on=payload.occurred_on,
                account_id=(
                    payload.account_id
                    if "account_id" in payload.model_fields_set
                    else _previous_account(session, principal, expected, kind, payload)
                ),
                # The name ties the record to this expected income; see match_receipts.
                note=expected.label,
            ),
            kind=kind,
        )
        return IdempotentResult(row.id, "cash_record", row.version)

    return cash._finish(
        session,
        principal,
        run_idempotent(
            session,
            principal,
            "income.expected.receive",
            key,
            {
                "id": str(record_id),
                "body": payload.model_dump(mode="json", exclude_unset=True),
            },
            execute,
        ),
    )


def create_bonus(session, principal, payload, key):
    return _write(session, principal, payload, key, model=BonusAward, kind="bonus")


def change_bonus(session, principal, record_id, payload, if_match, key):
    return _write(
        session,
        principal,
        payload,
        key,
        model=BonusAward,
        kind="bonus",
        record_id=record_id,
        if_match=if_match,
    )


def list_records(session, principal, model, cursor=None, limit=100):
    query = select(model).where(model.household_id == principal.household_id)
    if cursor:
        scoped_entity(session, model, cursor, principal)
        query = query.where(model.id > cursor)
    rows = list(session.scalars(query.order_by(model.id).limit(limit + 1)))
    return dict(
        items=[response(row) for row in rows[:limit]],
        next_cursor=rows[limit - 1].id if len(rows) > limit else None,
    )


def bonus_summary(session, principal):
    """Known cash and stock-grant amounts of active awards per performance year, newest first."""
    rows = session.scalars(
        select(BonusAward).where(
            BonusAward.household_id == principal.household_id, BonusAward.active.is_(True)
        )
    ).all()
    years: dict[int, list[BonusAward]] = {}
    for row in rows:
        years.setdefault(row.performance_year, []).append(row)

    def known(records, field):
        return sum(int(getattr(row, field)) for row in records if getattr(row, field) is not None)

    def unknown(records, field):
        return sum(getattr(row, field) is None for row in records)

    try:
        return dict(
            years=[
                dict(
                    performance_year=year,
                    record_count=len(records),
                    net_cash_known_krw=krw_string(known(records, "net_cash_krw")),
                    net_cash_unknown_count=unknown(records, "net_cash_krw"),
                    stock_grant_known_krw=krw_string(known(records, "stock_grant_value_krw")),
                    stock_grant_unknown_count=unknown(records, "stock_grant_value_krw"),
                    known_total_krw=krw_string(
                        known(records, "net_cash_krw") + known(records, "stock_grant_value_krw")
                    ),
                )
                for year, records in sorted(years.items(), reverse=True)
            ]
        )
    except ValueError:
        raise DomainError(
            "AMOUNT_OUT_OF_RANGE", "집계 금액이 지원 범위를 초과합니다.", 422
        ) from None


def guard_linked_cash(session, principal, record_id):
    if session.scalar(
        select(BonusAward.id).where(
            BonusAward.household_id == principal.household_id,
            BonusAward.cash_record_id == record_id,
        )
    ):
        raise DomainError(
            "SOURCE_DOMAIN_REQUIRED", "상여 상세에서 연결된 현금 수입을 정정해 주세요.", 409
        )
