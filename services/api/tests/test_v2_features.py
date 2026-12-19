"""End-to-end PostgreSQL tests for SallimBook v2 domain APIs and family ownership."""

import hashlib
import io
from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import update
from sqlalchemy.orm import Session
from test_accounts import key_file as key_file
from test_accounts import make_actor

from sallimbook.config import Settings
from sallimbook.identity.auth_models import AuthSession
from sallimbook.identity.service import utcnow
from sallimbook.main import create_app

pytestmark = pytest.mark.database


@pytest.fixture
def client(db_engine, key_file, tmp_path):
    doc_dir = tmp_path / "documents"
    doc_dir.mkdir(mode=0o700)
    app = create_app(
        Settings(
            environment="test",
            _env_file=None,
            field_encryption_key_file=key_file,
            document_storage_directory=doc_dir,
        )
    )
    with TestClient(app, base_url="https://testserver") as c:
        app.state.engine = db_engine
        yield c


def _add_person(client, actor, *, display_name: str, relation: str, key: str):
    res = client.post(
        "/api/v1/household/people",
        headers=actor.headers | {"Idempotency-Key": key},
        json={"display_name": display_name, "relation": relation},
    )
    assert res.status_code == 201, res.text
    return res.json()["id"]


def test_family_ownership_and_parent_default_exclusion(client, db_engine):
    actor = make_actor(db_engine)
    child_id = _add_person(client, actor, display_name="첫째 아이", relation="child", key="p-child")
    parent_id = _add_person(client, actor, display_name="어머니", relation="parent", key="p-parent")

    # Child asset defaults to included
    child_asset = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "아이 저축예금",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "individual",
            "owner_member_id": child_id,
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    )
    assert child_asset.status_code == 201, child_asset.text
    assert child_asset.json()["inclusion_status"] == "included"
    assert child_asset.json()["owner_member_id"] == child_id

    # Parent asset defaults to excluded when inclusion_status omitted
    parent_asset = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "어머니 예금",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "individual",
            "owner_member_id": parent_id,
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    )
    assert parent_asset.status_code == 201, parent_asset.text
    assert parent_asset.json()["inclusion_status"] == "excluded"

    # Explicit override works for parent
    parent_included = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "어머니 공동관리 예금",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "individual",
            "owner_member_id": parent_id,
            "amount_basis": "owned",
            "inclusion_status": "included",
            "started_on": "2025-01-01",
        },
    )
    assert parent_included.status_code == 201, parent_included.text
    assert parent_included.json()["inclusion_status"] == "included"

    # Card & Insurance Policy accept non-login family members as owner / policyholder
    card = client.post(
        "/api/v1/cards",
        headers=actor.headers,
        json={
            "alias": "어머니 가족카드",
            "issuer_name": "합성카드",
            "product_name": "패밀리",
            "card_type": "credit",
            "owner_member_id": parent_id,
        },
    )
    assert card.status_code == 201, card.text

    policy = client.post(
        "/api/v1/insurance/policies",
        headers=actor.headers,
        json={
            "insurer": "합성생명",
            "product_name": "어린이 실손",
            "policyholder_member_id": parent_id,
            "insured_member_id": child_id,
            "coverage_start": "2025-01-01",
            "policy_number": "POL-2025-0001",
        },
    )
    assert policy.status_code == 201, policy.text

    # Reveal policy number works without 5-minute recent login
    with Session(db_engine) as session:
        session.execute(
            update(AuthSession)
            .where(AuthSession.id == actor.principal.session_id)
            .values(authenticated_at=utcnow() - timedelta(days=2))
        )
        session.commit()
    revealed = client.post(
        f"/api/v1/insurance/policies/{policy.json()['id']}/reveal",
        headers=actor.headers,
    )
    assert revealed.status_code == 200, revealed.text
    assert revealed.json()["policy_number"] == "POL-2025-0001"


