"""Read projections must agree with their source events across member sessions."""

from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy.orm import Session
from test_accounts import account_payload, asset_payload, make_actor
from test_accounts import key_file as key_file
from test_homecare_database import (
    post_appliance,
    post_consumable,
    post_link,
    receipt,
    replace,
    stock_at,
)
from test_household_integrity import headers
from test_income import income_payload
from test_insurance_events import (
    actual,
    allocation,
    money,
    new_case,
    new_expense,
    new_node,
    new_payout,
    new_policy,
    read,
)
from test_recurring import generate, obligation_for, post_rule, settle
from test_review_regressions import batch, create, entry, plan
from test_v2_features import client as client

from sallimbook.cashflow import recurring_service
from sallimbook.cashflow import service as cash
from sallimbook.cashflow.schemas import CashInput
from sallimbook.core.errors import DomainError
from sallimbook.insurance import event_service

pytestmark = pytest.mark.database


def get(client, actor, path, **params):
    response = client.get("/api/v1/" + path, headers=actor.headers, params=params)
    assert response.status_code == 200, (path, response.status_code)
    return response.json()


def test_today_dashboard_groups_manual_and_recurring_work_without_valuing_missing_investments(
    client, db_engine
):
    a = make_actor(db_engine)
    today = recurring_service.today()
    month = today.strftime("%Y-%m")
    create(
        client,
        a,
        "accounts",
        account_payload(
            account_number=None,
            account_type="irp",
            contributed_krw="65000",
            contributed_as_of=str(today),
        ),
    )
    create(
        client,
        a,
        "income-planning/expected",
        {"label": "합성 미정", "amount_krw": None, "member_id": str(a.member_id)},
    )
    appliance = post_appliance(client, a, warranty_until=str(today + timedelta(days=30)))
    for delta in [None, 0, 1, 7, 8]:
        item = post_consumable(client, a, name=f"합성 주기 {delta}")
        post_link(
            client,
            a,
            appliance,
            item,
            **(
                {
                    "interval_unit": "manual",
                    "interval_count": None,
                    "next_check_override": str(today + timedelta(days=delta)),
                }
                if delta is not None
                else {}
            ),
        )
    dashboard = get(client, a, "household-overview", month=month)
    assert dashboard["investments"]["items"] == []
    assert dashboard["homecare"] == {
        "due_soon_count": 2,
        "overdue_count": 1,
        "warranty_expiring_count": 1,
    }
    assert dashboard["plan"]["expected_income_unknown_count"] == 1
    trend = get(client, a, "household-trends", to=month, months=1)
    assert trend["plan"][0]["income_unknown_count"] == 1
    assert trend["plan"][0]["margin_after_transfers_krw"] is None
    assert (
        len(
            get(
                client,
                a,
                "appliance-consumables",
                appliance_id=appliance["id"],
                consumable_id=item["id"],
                active=True,
            )["items"]
        )
        == 1
    )
    assert get(client, a, "consumables", status="ended")["items"] == []


def test_report_uses_latest_liability_and_excludes_unvalued_and_excluded_sources(client, db_engine):
    a = make_actor(db_engine)
    debt = create(client, a, "assets", asset_payload(kind="liability", category="loan"))
    create(client, a, "assets", asset_payload(name="합성 금액 없음"))
    excluded = create(client, a, "assets", asset_payload(name="제외", inclusion_status="excluded"))
    assert (
        batch(client, a, "2025-01", [entry(debt, "20"), entry(excluded, "300")]).status_code == 200
    )
    annual = get(client, a, "reports/annual", year=2025)
    assert annual["owners"][0]["liabilities_krw"] == "20"
    assert annual["owners"][0]["included_count"] == 2
    assert annual["end_net_assets_krw"] == "-20"
    future = recurring_service.today().year + 1
    assert (
        client.get("/api/v1/reports/annual", headers=a.headers, params={"year": future}).status_code
        == 422
    )
    assert (
        client.get(
            "/api/v1/household-trends", headers=a.headers, params={"to": f"{future}-01"}
        ).status_code
        == 422
    )


