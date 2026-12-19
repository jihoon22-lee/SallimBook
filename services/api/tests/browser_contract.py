"""Run explicitly against a production Vite build, Chromium, FastAPI and isolated PostgreSQL.

The browser's transport is a local pipe. No listening server, real credentials, persisted
browser profile, trace, or payment details are needed. All request handling goes through
the application, including authentication, CSRF, request validation and database commits.
"""

import base64
import json
import os
import subprocess
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from test_accounts import account_payload, asset_payload, make_actor
from test_accounts import key_file as key_file
from test_homecare_database import link_at, post_appliance, post_consumable, post_link, receipt
from test_income import income_payload
from test_insurance_core import case_payload, policy_payload
from test_insurance_events import new_expense, new_node
from test_v2_features import client as client

from sallimbook.core.types import SEOUL

pytestmark = pytest.mark.database
CLIENT_ROOT = Path(__file__).resolve().parents[3] / "apps/client"
ORIGIN = "http://127.0.0.1:18742"


def seed(client, actor, scenario, today):
    def post(route, body):
        response = client.post(
            "/api/v1/" + route,
            headers=actor.headers | {"Idempotency-Key": uuid4().hex, "X-SallimBook-People": "1"},
            json=body,
        )
        assert response.status_code == 201, route
        return response.json()

    def plan(name, **changes):
        return post(
            "expense-plans",
            {
                "title": name,
                "category": "합성 지출",
                "amount_mode": "fixed",
                "economic_type": "expense",
                "expected_amount_krw": "30000",
                "frequency": "monthly",
                "due_day": 25,
                "effective_from": "2025-01-01",
            }
            | changes,
        )

    if scenario == "balances":
        house = post(
            "assets",
            asset_payload(
                name="합성 주택",
                category="real_estate",
                household_share="0.5",
                amount_basis="whole",
            ),
        )
        post("assets", asset_payload(name="합성 대출", category="loan", kind="liability"))
        return {"house": house["id"]}
    if scenario == "cashflow":
        for _ in range(101):
            post(
                "income",
                income_payload(
                    actor,
                    amount_krw="10000",
                    period_month=today.strftime("%Y-%m"),
                    duplicate_acknowledged=True,
                ),
            )
        plan("합성 관리비")
        plan(
            "합성 격주",
            frequency="days",
            interval_count=14,
            anchor_date="2025-01-01",
            due_day=None,
            expected_amount_krw="100000",
        )
        plan("합성 예정", effective_from=f"{today.year + 1}-01-01", expected_amount_krw="200000")
        return {}
    if scenario == "connections":
        account = post("accounts", account_payload(account_number=None))
        card = post(
            "cards",
            {
                "owner_member_id": str(actor.member_id),
                "issuer_name": "합성 카드사",
                "product_name": "합성 교통카드",
                "card_type": "credit",
                "settlement_day": 15,
            },
        )
        plan("합성 매월", tracking_mode="scheduled", anchor_date="2025-01-25")
        plan(
            "합성 매년",
            frequency="annual",
            annual_month=1,
            tracking_mode="scheduled",
            anchor_date="2025-01-25",
        )
        linked = plan("합성 보험료", card_id=card["id"])
        policy = post("insurance/policies", policy_payload())
        return {
            "account": account["id"],
            "card": card["id"],
            "linked": linked["id"],
            "policy": policy["id"],
        }
    if scenario == "insurance":
        first, second = [
            post(
                "insurance/cases",
                case_payload(
                    actor, title="합성 사건 " + i, diagnosis_note=None, diagnosis_code=None
                ),
            )
            for i in ["A", "B"]
        ]
        node = new_node(client, actor, first)
        new_expense(
            client,
            actor,
            first,
            node,
            "50000",
            provider_name="합성 기관",
            receipt_reference="SYNTHETIC",
            gross_medical_krw="70000",
            public_coverage_krw="20000",
            lines=[{"label": "합성 항목", "amount_krw": "50000"}],
        )
        return {"first": first["id"], "second": second["id"]}
    if scenario == "planning":
        expected = post(
            "income-planning/expected",
            {
                "member_id": str(actor.member_id),
                "label": "합성 예상 수입",
                "amount_krw": "2300000",
                "note": "합성 유지 메모",
            },
        )
        bonus = post(
            "income-planning/bonuses",
            {
                "member_id": str(actor.member_id),
                "award_kind": "opi",
                "performance_year": today.year - 1,
                "payment_month": today.strftime("%Y-%m"),
                "net_cash_krw": "3000000",
                "gross_krw": "4000000",
                "stock_grant_value_krw": "1000000",
                "payout_rate_percent": "37.5",
                "received": True,
            },
        )
        return {"bonus": bonus["id"], "expected": expected["id"]}
    if scenario == "orders":
        device = post_appliance(client, actor)
        stock = post_consumable(client, actor, name="합성 주문 필터")
        post_link(
            client,
            actor,
            device,
            stock,
            interval_unit="manual",
            interval_count=None,
            next_check_override=str(today),
        )
        return {"stock": stock["id"]}
    if scenario in {"inventory", "family"}:
        return {}
    assert scenario == "homecare"
    device = post_appliance(client, actor)
    for days in (0, 1, 30, 89, 90, 91):
        stock = post_consumable(client, actor, name=f"합성 필터 {days}")
        post_link(
            client,
            actor,
            device,
            stock,
            interval_unit="manual",
            interval_count=None,
            next_check_override=str(today + timedelta(days=days)),
        )
        if days == 0:
            post("consumable-orders", {"consumable_id": stock["id"], "quantity": 1})
    spare = post_consumable(client, actor, name="합성 여분")
    link = post_link(
        client,
        actor,
        device,
        spare,
        interval_unit="manual",
        interval_count=None,
        next_check_override=str(today),
    )
    receipt(client, actor, spare, quantity=3)
    return {"link": link["id"]}


