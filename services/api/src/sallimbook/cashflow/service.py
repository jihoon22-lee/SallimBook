"""Manual income and shared cash facts, serialized without changing any snapshot."""

from collections.abc import Sequence
from datetime import UTC, date, datetime
from operator import attrgetter
from uuid import UUID
from weakref import ref

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from sallimbook.accounts.models import FinancialAccount
from sallimbook.assets.models import Asset
from sallimbook.cards.models import Card
from sallimbook.cashflow.calculations import IncomeValue, income_totals, match_receipts
from sallimbook.cashflow.models import (
    FLOWS,
    INCOME_KINDS,
    PROJECTED_INCOME_KINDS,
    REVERSED_KINDS,
    CashRecord,
    CashRecordRevision,
    IncomeConversion,
)
from sallimbook.cashflow.schemas import (
    CashInput,
    CashResponse,
    ConversionResponse,
    DuplicateResponse,
    ExpectedReceipt,
    IncomeConvert,
    IncomeCreate,
    IncomeHistoryResponse,
    IncomeInput,
    IncomeListResponse,
    IncomePatch,
    IncomeReturn,
    IncomeSummaryResponse,
    IncomeTotalsResponse,
    IncomeVoid,
    MemberIncomeSummary,
)
from sallimbook.core.audit import record_event
from sallimbook.core.authorization import Principal, require_version, scoped_entity
from sallimbook.core.database import begin_readonly_snapshot
from sallimbook.core.errors import DomainError
from sallimbook.core.idempotency import IdempotentResult, run_idempotent
from sallimbook.core.pagination import keyset_page
from sallimbook.core.types import SEOUL, decimal_krw, krw_string, month_start
from sallimbook.identity.auth_models import HouseholdMember
from sallimbook.identity.models import Household
from sallimbook.identity.service import utcnow

_VALUES = (
    "household_id",
    "kind",
    "flow",
    "amount_krw",
    "period_month",
    "occurred_on",
    "date_precision",
    "member_id",
    "account_id",
    "card_id",
    "reverses_id",
    "state",
    "note",
    "created_by_member_id",
    "updated_by_member_id",
    "created_at",
    "updated_at",
)


REQUEST_ONLY_FIELDS = frozenset({"duplicate_acknowledged", "reason"})


def lock_cash_household(session: Session, principal: Principal) -> None:
    """Shared mutation order: household -> idempotency/source rows -> account validation.

    Future medical/insurance/fixed-payment services acquire this before their own
    resource locks and create the subtype with the cash fact in one transaction.
    """
    # A single command can create several cash facts. Only reuse a lock held
    # by this exact transaction or savepoint. Rolling back to a savepoint can
    # release a PostgreSQL row lock while the outer transaction stays open.
    transaction = session.get_nested_transaction() or session.get_transaction()
    previous = session.info.get("cash_household_lock")
    if (
        transaction is not None
        and previous is not None
        and previous[0]() is transaction
        and previous[1] == principal.household_id
    ):
        if session.autoflush:
            session.flush()
        return
    if (
        session.scalar(
            select(Household.id).where(Household.id == principal.household_id).with_for_update()
        )
        is None
    ):
        raise DomainError("NOT_FOUND", "요청한 가계를 찾을 수 없습니다.", 404)
    transaction = session.get_nested_transaction() or session.get_transaction()
    if transaction is not None:
        session.info["cash_household_lock"] = (ref(transaction), principal.household_id)


def _response(
    row: CashRecordRevision, *, current: bool = False, has_returns: bool = False
) -> CashResponse:
    # Command replays and historical revisions are immutable receipts, never action targets.
    values = {name: getattr(row, name) for name in _VALUES}
    values["amount_krw"] = krw_string(row.amount_krw)
    values["period_month"] = row.period_month.strftime("%Y-%m")
    return CashResponse(
        **values,
        id=row.cash_record_id,
        version=row.version,
        action=row.action,
        reason=row.reason,
        conversion_id=row.conversion_id,
        editable=current and not has_returns and row.kind in INCOME_KINDS and row.state == "active",
        voidable=(
            current
            and not has_returns
            and row.kind in (*INCOME_KINDS, "income_return")
            and row.state == "active"
        ),
    )


