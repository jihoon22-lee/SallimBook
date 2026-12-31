"""One version store for plans and schedules; no cash or snapshot side effects."""

from collections import defaultdict
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import func, or_, select

from sallimbook.accounts.models import FinancialAccount
from sallimbook.assets.models import Asset
from sallimbook.cards.models import Card
from sallimbook.cashflow import recurring_service as recurring
from sallimbook.cashflow import service as cash
from sallimbook.cashflow.expense_plan_schemas import (
    PlanCalendarItem,
    PlanCalendarResponse,
    PlanListResponse,
    PlanPaidCheckInput,
    PlanPaidCheckResponse,
    PlanResponse,
    PlanSubtotal,
    PlanSummaryResponse,
    PlanTerms,
    PlanVersionResponse,
    UpcomingPayment,
    UpcomingPayments,
)
from sallimbook.cashflow.recurring_models import (
    ExpensePlanCheck,
    RecurringRule,
    RecurringRuleVersion,
    ScheduledObligation,
)
from sallimbook.core.authorization import require_version, scoped_entity
from sallimbook.core.database import begin_readonly_snapshot
from sallimbook.core.errors import DomainError
from sallimbook.core.idempotency import IdempotentResult, run_idempotent
from sallimbook.core.name_search import search_names
from sallimbook.core.pagination import keyset_page
from sallimbook.core.types import krw_string, month_end, month_start
from sallimbook.identity.people_service import require_person

UPCOMING_DAYS = 7
UPCOMING_PREVIEW = 5


def monthly_equivalent(version):
    if version.expected_amount_krw is None or version.frequency == "days":
        return None
    divisor = version.interval_count * (12 if version.frequency == "annual" else 1)
    return int(
        (Decimal(version.expected_amount_krw) / divisor).quantize(
            Decimal(1), rounding=ROUND_HALF_UP
        )
    )


def _validate(
    session,
    principal,
    payload,
    *,
    for_update=True,
    allow_archived_subject_id=None,
    current=None,
):
    recurring._validate_method(
        session,
        principal,
        payload.account_id,
        payload.card_id,
        payload.loan_asset_id,
        for_update=for_update,
        kept=()
        if current is None
        else (current.account_id, current.card_id, current.loan_asset_id),
    )
    if payload.subject_member_id is not None:
        allow_archived = (
            allow_archived_subject_id is not None
            and payload.subject_member_id == allow_archived_subject_id
        )
        require_person(session, principal, payload.subject_member_id, active=not allow_archived)


def _values(payload):
    return payload.model_dump(include=set(PlanTerms.model_fields)) | {
        "expected_amount_krw": None
        if payload.expected_amount_krw is None
        else Decimal(payload.expected_amount_krw)
    }


def create_plan_in_transaction(session, principal, payload, *, baseline=None):
    """Caller owns the household lock and commit, including all-or-nothing imports."""
    _validate(session, principal, payload)
    row = RecurringRule(
        household_id=principal.household_id, created_by_member_id=principal.member_id
    )
    session.add(row)
    session.flush()
    session.add(
        RecurringRuleVersion(
            **_values(payload),
            household_id=principal.household_id,
            rule_id=row.id,
            effective_from=payload.effective_from or baseline or recurring.today(),
        )
    )
    recurring._audit(session, principal, row, "recurring_rule", "create", payload.model_fields_set)
    session.flush()
    return row


def create_plan(session, principal, payload, key):
    cash.lock_cash_household(session, principal)

    def execute():
        row = create_plan_in_transaction(session, principal, payload)
        return IdempotentResult(row.id, "recurring_rule", row.version)

    return recurring._reference_finish(
        session,
        run_idempotent(
            session, principal, "expense_plan.create", key, payload.model_dump(mode="json"), execute
        ),
    )


