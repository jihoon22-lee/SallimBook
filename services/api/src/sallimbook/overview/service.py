"""The household's current status from what is registered; read-only and never complete.

Each held item shows the latest amount the household saved for it, whatever month that was.
Unsaved and long-unchanged items are counted for a gentle notice instead of blocking the
view. Nothing here writes, carries forward or adjusts a month record.
"""

from bisect import bisect_left
from datetime import UTC, date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from sallimbook.accounts.models import FinancialAccount
from sallimbook.assets.calculations import AssetValue, asset_totals
from sallimbook.assets.models import Asset
from sallimbook.assets.month_models import AssetMonthRecord, AssetMonthRevision, AssetMonthValue
from sallimbook.assets.schemas import OwnershipKind
from sallimbook.audit.activity import business_events, latest_saves, resolve_targets
from sallimbook.audit.service import projection
from sallimbook.cards.models import Card
from sallimbook.cashflow import expense_plan_service, recurring_service
from sallimbook.cashflow import service as cash_service
from sallimbook.cashflow.planning_models import IncomePlanningRevision
from sallimbook.cashflow.recurring_models import RecurringRuleVersion
from sallimbook.core.authorization import Principal
from sallimbook.core.database import begin_readonly_snapshot
from sallimbook.core.errors import DomainError
from sallimbook.core.types import SEOUL, krw_string, month_end, month_start
from sallimbook.homecare.calculations import next_check_on
from sallimbook.homecare.models import (
    Appliance,
    ApplianceConsumable,
    Consumable,
    ConsumableReplacement,
    StockMovement,
)
from sallimbook.identity.people_service import require_person
from sallimbook.insurance.event_models import InsuranceClaim
from sallimbook.insurance.models import InsuranceCase, InsurancePolicy
from sallimbook.overview.schemas import (
    AttentionItem,
    DisplayGroup,
    HoldingGroup,
    HoldingGroupTotal,
    HoldingsOverview,
    HomecareOverview,
    HouseholdOverviewResponse,
    HouseholdTrendsResponse,
    InsuranceOverview,
    InvestmentHolding,
    InvestmentsOverview,
    MonthlyPlanOverview,
    NamedItem,
    NetAssetsPoint,
    OverviewHolding,
    PlanPoint,
    RecentActivityItem,
    RegisteredItems,
)

# Amounts that usually move every month; slower valuations are never called out of date.
STALE_AFTER_MONTHS = 3
MONTHLY_CATEGORIES = frozenset({"financial", "loan"})
GROUP_ORDER: tuple[HoldingGroup, ...] = (
    "accounts",
    "financial",
    "real_estate",
    "deposit",
    "loan",
    "other",
)
CLAIMS_IN_PROGRESS = ("draft", "submitted", "documents_required", "reviewing")
PREVIEW_LIMIT = 4
RECENT_LIMIT = 5
ATTENTION_LIMIT = 20
SOON_DAYS = 7
WARRANTY_DAYS = 30
# Accounts whose value moves with the market, so money put in is worth comparing.
INVESTMENT_TYPES = frozenset({"brokerage", "pension_savings", "irp", "dc_pension", "isa"})
SAVINGS_TYPES = frozenset({"savings", "term_deposit"})
MAX_TREND_MONTHS = 36


def _total_error() -> DomainError:
    return DomainError("TOTAL_OUT_OF_RANGE", "합산 가능한 금액 범위를 확인해 주세요.", 422)


def percent(part: int, whole: int) -> str | None:
    """`part` over `whole` as a percentage with one decimal; nothing to divide by gives None."""
    if whole <= 0:
        return None
    value = (Decimal(part) * 100 / Decimal(whole)).quantize(Decimal("0.1"), ROUND_HALF_UP)
    # A loss too small to show is "0.0", never "-0.0".
    return "0.0" if value == 0 else str(value)


def _shift_month(month: str, delta: int) -> str:
    first = month_start(month)
    index = first.year * 12 + first.month - 1 + delta
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def _month_text(period) -> str:
    return f"{period.year:04d}-{period.month:02d}"


