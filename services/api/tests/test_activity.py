"""Household activity reads reuse audit facts and resolve only public current labels."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event as sql_event
from sqlalchemy import update
from sqlalchemy.orm import Session
from test_accounts import account_payload, asset_payload, make_actor
from test_accounts import key_file as key_file
from test_cards import payload as card_payload
from test_documents import document_app as document_app
from test_documents import pending, upload
from test_income import headers, income_payload
from test_insurance_core import case_payload, policy_payload
from test_name_search import PATHS, application, create
from test_review_regressions import batch, entry, plan
from test_v2_features import client as client

from sallimbook.audit.activity import TARGETS, project_activity
from sallimbook.audit.router import router
from sallimbook.audit.schemas import AuditEventResponse
from sallimbook.core.audit import AuditEvent
from sallimbook.core.errors import DomainError
from sallimbook.documents import service as documents


def application_with_activity(engine):
    app = application(engine)
    app.include_router(router)
    return app


def event(kind, identifier):
    return AuditEventResponse(
        id=uuid4(),
        actor_member_id=uuid4(),
        entity_type=kind,
        entity_id=identifier,
        action="update",
        request_id=None,
        before_version=1,
        after_version=2,
        occurred_at=datetime.now(UTC),
        changed_fields=["name"],
    )


@pytest.mark.database
def test_every_target_query_runs_and_missing_sources_have_no_link(db_engine):
    # Run every reviewed join, including rare refund/return/replacement targets, in PostgreSQL.
    actor = make_actor(db_engine)
    with Session(db_engine) as session:
        items = [event(kind, uuid4()) for kind in TARGETS]
        result = project_activity(session, actor.household_id, items, None)
        assert len(result.items) == len(TARGETS)
        assert all(row.target_name is None and row.target_path is None for row in result.items)


@pytest.mark.database
@pytest.mark.parametrize("path", PATHS)
def test_activity_current_names_links_household_actor_and_deleted_source(db_engine, path):
    actor = make_actor(db_engine)
    spouse = make_actor(db_engine, actor.household_id)
    foreign = make_actor(db_engine)
    with TestClient(application_with_activity(db_engine), base_url="https://testserver") as client:
        identifier = create(client, actor, path, "합성 공동 기록")
        other = create(client, foreign, path, "합성 다른 가계")
        response = client.get("/api/v1/activity-events", headers=spouse.headers)
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        rows = response.json()["items"]
        row = next(row for row in rows if row["entity_id"] == identifier)
        assert row["actor_member_id"] == str(actor.member_id)
        assert row["target_name"] == "합성 공동 기록"
        assert row["target_path"].endswith(identifier)
        assert all(row["entity_id"] != other for row in rows)
        assert "합성 다른 가계" not in response.text
        assert all("safe_diff" not in row for row in rows)
        assert client.get("/api/v1/activity-events").status_code == 401
        assert (
            client.get(
                "/api/v1/activity-events",
                headers=actor.headers,
                params={"actor_member_id": str(foreign.member_id)},
            ).status_code
            == 404
        )
        assert (
            client.get(
                "/api/v1/activity-events",
                headers=actor.headers,
                params={"actor_member_id": str(spouse.member_id)},
            ).json()["items"]
            == []
        )
        # Simulate a historical pointer with no current object. Do not fake a direct URL.
        with Session(db_engine) as session:
            session.execute(
                update(AuditEvent).where(AuditEvent.id == UUID(row["id"])).values(entity_id=uuid4())
            )
            session.commit()
        missing = client.get("/api/v1/activity-events", headers=actor.headers).json()["items"]
        old = next(item for item in missing if item["id"] == row["id"])
        assert old["target_name"] is None and old["target_path"] is None


@pytest.mark.database
def test_activity_filters_security_before_paging_and_binds_household_filters_and_view(db_engine):
    actor = make_actor(db_engine)
    foreign = make_actor(db_engine)
    app = application_with_activity(db_engine)
    with TestClient(app, base_url="https://testserver") as client:
        identifiers = [create(client, actor, "appliances", f"합성 가전 {i}") for i in range(5)]
        with Session(db_engine) as session:
            now = datetime.now(UTC)
            # Newer security-only records must not consume the first activity page.
            for i in range(5):
                session.add(
                    AuditEvent(
                        household_id=actor.household_id,
                        actor_id=actor.user_id,
                        entity_type="vault",
                        entity_id=uuid4(),
                        action="reveal",
                        before_version=None,
                        after_version=None,
                        safe_diff={"changed_fields": []},
                        occurred_at=now + timedelta(seconds=i),
                    )
                )
            session.commit()
        first = client.get("/api/v1/activity-events?limit=2", headers=actor.headers).json()
        assert len(first["items"]) == 2 and first["next_cursor"]
        assert all(row["entity_type"] == "appliance" for row in first["items"])
        seen = [row["entity_id"] for row in first["items"]]
        cursor = first["next_cursor"]
        for endpoint, auth, extra in [
            ("audit-events", actor, {}),
            ("activity-events", foreign, {}),
            ("activity-events", actor, {"actor_member_id": str(actor.member_id)}),
        ]:
            denied = client.get(
                f"/api/v1/{endpoint}", headers=auth.headers, params={"cursor": cursor, **extra}
            )
            assert denied.status_code == 400
        while cursor:
            page = client.get(
                "/api/v1/activity-events",
                headers=actor.headers,
                params={"limit": 2, "cursor": cursor},
            ).json()
            seen.extend(row["entity_id"] for row in page["items"])
            cursor = page["next_cursor"]
        assert len(seen) == len(set(seen)) == 5 and set(seen) == set(identifiers)
        assert (
            client.get(
                "/api/v1/activity-events",
                headers=actor.headers,
                params={"since": "2099-01-01T00:00:00Z"},
            ).json()["items"]
            == []
        )
        for params in ({"since": "2026-01-01"}, {"limit": 201}, {"entity_type": "unknown"}):
            assert (
                client.get(
                    "/api/v1/activity-events", headers=actor.headers, params=params
                ).status_code
                == 422
            )


@pytest.mark.database
def test_target_join_does_not_resolve_another_households_object(db_engine):
    actor = make_actor(db_engine)
    foreign = make_actor(db_engine)
    with TestClient(application_with_activity(db_engine), base_url="https://testserver") as client:
        identifier = create(client, foreign, "accounts", "합성 다른 가계 이름")
    with Session(db_engine) as session:
        result = project_activity(
            session, actor.household_id, [event("financial_account", UUID(identifier))], None
        )
        assert result.items[0].target_name is None and result.items[0].target_path is None


@pytest.mark.database
def test_spouse_update_resolves_current_name_but_keeps_original_actor_and_timestamp(db_engine):
    actor = make_actor(db_engine)
    spouse = make_actor(db_engine, actor.household_id)
    with TestClient(application_with_activity(db_engine), base_url="https://testserver") as client:
        identifier = create(client, actor, "appliances", "합성 이전 이름")
        changed = client.patch(
            f"/api/v1/appliances/{identifier}",
            headers=headers(spouse, version=1),
            json={"name": "합성 현재 이름", "note": "SYNTHETIC_PRIVATE_NOTE"},
        )
        assert changed.status_code == 200, changed.text
        response = client.get("/api/v1/activity-events", headers=actor.headers)
        rows = response.json()["items"]
        assert len(rows) == 2
        assert [row["actor_member_id"] for row in rows] == [
            str(spouse.member_id),
            str(actor.member_id),
        ]
        assert {row["target_name"] for row in rows} == {"합성 현재 이름"}
        assert "SYNTHETIC_PRIVATE_NOTE" not in response.text
        assert rows[0]["occurred_at"] >= rows[1]["occurred_at"]
        detail = client.get(f"/api/v1/appliances/{identifier}", headers=actor.headers).json()
        assert detail["updated_by_member_id"] == str(spouse.member_id)


@pytest.mark.database
def test_medical_activity_links_use_case_names_and_never_medical_prose(db_engine):
    from test_insurance_events import (
        allocation,
        money,
        new_case,
        new_expense,
        new_node,
        new_payout,
        new_policy,
    )

    from sallimbook.insurance.event_router import router as events

    actor = make_actor(db_engine)
    app = application_with_activity(db_engine)
    app.include_router(events)
    with TestClient(app, base_url="https://testserver") as client:
        case = new_case(client, actor)
        node = new_node(client, actor, case, note="SYNTHETIC_MEDICAL_PROSE")
        expense = new_expense(client, actor, case, node)
        refund = money(
            client,
            actor,
            f"/medical-expenses/{expense['id']}/refunds",
            {
                "amount_krw": "10",
                "occurred_on": "2026-01-31",
                "reason": "합성 환불",
            },
            version=expense["version"],
        )
        payout = new_payout(client, actor, [allocation(case["id"])])
        policy = new_policy(client, actor)
        linked = client.patch(
            f"/api/v1/insurance/payout-allocations/{payout['allocations'][0]['id']}",
            headers=headers(actor, version=1),
            json={"policy_id": policy["id"], "reason": "합성 연결 정정"},
        )
        assert linked.status_code == 200, linked.text
        response = client.get("/api/v1/activity-events", headers=actor.headers)
        assert response.status_code == 200, response.text
        assert "SYNTHETIC_MEDICAL_PROSE" not in response.text
        rows = {row["entity_type"]: row for row in response.json()["items"]}
        assert "cash_record" not in rows  # Domain events already identify the same medical money.
        for kind in ("medical_node", "medical_expense", "medical_refund", "payout_allocation"):
            assert rows[kind]["target_name"] == case["title"]
        assert rows["insurance_case"]["target_path"] == f"/insurance/cases/{case['id']}"
        assert rows["medical_refund"]["entity_id"] == refund["id"]
        for kind, focus in {
            "medical_node": node["id"],
            "medical_expense": expense["id"],
            "medical_refund": expense["id"],  # The case screen shows it on the refunded expense.
            "payout_allocation": rows["payout_allocation"]["entity_id"],
        }.items():
            assert rows[kind]["target_path"] == f"/insurance/cases/{case['id']}?focus={focus}", kind
        assert (
            rows["insurance_policy"]["target_path"]
            == f"/insurance?tab=policies&focus={policy['id']}"
        )


@pytest.mark.database
def test_shared_stock_and_replacement_activity_keep_actual_sku_and_link(db_engine):
    from test_homecare_database import post_appliance, post_consumable, post_link, receipt, replace

    actor = make_actor(db_engine)
    with TestClient(application_with_activity(db_engine), base_url="https://testserver") as client:
        appliance = post_appliance(client, actor)
        stock = post_consumable(client, actor)
        link = post_link(client, actor, appliance, stock)
        receipt(client, actor, stock)
        replacement = replace(client, actor, link)
        response = client.get("/api/v1/activity-events", headers=actor.headers)
        assert response.status_code == 200, response.text
        rows = response.json()["items"]
        item = next(row for row in rows if row["entity_type"] == "consumable_replacement")
        assert item["target_name"] == stock["name"]
        assert item["entity_id"] == replacement["replacement_id"]
        assert item["target_path"] == f"/homecare?tab=due&focus={link['id']}"
        # The stock a replacement used is part of it; only the receipt is a movement of its own.
        movements = [row for row in rows if row["entity_type"] == "stock_movement"]
        assert len(movements) == 1 and movements[0]["target_name"] == stock["name"]
        assert movements[0]["target_path"] == f"/homecare?tab=stock&focus={stock['id']}"


def activity(client, actor, limit=200, **filters):
    """The whole activity list, read page by page."""
    rows, cursor = [], None
    while True:
        response = client.get(
            "/api/v1/activity-events",
            headers=actor.headers,
            params={"limit": limit, **filters} | ({"cursor": cursor} if cursor else {}),
        )
        assert response.status_code == 200, response.text
        page = response.json()
        assert len(page["items"]) <= limit
        rows += page["items"]
        cursor = page["next_cursor"]
        if cursor is None:
            return rows
        assert len(page["items"]) == limit


@pytest.mark.database
def test_every_save_of_the_app_is_one_line_on_the_screen_that_shows_it(client, db_engine):
    actor = make_actor(db_engine)
    lines = []

    def save(path, body, kind, name, target, *, version=None, related=0):
        """Post one record; the line it leaves is `target` with the new record's own id."""
        response = client.post("/api/v1/" + path, headers=headers(actor, None, version), json=body)
        assert response.status_code in (200, 201), (path, response.text)
        row = response.json()
        lines.append((kind, name, target.format(id=row.get("id")), related))
        return row

    member = {"member_id": str(actor.member_id)}
    account = save(
        "accounts",
        account_payload(account_number=None),
        "financial_account",  # The asset created with it is the same save.
        "합성 금융 자산",
        "/assets?focus={id}",
    )
    save("assets", asset_payload(name="합성 전세금"), "asset", "합성 전세금", "/assets?focus={id}")
    month = batch(client, actor, "2026-01", [entry(account["asset"], "100")])
    assert month.status_code == 200, month.text
    lines.append(("asset_month", "2026년 1월 자산", "/assets?tab=monthly&month=2026-01", 0))
    save("cards", card_payload(actor), "card", "생활비", "/living?tab=cards&focus={id}")
    rule = save(
        "expense-plans",
        plan(title="합성 관리비"),
        "recurring_rule",
        "합성 관리비",
        "/living?tab=plans&focus={id}",
    )
    save(
        f"expense-plans/{rule['id']}/paid-check",
        {"month": "2026-01"},
        "expense_plan_check",
        "2026년 1월 합성 관리비",
        f"/living?tab=calendar&month=2026-01&focus={rule['id']}",
    )
    save(
        "income",
        income_payload(actor),
        "cash_record",
        "2026년 1월 급여",
        "/living?tab=income&month=2026-01&focus={id}",
    )
    expected = save(
        "income-planning/expected",
        member | {"label": "합성 부수입", "amount_krw": "70000"},
        "expected_income",
        "합성 부수입",
        "/living?tab=income&focus={id}",
    )
    save(
        f"income-planning/expected/{expected['id']}/receive",
        {"period_month": "2026-02"},
        "cash_record",
        "2026년 2월 기타 수입",
        "/living?tab=income&month=2026-02&focus={id}",
    )
    save(
        "income-planning/bonuses",
        member
        | {
            "performance_year": 2025,
            "award_kind": "tai_h2",
            "payment_month": "2026-01",
            "net_cash_krw": "300000",
            "received": True,
        },
        "bonus_award",  # The cash it brought is the same save.
        "2025년 TAI 하반기",
        "/living?tab=income&focus={id}",
    )
    device = save(
        "appliances",
        {"name": "합성 정수기"},
        "appliance",
        "합성 정수기",
        "/homecare?tab=appliances&focus={id}",
    )
    stock = save(
        "consumables",
        {"name": "합성 필터", "unit": "개"},
        "consumable",
        "합성 필터",
        "/homecare?tab=stock&focus={id}",
    )
    save(
        "appliance-consumables",
        {"appliance_id": device["id"], "consumable_id": stock["id"], "interval_unit": "manual"},
        "appliance_consumable",
        "합성 필터",
        "/homecare?tab=due&focus={id}",
    )
    order = save(
        "consumable-orders",
        {"consumable_id": stock["id"], "quantity": 2},
        "consumable_order",
        "합성 필터",
        "/homecare?tab=orders&focus={id}",
    )
    ordered = save(
        f"consumable-orders/{order['id']}/submit",
        {"ordered_on": "2026-01-02"},
        "consumable_order",
        "합성 필터",
        f"/homecare?tab=orders&focus={order['id']}",
        version=order["version"],
    )
    save(
        f"consumable-orders/{order['id']}/receive",
        {"received_on": "2026-01-03", "stock_version": stock["version"]},
        "consumable_order",  # The stock it added is the same save.
        "합성 필터",
        f"/homecare?tab=orders&focus={order['id']}",
        version=ordered["version"],
    )
    policy = save(
        "insurance/policies",
        policy_payload(),
        "insurance_policy",
        "합성 보험상품",
        "/insurance?tab=policies&focus={id}",
    )
    save(
        f"insurance/policies/{policy['id']}/coverages",
        {"name": "합성 통원 보장", "benefit_type": "reimbursement"},
        "insurance_coverage",
        "합성 보험상품",
        f"/insurance?tab=policies&focus={policy['id']}",
    )
    case = save(
        "insurance/cases",
        case_payload(actor),
        "insurance_case",
        "합성 사건",
        "/insurance/cases/{id}",
    )
    screen = f"/insurance/cases/{case['id']}?focus="
    visit = save(
        f"insurance/cases/{case['id']}/quick-visit",
        {
            "occurred_on": "2026-01-05",
            "hospital_name": "합성 병원",
            "hospital_amount_krw": "30000",
            "pharmacy_name": "합성 약국",
            "pharmacy_amount_krw": "5000",
        },
        "medical_node",  # The visit, the pharmacy and both costs are the same save.
        "합성 사건",
        screen,
        related=1,
    )
    claim = save(
        "insurance/claims",
        {
            "case_id": case["id"],
            "policy_id": policy["id"],
            "expense_ids": [visit["hospital_expense_id"]],
        },
        "insurance_claim",
        "합성 사건",
        screen + "{id}",
    )
    payout = save(
        "insurance/payouts",
        {
            "amount_krw": "20000",
            "occurred_on": "2026-01-20",
            "allocations": [
                {
                    "case_id": case["id"],
                    "claim_id": claim["id"],
                    "policy_id": policy["id"],
                    "amount_krw": "20000",
                    "benefit_type": "reimbursement",
                }
            ],
        },
        "insurance_payout",  # Its allocation and cash are the same save.
        "2026년 1월 보험금",
        "/insurance?tab=payouts&focus={id}",
    )
    detail = client.get(f"/api/v1/insurance/payouts/{payout['id']}", headers=actor.headers).json()
    save(
        f"insurance/payouts/{payout['id']}/returns",
        {
            "amount_krw": "1000",
            "occurred_on": "2026-02-03",
            "original_allocation_id": detail["allocations"][0]["id"],
            "reason": "합성 반환",
        },
        "insurance_return",
        "2026년 2월 보험금 반환",
        f"/insurance?tab=payouts&focus={payout['id']}",
        version=detail["version"],
    )
    save(
        "household/people",
        {"display_name": "합성 아이", "relation": "child"},
        "household_person",
        "합성 아이",
        "/settings",
    )

    rows = activity(client, actor)
    shown = [
        (row["entity_type"], row["target_name"], row["target_path"], row["related_count"])
        for row in reversed(rows)
    ]
    # The visit opens on either of the two records it added.
    index = lines.index(("medical_node", "합성 사건", screen, 1))
    nodes = (visit["hospital_node_id"], visit["pharmacy_node_id"])
    assert shown[index][2] in {screen + node for node in nodes}
    lines[index] = shown[index]
    assert shown == lines
    # Every save above wrote its events at one moment, so nothing is split over two lines.
    assert activity(client, actor, 1) == activity(client, actor, 7) == rows
    # All names and screens are read together, however many lines and kinds there are.
    statements = []
    sql_event.listen(
        db_engine, "before_cursor_execute", lambda *arguments: statements.append(arguments[2])
    )
    queries = []
    for limit in (1, 200):
        statements.clear()
        page = client.get(
            "/api/v1/activity-events", headers=actor.headers, params={"limit": limit}
        ).json()
        assert len(page["items"]) == min(limit, len(rows))
        queries.append(len(statements))
    assert queries[0] == queries[1]
    log = client.get("/api/v1/audit-events?limit=200", headers=actor.headers).json()["items"]
    assert len(log) > len(rows) and {row["id"] for row in rows} < {row["id"] for row in log}