def test_ten_replacement_undos_use_original_identity_and_cross_link_is_not_found(client, db_engine):
    a = make_actor(db_engine)
    device = post_appliance(client, a)
    stock = post_consumable(client, a)
    link = post_link(client, a, device, stock)
    other = post_consumable(client, a, name="합성 두 번째 필터")
    other_link = post_link(client, a, device, other)
    original = receipt(client, a, stock)
    base = "/api/v1/consumables/"
    operation = "/stock-movements/" + original["id"] + "/cancel"
    undo = {"occurred_on": "2025-03-02", "reason": "합성 취소"}
    assert (
        client.post(
            base + other["id"] + operation, json=undo, headers=headers(a, version=1)
        ).status_code
        == 404
    )
    assert (
        client.post(
            base + stock["id"] + operation,
            json=undo | {"occurred_on": "2024-01-01"},
            headers=headers(a, version=2),
        ).status_code
        == 422
    )
    path = "/api/v1/appliance-consumables/"
    for i in range(10):
        movement = replace(client, a, link)
        assert movement["id"] != movement["replacement_id"]
        latest = stock_at(client, a, stock["id"])
        assert latest["stock_quantity"] == 2
        suffix = "/replacements/" + movement["replacement_id"] + "/cancel"
        if i == 0:
            assert (
                client.post(
                    path + other_link["id"] + suffix, headers=headers(a, version=1), json=undo
                ).status_code
                == 404
            )
        h = headers(a, version=latest["version"])
        result = client.post(path + link["id"] + suffix, headers=h, json=undo)
        assert result.status_code == 200
        assert client.post(path + link["id"] + suffix, headers=h, json=undo).json() == result.json()
        assert stock_at(client, a, stock["id"])["stock_quantity"] == 3


def test_income_precision_filter_history_and_misassigned_return(client, db_engine):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    original = create(client, a, "income", income_payload(a, period_month="2025-01"))
    create(client, b, "income", income_payload(b, period_month="2025-01"))
    path = "income/" + original["id"]
    patched = client.patch(
        "/api/v1/" + path,
        headers=headers(a, version=1),
        json={"amount_krw": "3300000", "reason": "합성 정정"},
    )
    assert patched.status_code == 200
    items = get(
        client, b, "income", month="2025-01", kind="salary", member_id=str(a.member_id), state="all"
    )["items"]
    assert len(items) == 1 and items[0]["amount_krw"] == "3300000"
    history = get(client, b, path + "/history", limit=1)
    page = get(client, b, path + "/history", limit=1, cursor=history["next_cursor"])
    assert page["items"][0]["amount_krw"] == "3000000"
    base = CashInput(amount_krw="10000", period_month="2025-01", date_precision="month")
    for kind, payload, source, error in [
        ("unknown", base, None, "INVALID_CASH_KIND"),
        ("salary", base, None, "MEMBER_REQUIRED"),
        (
            "salary",
            base.model_copy(update={"card_id": uuid4(), "member_id": a.member_id}),
            None,
            "INVALID_PAYMENT_METHOD",
        ),
        (
            "income_return",
            base.model_copy(update={"member_id": b.member_id}),
            UUID(original["id"]),
            "INVALID_REVERSAL",
        ),
        ("insurance_return", base, UUID(original["id"]), "INVALID_REVERSAL"),
    ]:
        with Session(db_engine) as session, pytest.raises(DomainError, match=error):
            cash.prepare_cash_record(session, a.principal, payload, kind=kind, reverses_id=source)


def test_case_follow_up_counts_claims_final_receipts_and_refunds_without_multiplier(
    client, db_engine
):
    a = make_actor(db_engine)
    case = new_case(client, a)
    case_id = case["id"]
    node = new_node(client, a, case)
    cost = new_expense(client, a, case, node, "37000")
    full_refund = new_expense(client, a, case, node, "15000")
    money(client, a, f"/medical-expenses/{full_refund['id']}/refunds", actual("15000"), version=1)
    policy = new_policy(client, a)

    def claim(state, **fields):
        return create(
            client,
            a,
            "insurance/claims",
            {"case_id": case_id, "policy_id": policy["id"], "claim_state": state, **fields},
        )

    c = claim("decided", decided_krw="50000", expense_ids=[cost["id"]])
    claim("documents_required", expense_ids=[cost["id"]])
    claim("reviewing")
    payout = new_payout(
        client, a, [allocation(case_id, "50000", claim_id=c["id"], policy_id=policy["id"])]
    )
    money(
        client,
        a,
        f"/payouts/{payout['id']}/returns",
        actual("10000", original_allocation_id=payout["allocations"][0]["id"]),
        version=payout["version"],
    )
    case_row = read(client, a, "/cases")["items"][0]
    assert case_row["follow_up"] == {
        "unlinked_expense_count": 0,
        "documents_required_count": 1,
        "reviewing_count": 1,
        "below_decision_count": 1,
        "insurance_returned_krw": "10000",
    }
    assert case_row["net_burden_krw"] == "-3000"
    assert (
        len(get(client, a, "insurance/medical-expenses", claim_policy_id=policy["id"])["items"])
        == 2
    )
    old = read(client, a, f"/claims/{c['id']}")
    patch = client.patch(
        "/api/v1/insurance/claims/" + c["id"],
        headers=headers(a, version=old["version"]),
        json={"decision_note": "합성 정정"},
    )
    assert patch.status_code == 200
    history = get(client, a, "insurance/claims/" + c["id"] + "/history", limit=1)
    prior = get(
        client,
        a,
        "insurance/claims/" + c["id"] + "/history",
        limit=1,
        cursor=history["next_cursor"],
    )
    assert prior["items"][0]["version"] == 1