def _months_between(earlier: str, later: str) -> int:
    first, last = month_start(earlier), month_start(later)
    return (last.year - first.year) * 12 + last.month - first.month


def _held_assets(session: Session, principal: Principal, month: str) -> list[Asset]:
    # Held on the month's last day: an item that ended earlier in the month is not current.
    end = month_end(month)
    return list(
        session.scalars(
            select(Asset)
            .where(
                Asset.household_id == principal.household_id,
                Asset.started_on <= end,
                or_(Asset.ended_on.is_(None), Asset.ended_on >= end),
            )
            .order_by(Asset.name, Asset.id)
        )
    )


def _latest_saved(session: Session, principal: Principal, asset_ids, month: str) -> dict:
    """Latest entered amount per asset in each month's current revision up to `month`."""
    if not asset_ids:
        return {}
    rows = session.execute(
        select(
            AssetMonthRecord.period_month,
            AssetMonthValue.asset_id,
            AssetMonthValue.owned_amount_krw,
            AssetMonthValue.input_amount_krw,
            AssetMonthValue.household_share,
            AssetMonthValue.amount_basis,
            AssetMonthValue.as_of_date,
        )
        .select_from(AssetMonthRecord)
        .ext(distinct_on(AssetMonthValue.asset_id))
        .join(
            AssetMonthRevision,
            (AssetMonthRevision.household_id == AssetMonthRecord.household_id)
            & (AssetMonthRevision.month_id == AssetMonthRecord.id)
            & (AssetMonthRevision.id == AssetMonthRecord.current_revision_id),
        )
        .join(
            AssetMonthValue,
            (AssetMonthValue.household_id == AssetMonthRevision.household_id)
            & (AssetMonthValue.revision_id == AssetMonthRevision.id),
        )
        .where(
            AssetMonthRecord.household_id == principal.household_id,
            AssetMonthRecord.period_month <= month_start(month),
            AssetMonthValue.asset_id.in_(asset_ids),
            # A carried value repeats an earlier entry; the entry itself carries the basis month.
            AssetMonthValue.verification_state == "verified",
            AssetMonthValue.owned_amount_krw.is_not(None),
        )
        .order_by(AssetMonthValue.asset_id, AssetMonthRecord.period_month.desc())
    ).all()
    return {value.asset_id: (_month_text(value.period_month), value) for value in rows}


def _group(asset: Asset, has_account: bool) -> HoldingGroup:
    if has_account:
        return "accounts"
    return asset.category


def _display_group(asset: Asset, account: FinancialAccount | None) -> DisplayGroup:
    if asset.kind == "liability":
        return "loan"
    if account is None:
        return "cash" if asset.category == "financial" else asset.category
    if account.account_type in INVESTMENT_TYPES:
        return "investment"
    return "savings" if account.account_type in SAVINGS_TYPES else "cash"