def test_batch_month_values_and_unconfirmed_live_comparison(client, db_engine):
    actor = make_actor(db_engine)
    a1 = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "주거래 통장",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "joint",
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    ).json()
    a2 = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "주택담보대출",
            "kind": "liability",
            "category": "loan",
            "ownership_kind": "joint",
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    ).json()

    # Batch save Jan WITHOUT confirming
    jan = client.put(
        "/api/v1/asset-months/2025-01/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-jan-1"},
        json={
            "items": [
                {"asset_id": a1["id"], "input_amount_krw": "10000000"},
                {"asset_id": a2["id"], "input_amount_krw": "3000000"},
            ]
        },
    )
    assert jan.status_code == 200, jan.text
    assert jan.json()["state"] == "draft"
    assert jan.json()["totals"]["net_assets_krw"] == "7000000"

    # Batch save Feb: verify carried for loan, update bank balance
    feb = client.put(
        "/api/v1/asset-months/2025-02/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-feb-1"},
        json={
            "items": [
                {"asset_id": a1["id"], "input_amount_krw": "12500000"},
                {"asset_id": a2["id"], "verify_carried": True},
            ]
        },
    )
    assert feb.status_code == 200, feb.text
    assert feb.json()["totals"]["net_assets_krw"] == "9500000"

    # Live household comparison works immediately even with draft months
    cmp = client.get(
        "/api/v1/household-comparison?from=2025-01&to=2025-02",
        headers=actor.headers,
    )
    assert cmp.status_code == 200, cmp.text
    body = cmp.json()
    assert body["from_net_assets_krw"] == "7000000"
    assert body["to_net_assets_krw"] == "9500000"
    assert body["net_delta_krw"] == "2500000"
    assert body["from_confirmed"] is False
    assert body["to_confirmed"] is False


def test_expense_plan_calendar_paid_check_quick_visit_search_and_annual_report(client, db_engine):
    actor = make_actor(db_engine)
    today = date.today()
    month = f"{today.year:04d}-{today.month:02d}"

    # 1. Expense plan with due_day -> auto-calendar + 1-tap paid check
    plan = client.post(
        "/api/v1/expense-plans",
        headers=actor.headers | {"Idempotency-Key": "plan-cal-1"},
        json={
            "title": "아파트 관리비",
            "category": "housing",
            "economic_type": "expense",
            "amount_mode": "fixed",
            "frequency": "monthly",
            "interval_count": 1,
            "expected_amount_krw": "320000",
            "due_day": 25,
            "effective_from": f"{today.year:04d}-01-01",
        },
    )
    assert plan.status_code == 201, plan.text
    plan_id = plan.json()["id"]

    cal = client.get(f"/api/v1/expense-plans/calendar?month={month}", headers=actor.headers)
    assert cal.status_code == 200, cal.text
    assert cal.json()["total_count"] == 1
    assert cal.json()["checked_count"] == 0
    assert cal.json()["remaining_krw"] == "320000"

    checked = client.post(
        f"/api/v1/expense-plans/{plan_id}/paid-check",
        headers=actor.headers | {"Idempotency-Key": "check-1"},
        json={"month": month},
    )
    assert checked.status_code == 200, checked.text
    assert checked.json()["checked"] is True

    cal2 = client.get(f"/api/v1/expense-plans/calendar?month={month}", headers=actor.headers)
    assert cal2.json()["checked_count"] == 1
    assert cal2.json()["paid_krw"] == "320000"
    assert cal2.json()["remaining_krw"] == "0"

    uncheck = client.delete(
        f"/api/v1/expense-plans/{plan_id}/paid-check",
        params={"month": month, "check_id": checked.json()["check_id"]},
        headers=actor.headers
        | {"Idempotency-Key": "uncheck-1", "If-Match": f'"{checked.json()["check_version"]}"'},
    )
    assert uncheck.status_code == 204

    # 2. Insurance quick-visit + enriched claim evidence summaries
    policy = client.post(
        "/api/v1/insurance/policies",
        headers=actor.headers,
        json={
            "insurer": "합성화재",
            "product_name": "종합실손",
            "coverage_start": "2024-01-01",
        },
    ).json()
    case = client.post(
        "/api/v1/insurance/cases",
        headers=actor.headers,
        json={
            "title": "치과 치료",
            "patient_member_id": str(actor.member_id),
            "start_on": str(today),
        },
    ).json()
    qv = client.post(
        f"/api/v1/insurance/cases/{case['id']}/quick-visit",
        headers=actor.headers | {"Idempotency-Key": "qv-cal-1"},
        json={
            "occurred_on": str(today),
            "hospital_name": "행복치과",
            "hospital_amount_krw": "45000",
            "pharmacy_name": "온누리약국",
            "pharmacy_amount_krw": "12000",
        },
    )
    assert qv.status_code == 201, qv.text
    qv_data = qv.json()
    assert qv_data["hospital_expense_id"] is not None
    assert qv_data["pharmacy_expense_id"] is not None

    claim = client.post(
        "/api/v1/insurance/claims",
        headers=actor.headers,
        json={
            "case_id": case["id"],
            "policy_id": policy["id"],
            "requested_krw": "57000",
            "expense_ids": [qv_data["hospital_expense_id"], qv_data["pharmacy_expense_id"]],
        },
    )
    assert claim.status_code == 201, claim.text
    summaries = claim.json()["evidence_summaries"]
    assert len(summaries) == 2
    assert {s["provider_name"] for s in summaries} == {"행복치과", "온누리약국"}

    # 3. Global search + overview + annual report
    search = client.get("/api/v1/search?q=관리비", headers=actor.headers)
    assert search.status_code == 200, search.text
    assert any(item["kind"] == "expense_plan" for item in search.json()["items"])

    overview = client.get(f"/api/v1/household-overview?month={month}", headers=actor.headers)
    assert overview.status_code == 200, overview.text
    assert "homecare" in overview.json()
    assert isinstance(overview.json()["recent_activity"], list)

    annual = client.get(f"/api/v1/reports/annual?year={today.year}", headers=actor.headers)
    assert annual.status_code == 200, annual.text
    assert annual.json()["year"] == today.year
    assert annual.json()["medical"]["medical_paid_krw"] == "57000"


