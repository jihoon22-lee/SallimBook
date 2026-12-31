"""Household activity: one line per save, with the current name and screen of its record.

Names and screens are resolved when read and never stored. Only the label columns named here
are selected; medical prose, memos, numbers and secrets are never loaded.
"""

from collections import defaultdict

from sqlalchemy import (
    Date,
    String,
    Uuid,
    and_,
    case,
    cast,
    func,
    literal,
    null,
    or_,
    select,
    union_all,
)
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import aliased

from sallimbook.audit.schemas import ActivityEventResponse, ActivityListResponse
from sallimbook.cashflow.models import CashRecord
from sallimbook.core.audit import AuditEvent
from sallimbook.core.database import Base
from sallimbook.documents.models import Document, DocumentLink
from sallimbook.identity.auth_models import HouseholdMember

# kind: (table, joins to its owner (local foreign key, owner table), name column, app screen).
# {id} is the record, {owner} the last joined row, {link} its LINKS column, {month} its month.
# The order matters: a save that recorded several events is shown as its earliest kind here.
TARGETS = {
    "consumable_replacement": (
        "consumable_replacements",
        (("consumable_id", "consumables"),),
        "name",
        "/homecare?tab=due&focus={link}",
    ),
    "consumable_order": (
        "consumable_orders",
        (("consumable_id", "consumables"),),
        "name",
        "/homecare?tab=orders&focus={id}",
    ),
    "stock_movement": (
        "stock_movements",
        (("consumable_id", "consumables"),),
        "name",
        "/homecare?tab=stock&focus={owner}",
    ),
    "insurance_payout": (
        "insurance_payouts",
        (("cash_record_id", "cash_records"),),
        None,
        "/insurance?tab=payouts&focus={id}",
    ),
    "insurance_return": (
        "insurance_returns",
        (("cash_record_id", "cash_records"),),
        None,
        "/insurance?tab=payouts&focus={link}",
    ),
    "payout_allocation": (
        "payout_allocations",
        (("case_id", "insurance_cases"),),
        "title",
        "/insurance/cases/{owner}?focus={id}",
    ),
    "insurance_claim": (
        "insurance_claims",
        (("case_id", "insurance_cases"),),
        "title",
        "/insurance/cases/{owner}?focus={id}",
    ),
    "insurance_policy": (
        "insurance_policies",
        (),
        "product_name",
        "/insurance?tab=policies&focus={id}",
    ),
    "insurance_coverage": (
        "insurance_coverages",
        (("policy_id", "insurance_policies"),),
        "product_name",
        "/insurance?tab=policies&focus={owner}",
    ),
    "policy_premium_link": (
        "policy_premium_links",
        (("policy_id", "insurance_policies"),),
        "product_name",
        "/insurance?tab=policies&focus={owner}",
    ),
    "insurance_case": ("insurance_cases", (), "title", "/insurance/cases/{id}"),
    "medical_node": (
        "medical_nodes",
        (("case_id", "insurance_cases"),),
        "title",
        "/insurance/cases/{owner}?focus={id}",
    ),
    "medical_expense": (
        "medical_expenses",
        (("case_id", "insurance_cases"),),
        "title",
        "/insurance/cases/{owner}?focus={id}",
    ),
    "medical_refund": (
        "medical_refunds",
        (("expense_id", "medical_expenses"), ("case_id", "insurance_cases")),
        "title",
        "/insurance/cases/{owner}?focus={link}",
    ),
    "recurring_rule": ("recurring_rules", (), None, "/living?tab=plans&focus={id}"),
    "expense_plan_check": (
        "expense_plan_checks",
        (("rule_id", "recurring_rules"),),
        None,
        "/living?tab=calendar&month={month}&focus={owner}",
    ),
    "obligation": ("scheduled_obligations", (), "title", "/living?tab=calendar"),
    "fixed_settlement": (
        "fixed_settlements",
        (("obligation_id", "scheduled_obligations"),),
        "title",
        "/living?tab=calendar",
    ),
    "expected_income": ("expected_incomes", (), "label", "/living?tab=income&focus={id}"),
    "bonus_award": ("bonus_awards", (), None, "/living?tab=income&focus={id}"),
    "income_conversion": ("income_conversions", (), None, "/living?tab=income"),
    "cash_record": ("cash_records", (), None, "/living?tab=income&month={month}&focus={id}"),
    "financial_account": (
        "financial_accounts",
        (("asset_id", "assets"),),
        "name",
        "/assets?focus={id}",
    ),
    "asset": ("assets", (), "name", "/assets?focus={id}"),
    "asset_month": (
        "asset_month_revisions",
        (("month_id", "asset_months"),),
        None,
        "/assets?tab=monthly&month={month}",
    ),
    "card": ("cards", (), None, "/living?tab=cards&focus={id}"),
    "appliance": ("appliances", (), "name", "/homecare?tab=appliances&focus={id}"),
    "appliance_consumable": (
        "appliance_consumables",
        (("consumable_id", "consumables"),),
        "name",
        "/homecare?tab=due&focus={id}",
    ),
    "consumable": ("consumables", (), "name", "/homecare?tab=stock&focus={id}"),
    "household_person": ("household_people", (), "display_name", "/settings"),
    # Opens the item it is attached to; see _attached_items.
    "document": ("documents", (), "original_name", None),
}
BUSINESS_TYPES = frozenset(TARGETS)
LINKS = {
    "consumable_replacement": "appliance_consumable_id",
    "insurance_return": "payout_id",
    # A refund has no row of its own on the case screen; it belongs to the refunded expense.
    "medical_refund": "expense_id",
}
# Words for records that have no name of their own; a record of one month is led by it.
DEFAULT_NAMES = {
    "asset_month": "자산",
    "insurance_payout": "보험금",
    "insurance_return": "보험금 반환",
    "recurring_rule": "지출 계획",
    "expense_plan_check": "납부",
    "income_conversion": "수입 입력 방식",
}
MANUAL_INCOME = {
    "salary": "급여",
    "bonus": "상여",
    "other_income": "기타 수입",
    "income_return": "수입 반환",
}
AWARD_NAMES = {"tai_h1": "TAI 상반기", "tai_h2": "TAI 하반기", "opi": "OPI"}
ATTACHED_TO = {
    "policy_id": "insurance_policy",
    "case_id": "insurance_case",
    "medical_node_id": "medical_node",
    "expense_id": "medical_expense",
    "claim_id": "insurance_claim",
    "appliance_id": "appliance",
    "asset_id": "asset",
    "recurring_rule_id": "recurring_rule",
    "cash_record_id": "cash_record",
}