def _build_holdings(
    assets: list[Asset],
    accounts_by_asset: dict[UUID, FinancialAccount],
    latest: dict,
    month: str,
) -> HoldingsOverview:
    items: list[OverviewHolding] = []
    for asset in assets:
        account = accounts_by_asset.get(asset.id)
        basis, value = latest.get(asset.id, (None, None))
        included = asset.inclusion_status == "included"
        amount = None if value is None else int(value.owned_amount_krw)
        items.append(
            OverviewHolding(
                asset_id=asset.id,
                account_id=None if account is None else account.id,
                name=asset.name,
                kind=asset.kind,
                category=asset.category,
                ownership_kind=asset.ownership_kind,
                owner_member_id=asset.owner_member_id,
                group=_group(asset, account is not None),
                display_group=_display_group(asset, account),
                included=included,
                input_amount_krw=None if value is None else krw_string(value.input_amount_krw),
                household_share=format((value or asset).household_share, "f"),
                amount_basis=(value or asset).amount_basis,
                owned_amount_krw=None if amount is None else krw_string(amount),
                basis_month=basis,
                as_of_date=None if value is None else value.as_of_date,
                stale=bool(
                    included
                    and basis is not None
                    and asset.category in MONTHLY_CATEGORIES
                    and _months_between(basis, month) >= STALE_AFTER_MONTHS
                ),
            )
        )
    order = {group: index for index, group in enumerate(GROUP_ORDER)}
    items.sort(key=lambda item: (order[item.group], item.name, str(item.asset_id)))
    counted = [item for item in items if item.included]
    known = [item for item in counted if item.owned_amount_krw is not None]

    def totals(rows: list[OverviewHolding]):
        # Each asset is one source row, so an account and its asset are never added twice.
        return asset_totals(
            AssetValue(
                str(row.asset_id), int(row.owned_amount_krw), row.kind, household_share=Decimal(1)
            )
            for row in rows
        )

    try:
        overall = totals(known)
        groups = []
        for group in GROUP_ORDER:
            members = [item for item in counted if item.group == group]
            if not members:
                continue
            result = totals([item for item in members if item.owned_amount_krw is not None])
            groups.append(
                HoldingGroupTotal(
                    group=group,
                    count=len(members),
                    known_count=sum(item.owned_amount_krw is not None for item in members),
                    assets_krw=krw_string(result.assets_krw),
                    liabilities_krw=krw_string(result.liabilities_krw),
                )
            )
    except ValueError:
        raise DomainError(
            "TOTAL_OUT_OF_RANGE", "합산 가능한 금액 범위를 확인해 주세요.", 422
        ) from None
    bases = [item.basis_month for item in known if item.basis_month is not None]
    return HoldingsOverview(
        assets_krw=krw_string(overall.assets_krw),
        liabilities_krw=krw_string(overall.liabilities_krw),
        net_assets_krw=krw_string(overall.net_assets_krw),
        item_count=len(counted),
        known_count=len(known),
        missing_count=len(counted) - len(known),
        stale_count=sum(item.stale for item in counted),
        current_count=sum(item.basis_month == month for item in known),
        oldest_basis_month=min(bases) if bases else None,
        groups=groups,
        items=items,
    )


def _holdings(
    session: Session, principal: Principal, month: str
) -> tuple[HoldingsOverview, list[FinancialAccount]]:
    assets = _held_assets(session, principal, month)
    ids = [asset.id for asset in assets]
    account_rows = (
        list(
            session.scalars(
                select(FinancialAccount)
                .where(
                    FinancialAccount.household_id == principal.household_id,
                    FinancialAccount.asset_id.in_(ids),
                )
                .order_by(FinancialAccount.id)
            )
        )
        if ids
        else []
    )
    accounts_by_asset = {account.asset_id: account for account in account_rows}
    latest = _latest_saved(session, principal, ids, month)
    return _build_holdings(assets, accounts_by_asset, latest, month), account_rows


def _registered(session: Session, principal: Principal, model, name_columns) -> RegisteredItems:
    active = (model.household_id == principal.household_id, model.ended_on.is_(None))
    rows = session.execute(
        select(model.id, *name_columns, func.count().over())
        .where(*active)
        .order_by(*name_columns, model.id)
        .limit(PREVIEW_LIMIT)
    ).all()
    return RegisteredItems(
        count=rows[0][-1] if rows else 0,
        items=[
            NamedItem(id=row[0], name=next(value for value in row[1:-1] if value)) for row in rows
        ],
    )


def _insurance(session: Session, principal: Principal) -> InsuranceOverview:
    household = principal.household_id
    active = (
        InsurancePolicy.household_id == household,
        InsurancePolicy.status == "active",
    )

    policies = session.execute(
        select(
            InsurancePolicy.id,
            InsurancePolicy.insurer,
            InsurancePolicy.product_name,
            func.count().over().label("total"),
        )
        .where(*active)
        .order_by(InsurancePolicy.insurer, InsurancePolicy.product_name, InsurancePolicy.id)
        .limit(PREVIEW_LIMIT)
    ).all()
    claim_counts = session.execute(
        select(
            func.count().filter(InsuranceClaim.claim_state.in_(CLAIMS_IN_PROGRESS)),
            func.count().filter(InsuranceClaim.claim_state == "documents_required"),
            select(func.count())
            .select_from(InsuranceCase)
            .where(InsuranceCase.household_id == household, InsuranceCase.financial_state == "open")
            .scalar_subquery(),
        ).where(InsuranceClaim.household_id == household)
    ).one()
    return InsuranceOverview(
        active_policy_count=policies[0].total if policies else 0,
        open_case_count=claim_counts[2],
        claims_in_progress_count=claim_counts[0] or 0,
        documents_required_count=claim_counts[1] or 0,
        policies=[
            NamedItem(id=row.id, name=f"{row.insurer} · {row.product_name}") for row in policies
        ],
    )