def _current_responses(
    session: Session, principal: Principal, rows: list[CashRecordRevision]
) -> list[CashResponse]:
    # Caller holds the household lock, so revisions and return presence share one state.
    ids = [row.cash_record_id for row in rows]
    returned_ids = (
        set(
            session.scalars(
                select(CashRecord.reverses_id)
                .where(
                    CashRecord.household_id == principal.household_id,
                    CashRecord.reverses_id.in_(ids),
                    CashRecord.state == "active",
                )
                .distinct()
            )
        )
        if ids
        else set()
    )
    from sallimbook.cashflow.planning_models import BonusAward

    linked = (
        set(
            session.scalars(
                select(BonusAward.cash_record_id).where(
                    BonusAward.household_id == principal.household_id,
                    BonusAward.cash_record_id.in_(ids),
                )
            )
        )
        if ids
        else set()
    )
    result = [
        _response(row, current=True, has_returns=row.cash_record_id in returned_ids) for row in rows
    ]
    for item in result:
        if item.id in linked:
            item.editable = False
            item.voidable = False
    return result


def _revision(session: Session, principal: Principal, record_id: UUID, version: int):
    row = session.scalar(
        select(CashRecordRevision).where(
            CashRecordRevision.household_id == principal.household_id,
            CashRecordRevision.cash_record_id == record_id,
            CashRecordRevision.version == version,
        )
    )
    if row is None:
        raise DomainError("NOT_FOUND", "요청한 기록을 찾을 수 없습니다.", 404)
    return row


def _remember(
    session: Session,
    principal: Principal,
    row: CashRecord,
    *,
    action: str,
    reason: str | None = None,
    conversion_id: UUID | None = None,
    changed_fields=(),
    before_version: int | None = None,
) -> None:
    session.flush()
    session.add(
        CashRecordRevision(
            **{name: getattr(row, name) for name in _VALUES},
            cash_record_id=row.id,
            version=row.version,
            action=action,
            reason=reason,
            conversion_id=conversion_id,
        )
    )
    record_event(
        session,
        principal,
        entity_type="cash_record",
        entity_id=row.id,
        action="convert" if action.startswith("convert_") else action,
        before_version=before_version,
        after_version=row.version,
        changed_fields=changed_fields,
    )
    session.flush()


def _validate_actual_date(payload: CashInput) -> None:
    if payload.occurred_on is not None and payload.occurred_on > utcnow().astimezone(SEOUL).date():
        raise DomainError(
            "INVALID_OCCURRED_DATE", "실제 입금·지급이 확인된 날짜를 입력해 주세요.", 422
        )


def _link_date(payload: CashInput) -> date:
    """The day a payment method must still be usable: the actual date or a month's first day."""
    return payload.occurred_on or month_start(payload.period_month)


def _before_start(occurred_on: date | None, month: date, started_on: date | None) -> bool:
    """Whether a record precedes a method's first day; a month total compares by month."""
    if started_on is None:
        return False
    if occurred_on is not None:
        return occurred_on < started_on
    return month < started_on.replace(day=1)


