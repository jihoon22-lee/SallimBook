"""Household status from registered records: latest saved amounts, a plan-based margin."""

import json
from datetime import UTC, date, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event
from test_accounts import asset_payload, create_account, make_actor
from test_asset_months import add_asset, draft, observe
from test_cards import payload as card_payload
from test_homecare_database import post_appliance, post_consumable, post_link, receipt
from test_income import headers
from test_insurance_core import case_payload, policy_payload
from test_review_regressions import create, plan

from sallimbook.accounts.router import router as account_router
from sallimbook.assets.month_router import router as month_router
from sallimbook.assets.router import router as asset_router
from sallimbook.audit.router import router as audit_router
from sallimbook.cards.router import router as card_router
from sallimbook.cashflow import recurring_service
from sallimbook.cashflow.expense_plan_router import router as plan_router
from sallimbook.cashflow.planning_router import router as planning_router
from sallimbook.config import Settings
from sallimbook.core.http import install_http_contract
from sallimbook.homecare.router import router as homecare_router
from sallimbook.identity.people_router import router as people_router
from sallimbook.identity.router import router as identity_router
from sallimbook.insurance.event_router import router as insurance_event_router
from sallimbook.insurance.router import router as insurance_router
from sallimbook.overview import service as overview_service
from sallimbook.overview.router import router as overview_router
from sallimbook.overview.schemas import AttentionItem

pytestmark = pytest.mark.database
FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[3] / "packages/test-fixtures/household-overview.json"
    ).read_text(encoding="utf-8")
)
MONTH = FIXTURE["month"]


@pytest.fixture
def env(db_engine, monkeypatch):
    monkeypatch.setattr(recurring_service, "utcnow", lambda: datetime(2026, 3, 15, 1, tzinfo=UTC))
    app = FastAPI()
    app.state.engine = db_engine
    app.state.settings = Settings(environment="test", _env_file=None)
    install_http_contract(app)
    for router in (
        people_router,
        identity_router,
        asset_router,
        account_router,
        month_router,
        plan_router,
        planning_router,
        card_router,
        homecare_router,
        insurance_router,
        insurance_event_router,
        audit_router,
        overview_router,
    ):
        app.include_router(router)
    actor = make_actor(db_engine)
    return app, actor, make_actor(db_engine)


def overview(client, actor, month=MONTH):
    response = client.get(
        "/api/v1/household-overview", params={"month": month}, headers=actor.headers
    )
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def register_assets(client, actor):
    ids = {}
    for item in FIXTURE["assets"]:
        fields = {
            key: item[key]
            for key in ("name", "kind", "category", "inclusion_status", "ended_on")
            if key in item
        }
        if item.get("account"):
            ids[item["key"]] = create_account(
                client, actor, asset=asset_payload(**fields), account_number=None
            )["asset"]["id"]
        else:
            ids[item["key"]] = add_asset(client, actor, **fields)["id"]
    months = sorted({month for item in FIXTURE["assets"] for month in item["values"]})
    for month in months:
        draft(client, actor, month, copy=False)
        for item in FIXTURE["assets"]:
            if month in item["values"]:
                end = f"{month}-28"
                observe(client, actor, month, ids[item["key"]], item["values"][month], end)
    return ids


def test_latest_saved_amounts_show_the_household_without_a_month_record(env):
    app, actor, _ = env
    expected = FIXTURE["expected_holdings"]
    with TestClient(app) as client:
        ids = register_assets(client, actor)
        # The selected month has no record of its own: the status still shows every item.
        later = overview(client, actor, "2026-04")["holdings"]
        result = overview(client, actor)
    holdings = result["holdings"]
    for field in (
        "assets_krw",
        "liabilities_krw",
        "net_assets_krw",
        "item_count",
        "known_count",
        "missing_count",
        "stale_count",
        "current_count",
        "oldest_basis_month",
        "groups",
    ):
        assert holdings[field] == expected[field], field
    by_id = {row["asset_id"]: row for row in holdings["items"]}
    assert ids["ended"] not in by_id
    for key, basis in expected["basis"].items():
        assert by_id[ids[key]]["basis_month"] == basis, key
    assert {key for key in ids if ids[key] in by_id and by_id[ids[key]]["stale"]} == set(
        expected["stale"]
    )
    assert by_id[ids["unsaved"]]["owned_amount_krw"] is None
    assert by_id[ids["excluded"]]["included"] is False
    assert by_id[ids["checking"]]["account_id"] and by_id[ids["checking"]]["group"] == "accounts"
    # Groups never add an account's asset twice.
    assert sum(int(g["assets_krw"]) for g in holdings["groups"]) == int(holdings["assets_krw"])
    assert later["net_assets_krw"] == holdings["net_assets_krw"] and later["current_count"] == 0
    # A month before anything was saved has the items but no amounts yet.
    early = None
    with TestClient(app) as client:
        early = overview(client, actor, "2025-05")["holdings"]
    assert early["known_count"] == 0 and early["net_assets_krw"] == "0"
    assert early["missing_count"] == early["item_count"] > 0