def _investments(
    account_rows: list[FinancialAccount], holdings: HoldingsOverview
) -> InvestmentsOverview:
    """Latest saved value against hand-entered money put in, for investment-type accounts."""
    held = {item.account_id: item for item in holdings.items if item.account_id and item.included}
    accounts = [
        account
        for account in account_rows
        if account.id in held and account.account_type in INVESTMENT_TYPES
    ]
    items: list[InvestmentHolding] = []
    missing = 0
    try:
        for account in accounts:
            holding = held[account.id]
            if account.contributed_krw is None:
                missing += 1
                continue
            if holding.owned_amount_krw is None or holding.basis_month is None:
                continue
            value, put_in = int(holding.owned_amount_krw), int(account.contributed_krw)
            items.append(
                InvestmentHolding(
                    asset_id=holding.asset_id,
                    account_id=account.id,
                    name=holding.name,
                    account_type=account.account_type,
                    value_krw=krw_string(value),
                    basis_month=holding.basis_month,
                    contributed_krw=krw_string(put_in),
                    contributed_as_of=account.contributed_as_of,
                    gain_krw=krw_string(value - put_in),
                    return_percent=percent(value - put_in, put_in),
                )
            )
        value = sum(int(item.value_krw) for item in items)
        put_in = sum(int(item.contributed_krw) for item in items)
        items.sort(key=lambda item: (-int(item.value_krw), item.name, str(item.account_id)))
        return InvestmentsOverview(
            count=len(items),
            value_krw=krw_string(value),
            contributed_krw=krw_string(put_in),
            gain_krw=krw_string(value - put_in),
            return_percent=percent(value - put_in, put_in),
            missing_contribution_count=missing,
            items=items,
        )
    except ValueError:
        raise _total_error() from None


def _plan_figures_from_summary(plan, income: tuple[int, int, int]):
    by_type = {row.key: row for row in plan.economic_types}

    def known(key: str) -> int:
        row = by_type.get(key)
        return 0 if row is None else int(row.known_krw)

    expected = income[0]
    spending, loan, transfer = known("expense"), known("loan"), known("asset_transfer")
    try:
        before = krw_string(expected - spending - loan)
        after = krw_string(expected - spending - loan - transfer)
    except ValueError:
        raise _total_error() from None
    return plan, spending, loan, transfer, before, after


def _plan_figures(session: Session, principal: Principal, day, income: tuple[int, int, int]):
    """The plan in effect on `day` against (known income, income count, unknown count)."""
    plan = expense_plan_service.plan_summary(session, principal, day)
    return _plan_figures_from_summary(plan, income)


def _plan(session: Session, principal: Principal, month: str) -> MonthlyPlanOverview:
    today = recurring_service.today()
    day = today if month == _month_text(today) else month_end(month)
    income = cash_service.expected_summary(session, principal)
    plan, spending, loan, transfer, before, after = _plan_figures(
        session,
        principal,
        day,
        (int(income.known_amount_krw), income.record_count, income.unknown_count),
    )
    return MonthlyPlanOverview(
        as_of=day,
        expected_income_known_krw=income.known_amount_krw,
        expected_income_count=income.record_count,
        expected_income_unknown_count=income.unknown_count,
        spending_known_krw=str(spending),
        loan_known_krw=str(loan),
        transfer_known_krw=str(transfer),
        planned_unknown_count=plan.included_unknown_count,
        unconverted_count=sum(row.unconverted_count for row in plan.economic_types),
        excluded_known_krw=plan.excluded_known_krw,
        margin_before_transfers_krw=before,
        margin_after_transfers_krw=after,
    )