def split_plan_at(session, principal, versions, cutoff):
    """Allow same-start plan corrections only when no occurrence has ever referenced them."""
    pending = [v for v in versions if v.effective_from >= cutoff]
    earlier = [v for v in versions if v.effective_from < cutoff]
    if pending and all(v.tracking_mode == "plan_only" for v in pending):
        used = session.scalar(
            select(ScheduledObligation.id)
            .where(
                ScheduledObligation.household_id == principal.household_id,
                ScheduledObligation.rule_version_id.in_([v.id for v in pending]),
            )
            .limit(1)
        )
        if used is None:
            return (earlier[-1] if earlier else None), pending
    return recurring._split_at(versions, cutoff)


def change_plan(session, principal, rule_id, payload, if_match, key):
    cash.lock_cash_household(session, principal)

    def execute():
        row = scoped_entity(session, RecurringRule, rule_id, principal, for_update=True)
        require_version(row, if_match)
        start = payload.effective_from or recurring.today()
        if start < recurring.today():
            raise DomainError("PAST_RULE_CHANGE", "지난 계획은 변경할 수 없습니다.", 409)
        if row.ended_on is not None and start >= row.ended_on:
            raise DomainError("RULE_PERIOD_OVERLAP", "종료일 전의 적용일을 선택해 주세요.", 409)
        versions = recurring._versions(session, principal, row.id)
        anchor, pending = split_plan_at(session, principal, versions, start)
        current = versions[-1] if versions else None
        _validate(
            session,
            principal,
            payload,
            allow_archived_subject_id=current and current.subject_member_id,
            current=current,
        )
        recurring._revoke(session, principal, pending)
        if anchor is not None and anchor.effective_until != start:
            anchor.effective_until = start
        session.flush()
        session.add(
            RecurringRuleVersion(
                **_values(payload),
                household_id=principal.household_id,
                rule_id=row.id,
                effective_from=start,
                effective_until=row.ended_on,
                reason=payload.reason,
            )
        )
        before = row.version
        row.version += 1
        row.updated_at = datetime.now(UTC)
        recurring._audit(
            session, principal, row, "recurring_rule", "update", payload.model_fields_set, before
        )
        session.flush()
        recurring._change_window(session, principal, row, start)
        return IdempotentResult(row.id, "recurring_rule", row.version, 200)

    return recurring._reference_finish(
        session,
        run_idempotent(
            session,
            principal,
            "expense_plan.change",
            key,
            {"id": str(rule_id), "if_match": if_match, "body": payload.model_dump(mode="json")},
            execute,
        ),
    )


def _build_plan_response(row, all_versions):
    history = [
        PlanVersionResponse(
            **(
                {name: getattr(v, name) for name in PlanTerms.model_fields}
                | {"expected_amount_krw": recurring._money(v.expected_amount_krw)}
            ),
            id=v.id,
            effective_from=v.effective_from,
            effective_until=v.effective_until,
            reason=v.reason,
            created_at=v.created_at,
            revoked_at=v.revoked_at,
            monthly_equivalent_krw=None
            if monthly_equivalent(v) is None
            else str(monthly_equivalent(v)),
        )
        for v in all_versions
    ]
    return PlanResponse(
        id=row.id,
        household_id=row.household_id,
        version=row.version,
        ended_on=row.ended_on,
        end_reason=row.end_reason,
        versions=[v for v in history if v.revoked_at is None],
        history=history,
    )


def _response(session, principal, row):
    all_versions = list(
        session.scalars(
            select(RecurringRuleVersion)
            .where(
                RecurringRuleVersion.household_id == principal.household_id,
                RecurringRuleVersion.rule_id == row.id,
            )
            .order_by(
                RecurringRuleVersion.effective_from,
                RecurringRuleVersion.created_at,
                RecurringRuleVersion.id,
            )
        )
    )
    return _build_plan_response(row, all_versions)


def get_plan(session, principal, rule_id):
    begin_readonly_snapshot(session)
    return _response(session, principal, scoped_entity(session, RecurringRule, rule_id, principal))