def _validate_links(
    session: Session,
    principal: Principal,
    payload: CashInput,
    *,
    previous: CashRecord | None = None,
    replaces: Sequence[CashRecord] = (),
) -> None:
    _validate_actual_date(payload)
    # A closed account or card still takes records dated through its end, and none takes a
    # record dated before its start. A correction keeps the link of the fact it replaces.
    on = _link_date(payload)
    month = month_start(payload.period_month)
    # Facts this record stands in for: the corrected one, or the sources of a precision
    # conversion in the same month. Only the start-date check looks at them for conversions.
    stands_in_for = [previous] if previous is not None else []
    stands_in_for += [row for row in replaces if row.period_month == month]

    def too_early(started_on: date | None, linked) -> bool:
        # A record that already preceded the start may stay before it while it keeps the same
        # link; a record on or after the start cannot move to before it.
        return _before_start(payload.occurred_on, month, started_on) and not any(
            linked(row) and _before_start(row.occurred_on, row.period_month, started_on)
            for row in stands_in_for
        )

    # Match existing asset/account writers: Asset -> Account -> Member. IDs cannot be retargeted.
    if payload.account_id is not None:
        account = scoped_entity(session, FinancialAccount, payload.account_id, principal)
        asset = scoped_entity(session, Asset, account.asset_id, principal, for_update=True)
        account = scoped_entity(
            session, FinancialAccount, payload.account_id, principal, for_update=True
        )
        relinked = previous is None or previous.account_id != account.id
        if (relinked and asset.ended_on is not None and asset.ended_on < on) or too_early(
            account.opened_on, lambda row: row.account_id == account.id
        ):
            raise DomainError("ACCOUNT_UNAVAILABLE", "사용 중인 입금 계좌를 선택해 주세요.", 422)
    if payload.member_id is not None:
        member = scoped_entity(
            session, HouseholdMember, payload.member_id, principal, for_update=True
        )
        if (previous is None or previous.member_id != member.id) and member.status != "active":
            raise DomainError("MEMBER_UNAVAILABLE", "현재 가계 구성원을 선택해 주세요.", 422)
    if payload.card_id is not None:
        card = scoped_entity(session, Card, payload.card_id, principal, for_update=True)
        relinked = previous is None or previous.card_id != card.id
        if (relinked and card.ended_on is not None and card.ended_on < on) or too_early(
            card.started_on, lambda row: row.card_id == card.id
        ):
            raise DomainError("CARD_UNAVAILABLE", "사용 중인 결제 카드를 선택해 주세요.", 422)


def _active_returns(session: Session, principal: Principal, row: CashRecord) -> list[CashRecord]:
    return list(
        session.scalars(
            select(CashRecord)
            .where(
                CashRecord.household_id == principal.household_id,
                CashRecord.reverses_id == row.id,
                CashRecord.state == "active",
            )
            .order_by(CashRecord.id)
        )
    )


def _no_returns(session: Session, principal: Principal, row: CashRecord) -> None:
    if _active_returns(session, principal, row):
        raise DomainError(
            "INCOME_HAS_RETURNS", "반환 기록을 먼저 확인한 뒤 원본을 정정해 주세요.", 409
        )


def _dated_before(payload: CashInput, original: CashRecord) -> bool:
    """Whether a reversal precedes its original: by day when both have one, else by month."""
    if payload.occurred_on is not None and original.occurred_on is not None:
        return payload.occurred_on < original.occurred_on
    return month_start(payload.period_month) < original.period_month


def prepare_cash_record(
    session: Session,
    principal: Principal,
    payload: CashInput,
    *,
    kind: str,
    reverses_id: UUID | None = None,
    reason: str | None = None,
    conversion_id: UUID | None = None,
    previous: CashRecord | None = None,
    replaces: Sequence[CashRecord] = (),
) -> CashRecord:
    """Flush-only cash fact + typed version + metadata audit, with household validation.

    previous is the voided fact this record corrects; its own links stay usable.
    replaces are the voided sources of a precision conversion; a source that already preceded
    its account's or card's start lets a replacement in the same month stay before it.

    No generic HTTP endpoint exposes non-income kinds. Subtype callers must create exactly
    one subtype referencing this ID (unique household-scoped FK) in this same transaction,
    and use their operation's idempotency reservation. This helper never commits, changes
    account balances, or writes monthly snapshots.
    """
    lock_cash_household(session, principal)
    if kind not in FLOWS or (kind in REVERSED_KINDS) != (reverses_id is not None):
        raise DomainError("INVALID_CASH_KIND", "금전 기록의 종류와 원본을 확인해 주세요.", 422)
    if kind in (*INCOME_KINDS, "income_return") and payload.member_id is None:
        raise DomainError("MEMBER_REQUIRED", "수입 구성원을 선택해 주세요.", 422)
    if kind in PROJECTED_INCOME_KINDS and payload.card_id is not None:
        raise DomainError("INVALID_PAYMENT_METHOD", "입금·반환은 계좌를 선택해 주세요.", 422)
    if reverses_id is not None:
        original = scoped_entity(session, CashRecord, reverses_id, principal, for_update=True)
        if original.kind not in REVERSED_KINDS[kind] or original.state != "active":
            raise DomainError("INVALID_REVERSAL", "반환할 원본을 확인해 주세요.", 409)
        if original.member_id != payload.member_id:
            raise DomainError("INVALID_REVERSAL", "반환과 원본의 구성원을 확인해 주세요.", 422)
        if _dated_before(payload, original):
            raise DomainError("INVALID_REVERSAL", "반환일은 원본 날짜보다 빠를 수 없어요.", 422)
        returned = sum(int(row.amount_krw) for row in _active_returns(session, principal, original))
        if returned + int(payload.amount_krw) > int(original.amount_krw):
            raise DomainError("RETURN_EXCEEDS_ORIGINAL", "반환 합계가 원본 금액을 초과합니다.", 409)
    _validate_links(session, principal, payload, previous=previous, replaces=replaces)
    values = payload.model_dump(include=set(CashInput.model_fields))
    values["amount_krw"] = decimal_krw(payload.amount_krw)
    values["period_month"] = month_start(payload.period_month)
    row = CashRecord(
        **values,
        household_id=principal.household_id,
        kind=kind,
        flow=FLOWS[kind],
        reverses_id=reverses_id,
        state="active",
        created_by_member_id=principal.member_id,
        updated_by_member_id=principal.member_id,
    )
    session.add(row)
    _remember(
        session,
        principal,
        row,
        action="convert_result" if conversion_id else "create",
        reason=reason,
        conversion_id=conversion_id,
        # Request flags are not columns; only fields that describe the stored fact are audited.
        changed_fields=payload.model_fields_set - REQUEST_ONLY_FIELDS,
    )
    return row