def _expected_income_history(session: Session, principal: Principal, first: str):
    """Only one baseline per source plus revisions in the selected period."""
    start = datetime.combine(month_start(first), time.min, SEOUL).astimezone(UTC)
    r = IncomePlanningRevision
    query = select(r.resource_id, r.created_at, r.version, r.snapshot).where(
        r.household_id == principal.household_id, r.kind == "expected"
    )
    previous = (
        query.where(r.created_at < start)
        .ext(distinct_on(r.resource_id))
        .order_by(r.resource_id, r.created_at.desc(), r.version.desc())
    )
    changes = previous.union_all(query.where(r.created_at >= start)).subquery()
    history = {}
    for resource_id, created_at, _, snapshot in session.execute(
        select(changes).order_by(changes.c.created_at, changes.c.version)
    ):
        history.setdefault(resource_id, []).append((created_at, snapshot))
    return history


def _expected_income_at(history, moment: datetime) -> tuple[int, int, int]:
    """(known total, active count, unknown count) just before the selected boundary."""
    known = count = unknown = 0
    for states in history.values():
        idx = bisect_left(states, moment, key=lambda state: state[0])
        if idx == 0:
            continue
        current = states[idx - 1][1]
        if not current.get("active", True):
            continue
        count += 1
        if current.get("amount_krw") is None:
            unknown += 1
        else:
            known += int(current["amount_krw"])
    return known, count, unknown


def _confirmed_months(session: Session, principal: Principal, first: str, last: str) -> set[str]:
    return {
        _month_text(period)
        for period in session.scalars(
            select(AssetMonthRecord.period_month)
            .join(
                AssetMonthRevision,
                (AssetMonthRevision.household_id == AssetMonthRecord.household_id)
                & (AssetMonthRevision.id == AssetMonthRecord.current_revision_id),
            )
            .where(
                AssetMonthRecord.household_id == principal.household_id,
                AssetMonthRecord.period_month >= month_start(first),
                AssetMonthRecord.period_month <= month_start(last),
                AssetMonthRevision.state == "confirmed",
            )
        )
    }


def get_trends(
    session: Session,
    principal: Principal,
    to_month: str,
    months: int,
    *,
    ownership_kind: OwnershipKind | None = None,
    owner_member_id: UUID | None = None,
) -> HouseholdTrendsResponse:
    trends, _ = trends_with_holdings(
        session,
        principal,
        to_month,
        months,
        ownership_kind=ownership_kind,
        owner_member_id=owner_member_id,
    )
    return trends