def list_plans(
    session,
    principal,
    *,
    q=None,
    cursor=None,
    limit=50,
    account_id=None,
    card_id=None,
    subject_member_id=None,
):
    begin_readonly_snapshot(session)
    query = select(RecurringRule).where(RecurringRule.household_id == principal.household_id)
    if subject_member_id is not None:
        require_person(session, principal, subject_member_id, active=False)
    if (
        q is not None
        or account_id is not None
        or card_id is not None
        or subject_member_id is not None
    ):
        matching = select(RecurringRuleVersion.rule_id).where(
            RecurringRuleVersion.household_id == principal.household_id,
            RecurringRuleVersion.revoked_at.is_(None),
        )
        if q is not None:
            matching = search_names(matching, q, RecurringRuleVersion.title)
        for field, value in (
            ("account_id", account_id),
            ("card_id", card_id),
            ("subject_member_id", subject_member_id),
        ):
            if value is not None:
                matching = matching.where(
                    getattr(RecurringRuleVersion, field) == value,
                    or_(
                        RecurringRuleVersion.effective_until.is_(None),
                        RecurringRuleVersion.effective_until > recurring.today(),
                    ),
                )
        query = query.where(RecurringRule.id.in_(matching))
    rows, next_cursor = keyset_page(
        session,
        query,
        model=RecurringRule,
        household_id=principal.household_id,
        keys=(RecurringRule.created_at,),
        cursor=cursor,
        limit=limit,
    )
    by_rule: dict = defaultdict(list)
    if rows:
        rule_ids = [row.id for row in rows]
        for v in session.scalars(
            select(RecurringRuleVersion)
            .where(
                RecurringRuleVersion.household_id == principal.household_id,
                RecurringRuleVersion.rule_id.in_(rule_ids),
            )
            .order_by(
                RecurringRuleVersion.effective_from,
                RecurringRuleVersion.created_at,
                RecurringRuleVersion.id,
            )
        ):
            by_rule[v.rule_id].append(v)
    return PlanListResponse(
        items=[_build_plan_response(row, by_rule.get(row.id, [])) for row in rows],
        next_cursor=next_cursor,
    )


def summary(session, principal, as_of=None):
    begin_readonly_snapshot(session)
    return plan_summary(session, principal, as_of or recurring.today())


def summarize_plan_versions(versions, day) -> PlanSummaryResponse:
    fixed = budget = excluded = included_unknown = excluded_unknown = unconverted = 0
    groups = {
        k: defaultdict(lambda: {"known": 0, "unknown": 0, "unconverted": 0, "count": 0})
        for k in ("categories", "treatments", "economic_types")
    }
    for v in versions:
        amount = monthly_equivalent(v)
        included = v.budget_treatment == "included"
        unknown = v.expected_amount_krw is None
        unsupported = v.expected_amount_krw is not None and amount is None
        unconverted += unsupported
        included_unknown += included and unknown
        excluded_unknown += not included and unknown
        if amount is not None:
            if not included:
                excluded += amount
            elif v.plan_kind == "budget":
                budget += amount
            else:
                fixed += amount
        for key, value in (
            ("categories", v.category),
            ("treatments", v.budget_treatment),
            ("economic_types", v.economic_type),
        ):
            if key != "treatments" and not included:
                continue
            group = groups[key][value]
            group["count"] += 1
            group["known"] += amount or 0
            group["unknown"] += unknown
            group["unconverted"] += unsupported
    return PlanSummaryResponse(
        as_of=day,
        fixed_known_krw=str(fixed),
        budget_known_krw=str(budget),
        combined_known_krw=str(fixed + budget),
        excluded_known_krw=str(excluded),
        included_unknown_count=included_unknown,
        excluded_unknown_count=excluded_unknown,
        unconverted_count=unconverted,
        plan_count=len(versions),
        **{
            k: [
                PlanSubtotal(
                    key=name,
                    known_krw=str(v["known"]),
                    unknown_count=v["unknown"],
                    unconverted_count=v["unconverted"],
                    count=v["count"],
                )
                for name, v in sorted(data.items())
            ]
            for k, data in groups.items()
        },
    )