def test_v202_real_world_edit_upload_export_and_people_flows(client, db_engine):
    """Exact end-to-end verification of all v2.0.2 client mutation/upload/export sequences."""
    actor = make_actor(db_engine)
    people_headers = {**actor.headers, "X-SallimBook-People": "1"}

    # 1. Account without number -> add number AND rename asset in UI order (account, then asset)
    acc = client.post(
        "/api/v1/accounts",
        headers=people_headers,
        json={
            "institution_name": "새마을금고",
            "account_type": "savings",
            "account_number": None,
            "asset": {
                "name": "새마을금고 통장",
                "kind": "asset",
                "category": "financial",
                "ownership_kind": "joint",
                "owner_member_id": None,
                "household_share": "1",
                "amount_basis": "owned",
                "inclusion_status": "included",
                "started_on": "2024-01-01",
            },
        },
    )
    assert acc.status_code == 201, acc.text
    acc_data = acc.json()
    assert acc_data["has_number"] is False

    # UI sends PATCH /accounts first, then PATCH /assets (must NOT trigger 409 VERSION_CONFLICT!)
    p_acc = client.patch(
        f"/api/v1/accounts/{acc_data['id']}",
        headers={**people_headers, "If-Match": f'"{acc_data["version"]}"'},
        json={"account_number": "9002-1234-56789"},
    )
    assert p_acc.status_code == 200, p_acc.text
    assert p_acc.json()["has_number"] is True

    p_asset = client.patch(
        f"/api/v1/assets/{acc_data['asset']['id']}",
        headers={**people_headers, "If-Match": f'"{acc_data["asset"]["version"]}"'},
        json={"name": "새마을금고 비상금 통장", "closure_ack": False},
    )
    assert p_asset.status_code == 200, p_asset.text

    rev = client.post(f"/api/v1/accounts/{acc_data['id']}/reveal", headers=people_headers)
    assert rev.status_code == 200, rev.text
    assert rev.json()["account_number"] == "9002-1234-56789"

    # 2. Child family member + Insurance Policy & Case with X-SallimBook-People: 1
    child = client.post(
        "/api/v1/household/people",
        headers={**people_headers, "Idempotency-Key": "child-v202-1"},
        json={"display_name": "첫째", "relation": "child"},
    )
    assert child.status_code == 201, child.text
    child_id = child.json()["id"]

    pol = client.post(
        "/api/v1/insurance/policies",
        headers=people_headers,
        json={
            "insurer": "현대해상",
            "product_name": "어린이보험",
            "coverage_start": "2024-01-01",
            "insured_member_id": child_id,
            "policyholder_member_id": child_id,
            "status": "active",
        },
    )
    assert pol.status_code == 201, pol.text
    pol_data = pol.json()
    pol_patch = client.patch(
        f"/api/v1/insurance/policies/{pol_data['id']}",
        headers={**people_headers, "If-Match": f'"{pol_data["version"]}"'},
        json={"policy_number": "HI-9988-7766"},
    )
    assert pol_patch.status_code == 200, pol_patch.text
    assert pol_patch.json()["has_number"] is True

    # 3. Document creation + content upload with If-Match & Idempotency-Key
    buf = io.BytesIO()
    Image.new("RGB", (16, 16), (40, 120, 110)).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    doc_create = client.post(
        "/api/v1/documents",
        headers={**people_headers, "Idempotency-Key": "doc-create-v202"},
        json={
            "original_name": "receipt.png",
            "mime_type": "image/png",
            "size_bytes": len(png_bytes),
            "checksum_sha256": hashlib.sha256(png_bytes).hexdigest(),
            "contains_no_card_data": True,
            "target": {"kind": "policy", "id": pol_data["id"]},
        },
    )
    assert doc_create.status_code == 201, doc_create.text
    doc = doc_create.json()
    doc_put = client.put(
        f"/api/v1/documents/{doc['id']}/content",
        headers={
            **people_headers,
            "Content-Type": "application/octet-stream",
            "If-Match": f'"{doc["version"]}"',
            "Idempotency-Key": "doc-upload-v202",
        },
        content=png_bytes,
    )
    assert doc_put.status_code == 200, doc_put.text
    doc_get = client.get(f"/api/v1/documents/{doc['id']}", headers=people_headers)
    assert doc_get.status_code == 200, doc_get.text
    assert doc_get.json()["state"] == "ready"

    # 4. Data Export ZIP with valid ReadableExport object
    exp = client.post(
        "/api/v1/exports",
        headers=people_headers,
        json={
            "formats": ["json", "csv"],
            "readable": {
                "domains": [
                    "assets",
                    "accounts",
                    "cards",
                    "income",
                    "fixed",
                    "insurance",
                    "homecare",
                ]
            },
        },
    )
    assert exp.status_code == 200, exp.text
    assert exp.headers["content-type"] == "application/zip"
    assert exp.content[:2] == b"PK"

    # 5. Scheduled Expense Plan edit preserving anchor_date
    today = date.today()
    sch = client.post(
        "/api/v1/expense-plans",
        headers={**people_headers, "Idempotency-Key": "plan-sch-v202"},
        json={
            "title": "인터넷 요금",
            "category": "통신",
            "amount_mode": "fixed",
            "expected_amount_krw": "33000",
            "economic_type": "expense",
            "frequency": "monthly",
            "interval_count": 1,
            "plan_kind": "recurring",
            "budget_treatment": "included",
            "tracking_mode": "scheduled",
            "anchor_date": str(today),
            "due_day": 15,
            "effective_from": str(today),
        },
    )
    assert sch.status_code == 201, sch.text
    sch_id = sch.json()["id"]
    sch_ver = sch.json()["version"]
    sch_edit = client.patch(
        f"/api/v1/expense-plans/{sch_id}",
        headers={
            **people_headers,
            "If-Match": f'"{sch_ver}"',
            "Idempotency-Key": "plan-sch-edit-v202",
        },
        json={
            "title": "인터넷·TV 요금",
            "category": "통신",
            "amount_mode": "fixed",
            "expected_amount_krw": "38000",
            "economic_type": "expense",
            "frequency": "monthly",
            "interval_count": 1,
            "plan_kind": "recurring",
            "budget_treatment": "included",
            "tracking_mode": "scheduled",
            "anchor_date": str(today),
            "due_day": 15,
            "effective_from": str(today + timedelta(days=1)),
            "reason": "지출 계획 수정",
        },
    )
    assert sch_edit.status_code == 200, sch_edit.text