def trends_with_holdings(
    session: Session,
    principal: Principal,
    to_month: str,
    months: int,
    *,
    ownership_kind: OwnershipKind | None = None,
    owner_member_id: UUID | None = None,
):
    """Return the trend and its final month's included sources for annual owner totals."""
    today = recurring_service.today()
    current = f"{today.year:04d}-{today.month:02d}"
    if to_month > current or not 1 <= months <= MAX_TREND_MONTHS:
        raise DomainError("INVALID_MONTH_RANGE", "조회할 월 범위를 확인해 주세요.", 422)
    begin_readonly_snapshot(session)
    labels = [_shift_month(to_month, delta) for delta in range(1 - months, 1)]
    # Years before 0001 cannot exist; a shorter history simply starts later.
    labels = [label for label in labels if label >= "0001-01"]
    first_end = month_end(labels[0])
    last_end = month_end(labels[-1])
    confirmed = _confirmed_months(session, principal, labels[0], labels[-1])
    history = _expected_income_history(session, principal, labels[0])
    actual_by_month = cash_service.earned_net_by_months(session, principal, labels[0], labels[-1])

    filters = [
        Asset.household_id == principal.household_id,
        Asset.inclusion_status == "included",
        Asset.started_on <= last_end,
        or_(Asset.ended_on.is_(None), Asset.ended_on >= first_end),
    ]
    if ownership_kind:
        filters.append(Asset.ownership_kind == ownership_kind)
    if owner_member_id is not None:
        if ownership_kind == "joint":
            raise DomainError("INVALID_OWNER", "공동과 개인 명의를 동시에 선택할 수 없습니다.", 422)
        require_person(session, principal, owner_member_id, active=False)
        filters.append(Asset.owner_member_id == owner_member_id)
    all_assets = session.execute(
        select(
            Asset.id,
            Asset.started_on,
            Asset.ended_on,
            Asset.kind,
            Asset.ownership_kind,
            Asset.owner_member_id,
        ).where(*filters)
    ).all()
    asset_ids = [row.id for row in all_assets]
    by_month = {}
    latest = {}
    if asset_ids:
        first = month_start(labels[0])
        # Only the verified, already share-adjusted amount at the current revision counts.
        period = AssetMonthRecord.period_month
        source = AssetMonthValue.asset_id
        query = (
            select(period, source, AssetMonthValue.owned_amount_krw)
            .select_from(AssetMonthRecord)
            .join(
                AssetMonthRevision,
                (AssetMonthRevision.household_id == AssetMonthRecord.household_id)
                & (AssetMonthRevision.month_id == AssetMonthRecord.id)
                & (AssetMonthRevision.id == AssetMonthRecord.current_revision_id),
            )
            .join(
                AssetMonthValue,
                (AssetMonthValue.household_id == AssetMonthRevision.household_id)
                & (AssetMonthValue.revision_id == AssetMonthRevision.id),
            )
            .where(
                AssetMonthRecord.household_id == principal.household_id,
                source.in_(asset_ids),
                AssetMonthValue.verification_state == "verified",
                AssetMonthValue.owned_amount_krw.is_not(None),
            )
        )
        baseline = (
            query.where(period < first).ext(distinct_on(source)).order_by(source, period.desc())
        )
        window = query.where(period.between(first, month_start(labels[-1])))
        for saved, asset_id, amount in session.execute(baseline.union_all(window)):
            if saved < first:
                latest[asset_id] = int(amount)
            else:
                by_month.setdefault(_month_text(saved), {})[asset_id] = int(amount)

    max_day = max(today if m == current else month_end(m) for m in labels)
    min_day = min(today if m == current else month_end(m) for m in labels)
    all_plan_versions = list(
        session.scalars(
            select(RecurringRuleVersion).where(
                RecurringRuleVersion.household_id == principal.household_id,
                RecurringRuleVersion.revoked_at.is_(None),
                RecurringRuleVersion.effective_from <= max_day,
                or_(
                    RecurringRuleVersion.effective_until.is_(None),
                    RecurringRuleVersion.effective_until > min_day,
                ),
            )
        )
    )

    net_assets: list[NetAssetsPoint] = []
    plan: list[PlanPoint] = []
    now_utc = datetime.now(UTC)
    final_holdings = []
    for month in labels:
        end = month_end(month)
        entered = by_month.get(month, {})
        latest.update(entered)
        assets = liabilities = known = held = current_count = 0
        for asset in all_assets:
            if asset.started_on > end or (asset.ended_on is not None and asset.ended_on < end):
                continue
            held += 1
            amount = latest.get(asset.id)
            if month == to_month:
                final_holdings.append((asset, amount))
            if amount is None:
                continue
            known += 1
            current_count += asset.id in entered
            if asset.kind == "liability":
                liabilities += amount
            else:
                assets += amount
        try:
            net_assets.append(
                NetAssetsPoint(
                    month=month,
                    assets_krw=krw_string(assets) if known else None,
                    liabilities_krw=krw_string(liabilities) if known else None,
                    net_assets_krw=krw_string(assets - liabilities) if known else None,
                    item_count=held,
                    known_count=known,
                    entered_count=current_count,
                    confirmed=month in confirmed,
                )
            )
        except ValueError:
            raise _total_error() from None
        # A past month is read at its end; the running month as it stands today.
        day = today if month == current else end
        moment = (
            now_utc
            if month == current
            else datetime.combine(day + timedelta(days=1), time.min, SEOUL).astimezone(UTC)
        )
        income = _expected_income_at(history, moment)
        active_versions = [
            v
            for v in all_plan_versions
            if v.effective_from <= day and (v.effective_until is None or v.effective_until > day)
        ]
        plan_sum = expense_plan_service.summarize_plan_versions(active_versions, day)
        summary, spending, loan, transfer, before, after = _plan_figures_from_summary(
            plan_sum, income
        )
        ready = income[1] > income[2]
        try:
            income_known_str = krw_string(income[0])
        except ValueError:
            raise _total_error() from None
        plan.append(
            PlanPoint(
                month=month,
                as_of=day,
                income_known_krw=income_known_str,
                income_count=income[1],
                income_unknown_count=income[2],
                spending_known_krw=str(spending),
                loan_known_krw=str(loan),
                transfer_known_krw=str(transfer),
                planned_unknown_count=summary.included_unknown_count,
                margin_before_transfers_krw=before if ready else None,
                margin_after_transfers_krw=after if ready else None,
                actual_income_krw=actual_by_month.get(month, "0"),
            )
        )
    return HouseholdTrendsResponse(
        to_month=to_month, months=len(labels), net_assets=net_assets, plan=plan
    ), final_holdings