def plan_summary(session, principal, day):
    """Totals of the versions in effect on `day`."""
    versions = list(
        session.scalars(
            select(RecurringRuleVersion).where(
                RecurringRuleVersion.household_id == principal.household_id,
                RecurringRuleVersion.revoked_at.is_(None),
                RecurringRuleVersion.effective_from <= day,
                or_(
                    RecurringRuleVersion.effective_until.is_(None),
                    RecurringRuleVersion.effective_until > day,
                ),
            )
        )
    )
    return summarize_plan_versions(versions, day)


def _calendar_occurrences(session, principal, month: str, *, only_rule_id=None, since=None):
    """The first valid due date per rule and month, shared by calendar and paid checks.

    A plan paid every few days can fall due again in the month: `since` takes its first date
    from that day on.
    """
    begin_readonly_snapshot(session)
    first = month_start(month)
    last = month_end(month)
    versions = list(
        session.scalars(
            select(RecurringRuleVersion)
            .where(
                RecurringRuleVersion.household_id == principal.household_id,
                RecurringRuleVersion.rule_id == only_rule_id if only_rule_id is not None else True,
                RecurringRuleVersion.revoked_at.is_(None),
                RecurringRuleVersion.effective_from <= last,
                or_(
                    RecurringRuleVersion.effective_until.is_(None),
                    RecurringRuleVersion.effective_until > first,
                ),
            )
            .order_by(
                RecurringRuleVersion.rule_id,
                RecurringRuleVersion.effective_from.asc(),
                RecurringRuleVersion.created_at.asc(),
            )
        )
    )
    versions_by_rule: dict = {}
    for version in versions:
        versions_by_rule.setdefault(version.rule_id, []).append(version)

    from sallimbook.cashflow.scheduling import occurrence_dates

    for rule_id, rule_versions in versions_by_rule.items():
        for version in rule_versions:
            win_start = max(first, version.effective_from)
            win_end = (
                min(last, version.effective_until - timedelta(days=1))
                if version.effective_until is not None
                else last
            )
            if win_end < win_start:
                continue
            due_date: date | None = None
            raw_day: int | None = None
            if version.frequency == "days":
                if version.anchor_date is None:
                    continue
                if since is not None:
                    win_start = max(win_start, since)
                    if win_end < win_start:
                        continue
                occ = occurrence_dates(
                    version.anchor_date,
                    win_start,
                    win_end,
                    frequency="days",
                    interval_count=version.interval_count,
                )
                if not occ:
                    continue
                due_date = occ[0]
                raw_day = due_date.day
            elif version.anchor_date is not None:
                occ = occurrence_dates(
                    version.anchor_date,
                    first,
                    last,
                    frequency=version.frequency,
                    interval_count=version.interval_count,
                )
                if not occ:
                    continue
                raw_day = version.due_day or version.anchor_date.day
                candidate = date(first.year, first.month, min(raw_day, last.day))
                if win_start <= candidate <= win_end:
                    due_date = candidate
            else:
                if version.frequency == "annual":
                    if version.annual_month != first.month:
                        continue
                    if version.interval_count > 1 and (
                        first.year < version.effective_from.year
                        or (first.year - version.effective_from.year) % version.interval_count != 0
                    ):
                        continue
                elif version.interval_count > 1:
                    month_diff = (first.year - version.effective_from.year) * 12 + (
                        first.month - version.effective_from.month
                    )
                    if month_diff < 0 or month_diff % version.interval_count != 0:
                        continue
                raw_day = version.due_day
                if raw_day is None:
                    continue
                candidate = date(first.year, first.month, min(raw_day, last.day))
                if win_start <= candidate <= win_end:
                    due_date = candidate

            if due_date is None or raw_day is None:
                continue
            yield rule_id, version, due_date, raw_day
            break