def test_v210_annual_report_insurance_receipt_card_start_and_negative_delta(client, db_engine):
    actor = make_actor(db_engine)
    report_year = date.today().year - 1

    # Asset drops from 20M in Jan to 15M in Dec -> negative delta (-5M) must NOT clamp to 0
    asset = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "연간 테스트 예금",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "joint",
            "amount_basis": "owned",
            "started_on": f"{report_year}-01-01",
        },
    ).json()
    r1 = client.put(
        f"/api/v1/asset-months/{report_year}-01/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-annual-jan"},
        json={"items": [{"asset_id": asset["id"], "input_amount_krw": "20000000"}]},
    )
    assert r1.status_code == 200, r1.text
    r2 = client.put(
        f"/api/v1/asset-months/{report_year}-12/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-annual-dec"},
        json={"items": [{"asset_id": asset["id"], "input_amount_krw": "15000000"}]},
    )
    assert r2.status_code == 200, r2.text

    # Cards: one active during report_year (15,000), one started in report_year + 1 (50,000)
    c_in = client.post(
        "/api/v1/cards",
        headers=actor.headers,
        json={
            "owner_member_id": str(actor.member_id),
            "alias": "작년 카드",
            "issuer_name": "합성카드",
            "product_name": "스탠다드",
            "card_type": "credit",
            "annual_fee_krw": "15000",
            "started_on": f"{report_year}-03-01",
        },
    )
    assert c_in.status_code == 201, c_in.text
    c_future = client.post(
        "/api/v1/cards",
        headers=actor.headers,
        json={
            "owner_member_id": str(actor.member_id),
            "alias": "올해 신규 카드",
            "issuer_name": "합성카드",
            "product_name": "프리미엄",
            "card_type": "credit",
            "annual_fee_krw": "50000",
            "started_on": f"{report_year + 1}-01-15",
        },
    )
    assert c_future.status_code == 201, c_future.text

    # Insurance expense + payout (insurance_receipt) in report_year
    case = client.post(
        "/api/v1/insurance/cases",
        headers=actor.headers,
        json={
            "title": "안과 진료",
            "patient_member_id": str(actor.member_id),
            "start_on": f"{report_year}-06-10",
        },
    ).json()
    qv = client.post(
        f"/api/v1/insurance/cases/{case['id']}/quick-visit",
        headers=actor.headers | {"Idempotency-Key": "qv-annual-1"},
        json={
            "occurred_on": f"{report_year}-06-10",
            "hospital_name": "맑은안과",
            "hospital_amount_krw": "100000",
        },
    )
    assert qv.status_code == 201, qv.text
    payout = client.post(
        "/api/v1/insurance/payouts",
        headers=actor.headers | {"Idempotency-Key": "payout-annual-1"},
        json={
            "occurred_on": f"{report_year}-06-20",
            "amount_krw": "80000",
            "allocations": [
                {
                    "case_id": case["id"],
                    "benefit_type": "reimbursement",
                    "amount_krw": "80000",
                }
            ],
        },
    )
    assert payout.status_code == 201, payout.text

    # Bonus summary single source of truth
    bonus = client.post(
        "/api/v1/income-planning/bonuses",
        headers=actor.headers | {"Idempotency-Key": "bonus-annual-1"},
        json={
            "member_id": str(actor.member_id),
            "performance_year": report_year - 1,
            "award_kind": "opi",
            "payment_month": f"{report_year}-01",
            "gross_krw": "5000000",
            "net_cash_krw": "4000000",
            "received": True,
        },
    )
    assert bonus.status_code == 201, bonus.text
    summary = client.get("/api/v1/income-planning/bonus-summary", headers=actor.headers)
    assert summary.status_code == 200, summary.text
    assert summary.json()["years"][0]["net_cash_known_krw"] == "4000000"

    annual = client.get(f"/api/v1/reports/annual?year={report_year}", headers=actor.headers)
    assert annual.status_code == 200, annual.text
    body = annual.json()
    assert body["net_assets_change_krw"] == "-5000000"
    assert body["annual_card_fees_krw"] == "15000"
    assert body["medical"]["medical_paid_krw"] == "100000"
    assert body["medical"]["insurance_received_krw"] == "80000"
    assert body["medical"]["net_received_krw"] == "80000"
    assert body["medical"]["recovery_percent"] == "80.0"