def _homecare(
    session: Session, principal: Principal, today: date
) -> tuple[HomecareOverview, list[AttentionItem], list[AttentionItem]]:
    """The counts with the replacements and warranties they count, from one calculation."""
    household = principal.household_id
    links = session.execute(
        select(
            ApplianceConsumable,
            Appliance.name.label("appliance"),
            Consumable.name.label("consumable"),
            Consumable.stock_quantity,
            Consumable.unit,
        )
        .join(
            Appliance,
            (Appliance.id == ApplianceConsumable.appliance_id)
            & (Appliance.household_id == ApplianceConsumable.household_id),
        )
        .join(
            Consumable,
            (Consumable.id == ApplianceConsumable.consumable_id)
            & (Consumable.household_id == ApplianceConsumable.household_id),
        )
        .where(
            ApplianceConsumable.household_id == household,
            ApplianceConsumable.active.is_(True),
            Appliance.ended_on.is_(None),
            Consumable.ended_on.is_(None),
        )
    ).all()
    last_by_link = {}
    if links:
        reversed_ids = (
            select(StockMovement.reversal_of)
            .where(
                StockMovement.household_id == household,
                StockMovement.reversal_of.is_not(None),
            )
            .scalar_subquery()
        )
        last_by_link = dict(
            session.execute(
                select(
                    ConsumableReplacement.appliance_consumable_id,
                    func.max(ConsumableReplacement.replaced_on),
                )
                .where(
                    ConsumableReplacement.household_id == household,
                    ConsumableReplacement.appliance_consumable_id.in_(
                        [row.ApplianceConsumable.id for row in links]
                    ),
                    ConsumableReplacement.stock_movement_id.not_in(reversed_ids),
                )
                .group_by(ConsumableReplacement.appliance_consumable_id)
            ).all()
        )
    replacements = []
    for row in links:
        link = row.ApplianceConsumable
        if link.interval_unit == "manual":
            due = link.next_check_override
        else:
            due = next_check_on(
                last_by_link.get(link.id),
                interval_unit=link.interval_unit,
                interval_count=link.interval_count,
                override=link.next_check_override,
            )
        if due is None or due > today + timedelta(days=SOON_DAYS):
            continue
        replacements.append(
            AttentionItem(
                kind="replacement",
                id=link.id,
                title=f"{row.consumable} 교체",
                detail=f"{row.appliance}, 재고 {row.stock_quantity}{row.unit}",
                due_on=due,
                days_left=(due - today).days,
                route=f"/homecare?tab=due&focus={link.id}",
            )
        )
    replacements.sort(key=lambda item: (item.due_on, item.title, str(item.id)))
    warranties = [
        AttentionItem(
            kind="warranty",
            id=row.id,
            title=f"{row.name} 보증",
            detail=None,
            due_on=row.warranty_until,
            days_left=(row.warranty_until - today).days,
            route=f"/homecare?tab=appliances&focus={row.id}",
        )
        for row in session.execute(
            select(Appliance.id, Appliance.name, Appliance.warranty_until)
            .where(
                Appliance.household_id == household,
                Appliance.ended_on.is_(None),
                Appliance.warranty_until.between(today, today + timedelta(days=WARRANTY_DAYS)),
            )
            .order_by(Appliance.warranty_until, Appliance.name, Appliance.id)
        )
    ]
    overdue = sum(item.due_on <= today for item in replacements)
    counts = HomecareOverview(
        due_soon_count=len(replacements) - overdue,
        overdue_count=overdue,
        warranty_expiring_count=len(warranties),
    )
    return counts, replacements, warranties