def get_calendar(session, principal, month: str) -> PlanCalendarResponse:
    begin_readonly_snapshot(session)
    first = month_start(month)
    checks = {
        row.rule_id: row
        for row in session.scalars(
            select(ExpensePlanCheck).where(
                ExpensePlanCheck.household_id == principal.household_id,
                ExpensePlanCheck.period_month == first,
            )
        )
    }

    items: list[PlanCalendarItem] = []
    total_due = paid_total = 0
    for rule_id, version, due_date, raw_day in _calendar_occurrences(session, principal, month):
        check = checks.get(rule_id)
        checked = check is not None
        amount = int(version.expected_amount_krw) if version.expected_amount_krw is not None else 0
        if version.budget_treatment == "included":
            total_due += amount
            if checked:
                paid_total += amount
        items.append(
            PlanCalendarItem(
                rule_id=rule_id,
                version_id=version.id,
                title=version.title,
                category=version.category,
                economic_type=version.economic_type,
                plan_kind=version.plan_kind,
                budget_treatment=version.budget_treatment,
                subject_member_id=version.subject_member_id,
                account_id=version.account_id,
                card_id=version.card_id,
                expected_amount_krw=recurring._money(version.expected_amount_krw),
                due_date=due_date,
                due_day=raw_day,
                checked=checked,
                check_id=check.id if check else None,
                check_version=check.version if check else None,
                paid_on=check.paid_on if check is not None else None,
                checked_by_member_id=(check.checked_by_member_id if check is not None else None),
            )
        )
    items.sort(key=lambda item: (item.due_date, item.title, str(item.rule_id)))
    return PlanCalendarResponse(
        month=month,
        items=items,
        total_due_krw=krw_string(total_due),
        paid_krw=krw_string(paid_total),
        remaining_krw=krw_string(max(0, total_due - paid_total)),
        checked_count=sum(item.checked for item in items),
        total_count=len(items),
    )


def _method_names(session, principal, versions):
    """Display names of the accounts and cards these terms are paid from, by id."""
    accounts = {version.account_id for version in versions} - {None}
    cards = {version.card_id for version in versions} - {None}
    if not accounts and not cards:
        return {}
    return {
        identifier: name
        for identifier, name in session.execute(
            select(FinancialAccount.id, Asset.name)
            .join(
                Asset,
                (Asset.household_id == FinancialAccount.household_id)
                & (Asset.id == FinancialAccount.asset_id),
            )
            .where(
                FinancialAccount.household_id == principal.household_id,
                FinancialAccount.id.in_(accounts),
            )
            .union_all(
                select(
                    Card.id, func.coalesce(func.nullif(Card.alias, ""), Card.product_name)
                ).where(Card.household_id == principal.household_id, Card.id.in_(cards))
            )
        )
    }


def upcoming_payments(session, principal, today: date) -> UpcomingPayments:
    """Budgeted payments on the calendar from today through a week, minus the checked ones."""
    begin_readonly_snapshot(session)
    through = today + timedelta(days=UPCOMING_DAYS)
    # A week touches this month and at most the next one, also across a year's end.
    months = sorted({day.strftime("%Y-%m") for day in (today, through)})
    checked = {
        tuple(row)
        for row in session.execute(
            select(ExpensePlanCheck.rule_id, ExpensePlanCheck.period_month).where(
                ExpensePlanCheck.household_id == principal.household_id,
                ExpensePlanCheck.period_month.in_([month_start(month) for month in months]),
            )
        )
    }
    due = sorted(
        (
            (due_date, month, version)
            for month in months
            for rule_id, version, due_date, _ in _calendar_occurrences(
                session, principal, month, since=today
            )
            if today <= due_date <= through
            and version.budget_treatment == "included"
            and (rule_id, month_start(month)) not in checked
        ),
        key=lambda row: (row[0], row[2].title, str(row[2].rule_id)),
    )
    amounts = [version.expected_amount_krw for _, _, version in due]
    try:
        known = krw_string(sum(int(amount) for amount in amounts if amount is not None))
    except ValueError:
        raise DomainError(
            "TOTAL_OUT_OF_RANGE", "합산 가능한 금액 범위를 확인해 주세요.", 422
        ) from None
    shown = due[:UPCOMING_PREVIEW]
    names = _method_names(session, principal, [version for _, _, version in shown])
    return UpcomingPayments(
        from_date=today,
        through=through,
        count=len(due),
        known_krw=known,
        unknown_count=amounts.count(None),
        items=[
            UpcomingPayment(
                rule_id=version.rule_id,
                month=month,
                title=version.title,
                due_date=due_date,
                expected_amount_krw=recurring._money(version.expected_amount_krw),
                economic_type=version.economic_type,
                account_id=version.account_id,
                card_id=version.card_id,
                payment_method_name=names.get(version.account_id or version.card_id),
            )
            for due_date, month, version in shown
        ],
    )