def test_plan_margin_keeps_loans_and_savings_apart_from_spending(env):
    app, actor, _ = env
    with TestClient(app) as client:
        for plan in FIXTURE["plans"]:
            body = {
                "title": plan["title"],
                "category": plan["category"],
                "expected_amount_krw": plan["expected_amount_krw"],
                "amount_mode": plan.get("amount_mode", "fixed"),
                "economic_type": plan.get("economic_type", "expense"),
                "frequency": "monthly",
                "effective_from": "2026-03-01",
                "tracking_mode": "plan_only",
                "plan_kind": plan.get("plan_kind", "recurring"),
                "budget_treatment": plan.get("budget_treatment", "included"),
            }
            response = client.post("/api/v1/expense-plans", headers=headers(actor), json=body)
            assert response.status_code == 201, response.text
        for income in FIXTURE["expected_income"]:
            response = client.post(
                "/api/v1/income-planning/expected",
                headers=headers(actor),
                json={"member_id": str(actor.member_id), **income},
            )
            assert response.status_code == 201, response.text
        plan = overview(client, actor)["plan"]
    assert plan["as_of"] == "2026-03-15"
    assert {key: plan[key] for key in FIXTURE["expected_plan"]} == FIXTURE["expected_plan"]


def test_registered_items_and_insurance_status_stay_in_the_household(env):
    app, actor, foreign = env
    with TestClient(app) as client:
        for changes in ({}, {"alias": None, "product_name": "합성 두 번째 카드"}):
            response = client.post(
                "/api/v1/cards",
                headers=actor.headers,
                json={
                    "owner_member_id": str(actor.member_id),
                    "issuer_name": "합성 카드사",
                    "product_name": "합성 카드",
                    "alias": "생활비",
                    "card_type": "credit",
                    "started_on": "2025-01-01",
                    **changes,
                },
            )
            assert response.status_code == 201, response.text
        closed = client.post(
            "/api/v1/cards",
            headers=actor.headers,
            json={
                "owner_member_id": str(actor.member_id),
                "issuer_name": "합성 카드사",
                "product_name": "합성 해지 카드",
                "card_type": "debit",
                "started_on": "2025-01-01",
                "ended_on": "2025-12-31",
            },
        )
        assert closed.status_code == 201, closed.text
        for name in ("합성 냉장고", "합성 정수기"):
            response = client.post("/api/v1/appliances", headers=actor.headers, json={"name": name})
            assert response.status_code == 201, response.text
        policies = []
        for status in ("active", "ended"):
            response = client.post(
                "/api/v1/insurance/policies",
                headers=actor.headers,
                json=policy_payload(status=status),
            )
            assert response.status_code == 201, response.text
            policies.append(response.json())
        case = client.post(
            "/api/v1/insurance/cases", headers=actor.headers, json=case_payload(actor)
        ).json()
        for state in ("draft", "documents_required", "decided"):
            response = client.post(
                "/api/v1/insurance/claims",
                headers=actor.headers,
                json={
                    "case_id": case["id"],
                    "policy_id": policies[0]["id"],
                    "expense_ids": [],
                    "claim_state": state,
                },
            )
            assert response.status_code == 201, response.text
        # Another household's records never appear in this status.
        client.post("/api/v1/appliances", headers=foreign.headers, json={"name": "합성 남의 기기"})
        client.post("/api/v1/insurance/policies", headers=foreign.headers, json=policy_payload())
        mine = overview(client, actor)
        theirs = overview(client, foreign)
        assert client.get("/api/v1/household-overview", params={"month": MONTH}).status_code == 401
        assert (
            client.get(
                "/api/v1/household-overview", params={"month": "2026-13"}, headers=actor.headers
            ).status_code
            == 422
        )
    assert mine["cards"]["count"] == 2
    assert [row["name"] for row in mine["cards"]["items"]] == ["생활비", "합성 두 번째 카드"]
    assert mine["appliances"]["count"] == 2
    assert [row["name"] for row in mine["appliances"]["items"]] == ["합성 냉장고", "합성 정수기"]
    insurance = mine["insurance"]
    assert insurance["active_policy_count"] == 1
    assert insurance["policies"] == [
        {"id": policies[0]["id"], "name": "합성 보험사 · 합성 보험상품"}
    ]
    assert insurance["open_case_count"] == 1
    assert insurance["claims_in_progress_count"] == 2
    assert insurance["documents_required_count"] == 1
    assert theirs["appliances"]["count"] == 1 and theirs["insurance"]["open_case_count"] == 0
    assert theirs["cards"]["count"] == 0 and theirs["holdings"]["item_count"] == 0


