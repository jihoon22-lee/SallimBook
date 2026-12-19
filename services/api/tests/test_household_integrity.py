"""Two member and retry regressions from the v2.1.1 household review. Synthetic data only."""

from uuid import uuid4

import pytest
from test_accounts import account_payload, asset_payload, make_actor
from test_accounts import key_file as key_file
from test_insurance_core import policy_payload
from test_v2_features import client as client

pytestmark = pytest.mark.database


def headers(actor, *, version=None, key=None):
    result = actor.headers | {"Idempotency-Key": key or uuid4().hex, "X-SallimBook-People": "1"}
    if version is not None:
        result["If-Match"] = f'"{version}"'
    return result


def test_batch_rejects_an_old_revision_even_if_versions_match(client, db_engine):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    asset = client.post("/api/v1/assets", headers=headers(a), json=asset_payload()).json()
    url = "/api/v1/asset-months/2025-02"

    def save(actor, amount, previous=None, *, confirm=False, key=None):
        body = {
            "items": [{"asset_id": asset["id"], "input_amount_krw": amount}],
            "confirm": confirm,
        }
        if previous:
            body["revision_id"] = previous["revision_id"]
        return client.put(
            url + "/batch-values",
            headers=headers(actor, version=previous["version"] if previous else None, key=key),
            json=body,
        )

    first = save(a, "100").json()
    confirmed = save(b, "200", first, confirm=True).json()
    assert confirmed["state"] == "confirmed"
    reopened = save(b, "300", confirmed).json()
    assert first["revision_id"] != reopened["revision_id"]
    assert first["version"] == reopened["version"]
    assert save(a, "400", first).status_code == 409
    assert client.put(
        url + "/batch-values",
        headers=headers(a, version=reopened["version"]),
        json={"items": [{"asset_id": asset["id"], "input_amount_krw": "400"}]},
    ).status_code in (400, 409)
    assert client.get(url, headers=a.headers).json()["totals"]["assets_krw"] == "300"
    updated = save(a, "500", reopened, key="latest")
    assert updated.status_code == 200
    assert save(a, "500", reopened, key="latest").json() == updated.json()
    assert save(a, "600", reopened, key="latest").status_code == 409


def test_metadata_replay_creates_one_original_for_each_domain(client, db_engine):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    cases = {
        "assets": (asset_payload(), "name"),
        "accounts": (account_payload(account_number=None), "institution_name"),
        "cards": (
            {
                "owner_member_id": str(a.member_id),
                "issuer_name": "합성 카드사",
                "product_name": "합성 교통",
                "card_type": "credit",
                "settlement_day": 15,
            },
            "product_name",
        ),
        "insurance/cases": (
            {"title": "합성 사건", "patient_member_id": str(a.member_id), "start_on": "2026-01-01"},
            "title",
        ),
        "insurance/policies": (policy_payload(), "product_name"),
        "appliances": ({"name": "합성 세탁기", "purchased_on": "2026-01-01"}, "name"),
        "consumables": ({"name": "합성 필터", "unit": "개", "low_stock_threshold": 1}, "name"),
    }
    for path, (payload, field) in cases.items():
        url = "/api/v1/" + path
        first = client.post(url, headers=headers(a, key="review-create"), json=payload)
        replay = client.post(url, headers=headers(a, key="review-create"), json=payload)
        assert first.status_code == replay.status_code == 201
        assert first.json() == replay.json(), path
        assert (
            client.post(
                url, headers=headers(a, key="review-create"), json=payload | {field: "바뀐 항목"}
            ).status_code
            == 409
        )
        second = client.post(url, headers=headers(b, key="review-create"), json=payload)
        assert second.status_code == 201 and first.json()["id"] != second.json()["id"]


@pytest.mark.parametrize(
    ("path", "build", "number", "name"),
    [
        ("accounts", account_payload, "account_number", "institution_name"),
        ("insurance/policies", policy_payload, "policy_number", "product_name"),
    ],
)
def test_keyed_creation_distinguishes_secret_changes_and_rejects_edited_replay(
    client, db_engine, path, build, number, name
):
    a = make_actor(db_engine)
    endpoint = "/api/v1/" + path
    key = headers(a, key="synthetic-retry")
    payload = build(**{number: uuid4().hex})
    first = client.post(endpoint, headers=key, json=payload)
    assert first.status_code == 201
    assert payload[number] not in first.text
    replay = client.post(endpoint, headers=key, json=payload)
    assert replay.status_code == 201 and replay.json() == first.json()
    different = client.post(endpoint, headers=key, json=payload | {number: uuid4().hex})
    assert different.status_code == 409
    assert payload[number] not in different.text
    saved = first.json()
    changed = client.patch(
        endpoint + "/" + saved["id"],
        headers=headers(a, version=saved["version"]),
        json={name: "수정된 합성 항목"},
    )
    assert changed.status_code == 200
    assert client.post(endpoint, headers=key, json=payload).status_code == 409