@pytest.mark.database
def test_pages_of_saves_neither_skip_nor_repeat_when_several_share_a_moment(db_engine):
    actor = make_actor(db_engine)
    spouse = make_actor(db_engine, actor.household_id)
    start = datetime(2026, 1, 5, tzinfo=UTC)
    # Each save: its author, second and events; the first kind named here leads its line.
    saves = [
        (actor, 0, {"financial_account": 1, "asset": 1}),
        (actor, 1, {"card": 1}),
        (spouse, 1, {"recurring_rule": 5}),
        (actor, 2, {"medical_node": 2, "medical_expense": 3}),
        (spouse, 2, {"consumable_order": 1, "stock_movement": 1, "consumable": 1}),
        (spouse, 3, {"expense_plan_check": 1}),
        (actor, 4, {"insurance_payout": 1, "payout_allocation": 4}),
    ]
    with Session(db_engine) as session:
        for author, second, kinds in saves:
            for kind, count in reversed(kinds.items()):
                for _ in range(count):
                    session.add(
                        AuditEvent(
                            household_id=author.household_id,
                            actor_id=author.user_id,
                            entity_type=kind,
                            entity_id=uuid4(),
                            action="create",
                            after_version=1,
                            safe_diff={"changed_fields": []},
                            occurred_at=start + timedelta(seconds=second),
                        )
                    )
        session.commit()

    def summary(rows):
        return sorted(
            (row["occurred_at"], row["actor_member_id"], row["entity_type"], row["related_count"])
            for row in rows
        )

    def expected(*wanted):
        return sorted(
            (
                (start + timedelta(seconds=second)).isoformat().replace("+00:00", "Z"),
                str(author.member_id),
                next(iter(kinds)),
                next(iter(kinds.values())) - 1,
            )
            for author, second, kinds in wanted
        )

    app = application_with_activity(db_engine)
    with TestClient(app, base_url="https://testserver") as client:
        rows = activity(client, actor)
        assert summary(rows) == expected(*saves)
        assert [row["occurred_at"] for row in rows] == sorted(
            (row["occurred_at"] for row in rows), reverse=True
        )
        for limit in (1, 2, 3, 6):
            assert activity(client, spouse, limit) == rows, limit
        # A filter narrows the events first, so a line is led by an event that matches it.
        for limit in (1, 200):
            mine = activity(client, spouse, limit, actor_member_id=str(actor.member_id))
            assert summary(mine) == expected(*(save for save in saves if save[0] is actor))
        costs = activity(client, actor, 1, entity_type="medical_expense")
        assert summary(costs) == expected((actor, 2, {"medical_expense": 3}))
        # The audit log keeps every event.
        log = client.get("/api/v1/audit-events?limit=200", headers=actor.headers).json()["items"]
        assert sum(row["entity_type"] in TARGETS for row in log) == sum(
            sum(kinds.values()) for _, _, kinds in saves
        )