@pytest.fixture
def statements(env):
    """Every statement the application sends to PostgreSQL."""
    sent = []

    @event.listens_for(env[0].state.engine, "before_cursor_execute")
    def remember(connection, cursor, statement, parameters, context, executemany):
        sent.append(statement)

    return sent


@pytest.fixture
def new_years_eve(env, monkeypatch):
    # Already the 31st in Seoul while it is still the 30th in UTC.
    monkeypatch.setattr(
        recurring_service, "utcnow", lambda: datetime(2025, 12, 30, 15, 30, tzinfo=UTC)
    )
    return env


def test_each_item_is_shown_by_what_it_is_for_beside_its_unchanged_group(env):
    app, actor, _ = env
    accounts = {
        "checking": "cash",
        "cma": "cash",
        "other": "cash",
        "savings": "savings",
        "term_deposit": "savings",
        "brokerage": "investment",
        "isa": "investment",
        "pension_savings": "investment",
        "irp": "investment",
        "dc_pension": "investment",
    }
    others = {
        ("asset", "financial"): "cash",
        ("asset", "real_estate"): "real_estate",
        ("asset", "deposit"): "deposit",
        ("asset", "other"): "other",
        ("liability", "loan"): "loan",
    }
    with TestClient(app) as client:
        for kind in accounts:
            create_account(client, actor, account_type=kind, account_number=None)
        for kind, category in others:
            add_asset(client, actor, name=f"합성 {category}", kind=kind, category=category)
        rows = client.get("/api/v1/accounts", headers=actor.headers).json()["items"]
        holdings = overview(client, actor)["holdings"]
    types = {row["id"]: row["account_type"] for row in rows}
    held = {types[row["account_id"]]: row for row in holdings["items"] if row["account_id"]}
    assert {kind: row["display_group"] for kind, row in held.items()} == accounts
    assert {row["group"] for row in held.values()} == {"accounts"}
    plain = {(r["kind"], r["category"]): r for r in holdings["items"] if not r["account_id"]}
    assert {key: row["display_group"] for key, row in plain.items()} == others
    assert {key: row["group"] for key, row in plain.items()} == {key: key[1] for key in others}