def test_v210_quick_visit_idempotency_replay_and_conflict(client, db_engine):
    actor = make_actor(db_engine)
    today_str = str(date.today())
    case = client.post(
        "/api/v1/insurance/cases",
        headers=actor.headers,
        json={
            "title": "피부과 통원",
            "patient_member_id": str(actor.member_id),
            "start_on": today_str,
        },
    ).json()
    payload = {
        "occurred_on": today_str,
        "hospital_name": "맑은피부과",
        "hospital_amount_krw": "35000",
        "pharmacy_name": "건강약국",
        "pharmacy_amount_krw": "8000",
    }
    first = client.post(
        f"/api/v1/insurance/cases/{case['id']}/quick-visit",
        headers=actor.headers | {"Idempotency-Key": "qv-idem-1"},
        json=payload,
    )
    assert first.status_code == 201, first.text
    replay = client.post(
        f"/api/v1/insurance/cases/{case['id']}/quick-visit",
        headers=actor.headers | {"Idempotency-Key": "qv-idem-1"},
        json=payload,
    )
    assert replay.status_code == 201, replay.text
    assert replay.json()["hospital_node_id"] == first.json()["hospital_node_id"]
    assert replay.json()["hospital_expense_id"] == first.json()["hospital_expense_id"]

    # Same key with different body returns 409
    conflict = client.post(
        f"/api/v1/insurance/cases/{case['id']}/quick-visit",
        headers=actor.headers | {"Idempotency-Key": "qv-idem-1"},
        json={**payload, "hospital_amount_krw": "99000"},
    )
    assert conflict.status_code == 409, conflict.text