def _claims_missing_documents(session: Session, principal: Principal) -> list[AttentionItem]:
    """Claims the insurer asked more documents for, the longest waiting first."""
    return [
        AttentionItem(
            kind="claim_documents",
            id=row.id,
            title=f"{row.title} 청구 서류",
            detail=row.decision_note or None,
            due_on=None,
            days_left=None,
            route=f"/insurance/cases/{row.case_id}?focus={row.id}",
        )
        for row in session.execute(
            select(
                InsuranceClaim.id,
                InsuranceClaim.case_id,
                InsuranceClaim.decision_note,
                InsuranceCase.title,
            )
            .join(
                InsuranceCase,
                (InsuranceCase.household_id == InsuranceClaim.household_id)
                & (InsuranceCase.id == InsuranceClaim.case_id),
            )
            .where(
                InsuranceClaim.household_id == principal.household_id,
                InsuranceClaim.claim_state == "documents_required",
            )
            .order_by(
                InsuranceClaim.submitted_on.asc().nulls_last(),
                InsuranceClaim.created_at,
                InsuranceClaim.id,
            )
            .limit(ATTENTION_LIMIT)
        )
    ]


def _attention(
    today: date,
    replacements: list[AttentionItem],
    claims: list[AttentionItem],
    warranties: list[AttentionItem],
) -> list[AttentionItem]:
    """Overdue replacements, claims waiting on papers, the week's replacements, warranties."""
    overdue = [item for item in replacements if item.due_on <= today]
    return [*overdue, *claims, *replacements[len(overdue) :], *warranties][:ATTENTION_LIMIT]


def _recent_activity(session: Session, principal: Principal) -> list[RecentActivityItem]:
    household = principal.household_id
    rows, related = latest_saves(
        session, household, projection(household).where(*business_events(household)), RECENT_LIMIT
    )
    targets = resolve_targets(
        session, household, {(row["entity_type"], row["entity_id"]) for row in rows}
    )
    items = []
    for row in rows:
        name, path = targets.get((row["entity_type"], row["entity_id"]), (None, None))
        items.append(
            RecentActivityItem(
                id=row["id"],
                entity_type=row["entity_type"],
                entity_id=row["entity_id"],
                action=row["action"],
                actor_user_id=row["actor_member_id"],
                actor_member_id=row["actor_member_id"],
                occurred_at=row["occurred_at"],
                target_name=name,
                target_path=path,
                related_count=related[row["id"]],
            )
        )
    return items


def get_overview(session: Session, principal: Principal, month: str) -> HouseholdOverviewResponse:
    begin_readonly_snapshot(session)
    today = recurring_service.today()
    holdings, account_rows = _holdings(session, principal, month)
    insurance = _insurance(session, principal)
    homecare, replacements, warranties = _homecare(session, principal, today)
    claims = (
        _claims_missing_documents(session, principal) if insurance.documents_required_count else []
    )
    return HouseholdOverviewResponse(
        month=month,
        holdings=holdings,
        investments=_investments(account_rows, holdings),
        cards=_registered(session, principal, Card, (Card.alias, Card.product_name)),
        appliances=_registered(session, principal, Appliance, (Appliance.name,)),
        insurance=insurance,
        plan=_plan(session, principal, month),
        homecare=homecare,
        recent_activity=_recent_activity(session, principal),
        # What is next and what needs a hand follow today, whichever month is on screen.
        upcoming_payments=expense_plan_service.upcoming_payments(session, principal, today),
        attention=_attention(today, replacements, claims, warranties),
    )