def business_events(household_id):
    """Conditions for the records a household keeps, without views or the steps of an upload."""

    def one_of(model, *conditions):
        return AuditEvent.entity_id.in_(
            select(model.id).where(model.household_id == household_id, *conditions)
        )

    return (
        AuditEvent.entity_type.in_(BUSINESS_TYPES),
        AuditEvent.action != "reveal",
        # Medical and insurance money is already shown as its own expense, refund or payout.
        or_(
            AuditEvent.entity_type != "cash_record",
            one_of(CashRecord, CashRecord.kind.in_(MANUAL_INCOME)),
        ),
        # A file counts once it is stored, and its removal only if it ever was.
        or_(
            AuditEvent.entity_type != "document",
            AuditEvent.action == "complete",
            and_(AuditEvent.action == "delete", one_of(Document, Document.stored_at.is_not(None))),
        ),
    )


def latest_saves(session, household_id, events, limit, before=None):
    """The newest saves among `events`, a filtered audit projection, as one leading row each.

    Every event of a save carries its transaction's time, so the author and that time identify
    the save. `before` is the time and id of an event already shown; its whole save is passed
    over. Also returns, by event id, how many other records of the same kind were changed the
    same way in that save.
    """
    if before is not None:
        occurred, event_id = before
        shown = aliased(AuditEvent)
        author = (
            select(shown.actor_id)
            .where(shown.household_id == household_id, shown.id == event_id)
            .scalar_subquery()
        )
        events = events.where(
            AuditEvent.occurred_at <= occurred,
            or_(AuditEvent.occurred_at < occurred, AuditEvent.actor_id < author),
        )
    rows = (
        session.execute(
            events.ext(distinct_on(AuditEvent.occurred_at, AuditEvent.actor_id))
            .order_by(
                AuditEvent.occurred_at.desc(),
                AuditEvent.actor_id.desc(),
                case(
                    {kind: index for index, kind in enumerate(TARGETS)},
                    value=AuditEvent.entity_type,
                ),
                # A correction voids the old record and adds the new one, which is current.
                AuditEvent.action == "void",
                AuditEvent.after_version.desc().nulls_last(),
                AuditEvent.id.desc(),
            )
            .limit(limit)
        )
        .mappings()
        .all()
    )
    if not rows:
        return rows, {}
    alike = (
        AuditEvent.occurred_at,
        HouseholdMember.id,
        AuditEvent.entity_type,
        AuditEvent.action,
    )
    counts = {
        tuple(key): count
        for *key, count in session.execute(
            events.with_only_columns(*alike, func.count(AuditEvent.entity_id.distinct()))
            .where(AuditEvent.occurred_at.in_({row["occurred_at"] for row in rows}))
            .group_by(*alike)
        )
    }
    return rows, {
        row["id"]: counts[
            (row["occurred_at"], row["actor_member_id"], row["entity_type"], row["action"])
        ]
        - 1
        for row in rows
    }