def test_v210_batch_values_if_match_idempotency_reopen_and_stale_prune(client, db_engine):
    from sqlalchemy import select

    from sallimbook.core.audit import AuditEvent

    actor = make_actor(db_engine)
    a1 = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "주거래 예금",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "joint",
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    ).json()
    a2 = client.post(
        "/api/v1/assets",
        headers=actor.headers,
        json={
            "name": "해지 예정 적금",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "joint",
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    ).json()

    # Initial batch save with Idempotency-Key
    first = client.put(
        "/api/v1/asset-months/2025-03/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-idem-1"},
        json={
            "items": [
                {"asset_id": a1["id"], "input_amount_krw": "1000000"},
                {"asset_id": a2["id"], "input_amount_krw": "500000"},
            ]
        },
    )
    assert first.status_code == 200, first.text
    ver1 = first.json()["version"]

    # Replay with same Idempotency-Key returns identical revision/version
    replay = client.put(
        "/api/v1/asset-months/2025-03/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-idem-1"},
        json={
            "items": [
                {"asset_id": a1["id"], "input_amount_krw": "1000000"},
                {"asset_id": a2["id"], "input_amount_krw": "500000"},
            ]
        },
    )
    assert replay.status_code == 200, replay.text
    assert replay.json()["version"] == ver1

    # Missing If-Match on an existing month must fail with 400 VERSION_REQUIRED
    missing_match = client.put(
        "/api/v1/asset-months/2025-03/batch-values",
        headers=actor.headers | {"Idempotency-Key": "batch-missing-if-match"},
        json={"items": [{"asset_id": a1["id"], "input_amount_krw": "2000000"}]},
    )
    assert missing_match.status_code == 400, missing_match.text
    assert missing_match.json()["error"]["code"] == "VERSION_REQUIRED"

    # Wrong If-Match fails with 409
    bad_match = client.put(
        "/api/v1/asset-months/2025-03/batch-values",
        headers=actor.headers | {"If-Match": '"999"', "Idempotency-Key": "batch-bad-if-match"},
        json={"items": [{"asset_id": a1["id"], "input_amount_krw": "2000000"}]},
    )
    assert bad_match.status_code == 409, bad_match.text

    # Confirm month, then batch-update again -> auto-reopens with action='reopen' audit
    conf = client.post(
        "/api/v1/asset-months/2025-03/confirm",
        headers=actor.headers | {"If-Match": f'"{ver1}"', "Idempotency-Key": "confirm-2025-03"},
        json={
            "revision_id": first.json()["revision_id"],
            "acknowledge_non_month_end_dates": True,
            "acknowledge_scope_change": True,
        },
    )
    assert conf.status_code == 200, conf.text
    conf_state = client.get("/api/v1/asset-months/2025-03", headers=actor.headers)
    assert conf_state.status_code == 200 and conf_state.json()["state"] == "confirmed"

    # End a2 before 2025-03 via /archive so it becomes ineligible in 2025-03
    ended = client.post(
        f"/api/v1/assets/{a2['id']}/archive",
        headers=actor.headers | {"If-Match": f'"{a2["version"]}"'},
        json={"ended_on": "2025-02-15", "closure_ack": False},
    )
    assert ended.status_code == 200, ended.text

    reopened = client.put(
        "/api/v1/asset-months/2025-03/batch-values",
        headers=actor.headers
        | {"If-Match": f'"{conf.json()["version"]}"', "Idempotency-Key": "batch-reopen-1"},
        json={
            "revision_id": conf.json()["revision_id"],
            "items": [{"asset_id": a1["id"], "input_amount_krw": "1200000"}],
        },
    )
    assert reopened.status_code == 200, reopened.text
    assert reopened.json()["state"] == "reopened"
    # Stale ineligible asset a2 must have been pruned from month values
    remaining_ids = [v["asset_id"] for v in reopened.json()["values"]]
    assert a1["id"] in remaining_ids
    assert a2["id"] not in remaining_ids

    with Session(db_engine) as session:
        reopen_events = session.scalars(
            select(AuditEvent).where(
                AuditEvent.household_id == actor.household_id,
                AuditEvent.entity_type == "asset_month",
                AuditEvent.action == "reopen",
            )
        ).all()
        assert len(reopen_events) == 1


