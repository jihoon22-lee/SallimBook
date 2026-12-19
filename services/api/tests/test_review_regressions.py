"""Synthetic datasets for temporal correctness and multi-domain household changes."""

from datetime import timedelta
from uuid import uuid4

import pytest
from test_accounts import account_payload, asset_payload, make_actor
from test_accounts import key_file as key_file
from test_household_integrity import headers
from test_v2_features import client as client

from sallimbook.cashflow import recurring_service

pytestmark = pytest.mark.database


def create(client, actor, path, payload):
    result = client.post("/api/v1/" + path, headers=headers(actor), json=payload)
    assert result.status_code == 201, (path, result.status_code)
    return result.json()


def plan(**options):
    return {
        "title": "합성 납부",
        "category": "주거",
        "amount_mode": "fixed",
        "expected_amount_krw": "25000",
        "economic_type": "expense",
        "frequency": "monthly",
        "effective_from": "2024-01-01",
        "due_day": 31,
    } | options


def test_calendar_interval_boundary_versions_month_end_and_filters(client, db_engine):
    a = make_actor(db_engine)
    outsider = make_actor(db_engine)
    account = create(client, a, "accounts", account_payload(account_number=None))
    path = "/api/v1/expense-plans"

    def add(name, **terms):
        return create(client, a, "expense-plans", plan(title=name, **terms))["id"]

    add("정기", interval_count=2)
    add("별도", budget_treatment="payroll")
    add("연간", frequency="annual", annual_month=2, interval_count=2)
    add("시작 전", effective_from="2024-02-16", due_day=15)
    add("시작 전 기준일", effective_from="2024-02-16", anchor_date="2024-01-15", due_day=15)
    add("첫 회차 전", anchor_date="2024-04-30")
    add("일간", frequency="days", interval_count=90, anchor_date="2024-03-14", due_day=None)
    add("월 예산", plan_kind="budget", due_day=None)
    target = add("가족 % 특별", account_id=account["id"], subject_member_id=str(a.member_id))

    def calendar(month):
        response = client.get(path + "/calendar", params={"month": month}, headers=a.headers)
        assert response.status_code == 200
        cal = response.json()
        return cal, {item["title"]: item for item in cal["items"]}

    feb, items = calendar("2024-02")
    assert set(items) == {"별도", "연간", "가족 % 특별"}
    assert items["연간"]["due_date"] == "2024-02-29"
    assert feb["total_due_krw"] == "50000"
    _, march = calendar("2024-03")
    assert march["정기"]["due_date"] == "2024-03-31"
    assert march["일간"]["due_date"] == "2024-03-14"
    assert "연간" not in calendar("2025-02")[1]
    assert calendar("2026-02")[1]["연간"]["due_date"] == "2026-02-28"
    for params in (
        {"account_id": account["id"]},
        {"subject_member_id": str(a.member_id)},
        {"q": "%"},
    ):
        response = client.get(path, params=params, headers=a.headers)
        assert response.status_code == 200
        assert [item["id"] for item in response.json()["items"]] == [target]
    assert client.get(path, params={"q": "없는항목"}, headers=a.headers).json()["items"] == []
    assert (
        client.get(
            path, params={"subject_member_id": str(outsider.member_id)}, headers=a.headers
        ).status_code
        == 404
    )


def test_paid_check_requires_matching_identity_even_after_recreation(client, db_engine):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    row = create(client, a, "expense-plans", plan())
    endpoint = f"/api/v1/expense-plans/{row['id']}/paid-check"
    data = {"month": "2024-02", "paid_on": "2024-02-20"}
    assert client.post(endpoint, headers=headers(a, version=1), json=data).status_code == 409
    missing_key = client.post(endpoint, headers=a.headers, json=data)
    assert missing_key.status_code == 400
    assert missing_key.json()["error"]["code"] == "INVALID_IDEMPOTENCY_KEY"
    current = client.post(endpoint, headers=headers(a), json=data).json()
    change = data | {"check_id": current["check_id"], "paid_on": "2024-02-21"}
    assert client.post(endpoint, headers=headers(b), json=change).status_code == 400
    changed = client.post(
        endpoint, headers=headers(b, version=current["check_version"]), json=change
    )
    assert changed.status_code == 200
    saved = changed.json()
    assert saved["check_version"] == current["check_version"] + 1
    params = {"month": data["month"], "check_id": current["check_id"]}
    assert (
        client.delete(
            endpoint, params=params, headers=headers(a, version=current["check_version"])
        ).status_code
        == 409
    )
    assert (
        client.delete(
            endpoint, params=params, headers=headers(b, version=saved["check_version"])
        ).status_code
        == 204
    )
    assert (
        client.delete(
            endpoint, params=params, headers=headers(b, version=saved["check_version"])
        ).status_code
        == 409
    )
    assert client.post(endpoint, headers=headers(a), json=data).status_code == 200
    assert client.post(endpoint, headers=headers(a, version=1), json=change).status_code == 409