def test_check_requires_calendar_membership_serializes_and_rejects_old_cancellation(
    client, db_engine
):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    endpoint = "/api/v1/expense-plans"
    plan = client.post(
        endpoint,
        headers=headers(a),
        json={
            "title": "합성 관리비",
            "category": "주거",
            "economic_type": "expense",
            "amount_mode": "fixed",
            "frequency": "monthly",
            "interval_count": 1,
            "due_day": 25,
            "effective_from": "2025-02-01",
            "expected_amount_krw": "120000",
        },
    ).json()
    path = f"{endpoint}/{plan['id']}/paid-check"
    assert client.post(path, headers=headers(a), json={"month": "2025-01"}).status_code == 422
    body = {"month": "2025-02", "paid_on": "2025-02-24"}
    first = client.post(path, headers=headers(a, key="paid"), json=body)
    assert first.status_code == 200
    assert client.post(path, headers=headers(a, key="paid"), json=body).json() == first.json()
    assert (
        client.post(path, headers=headers(b), json=body | {"paid_on": "2025-02-25"}).status_code
        == 409
    )
    row = client.get(endpoint + "/calendar?month=2025-02", headers=b.headers).json()["items"][0]
    assert row["paid_on"] == "2025-02-24" and row["check_id"] == first.json()["check_id"]
    params = {"month": "2025-02", "check_id": row["check_id"]}
    remove = headers(b, version=row["check_version"], key="undo")
    assert client.delete(path, params=params, headers=remove).status_code == 204
    assert client.post(path, headers=headers(a), json=body).status_code == 200
    assert client.delete(path, params=params, headers=remove).status_code == 204
    assert (
        client.delete(
            path, params=params, headers=headers(b, version=row["check_version"])
        ).status_code
        == 409
    )
    assert (
        client.get(endpoint + "/calendar?month=2025-02", headers=b.headers).json()["checked_count"]
        == 1
    )


def test_account_and_asset_change_atomically_or_neither_changes(client, db_engine):
    a = make_actor(db_engine)
    b = make_actor(db_engine, a.household_id)
    original = client.post(
        "/api/v1/accounts", headers=headers(a), json=account_payload(account_number=None)
    ).json()
    path = "/api/v1/accounts/" + original["id"]
    linked = original["asset"]
    patch = {
        "name": "합성 새 이름",
        "ownership_kind": "individual",
        "owner_member_id": str(a.member_id),
        "inclusion_status": "included",
        "version": linked["version"],
    }
    body = {"purpose": "합성 저축", "asset": patch}

    def save(payload):
        return client.patch(path, headers=headers(a, version=original["version"]), json=payload)

    assert save(body | {"asset": patch | {"version": linked["version"] + 1}}).status_code == 409
    assert save(body | {"asset": patch | {"owner_member_id": str(uuid4())}}).status_code == 404
    assert (
        save(body | {"contributed_krw": None, "contributed_as_of": "2025-10-01"}).status_code == 422
    )
    assert client.get(path, headers=b.headers).json() == original
    updated = save(body)
    assert updated.status_code == 200
    current = updated.json()
    assert current["version"] == original["version"] + 1 and current["purpose"] == body["purpose"]
    assert current["asset"]["version"] == linked["version"] + 1
    assert current["asset"]["name"] == patch["name"]
    assert (
        client.patch(
            path, headers=headers(b, version=original["version"]), json={"purpose": "합성 이전 값"}
        ).status_code
        == 409
    )
    assert client.get(path, headers=b.headers).json() == current