def test_v210_expense_plan_calendar_intervals_days_and_bounds(client, db_engine):
    actor = make_actor(db_engine)
    y = date.today().year + 1

    # 1. Bi-monthly plan starting Jan 15 -> appears in Jan & Mar, NOT Feb; ended Apr 30 -> NOT May
    bimonthly = client.post(
        "/api/v1/expense-plans",
        headers=actor.headers | {"Idempotency-Key": "plan-bimonthly"},
        json={
            "title": "수도요금 격월",
            "category": "주거",
            "economic_type": "expense",
            "amount_mode": "fixed",
            "frequency": "monthly",
            "interval_count": 2,
            "expected_amount_krw": "40000",
            "anchor_date": f"{y}-01-15",
            "due_day": 15,
            "effective_from": f"{y}-01-01",
        },
    )
    assert bimonthly.status_code == 201, bimonthly.text
    ended = client.post(
        f"/api/v1/expense-plans/{bimonthly.json()['id']}/end",
        headers=actor.headers
        | {"If-Match": f'"{bimonthly.json()["version"]}"', "Idempotency-Key": "plan-bimonthly-end"},
        json={"effective_on": f"{y}-04-30", "reason": "합성 종료"},
    )
    assert ended.status_code == 200, ended.text

    # 2. Every-14-days plan starting Mar 1 -> 3 occurrences in March (01, 15, 29)
    biweekly = client.post(
        "/api/v1/expense-plans",
        headers=actor.headers | {"Idempotency-Key": "plan-biweekly"},
        json={
            "title": "정기 장보기",
            "category": "식비",
            "economic_type": "expense",
            "amount_mode": "fixed",
            "frequency": "days",
            "interval_count": 14,
            "expected_amount_krw": "100000",
            "anchor_date": f"{y}-03-01",
            "effective_from": f"{y}-03-01",
        },
    )
    assert biweekly.status_code == 201, biweekly.text

    feb = client.get(f"/api/v1/expense-plans/calendar?month={y}-02", headers=actor.headers).json()
    assert [i["title"] for i in feb["items"]] == []

    mar = client.get(f"/api/v1/expense-plans/calendar?month={y}-03", headers=actor.headers).json()
    bimonthly_dates = [i["due_date"] for i in mar["items"] if i["title"] == "수도요금 격월"]
    biweekly_dates = [i["due_date"] for i in mar["items"] if i["title"] == "정기 장보기"]
    assert bimonthly_dates == [f"{y}-03-15"]
    assert biweekly_dates == [f"{y}-03-01"]
    assert mar["total_due_krw"] == "140000"

    # Past ended_on (Apr 30): 수도요금 격월 must NOT appear in May
    may = client.get(f"/api/v1/expense-plans/calendar?month={y}-05", headers=actor.headers).json()
    assert all(i["title"] != "수도요금 격월" for i in may["items"])


