"""Annual household report aggregating net worth, cashflow, cards, insurance, and owners."""

from collections import defaultdict
from datetime import date

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from sallimbook.cards.models import Card
from sallimbook.cashflow import recurring_service
from sallimbook.cashflow.models import CashRecord
from sallimbook.cashflow.planning_models import BonusAward
from sallimbook.core.authorization import Principal
from sallimbook.core.database import begin_readonly_snapshot
from sallimbook.core.errors import DomainError
from sallimbook.core.types import krw_string
from sallimbook.identity.auth_models import HouseholdMember, User
from sallimbook.identity.people_models import HouseholdPerson
from sallimbook.overview import service as overview_service
from sallimbook.reports.schemas import (
    AnnualMedicalSummary,
    AnnualMonthPoint,
    AnnualOwnerBreakdown,
    AnnualReportResponse,
)


def get_annual_report(session: Session, principal: Principal, year: int) -> AnnualReportResponse:
    today = recurring_service.today()
    if year < 1900 or year > today.year:
        raise DomainError("INVALID_YEAR", "조회할 연도를 확인해 주세요.", 422)

    last_month_num = today.month if year == today.year else 12
    to_month = f"{year:04d}-{last_month_num:02d}"

    begin_readonly_snapshot(session)
    trends = overview_service.get_trends(session, principal, to_month, last_month_num)
    holdings, _ = overview_service._holdings(session, principal, to_month)

    months: list[AnnualMonthPoint] = []
    total_actual_income = 0
    total_spending = total_loan = total_transfer = 0
    for net_pt, plan_pt in zip(trends.net_assets, trends.plan, strict=True):
        total_actual_income += int(plan_pt.actual_income_krw)
        total_spending += int(plan_pt.spending_known_krw)
        total_loan += int(plan_pt.loan_known_krw)
        total_transfer += int(plan_pt.transfer_known_krw)
        months.append(
            AnnualMonthPoint(
                month=net_pt.month,
                assets_krw=net_pt.assets_krw,
                liabilities_krw=net_pt.liabilities_krw,
                net_assets_krw=net_pt.net_assets_krw,
                actual_income_krw=plan_pt.actual_income_krw,
                planned_spending_krw=plan_pt.spending_known_krw,
                planned_loan_krw=plan_pt.loan_known_krw,
                planned_transfer_krw=plan_pt.transfer_known_krw,
            )
        )

    non_null_nets = [int(m.net_assets_krw) for m in months if m.net_assets_krw is not None]
    start_net = non_null_nets[0] if non_null_nets else None
    end_net = non_null_nets[-1] if non_null_nets else None
    net_change = (end_net - start_net) if (start_net is not None and end_net is not None) else None

    # Bonuses received in `year`
    year_start = date(year, 1, 1)
    year_end = date(year, 12, 31)
    bonus_total = (
        session.scalar(
            select(func.coalesce(func.sum(BonusAward.net_cash_krw), 0)).where(
                BonusAward.household_id == principal.household_id,
                BonusAward.active.is_(True),
                BonusAward.received.is_(True),
                BonusAward.payment_month >= year_start,
                BonusAward.payment_month <= year_end,
            )
        )
        or 0
    )

    # Active card annual fees (exclude cards opened after year_end)
    card_fees = (
        session.scalar(
            select(func.coalesce(func.sum(Card.annual_fee_krw), 0)).where(
                Card.household_id == principal.household_id,
                or_(Card.started_on.is_(None), Card.started_on <= year_end),
                or_(Card.ended_on.is_(None), Card.ended_on >= year_start),
            )
        )
        or 0
    )

    # Medical & insurance cash records in `year` (supports both day and month precision)
    effective_date = func.coalesce(CashRecord.occurred_on, CashRecord.period_month)
    cash_sums = dict(
        session.execute(
            select(
                CashRecord.kind,
                func.coalesce(func.sum(CashRecord.amount_krw), 0),
            )
            .where(
                CashRecord.household_id == principal.household_id,
                CashRecord.state == "active",
                CashRecord.kind.in_(
                    ("medical_payment", "medical_refund", "insurance_receipt", "insurance_return")
                ),
                effective_date >= year_start,
                effective_date <= year_end,
            )
            .group_by(CashRecord.kind)
        ).all()
    )
    med_paid = int(cash_sums.get("medical_payment", 0))
    med_refund = int(cash_sums.get("medical_refund", 0))
    ins_recv = int(cash_sums.get("insurance_receipt", 0))
    ins_ret = int(cash_sums.get("insurance_return", 0))
    net_med = med_paid - med_refund
    net_recv = ins_recv - ins_ret
    try:
        medical = AnnualMedicalSummary(
            medical_paid_krw=krw_string(med_paid),
            medical_refunded_krw=krw_string(med_refund),
            net_medical_krw=krw_string(net_med),
            insurance_received_krw=krw_string(ins_recv),
            insurance_returned_krw=krw_string(ins_ret),
            net_received_krw=krw_string(net_recv),
            recovery_percent=overview_service.percent(net_recv, net_med) if net_med > 0 else None,
        )
    except ValueError:
        raise DomainError(
            "TOTAL_OUT_OF_RANGE", "합산 가능한 금액 범위를 확인해 주세요.", 422
        ) from None

    # Per-owner breakdown using HouseholdPerson + User display names
    people = list(
        session.scalars(
            select(HouseholdPerson).where(HouseholdPerson.household_id == principal.household_id)
        )
    )
    member_names = dict(
        session.execute(
            select(HouseholdMember.id, User.display_name)
            .join(User, User.id == HouseholdMember.user_id)
            .where(HouseholdMember.household_id == principal.household_id)
        ).all()
    )
    name_by_person = {
        p.id: member_names.get(p.member_id, p.display_name) if p.member_id else p.display_name
        for p in people
    }

    buckets: dict[tuple[str, object], dict] = defaultdict(
        lambda: {"assets": 0, "liabilities": 0, "count": 0}
    )
    for item in holdings.items:
        if not item.included:
            continue
        key = (item.ownership_kind, item.owner_member_id)
        buckets[key]["count"] += 1
        if item.owned_amount_krw is not None:
            amt = int(item.owned_amount_krw)
            if item.kind == "liability":
                buckets[key]["liabilities"] += amt
            else:
                buckets[key]["assets"] += amt

    try:
        owners: list[AnnualOwnerBreakdown] = []
        for (ownership_kind, owner_id), stats in buckets.items():
            label = "공동" if ownership_kind == "joint" else name_by_person.get(owner_id, "개인")
            owners.append(
                AnnualOwnerBreakdown(
                    owner_member_id=owner_id,
                    ownership_kind=ownership_kind,
                    display_name=label,
                    assets_krw=krw_string(stats["assets"]),
                    liabilities_krw=krw_string(stats["liabilities"]),
                    net_assets_krw=krw_string(stats["assets"] - stats["liabilities"]),
                    included_count=stats["count"],
                )
            )
        owners.sort(key=lambda o: (o.ownership_kind != "joint", o.display_name))

        return AnnualReportResponse(
            year=year,
            as_of_month=to_month,
            start_net_assets_krw=None if start_net is None else krw_string(start_net),
            end_net_assets_krw=None if end_net is None else krw_string(end_net),
            net_assets_change_krw=None if net_change is None else krw_string(net_change),
            total_actual_income_krw=krw_string(total_actual_income),
            total_bonus_received_krw=krw_string(int(bonus_total)),
            annual_card_fees_krw=krw_string(int(card_fees)),
            annual_planned_spending_krw=krw_string(total_spending),
            annual_planned_loan_krw=krw_string(total_loan),
            annual_planned_transfer_krw=krw_string(total_transfer),
            medical=medical,
            owners=owners,
            months=months,
        )
    except ValueError:
        raise DomainError(
            "TOTAL_OUT_OF_RANGE", "합산 가능한 금액 범위를 확인해 주세요.", 422
        ) from None