def test_authenticated_reads_are_readonly_snapshots(client, db_engine):
    from sqlalchemy import event

    a = make_actor(db_engine)
    asset = client.post("/api/v1/assets", headers=headers(a), json=asset_payload()).json()
    result = client.put(
        "/api/v1/asset-months/2025-02/batch-values",
        headers=headers(a),
        json={"items": [{"asset_id": asset["id"], "input_amount_krw": "200"}]},
    )
    assert result.status_code == 200
    observed = []

    def check(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().lower().startswith("select"):
            with conn.connection.driver_connection.cursor() as raw:
                raw.execute(
                    "select current_setting('transaction_isolation'),"
                    "current_setting('transaction_read_only')"
                )
                observed.append(raw.fetchone())

    event.listen(db_engine, "after_cursor_execute", check)
    try:
        for endpoint in [
            "household-overview?month=2025-02",
            "household-trends?to=2025-02&months=2",
            "reports/annual?year=2025",
            "expense-plans/calendar?month=2025-02",
            "search?q=합성",
            "asset-months/2025-02",
        ]:
            observed.clear()
            assert client.get("/api/v1/" + endpoint, headers=a.headers).status_code == 200, endpoint
            domain = [state for isolation, state in observed if isolation == "repeatable read"]
            assert domain and set(domain) == {"on"}, endpoint
    finally:
        event.remove(db_engine, "after_cursor_execute", check)
    assert (
        client.post("/api/v1/assets", headers=headers(a), json=asset_payload()).status_code == 201
    )


def test_trends_owner_included_gaps_and_selected_month_plan(client, db_engine):
    a = make_actor(db_engine)
    outsider = make_actor(db_engine)
    individual = {"ownership_kind": "individual", "owner_member_id": str(a.member_id)}
    rows = []
    for extra, amount in [({}, 100), (individual, 300), ({"inclusion_status": "excluded"}, 900)]:
        asset = client.post(
            "/api/v1/assets",
            headers=headers(a),
            json=asset_payload()
            | {"ownership_kind": "joint", "owner_member_id": None, "started_on": "2025-01-01"}
            | extra,
        ).json()
        rows.append({"asset_id": asset["id"], "input_amount_krw": str(amount)})
    assert (
        client.put(
            "/api/v1/asset-months/2025-02/batch-values", headers=headers(a), json={"items": rows}
        ).status_code
        == 200
    )
    plan = {
        "title": "합성 관리비",
        "category": "주거",
        "economic_type": "expense",
        "amount_mode": "fixed",
        "frequency": "monthly",
        "interval_count": 1,
        "due_day": 25,
        "effective_from": "2025-02-01",
        "expected_amount_krw": "120000",
    }
    assert client.post("/api/v1/expense-plans", headers=headers(a), json=plan).status_code == 201
    jan = client.get("/api/v1/household-overview?month=2025-01", headers=a.headers).json()["plan"]
    assert jan["spending_known_krw"] == "0" and jan["as_of"] == "2025-01-31"
    feb = client.get("/api/v1/household-overview?month=2025-02", headers=a.headers).json()
    assert feb["plan"]["spending_known_krw"] == "120000"
    assert feb["holdings"]["net_assets_krw"] == "400"
    url = "/api/v1/household-trends"
    base = {"to": "2025-03", "months": 3}
    for params, total in [({}, "400"), ({"ownership_kind": "joint"}, "100"), (individual, "300")]:
        result = client.get(url, params=base | params, headers=a.headers).json()
        assert "net_assets" in result, result.get("error", {}).get("code")
        assert [r["net_assets_krw"] for r in result["net_assets"]] == [None, total, total]
        assert [r["spending_known_krw"] for r in result["plan"]] == ["0", "120000", "120000"]
        assert result["net_assets"][-1]["entered_count"] == 0
    assert (
        client.get(
            url, params=base | {"owner_member_id": str(outsider.member_id)}, headers=a.headers
        ).status_code
        == 404
    )
    assert (
        client.get(
            url, params=base | individual | {"ownership_kind": "joint"}, headers=a.headers
        ).status_code
        == 422
    )
    report = client.get("/api/v1/reports/annual?year=2025", headers=a.headers).json()
    assert sorted(r["net_assets_krw"] for r in report["owners"]) == ["100", "300"]


def test_global_search_bounded_literal_and_scoped_before_union(client, db_engine):
    actor = make_actor(db_engine)
    outsider = make_actor(db_engine)
    label = "합성 %_"

    def create(path, payload, owner=actor):
        result = client.post("/api/v1/" + path, json=payload, headers=headers(owner))
        assert result.status_code == 201
        return result.json()

    create("assets", asset_payload(name=label + "다른가계"), outsider)
    create("assets", asset_payload(name="합성 임의"))
    create(
        "accounts", account_payload(account_number=None, asset=asset_payload(name=label + "계좌"))
    )
    for i in range(10):
        create("assets", asset_payload(name=label + "자산" + str(i)))
    create(
        "cards",
        {
            "issuer_name": label + "카드",
            "product_name": "교통",
            "card_type": "credit",
            "owner_member_id": str(actor.member_id),
        },
    )
    create(
        "insurance/cases",
        {
            "title": label + "사건",
            "patient_member_id": str(actor.member_id),
            "start_on": "2025-01-01",
        },
    )
    create("insurance/policies", policy_payload(product_name=label + "계약"))
    create("appliances", {"name": label + "가전"})
    create("consumables", {"name": label + "필터", "unit": "개", "low_stock_threshold": 1})
    result = client.get("/api/v1/search", headers=actor.headers, params={"q": label}).json()
    hits = result["items"]
    assert result["total"] == 14
    assert [h["kind"] for h in hits] == ["account"] + ["asset"] * 8 + [
        "card",
        "insurance_policy",
        "insurance_case",
        "appliance",
        "consumable",
    ]
    assert [h["title"] for h in hits[1:9]] == [label + "자산" + str(i) for i in range(8)]
    assert all(hit["route"].endswith(hit["id"]) for hit in hits)
    assert hits[-1]["subtitle"] == "재고 0개"
    assert (
        client.get("/api/v1/search", headers=actor.headers, params={"q": "  "}).json()["items"]
        == []
    )