def _income_record(session: Session, principal: Principal, record_id: UUID, *, lock=False):
    row = scoped_entity(session, CashRecord, record_id, principal, for_update=lock)
    if row.kind not in PROJECTED_INCOME_KINDS:
        raise DomainError("NOT_FOUND", "요청한 수입 기록을 찾을 수 없습니다.", 404)
    return row


def _manual_active(row: CashRecord, *, allow_return=False):
    kinds = (*INCOME_KINDS, "income_return") if allow_return else INCOME_KINDS
    if row.kind not in kinds:
        raise DomainError("SOURCE_DOMAIN_REQUIRED", "원본을 등록한 영역에서 수정해 주세요.", 409)
    if row.state != "active":
        raise DomainError("INCOME_VOID", "무효 처리된 기록은 수정할 수 없습니다.", 409)


def _scope(payload: IncomeInput):
    return (payload.period_month, payload.kind, payload.member_id)


def _duplicate_rows(
    session: Session,
    principal: Principal,
    *,
    month,
    kind,
    member_id,
    date_precision,
    exclude_id=None,
):
    query = select(CashRecord).where(
        CashRecord.household_id == principal.household_id,
        CashRecord.period_month == month_start(month),
        CashRecord.kind == kind,
        CashRecord.member_id == member_id,
        CashRecord.state == "active",
        CashRecord.date_precision != date_precision,
    )
    if exclude_id is not None:
        query = query.where(CashRecord.id != exclude_id)
    return list(session.scalars(query.order_by(CashRecord.id).limit(21)))


def _check_duplicate(session, principal, payload, acknowledged, exclude_id=None):
    if not acknowledged and _duplicate_rows(
        session,
        principal,
        month=payload.period_month,
        kind=payload.kind,
        member_id=payload.member_id,
        date_precision=payload.date_precision,
        exclude_id=exclude_id,
    ):
        raise DomainError(
            "INCOME_DUPLICATE_SUSPECTED", "같은 월의 일별·월합계 수입을 확인해 주세요.", 409
        )


def _finish(session: Session, principal: Principal, result: IdempotentResult) -> CashResponse:
    response = _response(_revision(session, principal, result.resource_id, result.resource_version))
    session.commit()
    return response


def create_income(session: Session, principal: Principal, payload: IncomeCreate, key: str | None):
    lock_cash_household(session, principal)

    def execute():
        _check_duplicate(session, principal, payload, payload.duplicate_acknowledged)
        row = prepare_cash_record(session, principal, payload, kind=payload.kind)
        return IdempotentResult(row.id, "cash_record", row.version)

    return _finish(
        session,
        principal,
        run_idempotent(
            session,
            principal,
            "income.create",
            key,
            payload.model_dump(mode="json"),
            execute,
        ),
    )