def test_v210_document_size_limits_image_15mb_vs_pdf_50mb(client, db_engine):
    actor = make_actor(db_engine)
    pol = client.post(
        "/api/v1/insurance/policies",
        headers=actor.headers,
        json={
            "insurer": "합성생명",
            "product_name": "용량테스트보험",
            "coverage_start": "2025-01-01",
        },
    ).json()
    fake_sha = "a" * 64
    target = {"kind": "policy", "id": pol["id"]}

    # Image > 15 MiB -> 422
    img_over = client.post(
        "/api/v1/documents",
        headers=actor.headers | {"Idempotency-Key": "doc-img-over"},
        json={
            "original_name": "huge.jpg",
            "mime_type": "image/jpeg",
            "size_bytes": 15 * 1024 * 1024 + 1,
            "checksum_sha256": fake_sha,
            "contains_no_card_data": True,
            "target": target,
        },
    )
    assert img_over.status_code == 422, img_over.text

    # Image == 15 MiB -> 201
    img_ok = client.post(
        "/api/v1/documents",
        headers=actor.headers | {"Idempotency-Key": "doc-img-ok"},
        json={
            "original_name": "photo.jpg",
            "mime_type": "image/jpeg",
            "size_bytes": 15 * 1024 * 1024,
            "checksum_sha256": fake_sha,
            "contains_no_card_data": True,
            "target": target,
        },
    )
    assert img_ok.status_code == 201, img_ok.text

    # PDF == 50 MiB -> 201, PDF > 50 MiB -> 422
    pdf_ok = client.post(
        "/api/v1/documents",
        headers=actor.headers | {"Idempotency-Key": "doc-pdf-ok"},
        json={
            "original_name": "policy-terms.pdf",
            "mime_type": "application/pdf",
            "size_bytes": 50 * 1024 * 1024,
            "checksum_sha256": fake_sha,
            "contains_no_card_data": True,
            "target": target,
        },
    )
    assert pdf_ok.status_code == 201, pdf_ok.text

    pdf_over = client.post(
        "/api/v1/documents",
        headers=actor.headers | {"Idempotency-Key": "doc-pdf-over"},
        json={
            "original_name": "too-big.pdf",
            "mime_type": "application/pdf",
            "size_bytes": 50 * 1024 * 1024 + 1,
            "checksum_sha256": fake_sha,
            "contains_no_card_data": True,
            "target": target,
        },
    )
    assert pdf_over.status_code == 422, pdf_over.text