def test_plan_period_cannot_be_rewritten_in_the_past_or_after_termination(client, db_engine):
    a = make_actor(db_engine)
    row = create(client, a, "expense-plans", plan())
    endpoint = f"/api/v1/expense-plans/{row['id']}"
    assert (
        client.patch(endpoint, headers=headers(a, version=row["version"]), json=plan()).status_code
        == 409
    )
    end = str(recurring_service.today() + timedelta(days=10))
    ended = client.post(
        endpoint + "/end",
        headers=headers(a, version=row["version"]),
        json={"effective_on": end, "reason": "합성 종료"},
    )
    assert ended.status_code == 200
    assert (
        client.patch(
            endpoint,
            headers=headers(a, version=ended.json()["version"]),
            json=plan(effective_from=end),
        ).status_code
        == 409
    )


def batch(client, actor, month, items, prior=None, key=None, **options):
    return client.put(
        "/api/v1/asset-months/" + month + "/batch-values",
        headers=headers(actor, version=prior["version"] if prior else None, key=key),
        json={"items": items, "revision_id": prior["revision_id"] if prior else None} | options,
    )


def entry(row, amount):
    return {"asset_id": row["id"], "input_amount_krw": amount}


def test_batch_null_zero_precision_scope_change_and_same_key_after_partner_update(
    client, db_engine
):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    month = "2025-02"
    original = create(
        client, a, "assets", asset_payload(amount_basis="whole", household_share="0.5")
    )
    clear = entry(original, None)
    for invalid in [
        [clear, clear],
        [{"asset_id": original["id"]}],
        [clear | {"verify_carried": True}],
    ]:
        assert batch(client, a, month, invalid).status_code == 422
    assert batch(client, a, "9999-12", [clear]).status_code == 422
    assert (
        batch(client, a, month, [clear], {"version": 1, "revision_id": str(uuid4())}).status_code
        == 409
    )
    assert batch(client, a, month, [clear | {"as_of_date": "2025-01-31"}]).status_code == 422
    assert (
        batch(client, a, month, [{"asset_id": original["id"], "verify_carried": True}]).status_code
        == 422
    )
    initial = batch(client, a, month, [clear], confirm=True, key="missing")
    assert initial.status_code == 200
    missing = initial.json()
    assert missing["state"] == "draft" and missing["totals"]["missing_count"] == 1
    assert missing["values"][0]["owned_amount_krw"] is None
    first = batch(client, b, month, [entry(original, "99999999999999999999")], missing)
    assert first.status_code == 200
    updated = first.json()
    verify = [{"asset_id": original["id"], "verify_carried": True}]
    assert batch(client, a, month, verify, updated).status_code == 422
    assert updated["values"][0]["owned_amount_krw"] == "50000000000000000000"
    assert batch(client, a, month, [clear], confirm=True, key="missing").status_code == 409
    extra = [create(client, a, "assets", asset_payload(name=f"합성 추가 {i}")) for i in range(2)]
    path = "/api/v1/assets/" + original["id"]
    assert (
        client.patch(
            path, headers=headers(a, version=1), json={"household_share": "0.25"}
        ).status_code
        == 200
    )
    expanded = batch(client, a, month, [entry(r, "0") for r in extra], updated, confirm=True).json()
    assert expanded["totals"]["carried_count"] == 1
    assert expanded["totals"]["missing_count"] == 0
    assert expanded["scope_stale"] is False
    assert (
        client.patch(
            path, headers=headers(a, version=2), json={"amount_basis": "owned"}
        ).status_code
        == 200
    )
    changed = batch(client, a, month, [entry(extra[1], "50")], expanded).json()
    assert changed["totals"]["missing_count"] == 1
    assert (
        client.patch(
            path, headers=headers(a, version=3), json={"name": "바뀐 합성 항목"}
        ).status_code
        == 200
    )
    complete = batch(client, a, month, [entry(original, "0")], changed, confirm=True).json()
    assert complete["state"] == "confirmed" and complete["totals"]["net_assets_krw"] == "50"
    reopened = batch(client, b, month, [entry(original, "1")], complete).json()
    assert reopened["revision_no"] == 2 and reopened["state"] != "confirmed"
    path = "/api/v1/asset-months/" + month + "/revisions"
    history = client.get(path, headers=a.headers, params={"limit": 1}).json()
    prior = client.get(
        path, headers=a.headers, params={"limit": 1, "cursor": history["next_cursor"]}
    ).json()
    assert prior["items"][0]["revision_id"] == complete["revision_id"]


