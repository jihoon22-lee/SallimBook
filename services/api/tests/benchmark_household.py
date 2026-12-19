"""Optional local benchmark. Run explicitly with pytest -q -s against an isolated *_test DB.

Measure the full TestClient request and count SQL statements. Wall time is diagnostic
because it depends on the host, but amounts, stock and the bulk SQL budget are assertions.
"""

import json
import statistics
import time
from collections import defaultdict
from math import ceil

import pytest
from sqlalchemy import event
from test_accounts import asset_payload, make_actor
from test_accounts import key_file as key_file
from test_homecare_database import (
    link_at,
    post_appliance,
    post_consumable,
    post_link,
    receipt,
)
from test_household_integrity import headers
from test_income import income_payload
from test_insurance_events import new_case, summary
from test_review_regressions import batch, create, entry, plan
from test_v2_features import client as client

from sallimbook.cashflow.recurring_service import today

pytestmark = pytest.mark.database
WARMUP = 5
SAMPLES = 40
READS = {
    "overview": "household-overview?month=2025-12",
    "trends": "household-trends?to=2025-12&months=12",
    "annual": "reports/annual?year=2025",
    "calendar": "expense-plans/calendar?month=2025-12",
    "search": "search?q=합성",
    "month": "asset-months/2025-12?limit=200",
}


@pytest.fixture
def measure(db_engine):
    counts = 0
    observed = defaultdict(list)

    touches = 0

    def count_sql(_conn, _cursor, _statement, _params, context, _many):
        nonlocal counts, touches
        counts += 1
        # last_seen_at slides independently once every 30s. Count it in the
        # reported SQL total, but do not make the command budget clock-dependent.
        if context.isupdate and context.compiled.statement.table.name == "auth_sessions":
            touches += 1

    def capture(index, name, fn, *args, **kwargs):
        before, prior_touches = counts, touches
        start = time.perf_counter_ns()
        result = fn(*args, **kwargs)
        duration = time.perf_counter_ns() - start
        assert result.is_success, (name, result.status_code)
        if index >= WARMUP:
            observed[name].append((duration, counts - before, touches - prior_touches))
        return result.json()

    event.listen(db_engine, "before_cursor_execute", count_sql)
    try:
        yield capture
    finally:
        event.remove(db_engine, "before_cursor_execute", count_sql)

    report = []
    for name, samples in observed.items():
        assert len(samples) == SAMPLES
        durations = sorted(ns for ns, _, _ in samples)
        sql = [n for _, n, _ in samples]
        budget = {
            "month-save-60": 11,
            "month-save-1": 11,
            "income": 10,
            "quick-visit": 19,
            "replace": 13,
            "paid-check": 9,
        }
        for _, count, refreshes in samples:
            assert refreshes <= 1
            if name in budget:
                assert count - refreshes <= budget[name], (name, count, refreshes)
        report.append(
            {
                "name": name,
                "samples": len(samples),
                "p50_ms": round(durations[ceil(SAMPLES * 0.50) - 1] / 1e6, 3),
                "p95_ms": round(durations[ceil(SAMPLES * 0.95) - 1] / 1e6, 3),
                "modal_sql": statistics.mode(sql),
                "max_sql": max(sql),
                "session_touches": sum(n for _, _, n in samples),
            }
        )
    print("\n" + json.dumps(report))


def test_read_mix(client, db_engine, measure):
    actor = make_actor(db_engine)
    assets = []
    revisions = {}
    for size in (12, 60):
        for i in range(len(assets), size):
            assets.append(create(client, actor, "assets", asset_payload(name=f"합성 자산 {i}")))
            create(
                client,
                actor,
                "expense-plans",
                plan(
                    title=f"합성 계획 {i}",
                    expected_amount_krw=str((i + 1) * 1000),
                    due_day=i % 28 + 1,
                    effective_from="2025-01-01",
                ),
            )
        for index in range(1, 13):
            month = f"2025-{index:02d}"
            rows = [entry(item, str(n * 10000 + index)) for n, item in enumerate(assets, start=1)]
            result = batch(client, actor, month, rows, revisions.get(month))
            assert result.status_code == 200
            revisions[month] = result.json()
            assert int(revisions[month]["totals"]["net_assets_krw"]) == (
                10000 * size * (size + 1) // 2 + index * size
            )
        names = list(READS)
        for i in range(WARMUP + SAMPLES):
            offset = i % len(names)
            for name in names[offset:] + names[:offset]:
                measure(
                    i,
                    f"{name}-{size}",
                    client.get,
                    "/api/v1/" + READS[name],
                    headers=actor.headers | {"X-SallimBook-People": "1"},
                )


def test_write_mix(client, db_engine, measure):
    actor = make_actor(db_engine)
    day = today().isoformat()
    month = day[:7]
    assets = [
        create(client, actor, "assets", asset_payload(name=f"합성 자산 {i}")) for i in range(60)
    ]
    prior = batch(client, actor, month, [entry(r, "100000") for r in assets]).json()
    case = new_case(client, actor)
    stock = post_consumable(client, actor)
    link = post_link(client, actor, post_appliance(client, actor), stock)
    receipt(client, actor, stock, quantity=60)
    rule = create(client, actor, "expense-plans", plan(due_day=25))
    check = "/api/v1/expense-plans/" + rule["id"] + "/paid-check"
    count = WARMUP + SAMPLES
    for i in range(count):
        measure(
            i,
            "income",
            client.post,
            "/api/v1/income",
            headers=headers(actor),
            json=income_payload(
                actor,
                amount_krw=str(10000 + i),
                period_month=month,
                occurred_on=day,
                date_precision="day",
            ),
        )
        prior = measure(
            i,
            "month-save-1",
            batch,
            client,
            actor,
            month,
            [entry(assets[0], str(200000 + i))],
            prior,
        )
        prior = measure(
            i,
            "month-save-60",
            batch,
            client,
            actor,
            month,
            [entry(r, str(300000 + i)) for r in assets],
            prior,
        )
        measure(
            i,
            "quick-visit",
            client.post,
            "/api/v1/insurance/cases/" + case["id"] + "/quick-visit",
            headers=headers(actor),
            json={
                "occurred_on": day,
                "hospital_name": "합성 병원",
                "hospital_amount_krw": "30000",
                "pharmacy_name": "합성 약국",
                "pharmacy_amount_krw": "7000",
            },
        )
        state = link_at(client, actor, link["id"])
        measure(
            i,
            "replace",
            client.post,
            "/api/v1/appliance-consumables/" + link["id"] + "/replacements",
            headers=headers(actor, version=state["stock_version"]),
            json={
                "replaced_on": day,
                "quantity": 1,
                "link_version": state["version"],
                "clear_next_check_override": True,
            },
        )
        paid = measure(
            i,
            "paid-check",
            client.post,
            check,
            headers=headers(actor),
            json={"month": month, "paid_on": day},
        )
        reset = client.delete(
            check,
            params={"month": month, "check_id": paid["check_id"]},
            headers=headers(actor, version=paid["check_version"]),
        )
        assert reset.status_code == 204
    assert link_at(client, actor, link["id"])["stock_quantity"] == 60 - count
    assert int(summary(client, actor, case)["net_medical_krw"]) == count * 37000
    assert int(prior["totals"]["net_assets_krw"]) == 60 * (300000 + count - 1)
    income = client.get("/api/v1/income/summary", params={"month": month}, headers=actor.headers)
    assert income.json()["totals"]["record_count"] == count