def correct_income(session, principal, record_id, payload: IncomePatch, if_match, key):
    lock_cash_household(session, principal)
    supplied = payload.model_dump(exclude_unset=True, exclude=REQUEST_ONLY_FIELDS)

    def execute():
        row = _income_record(session, principal, record_id, lock=True)
        require_version(row, if_match)
        from sallimbook.cashflow.planning_service import guard_linked_cash

        guard_linked_cash(session, principal, row.id)
        _manual_active(row)
        _no_returns(session, principal, row)
        values = {name: getattr(row, name) for name in IncomeInput.model_fields}
        values.update(
            amount_krw=krw_string(row.amount_krw), period_month=row.period_month.strftime("%Y-%m")
        )
        try:
            candidate = IncomeInput.model_validate(values | supplied)
        except ValidationError:
            raise DomainError(
                "INVALID_INCOME", "수입 날짜·정밀도와 입력 항목을 확인해 주세요.", 422
            ) from None
        _check_duplicate(session, principal, candidate, payload.duplicate_acknowledged, row.id)
        _validate_links(session, principal, candidate, previous=row)
        previous = row.version
        values = candidate.model_dump()
        values.update(
            amount_krw=decimal_krw(candidate.amount_krw),
            period_month=month_start(candidate.period_month),
        )
        for name, value in values.items():
            setattr(row, name, value)
        row.version += 1
        row.updated_by_member_id = principal.member_id
        row.updated_at = datetime.now(UTC)
        _remember(
            session,
            principal,
            row,
            action="correct",
            reason=payload.reason,
            changed_fields=supplied,
            before_version=previous,
        )
        return IdempotentResult(row.id, "cash_record", row.version, 200)

    return _finish(
        session,
        principal,
        run_idempotent(
            session,
            principal,
            "income.correct",
            key,
            {
                "id": str(record_id),
                "if_match": if_match,
                "body": payload.model_dump(mode="json", exclude_unset=True),
            },
            execute,
        ),
    )


def _void(session, principal, row, reason, *, conversion_id=None):
    previous = row.version
    row.state = "void"
    row.version += 1
    row.updated_by_member_id = principal.member_id
    row.updated_at = datetime.now(UTC)
    _remember(
        session,
        principal,
        row,
        action="convert_source" if conversion_id else "void",
        reason=reason,
        conversion_id=conversion_id,
        changed_fields=("state",),
        before_version=previous,
    )


def void_income(session, principal, record_id, payload: IncomeVoid, if_match, key):
    lock_cash_household(session, principal)

    def execute():
        row = _income_record(session, principal, record_id, lock=True)
        require_version(row, if_match)
        from sallimbook.cashflow.planning_service import guard_linked_cash

        guard_linked_cash(session, principal, row.id)
        _manual_active(row, allow_return=True)
        _no_returns(session, principal, row)
        _void(session, principal, row, payload.reason)
        return IdempotentResult(row.id, "cash_record", row.version, 200)

    return _finish(
        session,
        principal,
        run_idempotent(
            session,
            principal,
            "income.void",
            key,
            {"id": str(record_id), "if_match": if_match, "body": payload.model_dump(mode="json")},
            execute,
        ),
    )


def return_income(session, principal, record_id, payload: IncomeReturn, if_match, key):
    lock_cash_household(session, principal)

    def execute():
        original = _income_record(session, principal, record_id, lock=True)
        require_version(original, if_match)
        _manual_active(original)
        cash = CashInput.model_validate(
            payload.model_dump(exclude={"reason"}) | {"member_id": original.member_id}
        )
        row = prepare_cash_record(
            session,
            principal,
            cash,
            kind="income_return",
            reverses_id=original.id,
            reason=payload.reason,
        )
        return IdempotentResult(row.id, "cash_record", row.version)

    return _finish(
        session,
        principal,
        run_idempotent(
            session,
            principal,
            "income.return",
            key,
            {"id": str(record_id), "if_match": if_match, "body": payload.model_dump(mode="json")},
            execute,
        ),
    )