def test_comparison_evaluates_holding_at_month_end_and_retains_unknowns(client, db_engine):
    a = make_actor(db_engine)
    route = "/api/v1/household-comparison"

    def view(**params):
        return client.get(route, params={"to": "2025-02"} | params, headers=a.headers)

    assert view(to="0001-01").status_code == 422
    assert view(**{"from": "2025-02"}).status_code == 422
    assert view().json()["items"] == []

    def add(name, **values):
        return create(client, a, "assets", asset_payload(name=name, **values))

    loan = add("대출", kind="liability", category="loan")
    ended = add("종료", ended_on="2025-02-15")
    started = add("신규", started_on="2025-02-15")
    excluded = add("제외", inclusion_status="excluded")
    never = add("입력 전")
    brief = add("일시", started_on="2025-02-01", ended_on="2025-02-10")
    assert (
        batch(
            client, a, "2025-01", [entry(loan, "50"), entry(ended, "500"), entry(excluded, "1000")]
        ).status_code
        == 200
    )
    assert (
        batch(
            client, a, "2025-02", [entry(loan, "100"), entry(started, "200"), entry(brief, "1000")]
        ).status_code
        == 200
    )
    result = view().json()
    assert (
        result["from_net_assets_krw"],
        result["to_net_assets_krw"],
        result["net_delta_krw"],
    ) == ("450", "100", "-350")
    items = {r["name"]: r for r in result["items"]}
    assert "일시" not in items
    assert items["대출"]["net_assets_delta_krw"] == "-50"
    assert items["종료"]["status"] == "removed" and items["종료"]["to_amount_krw"] is None
    assert items["신규"]["status"] == "added"
    assert items["제외"]["status"] == "excluded" and items["제외"]["net_assets_delta_krw"] is None
    assert items["입력 전"]["net_assets_delta_krw"] is None
    assert view(asset_id=never["id"]).json()["net_delta_krw"] is None
    assert view(kind="liability").json()["to_net_assets_krw"] == "-100"
    assert items["종료"]["net_assets_delta_krw"] == "-500"
    assert items["신규"]["net_assets_delta_krw"] == "200"
    feb = client.get("/api/v1/asset-months/2025-02", headers=a.headers).json()
    assert batch(client, a, "2025-02", [entry(never, "111")], feb).status_code == 200
    newly_valued = view(asset_id=never["id"]).json()["items"][0]
    assert newly_valued["to_amount_krw"] == "111"
    assert newly_valued["from_amount_krw"] is None
    assert newly_valued["net_assets_delta_krw"] is None
    assert newly_valued["delta_krw"] is None


def test_month_bulk_return_and_replay_match_the_paginated_database_view(client, db_engine):
    actor = make_actor(db_engine)
    month = "2025-10"
    assets = [
        create(client, actor, "assets", asset_payload(name=f"합성 보유 {i:03}")) for i in range(201)
    ]
    initial = batch(client, actor, month, [entry(item, "1") for item in assets]).json()
    assert len(initial["values"]) == 200 and initial["next_cursor"] is not None
    assert initial["totals"]["net_assets_krw"] == "201"
    changes = [entry(item, str(i)) for i, item in enumerate(assets)]
    changed = batch(client, actor, month, changes, initial, key="change-every-row", confirm=True)
    assert changed.status_code == 200
    saved = changed.json()
    assert saved["state"] == "confirmed"
    assert saved["totals"]["net_assets_krw"] == str(sum(range(201)))
    path = "/api/v1/asset-months/" + month
    live = client.get(path, headers=actor.headers, params={"limit": 200}).json()
    assert saved == live
    last = client.get(
        path,
        headers=actor.headers,
        params={"cursor": live["next_cursor"], "limit": 200},
    ).json()
    assert last["next_cursor"] is None and len(last["values"]) == 1
    complete = live["values"] + last["values"]
    assert [item["input_amount_krw"] for item in complete] == [str(i) for i in range(201)]
    assert len({item["asset_id"] for item in complete}) == 201
    assert last["totals"] == live["totals"]
    assert (
        batch(client, actor, month, changes, initial, key="change-every-row", confirm=True).json()
        == saved
    )