def exercise(client, actor, partner, device, scenario, ids, month):
    dist = Path(os.environ.get("SALLIMBOOK_TEST_WEB_DIST", CLIENT_ROOT / "dist")).resolve()
    assert (dist / "index.html").is_file(), "Run pnpm --filter @sallimbook/client build first"
    setup = {"ids": ids, "device": device, "scenario": scenario, "month": month, "origin": ORIGIN}
    with subprocess.Popen(
        ["node", "tests/browser/contract.mjs"],
        cwd=CLIENT_ROOT,
        env={
            "PATH": os.environ["PATH"],
            "HOME": str(Path.home()),
            "TZ": "Asia/Seoul",
            "SALLIMBOOK_TEST_WEB_DIST": str(dist),
            "SALLIMBOOK_BROWSER_SETUP": json.dumps(setup),
            **{
                k: v
                for k, v in os.environ.items()
                if k in {"PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME"}
            },
        },
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as browser:
        try:
            for line in browser.stdout:
                req = json.loads(line)
                if req.get("done"):
                    assert req["ok"], f"{scenario} / {device} / {req['stage']}"
                    break
                assert req["url"].startswith("/api/v1/")
                route = req["url"]
                if route == "/api/v1/auth/web/login":
                    result = client.post(
                        route,
                        headers={"Origin": ORIGIN},
                        json={
                            "login_name": actor.login_name,
                            "password": actor.password,
                            "device_label": "합성 기기",
                        },
                    )
                elif req.get("partner"):
                    # A separate native session edits while the browser still has its old form.
                    if scenario == "balances":
                        assert route == f"/api/v1/asset-months/{month}/batch-values"
                        method = "PUT"
                    else:
                        assert scenario == "insurance"
                        assert route == "/api/v1/insurance/cases/" + ids["first"]
                        method = "PATCH"
                    request = client.build_request(
                        method,
                        route,
                        headers=partner.headers
                        | {"Idempotency-Key": uuid4().hex, "If-Match": req["version"]},
                        json=req["body"],
                    )
                    request.headers.pop("cookie", None)
                    result = client.send(request)
                else:
                    result = client.request(
                        req["method"],
                        route,
                        headers={"Origin": ORIGIN} | req["headers"],
                        content=(
                            base64.b64decode(req["binary"], validate=True)
                            if req.get("binary") is not None
                            else req["body"]
                        ),
                    )
                browser.stdin.write(
                    json.dumps({"id": req["id"], "status": result.status_code, "body": result.text})
                    + "\n"
                )
                browser.stdin.flush()
            else:
                pytest.fail("Chromium exited before completing the browser contract")
        finally:
            browser.stdin.close()
            if browser.poll() is None:
                try:
                    browser.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    browser.kill()
        assert browser.returncode == 0
    client.cookies.clear()


@pytest.mark.parametrize("device", ["Desktop Chrome", "Pixel 7"])
@pytest.mark.parametrize(
    "scenario",
    [
        "balances",
        "cashflow",
        "connections",
        "insurance",
        "homecare",
        "inventory",
        "family",
        "planning",
        "orders",
    ],
)
def test_client_contract(client, db_engine, device, scenario):
    actor = make_actor(db_engine)
    partner = make_actor(db_engine, actor.household_id)
    today = datetime.now(SEOUL).date()
    month = today.strftime("%Y-%m")
    ids = seed(client, actor, scenario, today)
    exercise(client, actor, partner, device, scenario, ids, month)

    def get(route):
        res = client.get("/api/v1/" + route, headers=actor.headers | {"X-SallimBook-People": "1"})
        assert res.status_code == 200, route
        return res.json()

    if scenario == "balances":
        item = get("asset-months/" + month)
        assert item["state"] == "confirmed" and item["totals"]["net_assets_krw"] == "300000000"
    elif scenario == "cashflow":
        assert get("income/summary?month=" + month)["totals"]["earned_net_krw"] == "1110000"
        assert get("expense-plans/calendar?month=" + month)["checked_count"] == 0
    elif scenario == "connections":
        assert get("cards/" + ids["card"])["settlement_account_id"] == ids["account"]
        assert get("accounts/" + ids["account"])["asset"]["name"] == "수정된 통장"
        assert get("expense-plans/" + ids["linked"])["versions"][-1]["account_id"] == ids["account"]
        assert get("insurance/summary")["policies"][0]["monthly_premium_krw"] == "30000"
    elif scenario == "insurance":
        first = get("insurance/cases/" + ids["first"] + "/workspace")
        second = get("insurance/cases/" + ids["second"] + "/workspace")
        assert first["case"]["title"] == "배우자의 합성 수정"
        assert first["summary"]["net_medical_krw"] == "40000"
        assert first["summary"]["net_received_krw"] == "280000"
        assert second["summary"]["net_received_krw"] == "200000"
        payout = get("insurance/payouts/" + first["payouts"]["items"][0]["id"])
        assert payout["insurer_note"] == "합성 정정"
        assert {
            r["case_id"]: (r["benefit_type"], r["amount_krw"]) for r in payout["allocations"]
        } == {
            ids["first"]: ("reimbursement", "300000"),
            ids["second"]: ("fixed", "200000"),
        }
        item = get("insurance/medical-expenses/" + first["expenses"]["items"][0]["id"])
        assert item["provider_name"] == "수정된 기관"
        assert item["receipt_reference"] == "SYNTHETIC"
        assert item["gross_medical_krw"] == "70000" and item["public_coverage_krw"] == "20000"
        assert item["lines"][0]["amount_krw"] == "50000"
    elif scenario == "planning":
        expected = get("income-planning/expected")["items"][0]
        assert expected["amount_krw"] == "2400000"
        assert expected["note"] == "합성 유지 메모"
        bonus = get("income-planning/bonuses")["items"][0]
        assert bonus["stock_grant_value_krw"] == "1000000"
        assert bonus["payout_rate_percent"] == "37.5"
        assert bonus["net_cash_krw"] == "3100000"
        totals = get("income/summary?month=" + month)["totals"]
        assert totals["record_count"] == 1 and totals["earned_net_krw"] == "3100000"
    elif scenario == "orders":
        assert get("consumables/" + ids["stock"])["stock_quantity"] == 1
        states = sorted(x["state"] for x in get("consumable-orders?state=all")["items"])
        assert states == ["cancelled", "received"]
    elif scenario == "family":
        row = get("assets")["items"][0]
        assert row["name"] == "합성 부모님 자산"
        assert row["inclusion_status"] == "excluded"
        saved = get("asset-months/" + month)
        assert saved["values"][0]["input_amount_krw"] == "1000000"
        assert saved["totals"]["net_assets_krw"] in ("0", None)
    elif scenario == "inventory":
        app = get("appliances")["items"][0]
        assert app["model"] == "합성 모델" and app["location"] == "거실"
        stock = get("consumables")["items"][0]
        assert stock["name"] == "수정한 합성 필터" and stock["stock_quantity"] == 0
        assert get("documents?target_kind=appliance&target_id=" + app["id"])["items"] == []
    elif scenario == "homecare":
        assert link_at(client, actor, ids["link"])["stock_quantity"] == 3