def convert_income(session, principal, payload: IncomeConvert, key):
    lock_cash_household(session, principal)

    def execute():
        versions = {source.id: source.version for source in payload.sources}
        sources = [
            _income_record(session, principal, record_id, lock=True)
            for record_id in sorted(versions)
        ]
        for row in sources:
            require_version(row, f'"{versions[row.id]}"')
            from sallimbook.cashflow.planning_service import guard_linked_cash

            guard_linked_cash(session, principal, row.id)
            _manual_active(row)
            _no_returns(session, principal, row)
        first = sources[0]
        scope = (first.period_month.strftime("%Y-%m"), first.kind, first.member_id)
        if any(
            (row.period_month.strftime("%Y-%m"), row.kind, row.member_id) != scope
            or row.date_precision != first.date_precision
            for row in sources
        ):
            raise DomainError(
                "INVALID_CONVERSION", "같은 월·구성원·종류·정밀도의 원본을 선택해 주세요.", 422
            )
        if any(
            _scope(item) != scope or item.date_precision == first.date_precision
            for item in payload.replacements
        ):
            raise DomainError(
                "INVALID_CONVERSION", "전환할 월·구성원·종류와 반대 정밀도를 확인해 주세요.", 422
            )
        if sum(int(row.amount_krw) for row in sources) != sum(
            int(item.amount_krw) for item in payload.replacements
        ):
            raise DomainError(
                "CONVERSION_TOTAL_MISMATCH", "전환 전후의 수입 합계가 같아야 합니다.", 422
            )
        scope_ids = set(
            session.scalars(
                select(CashRecord.id).where(
                    CashRecord.household_id == principal.household_id,
                    CashRecord.period_month == first.period_month,
                    CashRecord.kind == first.kind,
                    CashRecord.member_id == first.member_id,
                    CashRecord.state == "active",
                )
            )
        )
        if scope_ids != set(versions):
            raise DomainError(
                "INCOMPLETE_CONVERSION", "같은 범위의 활성 수입을 모두 확인해 주세요.", 409
            )
        conversion = IncomeConversion(
            household_id=principal.household_id,
            created_by_member_id=principal.member_id,
            reason=payload.reason,
        )
        session.add(conversion)
        session.flush()
        for row in sources:
            _void(session, principal, row, payload.reason, conversion_id=conversion.id)
        for item in payload.replacements:
            prepare_cash_record(
                session,
                principal,
                item,
                kind=item.kind,
                reason=payload.reason,
                conversion_id=conversion.id,
                replaces=sources,
            )
        record_event(
            session,
            principal,
            entity_type="income_conversion",
            entity_id=conversion.id,
            action="convert",
            before_version=None,
            after_version=1,
            changed_fields=("sources", "replacements"),
        )
        return IdempotentResult(conversion.id, "income_conversion", 1)

    result = run_idempotent(
        session, principal, "income.convert", key, payload.model_dump(mode="json"), execute
    )
    conversion = scoped_entity(session, IncomeConversion, result.resource_id, principal)
    rows = list(
        session.scalars(
            select(CashRecordRevision)
            .where(
                CashRecordRevision.household_id == principal.household_id,
                CashRecordRevision.conversion_id == conversion.id,
            )
            .order_by(CashRecordRevision.cash_record_id)
        )
    )
    response = ConversionResponse(
        id=conversion.id,
        version=1,
        reason=conversion.reason,
        created_at=conversion.created_at,
        sources=[_response(row) for row in rows if row.action == "convert_source"],
        replacements=[_response(row) for row in rows if row.action == "convert_result"],
    )
    session.commit()
    return response


def get_income(session, principal, record_id):
    begin_readonly_snapshot(session)
    row = _income_record(session, principal, record_id)
    return _current_responses(
        session, principal, [_revision(session, principal, row.id, row.version)]
    )[0]