def test_quick_visit_and_policy_termination_boundaries(client, db_engine):
    a = make_actor(db_engine)
    policy = new_policy(client, a)
    monthly = create(client, a, "expense-plans", plan())
    path = f"insurance/policies/{policy['id']}/premium-links"
    link = create(client, a, path, {"rule_id": monthly["id"]})
    ended = client.patch(
        f"/api/v1/{path}/{link['id']}", headers=headers(a, version=1), json={"active": False}
    )
    assert ended.status_code == 200
    assert get(client, a, "insurance/summary")["monthly_premium_krw"] == "0"
    one = new_case(client, a)
    other = new_case(client, a)
    url = f"/api/v1/insurance/cases/{one['id']}/quick-visit"
    body = {"hospital_name": "합성 기관", "occurred_on": "2026-01-31", "pharmacy_name": "합성 약국"}
    future = body | {"occurred_on": str(recurring_service.today() + timedelta(days=1))}
    assert client.post(url, headers=headers(a), json=future).status_code == 422
    added = client.post(url, headers=headers(a), json=body)
    assert added.status_code == 201
    result = added.json()
    assert result["hospital_expense_id"] is None and result["pharmacy_expense_id"] is None
    assert (
        client.get(
            "/api/v1/insurance/medical-expenses",
            headers=a.headers,
            params={"case_id": other["id"], "node_id": result["hospital_node_id"]},
        ).status_code
        == 404
    )
    assert (
        client.get(
            f"/api/v1/insurance/cases/{one['id']}/nodes/{uuid4()}/summary", headers=a.headers
        ).status_code
        == 404
    )