def test_next_payments_cross_the_year_and_leave_out_the_checked_ones(new_years_eve):
    app, actor, foreign = new_years_eve
    spouse = make_actor(app.state.engine, actor.household_id)
    with TestClient(app) as client:

        def add(title, who=actor, **terms):
            body = plan(title=title, effective_from="2025-06-01", **terms)
            return create(client, who, "expense-plans", body)["id"]

        def check(rule_id, month, who=spouse):
            response = client.post(
                f"/api/v1/expense-plans/{rule_id}/paid-check",
                headers=headers(who),
                json={"month": month},
            )
            assert response.status_code == 200, response.text

        account = create_account(
            client, actor, asset=asset_payload(name="합성 생활비 통장"), account_number=None
        )
        card = create(client, actor, "cards", card_payload(actor))
        unnamed = create(client, actor, "cards", card_payload(actor, alias=None))
        shown = [
            add("합성 관리비", expected_amount_krw="100000", account_id=account["id"]),
            add("합성 연회비", frequency="annual", annual_month=1, due_day=2),
            add("합성 학원비", due_day=3, expected_amount_krw="160000", card_id=card["id"]),
            add("합성 가스비", due_day=5, amount_mode="variable", expected_amount_krw=None),
            add("합성 적금", due_day=5, economic_type="asset_transfer", card_id=unnamed["id"]),
        ]
        add("합성 일주일 뒤", due_day=7, economic_type="loan", expected_amount_krw="300000")
        add("합성 여드레 뒤", due_day=8)
        add("합성 어제", due_day=30)
        add("합성 급여 공제", due_day=5, budget_treatment="payroll")
        add("합성 지원받는 돈", due_day=5, budget_treatment="external_support")
        add("합성 참고", due_day=5, budget_treatment="reference_only")
        add("합성 날짜 없음", due_day=None)
        add("합성 남의 집", foreign, due_day=5)
        check(add("합성 낸 것", due_day=31), "2025-12")
        check(add("합성 미리 낸 것", due_day=4), "2026-01")
        # Checked for the month before; the next one is still ahead.
        ahead = add("합성 새해 첫날", due_day=1)
        check(ahead, "2025-12")
        shown.insert(1, ahead)
        ended = add("합성 끝난 것", due_day=6)
        response = client.post(
            f"/api/v1/expense-plans/{ended}/end",
            headers=headers(actor, version=1),
            json={"effective_on": "2025-12-31", "reason": "합성 종료"},
        )
        assert response.status_code == 200, response.text

        result = overview(client, actor, "2025-12")
        upcoming = result["upcoming_payments"]
        # It follows today, not the month being looked at, and both people see the same.
        assert overview(client, spouse, "2025-03")["upcoming_payments"] == upcoming
        calendars = [
            client.get(
                "/api/v1/expense-plans/calendar", params={"month": month}, headers=actor.headers
            ).json()["items"]
            for month in ("2025-12", "2026-01")
        ]
    assert (upcoming["from_date"], upcoming["through"]) == ("2025-12-31", "2026-01-07")
    assert upcoming["count"] == 7 and upcoming["unknown_count"] == 1
    assert upcoming["known_krw"] == str(100000 + 25000 + 25000 + 160000 + 25000 + 300000)
    # The first five of the seven, by date and then name.
    assert [row["rule_id"] for row in upcoming["items"]] == shown[:5]
    assert [
        (row["month"], row["due_date"], row["title"], row["expected_amount_krw"])
        for row in upcoming["items"]
    ] == [
        ("2025-12", "2025-12-31", "합성 관리비", "100000"),
        ("2026-01", "2026-01-01", "합성 새해 첫날", "25000"),
        ("2026-01", "2026-01-02", "합성 연회비", "25000"),
        ("2026-01", "2026-01-03", "합성 학원비", "160000"),
        ("2026-01", "2026-01-05", "합성 가스비", None),
    ]
    assert [row["payment_method_name"] for row in upcoming["items"]] == [
        "합성 생활비 통장",
        None,
        None,
        "생활비",
        None,
    ]
    assert upcoming["items"][0]["account_id"] == account["id"]
    assert upcoming["items"][3]["card_id"] == card["id"]
    # The same payments as the calendar has unchecked, budgeted and due in the week.
    due = {
        (row["rule_id"], row["due_date"])
        for items in calendars
        for row in items
        if "2025-12-31" <= row["due_date"] <= "2026-01-07"
        and row["budget_treatment"] == "included"
        and not row["checked"]
    }
    assert len(due) == upcoming["count"]
    assert {(row["rule_id"], row["due_date"]) for row in upcoming["items"]} < due


def test_a_plan_paid_every_few_days_shows_its_next_date(new_years_eve):
    app, actor, _ = new_years_eve
    with TestClient(app) as client:

        def add(title, anchor, days, **terms):
            body = plan(
                title=title,
                frequency="days",
                interval_count=days,
                anchor_date=anchor,
                due_day=None,
                effective_from="2025-06-01",
                **terms,
            )
            return create(client, actor, "expense-plans", body)["id"]

        # On December 3rd, 17th and 31st, then January 14th.
        fortnightly = add("합성 격주 정기권", "2025-12-03", 14)
        weekly = add("합성 주간 배송", "2025-12-05", 7)
        paid = add("합성 이미 낸 것", "2025-12-03", 14)
        add("합성 먼 것", "2025-12-20", 30)
        response = client.post(
            f"/api/v1/expense-plans/{paid}/paid-check",
            headers=headers(actor),
            json={"month": "2025-12"},
        )
        assert response.status_code == 200, response.text
        upcoming = overview(client, actor, "2025-12")["upcoming_payments"]
        calendar = client.get(
            "/api/v1/expense-plans/calendar", params={"month": "2025-12"}, headers=actor.headers
        ).json()["items"]
    assert [(row["rule_id"], row["month"], row["due_date"]) for row in upcoming["items"]] == [
        (fortnightly, "2025-12", "2025-12-31"),
        (weekly, "2026-01", "2026-01-02"),
    ]
    assert upcoming["count"] == 2
    # The calendar still has one line per plan and month, on its first date.
    assert {row["title"]: row["due_date"] for row in calendar}["합성 격주 정기권"] == "2025-12-03"