def list_income(
    session, principal, month, *, member_id=None, kind=None, state="active", cursor=None, limit=50
):
    begin_readonly_snapshot(session)
    if member_id is not None:
        scoped_entity(session, HouseholdMember, member_id, principal)
    query = (
        select(CashRecordRevision)
        .join(
            CashRecord,
            (
                (CashRecordRevision.household_id == CashRecord.household_id)
                & (CashRecordRevision.cash_record_id == CashRecord.id)
                & (CashRecordRevision.version == CashRecord.version)
            ),
        )
        .where(
            CashRecord.household_id == principal.household_id,
            CashRecord.period_month == month_start(month),
            CashRecord.kind.in_(PROJECTED_INCOME_KINDS),
        )
    )
    if member_id is not None:
        query = query.where(CashRecord.member_id == member_id)
    if kind is not None:
        query = query.where(CashRecord.kind == kind)
    if state != "all":
        query = query.where(CashRecord.state == state)
    # One month per list: dated rows first, then month totals (no date) by entry.
    rows, next_cursor = keyset_page(
        session,
        query,
        model=CashRecord,
        household_id=principal.household_id,
        keys=(func.coalesce(CashRecord.occurred_on, date(1, 1, 1)), CashRecord.created_at),
        cursor=cursor,
        limit=limit,
        cursor_of=attrgetter("cash_record_id"),
    )
    return IncomeListResponse(
        items=_current_responses(session, principal, rows), next_cursor=next_cursor
    )


def history(session, principal, record_id, *, cursor=None, limit=50):
    begin_readonly_snapshot(session)
    _income_record(session, principal, record_id)
    query = select(CashRecordRevision).where(
        CashRecordRevision.household_id == principal.household_id,
        CashRecordRevision.cash_record_id == record_id,
    )
    if cursor is not None:
        query = query.where(CashRecordRevision.version < cursor)
    rows = list(session.scalars(query.order_by(CashRecordRevision.version.desc()).limit(limit + 1)))
    return IncomeHistoryResponse(
        items=[_response(row) for row in rows[:limit]],
        next_cursor=rows[limit - 1].version if len(rows) > limit else None,
    )


def duplicates(session, principal, *, month, kind, member_id, date_precision):
    begin_readonly_snapshot(session)
    scoped_entity(session, HouseholdMember, member_id, principal)
    rows = _duplicate_rows(
        session,
        principal,
        month=month,
        kind=kind,
        member_id=member_id,
        date_precision=date_precision,
    )
    revisions = {
        row.cash_record_id: row
        for row in session.scalars(
            select(CashRecordRevision)
            .join(
                CashRecord,
                (CashRecordRevision.household_id == CashRecord.household_id)
                & (CashRecordRevision.cash_record_id == CashRecord.id)
                & (CashRecordRevision.version == CashRecord.version),
            )
            .where(
                CashRecord.household_id == principal.household_id,
                CashRecord.id.in_([row.id for row in rows[:20]]),
            )
        )
    }
    return DuplicateResponse(
        suspected=bool(rows),
        truncated=len(rows) > 20,
        items=_current_responses(session, principal, [revisions[row.id] for row in rows[:20]]),
    )


def active_expected(session, principal):
    from sallimbook.cashflow.planning_models import ExpectedIncome

    return list(
        session.scalars(
            select(ExpectedIncome).where(
                ExpectedIncome.household_id == principal.household_id,
                ExpectedIncome.active.is_(True),
            )
        )
    )


def expected_summary(session, principal, rows=None):
    """Current baseline, independent of the selected historical cash month."""
    from sallimbook.cashflow.schemas import ExpectedIncomeSummary, ExpectedMemberSummary

    if rows is None:
        rows = active_expected(session, principal)

    def values(records):
        try:
            amount = krw_string(
                sum(int(row.amount_krw) for row in records if row.amount_krw is not None)
            )
        except ValueError:
            raise DomainError(
                "AMOUNT_OUT_OF_RANGE", "집계 금액이 지원 범위를 초과합니다.", 422
            ) from None
        return dict(
            known_amount_krw=amount,
            record_count=len(records),
            unknown_count=sum(row.amount_krw is None for row in records),
        )

    return ExpectedIncomeSummary(
        **values(rows),
        members=[
            ExpectedMemberSummary(
                member_id=member, **values([r for r in rows if r.member_id == member])
            )
            for member in sorted({r.member_id for r in rows}, key=str)
        ],
    )


