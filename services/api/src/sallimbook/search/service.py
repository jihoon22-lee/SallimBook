"""Unified read-only quick search across household entities."""

from sqlalchemy import String, bindparam, case, cast, exists, func, literal, or_, select, union_all
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from sallimbook.accounts.models import FinancialAccount
from sallimbook.assets.models import Asset
from sallimbook.cards.models import Card
from sallimbook.cashflow.recurring_models import RecurringRule, RecurringRuleVersion
from sallimbook.core.authorization import Principal
from sallimbook.core.database import begin_readonly_snapshot
from sallimbook.core.name_search import name_pattern
from sallimbook.homecare.models import Appliance, Consumable
from sallimbook.insurance.models import InsuranceCase, InsurancePolicy
from sallimbook.search.schemas import GlobalSearchResponse, SearchHit

PER_KIND_LIMIT = 8


ROUTES = {
    "account": "/assets?focus=",
    "asset": "/assets?focus=",
    "card": "/living?tab=cards&focus=",
    "expense_plan": "/living?tab=plans&focus=",
    "insurance_policy": "/insurance?tab=policies&focus=",
    "insurance_case": "/insurance/cases/",
    "appliance": "/homecare?tab=appliances&focus=",
    "consumable": "/homecare?tab=stock&focus=",
}


def _search_statement():
    """One round trip. Project only display columns and cap each domain before combining."""
    hid = bindparam("scope_id")
    term = bindparam("search_pattern", type_=String())

    def hits(kind, identifier, title, subtitle, fields, order):
        return (
            select(
                literal(list(ROUTES).index(kind)).label("priority"),
                literal(kind).label("kind"),
                identifier.label("id"),
                title.label("title"),
                subtitle.label("subtitle"),
                func.row_number().over(order_by=order).label("position"),
            )
            .where(or_(*(col.ilike(term, escape="\\") for col in fields)))
            .order_by(*order)
            .limit(PER_KIND_LIMIT)
        )

    accounts = (
        hits(
            "account",
            FinancialAccount.id,
            Asset.name,
            FinancialAccount.institution_name,
            (Asset.name, FinancialAccount.institution_name),
            (Asset.name, FinancialAccount.id),
        )
        .select_from(FinancialAccount)
        .join(
            Asset,
            (Asset.household_id == FinancialAccount.household_id)
            & (Asset.id == FinancialAccount.asset_id),
        )
        .where(FinancialAccount.household_id == hid)
    )
    has_account = exists(
        select(FinancialAccount.id).where(
            FinancialAccount.household_id == hid, FinancialAccount.asset_id == Asset.id
        )
    )
    assets = hits(
        "asset",
        Asset.id,
        Asset.name,
        case((Asset.kind == "liability", "부채"), else_="자산"),
        (Asset.name,),
        (Asset.name, Asset.id),
    ).where(Asset.household_id == hid, ~has_account)
    cards = hits(
        "card",
        Card.id,
        func.coalesce(func.nullif(Card.alias, ""), Card.product_name),
        Card.issuer_name,
        (Card.alias, Card.product_name, Card.issuer_name),
        (Card.alias, Card.product_name, Card.id),
    ).where(Card.household_id == hid)
    # Only the latest non-revoked name of a rule is searchable.
    latest_versions = (
        select(
            RecurringRuleVersion.rule_id.label("rule_id"),
            RecurringRuleVersion.title.label("title"),
            RecurringRuleVersion.category.label("category"),
        )
        .ext(distinct_on(RecurringRuleVersion.rule_id))
        .join(
            RecurringRule,
            (RecurringRule.id == RecurringRuleVersion.rule_id)
            & (RecurringRule.household_id == RecurringRuleVersion.household_id),
        )
        .where(
            RecurringRuleVersion.household_id == hid,
            RecurringRuleVersion.revoked_at.is_(None),
        )
        .order_by(
            RecurringRuleVersion.rule_id,
            RecurringRuleVersion.effective_from.desc(),
            RecurringRuleVersion.created_at.desc(),
        )
        .subquery()
    )
    latest = latest_versions.c
    plans = hits(
        "expense_plan",
        latest.rule_id,
        latest.title,
        latest.category,
        (latest.title,),
        (latest.title, latest.rule_id),
    )
    policies = hits(
        "insurance_policy",
        InsurancePolicy.id,
        InsurancePolicy.product_name,
        InsurancePolicy.insurer,
        (InsurancePolicy.product_name, InsurancePolicy.insurer),
        (InsurancePolicy.product_name, InsurancePolicy.id),
    ).where(InsurancePolicy.household_id == hid)
    cases = hits(
        "insurance_case",
        InsuranceCase.id,
        InsuranceCase.title,
        cast(InsuranceCase.start_on, String),
        (InsuranceCase.title,),
        (InsuranceCase.start_on.desc(), InsuranceCase.id),
    ).where(InsuranceCase.household_id == hid)
    appliances = hits(
        "appliance",
        Appliance.id,
        Appliance.name,
        func.coalesce(func.nullif(Appliance.location, ""), Appliance.manufacturer),
        (Appliance.name, Appliance.manufacturer, Appliance.model),
        (Appliance.name, Appliance.id),
    ).where(Appliance.household_id == hid)
    stock = hits(
        "consumable",
        Consumable.id,
        Consumable.name,
        func.concat("재고 ", cast(Consumable.stock_quantity, String), Consumable.unit),
        (Consumable.name, Consumable.sku_or_model),
        (Consumable.name, Consumable.id),
    ).where(Consumable.household_id == hid)
    matches = union_all(
        accounts, assets, cards, plans, policies, cases, appliances, stock
    ).subquery()
    return select(matches).order_by(matches.c.priority, matches.c.position)


_SEARCH = _search_statement()


def search_household(session: Session, principal: Principal, q: str) -> GlobalSearchResponse:
    pattern = name_pattern(q)
    if not pattern:
        return GlobalSearchResponse(query="", total=0, items=[])
    begin_readonly_snapshot(session)
    rows = session.execute(_SEARCH, {"scope_id": principal.household_id, "search_pattern": pattern})
    results = [
        SearchHit(
            kind=row.kind,
            id=row.id,
            title=row.title,
            subtitle=row.subtitle,
            route=ROUTES[row.kind] + str(row.id),
        )
        for row in rows
    ]
    return GlobalSearchResponse(query=q.strip(), total=len(results), items=results)