def test_what_needs_a_hand_is_ordered_and_counted_once(new_years_eve):
    app, actor, foreign = new_years_eve
    with TestClient(app) as client:

        def due_link(name, day, *, who=actor, device=None, stock=0):
            device = device or post_appliance(client, who, name="합성 정수기")
            item = post_consumable(client, who, name=name)
            if stock:
                receipt(client, who, item, stock)
            return post_link(
                client,
                who,
                device,
                item,
                interval_unit="manual",
                interval_count=None,
                next_check_override=day,
            )["id"]

        def claim(case, state, **changes):
            return create(
                client,
                actor,
                "insurance/claims",
                {
                    "case_id": case["id"],
                    "policy_id": policy["id"],
                    "expense_ids": [],
                    "claim_state": state,
                    **changes,
                },
            )["id"]

        soon = due_link("합성 이레 뒤", "2026-01-07")
        today = due_link("합성 오늘", "2025-12-31")
        late = due_link("합성 늦은 필터", "2025-12-27", stock=2)
        due_link("합성 여드레 뒤", "2026-01-08")
        due_link("합성 남의 필터", "2025-12-27", who=foreign)
        gone = post_appliance(client, actor, name="합성 버린 기기", warranty_until="2026-01-10")
        due_link("합성 버린 기기 필터", "2025-12-27", device=gone)
        response = client.patch(
            f"/api/v1/appliances/{gone['id']}",
            headers=headers(actor, version=1),
            json={"ended_on": "2025-12-30"},
        )
        assert response.status_code == 200, response.text
        last = post_appliance(client, actor, name="합성 냉장고", warranty_until="2026-01-30")["id"]
        first = post_appliance(client, actor, name="합성 세탁기", warranty_until="2025-12-31")["id"]
        post_appliance(client, actor, name="합성 아직", warranty_until="2026-01-31")
        post_appliance(client, actor, name="합성 지난", warranty_until="2025-12-30")
        policy = create(client, actor, "insurance/policies", policy_payload())
        case = create(client, actor, "insurance/cases", case_payload(actor))
        plain = claim(case, "documents_required")
        asked = claim(
            case,
            "documents_required",
            submitted_on="2025-12-10",
            decision_note="합성 진단서 추가",
        )
        claim(case, "submitted", submitted_on="2025-12-01")
        result = overview(client, actor, "2025-12")
        other = overview(client, foreign, "2025-12")
        assert overview(client, actor, "2025-01")["attention"] == result["attention"]
    screen = f"/insurance/cases/{case['id']}?focus="
    due, device = "/homecare?tab=due&focus=", "/homecare?tab=appliances&focus="
    assert [tuple(row.values()) for row in result["attention"]] == [
        (
            "replacement",
            late,
            "합성 늦은 필터 교체",
            "합성 정수기, 재고 2개",
            "2025-12-27",
            -4,
            due + late,
        ),
        (
            "replacement",
            today,
            "합성 오늘 교체",
            "합성 정수기, 재고 0개",
            "2025-12-31",
            0,
            due + today,
        ),
        (
            "claim_documents",
            asked,
            "합성 사건 청구 서류",
            "합성 진단서 추가",
            None,
            None,
            screen + asked,
        ),
        ("claim_documents", plain, "합성 사건 청구 서류", None, None, None, screen + plain),
        (
            "replacement",
            soon,
            "합성 이레 뒤 교체",
            "합성 정수기, 재고 0개",
            "2026-01-07",
            7,
            due + soon,
        ),
        ("warranty", first, "합성 세탁기 보증", None, "2025-12-31", 0, device + first),
        ("warranty", last, "합성 냉장고 보증", None, "2026-01-30", 30, device + last),
    ]
    assert list(result["attention"][0]) == list(AttentionItem.model_fields)
    # The counts older apps read are the same items, not a second calculation.
    assert result["homecare"] == {
        "due_soon_count": 1,
        "overdue_count": 2,
        "warranty_expiring_count": 2,
    }
    assert result["insurance"]["documents_required_count"] == 2
    assert [row["title"] for row in other["attention"]] == ["합성 남의 필터 교체"]


