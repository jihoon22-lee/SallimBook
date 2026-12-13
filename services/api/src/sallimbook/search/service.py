"""Unified read-only quick search across household entities."""

from sqlalchemy import exists, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from sallimbook.accounts.models import FinancialAccount
from sallimbook.assets.models import Asset
from sallimbook.cards.models import Card
from sallimbook.cashflow.recurring_models import RecurringRule, RecurringRuleVersion
from sallimbook.core.authorization import Principal
from sallimbook.core.database import begin_readonly_snapshot
from sallimbook.core.name_search import search_names
from sallimbook.homecare.models import Appliance, Consumable
from sallimbook.insurance.models import InsuranceCase, InsurancePolicy
from sallimbook.search.schemas import GlobalSearchResponse, SearchHit

PER_KIND_LIMIT = 8


def search_household(session: Session, principal: Principal, q: str) -> GlobalSearchResponse:
    cleaned = q.strip()
    if not cleaned:
        return GlobalSearchResponse(query="", total=0, items=[])
    begin_readonly_snapshot(session)
    hid = principal.household_id
    hits: list[SearchHit] = []

    # 1. Accounts (joined with Asset)
    account_asset_ids = set()
    for account, asset in session.execute(
        search_names(
            select(FinancialAccount, Asset)
            .join(
                Asset,
                (Asset.id == FinancialAccount.asset_id)
                & (Asset.household_id == FinancialAccount.household_id),
            )
            .where(FinancialAccount.household_id == hid),
            cleaned,
            Asset.name,
            FinancialAccount.institution_name,
        )
        .order_by(Asset.name, FinancialAccount.id)
        .limit(PER_KIND_LIMIT)
    ).all():
        account_asset_ids.add(asset.id)
        hits.append(
            SearchHit(
                kind="account",
                id=account.id,
                title=asset.name,
                subtitle=account.institution_name,
                route=f"/assets?focus={account.id}",
            )
        )

    # 2. Assets (excluding ones already backed by a FinancialAccount in SQL before LIMIT)
    has_account = exists(
        select(FinancialAccount.id).where(
            FinancialAccount.household_id == hid,
            FinancialAccount.asset_id == Asset.id,
        )
    )
    for asset in session.scalars(
        search_names(
            select(Asset).where(Asset.household_id == hid, ~has_account),
            cleaned,
            Asset.name,
        )
        .order_by(Asset.name, Asset.id)
        .limit(PER_KIND_LIMIT)
    ):
        if asset.id in account_asset_ids:
            continue
        hits.append(
            SearchHit(
                kind="asset",
                id=asset.id,
                title=asset.name,
                subtitle="부채" if asset.kind == "liability" else "자산",
                route=f"/assets?focus={asset.id}",
            )
        )

    # 3. Cards
    for card in session.scalars(
        search_names(
            select(Card).where(Card.household_id == hid),
            cleaned,
            Card.alias,
            Card.product_name,
            Card.issuer_name,
        )
        .order_by(Card.alias, Card.product_name, Card.id)
        .limit(PER_KIND_LIMIT)
    ):
        hits.append(
            SearchHit(
                kind="card",
                id=card.id,
                title=card.alias or card.product_name,
                subtitle=card.issuer_name,
                route=f"/living?tab=cards&focus={card.id}",
            )
        )

    # 4. Expense Plans (resolve latest non-revoked version per rule first, then filter by title)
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
    plan_versions = session.execute(
        search_names(
            select(latest_versions.c.rule_id, latest_versions.c.title, latest_versions.c.category),
            cleaned,
            latest_versions.c.title,
        )
        .order_by(latest_versions.c.title, latest_versions.c.rule_id)
        .limit(PER_KIND_LIMIT)
    ).all()
    for rule_id, title, category in plan_versions:
        hits.append(
            SearchHit(
                kind="expense_plan",
                id=rule_id,
                title=title,
                subtitle=category,
                route=f"/living?tab=plans&focus={rule_id}",
            )
        )

    # 5. Insurance Policies
    for policy in session.scalars(
        search_names(
            select(InsurancePolicy).where(InsurancePolicy.household_id == hid),
            cleaned,
            InsurancePolicy.product_name,
            InsurancePolicy.insurer,
        )
        .order_by(InsurancePolicy.product_name, InsurancePolicy.id)
        .limit(PER_KIND_LIMIT)
    ):
        hits.append(
            SearchHit(
                kind="insurance_policy",
                id=policy.id,
                title=policy.product_name,
                subtitle=policy.insurer,
                route=f"/insurance?tab=policies&focus={policy.id}",
            )
        )

    # 6. Insurance Cases
    for case in session.scalars(
        search_names(
            select(InsuranceCase).where(InsuranceCase.household_id == hid),
            cleaned,
            InsuranceCase.title,
        )
        .order_by(InsuranceCase.start_on.desc(), InsuranceCase.id)
        .limit(PER_KIND_LIMIT)
    ):
        hits.append(
            SearchHit(
                kind="insurance_case",
                id=case.id,
                title=case.title,
                subtitle=str(case.start_on),
                route=f"/insurance/cases/{case.id}",
            )
        )

    # 7. Appliances
    for appliance in session.scalars(
        search_names(
            select(Appliance).where(Appliance.household_id == hid),
            cleaned,
            Appliance.name,
            Appliance.manufacturer,
            Appliance.model,
        )
        .order_by(Appliance.name, Appliance.id)
        .limit(PER_KIND_LIMIT)
    ):
        hits.append(
            SearchHit(
                kind="appliance",
                id=appliance.id,
                title=appliance.name,
                subtitle=appliance.location or appliance.manufacturer,
                route=f"/homecare?tab=appliances&focus={appliance.id}",
            )
        )

    # 8. Consumables
    for consumable in session.scalars(
        search_names(
            select(Consumable).where(Consumable.household_id == hid),
            cleaned,
            Consumable.name,
            Consumable.sku_or_model,
        )
        .order_by(Consumable.name, Consumable.id)
        .limit(PER_KIND_LIMIT)
    ):
        hits.append(
            SearchHit(
                kind="consumable",
                id=consumable.id,
                title=consumable.name,
                subtitle=f"재고 {consumable.stock_quantity}{consumable.unit}",
                route=f"/homecare?tab=stock&focus={consumable.id}",
            )
        )

    return GlobalSearchResponse(query=cleaned, total=len(hits), items=hits)