def _check_conflict():
    return DomainError("VERSION_CONFLICT", "납부 상태가 변경됐어요. 새로 확인해 주세요.", 409)


def _locked_check(session, principal, rule_id, period):
    return session.scalar(
        select(ExpensePlanCheck)
        .where(
            ExpensePlanCheck.household_id == principal.household_id,
            ExpensePlanCheck.rule_id == rule_id,
            ExpensePlanCheck.period_month == period,
        )
        .with_for_update()
    )


def set_paid_check(
    session, principal, rule_id, payload: PlanPaidCheckInput, if_match, key
) -> PlanPaidCheckResponse:
    cash.lock_cash_household(session, principal)
    scoped_entity(session, RecurringRule, rule_id, principal)
    period = month_start(payload.month)

    saved = None

    def execute():
        nonlocal saved
        if (
            next(
                _calendar_occurrences(session, principal, payload.month, only_rule_id=rule_id), None
            )
            is None
        ):
            raise DomainError("NOT_ON_CALENDAR", "해당 월의 납부 일정이 아닙니다.", 422)
        row = _locked_check(session, principal, rule_id, period)
        if row is None:
            if payload.check_id is not None or if_match is not None:
                raise _check_conflict()
            row = ExpensePlanCheck(
                household_id=principal.household_id, rule_id=rule_id, period_month=period
            )
            session.add(row)
            before = None
        else:
            if row.id != payload.check_id:
                raise _check_conflict()
            require_version(row, if_match)
            before = row.version
        row.paid_on = payload.paid_on or recurring.today()
        row.checked_by_member_id = principal.member_id
        session.flush()
        recurring._audit(
            session,
            principal,
            row,
            "expense_plan_check",
            "create" if before is None else "update",
            {"period_month", "paid_on"},
            before=before,
        )
        saved = row
        return IdempotentResult(row.id, "expense_plan_check", row.version, 200)

    receipt = run_idempotent(
        session,
        principal,
        "expense_plan_check.save",
        key,
        {"rule": str(rule_id), "version": if_match, **payload.model_dump(mode="json")},
        execute,
    )
    row = saved if saved is not None else _locked_check(session, principal, rule_id, period)
    if row is None or row.id != receipt.resource_id or row.version != receipt.resource_version:
        raise _check_conflict()
    result = PlanPaidCheckResponse(
        rule_id=rule_id,
        period_month=payload.month,
        checked=True,
        check_id=row.id,
        check_version=row.version,
        paid_on=row.paid_on,
        checked_by_member_id=row.checked_by_member_id,
    )
    session.commit()
    return result


def delete_paid_check(session, principal, rule_id, month, check_id, if_match, key):
    cash.lock_cash_household(session, principal)
    scoped_entity(session, RecurringRule, rule_id, principal)

    def execute():
        row = _locked_check(session, principal, rule_id, month_start(month))
        if row is None or row.id != check_id:
            raise _check_conflict()
        require_version(row, if_match)
        recurring._audit(
            session, principal, row, "expense_plan_check", "delete", (), before=row.version
        )
        result = IdempotentResult(row.id, "expense_plan_check", row.version, 204)
        session.delete(row)
        return result

    run_idempotent(
        session,
        principal,
        "expense_plan_check.delete",
        key,
        {"rule": str(rule_id), "month": month, "check_id": str(check_id), "version": if_match},
        execute,
    )
    session.commit()