def earned_net_by_months(
    session: Session, principal: Principal, first_month: str, last_month: str
) -> dict[str, str]:
    """Read-only batch earned net income per month across [first_month, last_month]."""
    rows = session.execute(
        select(
            CashRecord.period_month,
            CashRecord.id,
            CashRecord.kind,
            CashRecord.amount_krw,
            CashRecord.state,
        ).where(
            CashRecord.household_id == principal.household_id,
            CashRecord.period_month >= month_start(first_month),
            CashRecord.period_month <= month_start(last_month),
            CashRecord.kind.in_(PROJECTED_INCOME_KINDS),
            CashRecord.state == "active",
        )
    ).all()
    grouped: dict[str, list[IncomeValue]] = {}
    for period, row_id, kind, amount_krw, state in rows:
        key = f"{period.year:04d}-{period.month:02d}"
        grouped.setdefault(key, []).append(IncomeValue(str(row_id), kind, amount_krw, state))
    result: dict[str, str] = {}
    try:
        for key, items in grouped.items():
            result[key] = income_totals(items)["earned_net_krw"]
    except ValueError:
        raise DomainError(
            "AMOUNT_OUT_OF_RANGE", "집계 금액이 지원 범위를 초과합니다.", 422
        ) from None
    return result


def summary(session, principal, month):
    begin_readonly_snapshot(session)
    rows = list(
        session.scalars(
            select(CashRecord).where(
                CashRecord.household_id == principal.household_id,
                CashRecord.period_month == month_start(month),
                CashRecord.kind.in_(PROJECTED_INCOME_KINDS),
                CashRecord.state == "active",
            )
        )
    )

    def totals(records):
        try:
            return IncomeTotalsResponse(
                **income_totals(
                    IncomeValue(str(row.id), row.kind, row.amount_krw, row.state) for row in records
                )
            )
        except ValueError:
            raise DomainError(
                "AMOUNT_OUT_OF_RANGE", "집계 금액이 지원 범위를 초과합니다.", 422
            ) from None

    members = sorted({row.member_id for row in rows}, key=lambda value: str(value or ""))
    expected = active_expected(session, principal)
    receipts = match_receipts(expected, (row for row in rows if row.kind in INCOME_KINDS))
    return IncomeSummaryResponse(
        period_month=month,
        expected=expected_summary(session, principal, expected),
        expected_receipts=[
            ExpectedReceipt(
                expected_income_id=expected_id,
                cash_record_id=row.id,
                amount_krw=krw_string(row.amount_krw),
                occurred_on=row.occurred_on,
            )
            for expected_id, row in receipts.items()
        ],
        totals=totals(rows),
        members=[
            MemberIncomeSummary(
                member_id=member, totals=totals(row for row in rows if row.member_id == member)
            )
            for member in members
        ],
    )


def prepare_void_cash_record(
    session: Session,
    principal: Principal,
    record_id: UUID,
    *,
    kind: str,
    reason: str,
    if_match: str | None = None,
) -> CashRecord:
    """Flush-only subtype cancellation; callers lock their source and reserve idempotency first."""
    lock_cash_household(session, principal)
    row = scoped_entity(session, CashRecord, record_id, principal, for_update=True)
    if row.kind != kind or kind in (*INCOME_KINDS, "income_return"):
        raise DomainError("SOURCE_DOMAIN_REQUIRED", "원본을 등록한 영역에서 취소해 주세요.", 409)
    if if_match is not None:
        require_version(row, if_match)
    if row.state != "active":
        raise DomainError("CASH_ALREADY_VOID", "이미 무효 처리된 납부입니다.", 409)
    _no_returns(session, principal, row)
    _void(session, principal, row, reason)
    return row


def cash_date(model):
    """List order key: the actual date of the cash record behind ``model``, else its month."""
    record = aliased(CashRecord)
    return (
        select(func.coalesce(record.occurred_on, record.period_month))
        .where(record.household_id == model.household_id, record.id == model.cash_record_id)
        .correlate(model)
        .scalar_subquery()
    )