def test_a_long_list_keeps_what_is_late_and_drops_the_far_end():
    today = date(2025, 12, 31)

    def item(kind, day):
        return AttentionItem(
            kind=kind,
            id=uuid4(),
            title="합성",
            detail=None,
            due_on=day,
            days_left=None if day is None else (day - today).days,
            route="/homecare",
        )

    late = [item("replacement", date(2025, 12, 1 + n)) for n in range(17)]
    soon = [item("replacement", date(2026, 1, 1 + n)) for n in range(3)]
    claims = [item("claim_documents", None) for _ in range(2)]
    warranties = [item("warranty", date(2026, 1, 20))]
    shown = overview_service._attention(today, [*late, *soon], claims, warranties)
    assert shown == [*late, *claims, soon[0]]
    assert overview_service._attention(today, [], [], warranties) == warranties
    assert overview_service._attention(today, [], [], []) == []


def test_recent_activity_is_the_top_of_the_activity_list(env, statements):
    app, actor, foreign = env
    spouse = make_actor(app.state.engine, actor.household_id)
    with TestClient(app) as client:
        assert overview(client, actor)["recent_activity"] == []
        queries = []
        for index in range(4):
            create_account(
                client,
                [actor, spouse][index % 2],
                asset=asset_payload(name=f"합성 통장 {index}"),
                account_number=None,
            )
            statements.clear()
            assert len(overview(client, actor)["recent_activity"]) == index + 1
            queries.append(len(statements))
        assert len(set(queries)) == 1  # The names of all lines are read together.
        for index in range(2):
            post_appliance(client, spouse, name=f"합성 기기 {index}")
        post_appliance(client, foreign, name="합성 남의 기기")
        recent = overview(client, actor)["recent_activity"]
        assert overview(client, spouse)["recent_activity"] == recent
        listed = client.get(
            "/api/v1/activity-events", params={"limit": 5}, headers=actor.headers
        ).json()["items"]
        people = client.get("/api/v1/household/people", headers=actor.headers).json()["items"]
    # An account and the asset saved with it are one of the five lines, not two.
    assert [row["target_name"] for row in recent] == [
        "합성 기기 1",
        "합성 기기 0",
        "합성 통장 3",
        "합성 통장 2",
        "합성 통장 1",
    ]
    shared = recent[0].keys() - {"actor_user_id"}
    for row, line in zip(recent, listed, strict=True):
        assert {key: row[key] for key in shared} == {key: line[key] for key in shared}
        assert row["actor_user_id"] == row["actor_member_id"]
    # The author can be named from the people list.
    authors = {row["actor_member_id"] for row in recent}
    assert authors == {str(actor.member_id), str(spouse.member_id)}
    assert authors <= {person["member_id"] for person in people}


def test_more_records_do_not_mean_more_queries(new_years_eve, statements):
    app, actor, _ = new_years_eve
    with TestClient(app) as client:

        def add(index):
            account = create_account(
                client, actor, asset=asset_payload(name=f"합성 통장 {index}"), account_number=None
            )
            card = create(client, actor, "cards", card_payload(actor, alias=f"합성 {index}"))
            for method in ({"account_id": account["id"]}, {"card_id": card["id"]}):
                body = plan(title="합성 납부", due_day=2, effective_from="2025-06-01", **method)
                create(client, actor, "expense-plans", body)
            device = post_appliance(client, actor, warranty_until="2026-01-10")
            for day in ("2025-12-20", "2026-01-03"):
                post_link(
                    client,
                    actor,
                    device,
                    post_consumable(client, actor),
                    interval_unit="manual",
                    interval_count=None,
                    next_check_override=day,
                )
            policy = create(client, actor, "insurance/policies", policy_payload())
            case = create(client, actor, "insurance/cases", case_payload(actor))
            create(
                client,
                actor,
                "insurance/claims",
                {
                    "case_id": case["id"],
                    "policy_id": policy["id"],
                    "expense_ids": [],
                    "claim_state": "documents_required",
                },
            )

        def measure():
            statements.clear()
            result = overview(client, actor, "2025-12")
            return len(statements), result

        add(0)
        few, result = measure()
        assert len(result["attention"]) == 4 and result["upcoming_payments"]["count"] == 2
        for index in range(1, 4):
            add(index)
        many, result = measure()
        assert len(result["attention"]) == 16 and result["upcoming_payments"]["count"] == 8
    assert many == few
    writes = ("insert", "update", "delete")
    assert not [row for row in statements if row.lstrip().lower().startswith(writes)]