@pytest.mark.database
def test_a_file_is_one_line_once_it_is_kept_and_opens_the_item_it_belongs_to(
    document_app, db_engine, monkeypatch
):
    actor = make_actor(db_engine)
    spouse = make_actor(db_engine, actor.household_id)
    document_app.include_router(router)

    def files(client):
        return [
            (row["action"], row["entity_id"], row["target_name"], row["target_path"])
            for row in activity(client, actor)
            if row["entity_type"].startswith("document")
        ]

    with TestClient(document_app) as client:
        device = client.post(
            "/api/v1/appliances", headers=actor.headers, json={"name": "합성 보일러"}
        ).json()
        target = {"kind": "appliance", "id": device["id"]}
        screen = f"/homecare?tab=appliances&focus={device['id']}"
        kept = pending(client, actor, target=target)
        assert files(client) == []  # Nothing to open until the content is stored.
        assert upload(client, actor, kept).status_code == 200
        path = f"/api/v1/documents/{kept['id']}"
        assert client.get(path + "/download", headers=spouse.headers).status_code == 200
        stored = ("complete", kept["id"], "합성 의료.pdf", screen)
        assert files(client) == [stored]

        def refuse(*args, **kwargs):
            raise DomainError("DOCUMENT_REJECTED", "합성 거절", 422)

        with monkeypatch.context() as patch:
            patch.setattr(documents, "validate_document", refuse)
            refused = pending(client, actor, target=target)
            assert upload(client, actor, refused).status_code == 422
        withdrawn = pending(client, actor, target=target)
        assert (
            client.post(
                f"/api/v1/documents/{withdrawn['id']}/delete",
                headers=headers(actor, version=withdrawn["version"]),
                json={"reason": "합성 올리기 취소"},
            ).status_code
            == 200
        )
        assert files(client) == [stored]

        current = client.get(path, headers=actor.headers).json()
        removed = client.post(
            path + "/delete",
            headers=headers(spouse, version=current["version"]),
            json={"reason": "합성 정리"},
        )
        assert removed.status_code == 200, removed.text
        # Both lines still open the item the file was attached to.
        assert files(client) == [("delete", *stored[1:]), stored]
        # The audit log still has the refused and the withdrawn file.
        log = client.get("/api/v1/audit-events?limit=200", headers=actor.headers).json()["items"]
        assert {refused["id"], withdrawn["id"]} <= {row["entity_id"] for row in log}