def test_paid_schedule_rejects_conflicting_changes_and_keeps_ordered_history(client, db_engine):
    actor = make_actor(db_engine)
    rule = post_rule(client, actor)
    generate(client, actor, rule["id"])
    generate(client, actor, rule["id"], start="2026-03-01", end="2026-04-30")
    row = obligation_for(client, actor, "2026-01")
    path = "obligations/" + row["id"]
    for action in ("reopen", "unskip"):
        response = client.post(
            "/api/v1/" + path + "/" + action,
            headers=headers(actor, version=1),
            json={"reason": "합성 상태 검사"},
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "INVALID_OBLIGATION_STATE"
    settle(client, actor, row)
    current = get(client, actor, path)
    for suffix, method, extra in [
        ("", "PATCH", {"scheduled_date": "2026-01-28"}),
        ("/skip", "POST", {}),
    ]:
        response = client.request(
            method,
            "/api/v1/" + path + suffix,
            headers=headers(actor, version=current["version"]),
            json={"reason": "합성 변경", **extra},
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "OBLIGATION_HAS_PAYMENT"
    history = get(client, actor, path + "/history", limit=1)
    older = get(client, actor, path + "/history", limit=1, cursor=history["next_cursor"])
    assert older["items"][0]["version"] < history["items"][0]["version"]
    assert get(client, actor, path) == current


def test_homecare_filters_and_reversals_use_the_owning_stock_and_original_date(client, db_engine):
    actor = make_actor(db_engine)
    appliance = post_appliance(client, actor)
    other = post_appliance(client, actor, name="합성 가습기")
    stock = post_consumable(client, actor)
    spare = post_consumable(client, actor, name="합성 여분")
    link = post_link(client, actor, appliance, stock)
    post_link(client, actor, other, spare)
    receipt_row = receipt(client, actor, stock, occurred_on="2025-03-11")
    rows = get(
        client,
        actor,
        "appliance-consumables",
        active=True,
        appliance_id=appliance["id"],
        consumable_id=stock["id"],
    )
    assert [r["id"] for r in rows["items"]] == [link["id"]]
    for target, date, expected in [(stock, "2025-03-10", 422), (spare, "2025-03-12", 404)]:
        latest = stock_at(client, actor, target["id"])
        path = f"/api/v1/consumables/{target['id']}/stock-movements/{receipt_row['id']}/cancel"
        response = client.post(
            path,
            headers=headers(actor, version=latest["version"]),
            json={"occurred_on": date, "reason": "합성 취소"},
        )
        assert response.status_code == expected
        assert stock_at(client, actor, target["id"]) == latest
    assert (
        client.patch(
            "/api/v1/appliances/" + other["id"],
            headers=headers(actor, version=1),
            json={"ended_on": "2025-03-12"},
        ).status_code
        == 200
    )
    ended = get(client, actor, "appliances", status="ended")
    assert [r["id"] for r in ended["items"]] == [other["id"]]


def test_closed_account_and_asset_filters_share_the_same_final_date(client, db_engine):
    actor = make_actor(db_engine)
    account = create(
        client, actor, "accounts", account_payload(account_number=None, opened_on="2025-02-01")
    )
    path = "/api/v1/assets/" + account["asset_id"]
    assert (
        client.post(
            path + "/archive", headers=headers(actor, version=1), json={"ended_on": "2025-03-31"}
        ).status_code
        == 200
    )
    assert get(client, actor, "accounts", status="active")["items"] == []
    closed = get(client, actor, "accounts", status="closed")["items"]
    archived = get(client, actor, "assets", status="archived")["items"]
    assert closed[0]["id"] == account["id"]
    assert archived[0]["id"] == account["asset_id"]
    assert archived[0]["ended_on"] == closed[0]["asset"]["ended_on"] == "2025-03-31"


def test_workspace_holds_one_snapshot_when_partner_adds_a_cost_between_reads(
    client, db_engine, monkeypatch
):
    a = make_actor(db_engine)
    partner = make_actor(db_engine, a.household_id)
    outsider = make_actor(db_engine)
    case = new_case(client, a)
    node = new_node(client, a, case)
    cost = new_expense(client, a, case, node, "37000")
    route = f"insurance/cases/{case['id']}/workspace"
    assert client.get("/api/v1/" + route, headers=outsider.headers).status_code == 404
    original = event_service.case_summary

    def interleave(*args, **kwargs):
        totals = original(*args, **kwargs)
        new_expense(client, partner, case, node, "15000")
        return totals

    with monkeypatch.context() as patch:
        patch.setattr(event_service, "case_summary", interleave)
        first = get(client, a, route)
    assert first["summary"]["net_medical_krw"] == "37000"
    assert [row["id"] for row in first["expenses"]["items"]] == [cost["id"]]
    next_view = get(client, a, route)
    assert next_view["summary"]["net_medical_krw"] == "52000"
    assert len(next_view["expenses"]["items"]) == 2


def test_each_workspace_collection_continues_its_own_cursor(client, db_engine):
    a = make_actor(db_engine)
    case = new_case(client, a)
    policy = new_policy(client, a)
    base = "insurance/cases/" + case["id"]
    for amount in ("10", "20"):
        node = new_node(client, a, case)
        expense = new_expense(client, a, case, node, amount)
        create(
            client,
            a,
            "insurance/claims",
            {
                "case_id": case["id"],
                "policy_id": policy["id"],
                "claim_state": "submitted",
                "expense_ids": [expense["id"]],
            },
        )
        new_payout(client, a, [allocation(case["id"], amount)])
    first = get(client, a, base + "/workspace", limit=1)
    full = get(client, a, base + "/workspace")
    assert first["summary"] == full["summary"]
    case_filter = {"case_id": case["id"]}
    active = case_filter | {"state": "active"}
    for name, path, filters in [
        ("nodes", base + "/nodes", {}),
        ("expenses", "insurance/medical-expenses", active),
        ("claims", "insurance/claims", case_filter),
        ("payouts", "insurance/payouts", active),
    ]:
        cursor = first[name]["next_cursor"]
        assert cursor and len(first[name]["items"]) == 1
        following = get(client, a, path, limit=1, cursor=cursor, **filters)
        assert following["next_cursor"] is None
        assert first[name]["items"] + following["items"] == full[name]["items"]


@pytest.mark.parametrize("initial_pharmacy", [False, True])
def test_retry_visit_after_later_payments_only_references_original_events(
    client, db_engine, initial_pharmacy
):
    actor = make_actor(db_engine)
    case = new_case(client, actor)
    route = f"/api/v1/insurance/cases/{case['id']}/quick-visit"
    payload = {
        "hospital_name": "합성 병원",
        "occurred_on": "2025-01-01",
        "hospital_amount_krw": "0",
    }
    if initial_pharmacy:
        payload["pharmacy_name"] = "처음 등록한 합성 약국"
    h = headers(actor, key="retry-empty-visit")
    first = client.post(route, headers=h, json=payload)
    assert first.status_code == 201
    original = first.json()
    assert original["hospital_expense_id"] is None
    hospital = {"id": original["hospital_node_id"]}
    if initial_pharmacy:
        pharmacy = {"id": original["pharmacy_node_id"]}
        assert original["pharmacy_expense_id"] is None
    else:
        pharmacy = new_node(client, actor, case, kind="pharmacy", parent_id=hospital["id"])
        assert original["pharmacy_node_id"] is None
    new_expense(client, actor, case, hospital, "30000")
    new_expense(client, actor, case, pharmacy, "7000")
    replay = client.post(route, headers=h, json=payload)
    assert replay.status_code == 201
    assert replay.json() == original
    assert (
        get(client, actor, "insurance/cases/" + case["id"] + "/summary")["net_medical_krw"]
        == "37000"
    )