def _attached_items(session, household_id, identifiers):
    """The first item each document is attached to, or was until the document was deleted."""
    rows = session.execute(
        select(DocumentLink.document_id, *(getattr(DocumentLink, name) for name in ATTACHED_TO))
        .join(
            Document,
            (Document.household_id == DocumentLink.household_id)
            & (Document.id == DocumentLink.document_id),
        )
        .where(
            DocumentLink.household_id == household_id,
            DocumentLink.document_id.in_(identifiers),
            or_(DocumentLink.active, DocumentLink.ended_at == Document.deleted_at),
        )
        .ext(distinct_on(DocumentLink.document_id))
        .order_by(DocumentLink.document_id, DocumentLink.created_at, DocumentLink.id)
    )
    return {
        document_id: next(
            (kind, target)
            for kind, target in zip(ATTACHED_TO.values(), targets, strict=True)
            if target is not None
        )
        for document_id, *targets in rows
    }


def _name_column(kind, root, owner):
    name = TARGETS[kind][2]
    if name is not None:
        return owner.c[name]
    if kind == "card":
        return func.coalesce(func.nullif(root.c.alias, ""), root.c.product_name)
    if kind == "cash_record":
        return case(MANUAL_INCOME, value=root.c.kind)
    if kind == "bonus_award":
        return func.concat(
            root.c.performance_year, "년 ", case(AWARD_NAMES, value=root.c.award_kind)
        )
    if kind in ("recurring_rule", "expense_plan_check"):
        versions = Base.metadata.tables["recurring_rule_versions"]
        return (
            select(versions.c.title)
            .where(
                versions.c.household_id == owner.c.household_id,
                versions.c.rule_id == owner.c.id,
                versions.c.revoked_at.is_(None),
            )
            .order_by(
                versions.c.effective_from.desc(),
                versions.c.created_at.desc(),
                versions.c.id.desc(),
            )
            .limit(1)
            .scalar_subquery()
        )
    return null()


def _target_query(kind, identifiers, household_id):
    """One kind's current label and references, in the columns every kind shares."""
    table_name, joins, _, _ = TARGETS[kind]
    tables = Base.metadata.tables
    root = owner = source = tables[table_name]
    for foreign_key, owner_name in joins:
        parent = tables[owner_name]
        source = source.join(
            parent,
            and_(
                owner.c[foreign_key] == parent.c.id,
                owner.c.household_id == parent.c.household_id,
            ),
        )
        owner = parent
    month = next(
        (table.c.period_month for table in (root, owner) if "period_month" in table.c), null()
    )
    return (
        select(
            literal(kind).label("kind"),
            root.c.id.label("id"),
            owner.c.id.label("owner"),
            cast(root.c[LINKS[kind]] if kind in LINKS else null(), Uuid).label("link"),
            cast(_name_column(kind, root, owner), String).label("name"),
            cast(month, Date).label("month"),
        )
        .select_from(source)
        .where(root.c.household_id == household_id, root.c.id.in_(identifiers))
    )


def resolve_targets(session, household_id, records):
    """The current name and app screen of each (kind, id); a missing record has neither.

    At most two queries however many records there are: the documents' items, then all labels.
    """
    wanted = defaultdict(set)
    for kind, identifier in records:
        wanted[kind].add(identifier)
    attached = {}
    if "document" in wanted:
        attached = _attached_items(session, household_id, wanted["document"])
        for kind, identifier in attached.values():
            wanted[kind].add(identifier)
    if not wanted:
        return {}
    targets = {}
    for row in session.execute(
        union_all(
            *(
                _target_query(kind, identifiers, household_id)
                for kind, identifiers in wanted.items()
            )
        )
    ):
        name = row.name or DEFAULT_NAMES.get(row.kind, "이름 미입력")
        if row.month is not None:
            name = f"{row.month.year}년 {row.month.month}월 {name}"
        name = "".join(" " if ord(char) < 32 or ord(char) == 127 else char for char in name)
        path = TARGETS[row.kind][3]
        if path is None or (row.kind == "cash_record" and row.name is None):
            # Money recorded by another area has no line of its own on the income screen.
            screen = None
        else:
            screen = path.format(
                id=row.id,
                owner=row.owner,
                link=row.link,
                month=None if row.month is None else f"{row.month:%Y-%m}",
            )
        targets[(row.kind, row.id)] = (name, screen)
    for document_id, item in attached.items():
        if ("document", document_id) in targets:
            name, _ = targets[("document", document_id)]
            targets[("document", document_id)] = (name, targets.get(item, (None, None))[1])
    return targets


def project_activity(session, household_id, items, next_cursor, related=None):
    """Audit rows with their current name, screen and number of alike records saved together."""
    targets = resolve_targets(
        session, household_id, {(item.entity_type, item.entity_id) for item in items}
    )
    related = related or {}
    output = []
    for item in items:
        name, path = targets.get((item.entity_type, item.entity_id), (None, None))
        output.append(
            ActivityEventResponse(
                **item.model_dump(),
                target_name=name,
                target_path=path,
                related_count=related.get(item.id, 0),
            )
        )
    return ActivityListResponse(items=output, next_cursor=next_cursor)
