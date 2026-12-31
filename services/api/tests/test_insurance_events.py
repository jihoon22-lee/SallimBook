"""Synthetic actual-source, allocation, correction and household boundary regressions."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import event, func, select, text, update
from sqlalchemy.orm import Session
from test_accounts import make_actor
from test_income import (
    CATALOG,
    close_account,
    headers,
    income_payload,
    make_account,
    set_opened_on,
)
from test_insurance_core import case_payload, policy_payload
from test_pagination import api_pages, ids, pairs
from test_recurring import generate, obligation_for, post_rule, settle

from sallimbook.accounts import service as accounts
from sallimbook.accounts.schemas import AccountCreate
from sallimbook.assets import month_service
from sallimbook.assets.month_schemas import MonthDraft, MonthValueUpdate
from sallimbook.cards import service as card_service
from sallimbook.cards.schemas import CardCreate
from sallimbook.cashflow import service as cash
from sallimbook.cashflow.models import CashRecord, CashRecordRevision
from sallimbook.cashflow.recurring_router import router as recurring_router
from sallimbook.cashflow.router import router as income_router
from sallimbook.config import Settings
from sallimbook.core.errors import DomainError
from sallimbook.core.http import install_http_contract
from sallimbook.core.idempotency import IdempotencyRecord
from sallimbook.core.types import MAX_KRW
from sallimbook.insurance import calculations as calc
from sallimbook.insurance import event_service as service
from sallimbook.insurance.event_models import (
    ClaimExpense,
    ClaimRevisionExpense,
    InsuranceClaimRevision,
    InsurancePayout,
    MedicalExpense,
    MedicalExpenseLine,
    MedicalRefund,
    PayoutAllocation,
    PayoutAllocationRevision,
)
from sallimbook.insurance.event_router import router
from sallimbook.insurance.event_schemas import (
    AllocationInput,
    AllocationLinkPatch,
    ClaimPatch,
    ExpenseCreate,
    PayoutCreate,
    RefundCreate,
    ReturnCreate,
)
from sallimbook.insurance.router import router as core_router

BASE = "/api/v1/insurance"
MEDICAL = CATALOG["fixtures"]["medical_case"]


def vector(identifier):
    return next(row for row in CATALOG["vectors"] if row["id"] == identifier)


def fixture_benefit(value):
    # The design fixture predates the generated API's canonical BenefitType='fixed'.
    return "fixed" if value == "fixed_benefit" else value


def actual(amount="100", **changes):
    return {"amount_krw": amount, "occurred_on": "2026-01-31", **changes}


def expense_payload(case_id=None, node_id=None, **changes):
    return actual(case_id=str(case_id or uuid4()), node_id=str(node_id or uuid4()), **changes)


def allocation(case_id, amount="100", **changes):
    return {"case_id": str(case_id), "amount_krw": amount, "benefit_type": "other", **changes}


def payout_payload(case_id=None, **changes):
    return actual(allocations=[allocation(case_id or uuid4())]) | changes


@pytest.mark.parametrize(
    "amount", [0, 100, True, 1.5, "0", "-1", "1.5", "01", "1e3", str(MAX_KRW + 1)]
)
def test_actual_events_reject_non_positive_or_inexact_amounts(amount):
    with pytest.raises(ValidationError):
        ExpenseCreate.model_validate(expense_payload() | {"amount_krw": amount})
    with pytest.raises(ValidationError):
        PayoutCreate.model_validate(payout_payload() | {"amount_krw": amount})


def test_exact_lines_optional_references_and_allocation_sum_and_canonical_benefit():
    assert ExpenseCreate(**expense_payload(gross_medical_krw=None)).gross_medical_krw is None
    assert ExpenseCreate(**expense_payload(gross_medical_krw="0")).gross_medical_krw == "0"
    assert ExpenseCreate(**expense_payload(lines=[])).lines == []
    assert (
        len(ExpenseCreate(**expense_payload(lines=[{"label": "합성", "amount_krw": "100"}])).lines)
        == 1
    )
    with pytest.raises(ValidationError):
        ExpenseCreate(**expense_payload(lines=[{"label": "합성", "amount_krw": "99"}]))
    with pytest.raises(ValidationError):
        PayoutCreate(**payout_payload(allocations=[allocation(uuid4(), "99")]))
    with pytest.raises(ValidationError):
        PayoutCreate(**payout_payload(card_id=uuid4()))
    with pytest.raises(ValidationError):
        AllocationInput(**allocation(uuid4(), benefit_type="fixed_benefit"))
    assert AllocationInput(**allocation(uuid4(), benefit_type="fixed")).benefit_type == "fixed"
    for body in (
        {"amount_krw": "1", "reason": "합성"},
        {"case_id": str(uuid4()), "reason": "합성"},
    ):
        with pytest.raises(ValidationError):
            AllocationLinkPatch.model_validate(body)
    with pytest.raises(ValidationError):
        ClaimPatch(expense_ids=None, reason="합성")


@pytest.mark.parametrize("number", [14, 15, 16])
def test_fixture_insurance_calculations_preserve_original_money(number):
    amounts = {r["id"]: Decimal(r["amount_krw"]) for r in MEDICAL["cash_records"]}
    payments = [
        calc.MedicalPayment(r["cash_record_id"], r["case_id"], amounts[r["cash_record_id"]])
        for r in MEDICAL["expenses"]
    ]
    payouts = [
        calc.Payout(
            p["id"],
            Decimal(p["amount_krw"]),
            tuple(
                calc.Allocation(
                    a["id"],
                    a["case_id"],
                    Decimal(a["amount_krw"]),
                    fixture_benefit(a["benefit_type"]),
                    a["claim_id"],
                )
                for a in p["allocations"]
            ),
        )
        for p in CATALOG["fixtures"]["insurance_receipts"]
    ]
    refund, returned = MEDICAL["refund"], CATALOG["fixtures"]["insurance_return"]
    summary = calc.insurance_summary(
        payments,
        payouts,
        refunds=[
            calc.MedicalRefund(refund["id"], refund["reverses_id"], Decimal(refund["amount_krw"]))
        ]
        if number >= 15
        else [],
        returns=[
            calc.InsuranceReturn(
                returned["id"],
                returned["payout_id"],
                returned["original_allocation_id"],
                Decimal(returned["amount_krw"]),
            )
        ]
        if number >= 16
        else [],
    )
    expected = vector(f"T-{number}")["expected"]
    balance = summary.cases[MEDICAL["case_id"]]
    assert str(balance.net_burden_krw) == expected["net_burden_krw"]
    assert str(balance.net_received_krw) == expected.get(
        "net_received_krw", expected.get("received_krw")
    )
    assert balance.net_fixed_krw == 200000


def test_calculation_rejects_refund_return_overflow_and_deduplicates_source_ids():
    payment = calc.MedicalPayment("m", "case", 100)
    payout = calc.Payout("p", 100, (calc.Allocation("a", "case", 100, "fixed"),))
    assert (
        calc.insurance_summary([payment, payment], [payout, payout]).cases["case"].net_burden_krw
        == 0
    )
    with pytest.raises(ValueError):
        calc.insurance_summary([payment], [], refunds=[calc.MedicalRefund("r", "m", 101)])
    with pytest.raises(ValueError):
        calc.insurance_summary([], [payout], returns=[calc.InsuranceReturn("r", "p", "a", 101)])
    with pytest.raises(ValueError):
        calc.insurance_summary([payment, calc.MedicalPayment("m", "case", 101)], [])


def test_event_contract_returns_immutable_money_references_and_preserves_metadata_boundaries():
    app = FastAPI()
    app.include_router(router)
    document = app.openapi()
    assert sum(len(methods) for methods in document["paths"].values()) == 36
    workspace = document["paths"][BASE + "/cases/{case_id}/workspace"]
    assert set(workspace) == {"get"}
    assert workspace["get"]["operationId"] == "insuranceCaseWorkspace"
    for path, methods in document["paths"].items():
        for method, operation in methods.items():
            if method not in {"post", "patch"}:
                continue
            header = {p["name"]: p for p in operation.get("parameters", []) if p["in"] == "header"}
            names = set(header)
            claim = "/claims" in path
            if path.endswith("/claims") and method == "post":
                # Optional so an older client without a key still creates one claim.
                assert header["Idempotency-Key"]["required"] is False
            else:
                assert ("Idempotency-Key" in names) is not claim
            if "{" in path and not path.endswith("/quick-visit"):
                assert "If-Match" in names
            if not claim and not path.endswith("/quick-visit"):
                status = "201" if method == "post" and not path.endswith("/void") else "200"
                assert operation["responses"][status]["content"]["application/json"]["schema"][
                    "$ref"
                ].endswith("/EventReference")
    fields = document["components"]["schemas"]["AllocationLinkPatch"]["properties"]
    assert set(fields) == {"policy_id", "claim_id", "reason"}


@pytest.fixture
def actors(db_engine):
    first = make_actor(db_engine)
    return first, make_actor(db_engine, first.household_id), make_actor(db_engine)


@pytest.fixture
def app(db_engine):
    app = FastAPI()
    app.state.engine = db_engine
    app.state.settings = Settings(environment="test", _env_file=None)
    install_http_contract(app)
    for item in (core_router, router, income_router, recurring_router):
        app.include_router(item)
    return app


def create_metadata(client, actor, path, body):
    response = client.post(BASE + path, headers=actor.headers, json=body)
    assert response.status_code == 201, response.text
    return response.json()


def new_case(client, actor, **changes):
    return create_metadata(client, actor, "/cases", case_payload(actor, **changes))


def new_node(client, actor, case, **changes):
    return create_metadata(
        client,
        actor,
        f"/cases/{case['id']}/nodes",
        {"kind": "outpatient", "label": "합성 진료", **changes},
    )


def new_policy(client, actor):
    return create_metadata(client, actor, "/policies", policy_payload())


def read(client, actor, path):
    response = client.get(BASE + path, headers=actor.headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def money(client, actor, path, body, *, version=None, key=None, status=201):
    response = client.post(BASE + path, headers=headers(actor, key, version), json=body)
    assert response.status_code == status, response.text
    assert set(response.json()) == {"id", "version"}
    assert response.headers["etag"] == f'"{response.json()["version"]}"'
    return response.json()


def new_expense(client, actor, case, node, amount="100", **changes):
    reference = money(
        client,
        actor,
        "/medical-expenses",
        expense_payload(case["id"], node["id"]) | actual(amount, **changes),
    )
    return read(client, actor, f"/medical-expenses/{reference['id']}")


def new_payout(client, actor, allocations, **changes):
    body = actual(
        str(sum(int(r["amount_krw"]) for r in allocations)), allocations=allocations, **changes
    )
    reference = money(client, actor, "/payouts", body)
    return read(client, actor, f"/payouts/{reference['id']}")


def summary(client, actor, case):
    return read(client, actor, f"/cases/{case['id']}/summary")


def test_claim_balance_counts_only_its_allocations_and_their_returns():
    case_id, claim_id, linked_id = str(uuid4()), str(uuid4()), str(uuid4())
    payout = calc.Payout(
        str(uuid4()),
        1000,
        (
            calc.Allocation(linked_id, case_id, 600, "reimbursement", claim_id),
            calc.Allocation(str(uuid4()), case_id, 400, "other"),
        ),
    )
    returned = calc.InsuranceReturn(str(uuid4()), payout.id, linked_id, 50)
    result = calc.insurance_summary([], [payout], returns=[returned])
    assert result.claims == {claim_id: calc.ClaimBalance(600, 50, 550)}
    assert result.cases[case_id].net_received_krw == 950


@pytest.mark.database
class TestInsuranceEventFixtures:
    def test_t12_to_t16_and_t22_originals_claims_refunds_returns_and_subtrees(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            nodes = {}
            aliases = {
                "procedure_detail": "surgery",
                "followup": "group",
                "followup_1": "follow_up",
                "followup_2": "follow_up",
            }
            for fixture in MEDICAL["nodes"]:
                nodes[fixture["id"]] = new_node(
                    client,
                    actor,
                    case,
                    kind=aliases.get(fixture["kind"], fixture["kind"]),
                    parent_id=nodes[fixture["parent_id"]]["id"] if fixture["parent_id"] else None,
                )
            amounts = {r["id"]: r["amount_krw"] for r in MEDICAL["cash_records"]}
            expenses = {}
            for fixture in MEDICAL["expenses"]:
                lines = [
                    {"label": row["label"], "amount_krw": row["amount_krw"]}
                    for row in MEDICAL["expense_lines"]
                    if row["expense_id"] == fixture["id"]
                ]
                expenses[fixture["id"]] = new_expense(
                    client,
                    actor,
                    case,
                    nodes[fixture["node_id"]],
                    amounts[fixture["cash_record_id"]],
                    lines=lines,
                    gross_medical_krw="1200000" if lines else None,
                    public_coverage_krw="340000" if lines else None,
                )
            assert (
                summary(client, actor, case)["medical_paid_krw"]
                == vector("T-12")["expected"]["medical_total_krw"]
            )
            policies, claims = {}, {}
            for fixture in MEDICAL["claims"]:
                policy = new_policy(client, actor)
                policies[fixture["policy_id"]] = policy
                evidence = [
                    expenses[row["expense_id"]]["id"]
                    for row in MEDICAL["claim_expenses"]
                    if row["claim_id"] == fixture["id"]
                ]
                claims[fixture["id"]] = create_metadata(
                    client,
                    actor,
                    "/claims",
                    {
                        "case_id": case["id"],
                        "policy_id": policy["id"],
                        "expense_ids": evidence,
                        "requested_krw": "860000",
                        "decided_krw": "999999",
                        "claim_state": "decided",
                    },
                )
            assert (
                summary(client, actor, case)["medical_paid_krw"]
                == vector("T-13")["expected"]["medical_total_krw"]
            )
            payouts, bodies = {}, {}
            for index, fixture in enumerate(CATALOG["fixtures"]["insurance_receipts"]):
                body = actual(
                    fixture["amount_krw"],
                    allocations=[
                        {
                            "case_id": case["id"],
                            "policy_id": policies[a["policy_id"]]["id"],
                            "claim_id": None,
                            "benefit_type": fixture_benefit(a["benefit_type"]),
                            "amount_krw": a["amount_krw"],
                        }
                        for a in fixture["allocations"]
                    ],
                )
                key = f"synthetic-fixture-payout-{index}"
                reference = money(client, actor, "/payouts", body, key=key)
                assert money(client, actor, "/payouts", body, key=key) == reference
                payouts[fixture["id"]] = read(client, actor, f"/payouts/{reference['id']}")
                bodies[fixture["id"]] = (body, key, reference)
            before = summary(client, actor, case)
            assert before["net_received_krw"] == vector("T-14")["expected"]["received_krw"]
            assert before["net_burden_krw"] == vector("T-14")["expected"]["net_burden_krw"]
            refund_fixture = MEDICAL["refund"]
            expense = expenses[refund_fixture["expense_id"]]
            money(
                client,
                actor,
                f"/medical-expenses/{expense['id']}/refunds",
                actual(refund_fixture["amount_krw"], reason="합성 병원 환불"),
                version=expense["version"],
            )
            after = summary(client, actor, case)
            assert after["net_medical_krw"] == vector("T-15")["expected"]["net_medical_krw"]
            assert after["net_burden_krw"] == vector("T-15")["expected"]["net_burden_krw"]
            returned_fixture = CATALOG["fixtures"]["insurance_return"]
            payout = payouts[returned_fixture["payout_id"]]
            money(
                client,
                actor,
                f"/payouts/{payout['id']}/returns",
                actual(
                    returned_fixture["amount_krw"],
                    original_allocation_id=payout["allocations"][0]["id"],
                    reason="합성 보험사 반환",
                ),
                version=payout["version"],
            )
            final = summary(client, actor, case)
            assert final["net_received_krw"] == vector("T-16")["expected"]["net_received_krw"]
            assert final["net_burden_krw"] == vector("T-16")["expected"]["net_burden_krw"]
            benefits = {row["benefit_type"]: row for row in final["benefits"]}
            assert benefits["fixed"]["net_received_krw"] == "200000"
            assert benefits["reimbursement"]["net_received_krw"] == "550000"
            for body, key, reference in bodies.values():
                assert money(client, actor, "/payouts", body, key=key) == reference
            inpatient = next(r for r in MEDICAL["nodes"] if r["kind"] == "inpatient")
            subtree = read(
                client, actor, f"/cases/{case['id']}/nodes/{nodes[inpatient['id']]['id']}/summary"
            )
            assert (
                subtree["medical_paid_krw"] == "860000" and subtree["net_medical_krw"] == "850000"
            )
            followup = next(r for r in MEDICAL["nodes"] if r["kind"] == "followup")
            assert (
                read(
                    client,
                    actor,
                    f"/cases/{case['id']}/nodes/{nodes[followup['id']]['id']}/summary",
                )["medical_paid_krw"]
                == "50000"
            )
            income = client.get(
                "/api/v1/income/summary?month=2026-01", headers=actor.headers
            ).json()
            assert income["totals"]["insurance_receipts_krw"] == "800000"
            assert income["totals"]["insurance_returns_krw"] == "50000"
            assert read(client, actor, f"/cases/{case['id']}")["version"] == 1
        with Session(db_engine) as session:
            assert session.scalar(select(func.count()).select_from(MedicalExpense)) == 5
            assert session.scalar(select(func.count()).select_from(MedicalExpenseLine)) == 2
            assert session.scalar(select(func.count()).select_from(ClaimExpense)) == 2
            assert session.scalar(select(func.count()).select_from(InsurancePayout)) == 2
            assert session.scalar(select(func.count()).select_from(CashRecord)) == 9

    def test_t17_negative_burden_and_t18_shared_original_inflow(self, app, actors, db_engine):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)
            data = vector("T-17")
            new_expense(client, actor, case, node, data["inputs"]["medical_krw"])
            new_payout(
                client,
                actor,
                [
                    allocation(
                        case["id"],
                        data["inputs"]["received_krw"],
                        benefit_type=fixture_benefit(data["inputs"]["benefit_type"]),
                    )
                ],
            )
            assert (
                summary(client, actor, case)["net_burden_krw"] == data["expected"]["net_burden_krw"]
            )
            cases = [new_case(client, actor), new_case(client, actor)]
            data = vector("T-18")
            payout = new_payout(
                client,
                actor,
                [
                    allocation(case["id"], item["amount_krw"])
                    for case, item in zip(cases, data["inputs"]["allocations"], strict=True)
                ],
            )
            for case, expected in zip(cases, data["expected"]["case_totals"], strict=True):
                assert summary(client, actor, case)["net_received_krw"] == expected["amount_krw"]
                workspace = client.get(
                    BASE + f"/cases/{case['id']}/workspace", headers=actor.headers
                )
                assert workspace.status_code == 200
                view = workspace.json()
                assert view["case"]["id"] == case["id"]
                listed = view["payouts"]["items"][0]
                assert listed["case_amount_krw"] == expected["amount_krw"]
                assert listed["cash"]["amount_krw"] == data["expected"]["monthly_inflow_krw"]
                assert view["summary"]["insurance_received_krw"] == listed["case_amount_krw"]
                assert (
                    client.get(
                        BASE + f"/cases/{uuid4()}/workspace", headers=actor.headers
                    ).status_code
                    == 404
                )
            listed = client.get("/api/v1/income?month=2026-01", headers=actor.headers).json()[
                "items"
            ]
            assert sum(row["id"] == payout["cash"]["id"] for row in listed) == 1
            assert (
                next(row for row in listed if row["id"] == payout["cash"]["id"])["amount_krw"]
                == data["expected"]["monthly_inflow_krw"]
            )

    def test_t19_mismatch_has_no_partial_sources_or_idempotency_record(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            cases = [new_case(client, actor), new_case(client, actor)]
            data = vector("T-19")
            response = client.post(
                BASE + "/payouts",
                headers=headers(actor, "synthetic-mismatch"),
                json=actual(
                    data["inputs"]["receipt_krw"],
                    allocations=[
                        allocation(case["id"], item["amount_krw"])
                        for case, item in zip(cases, data["inputs"]["allocations"], strict=True)
                    ],
                ),
            )
            assert response.status_code == 422
        with Session(db_engine) as session:
            for model in (
                CashRecord,
                CashRecordRevision,
                InsurancePayout,
                PayoutAllocation,
                IdempotencyRecord,
            ):
                assert session.scalar(select(func.count()).select_from(model)) == 0

    def test_t22_concurrent_replay_returns_same_original_reference_after_void(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        data = vector("T-22")
        with TestClient(app) as client:
            case = new_case(client, actor)
        body = actual(
            data["inputs"]["payout"]["amount_krw"],
            allocations=[allocation(case["id"], data["inputs"]["payout"]["amount_krw"])],
        )
        barrier = Barrier(2)

        def create_once(_):
            with Session(db_engine) as session:
                barrier.wait(timeout=10)
                return service.create_payout(
                    session,
                    actor.principal,
                    PayoutCreate(**body),
                    data["inputs"]["payout"]["idempotency_key"],
                ).model_dump(mode="json")

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(create_once, range(2)))
        assert results[0] == results[1]
        with TestClient(app) as client:
            money(
                client,
                actor,
                f"/payouts/{results[0]['id']}/void",
                {"reason": "합성 오등록"},
                version=1,
                status=200,
            )
            assert (
                money(
                    client, actor, "/payouts", body, key=data["inputs"]["payout"]["idempotency_key"]
                )
                == results[0]
            )
        with Session(db_engine) as session:
            assert (
                session.scalar(select(func.count()).select_from(CashRecord))
                == data["expected"]["cash_record_count"]
            )
            assert (
                session.scalar(select(func.count()).select_from(InsurancePayout))
                == data["expected"]["payout_count"]
            )


@pytest.mark.database
class TestInsuranceEventCorrections:
    def test_expense_claim_filter_is_policy_scoped_and_preserves_one_original(self, app, actors):
        actor, _, foreign = actors
        with TestClient(app) as client:
            case = new_case(client, actor)
            policy, second, hidden = (
                new_policy(client, actor),
                new_policy(client, actor),
                new_policy(client, foreign),
            )
            node = new_node(client, actor, case)
            cited, other = (
                new_expense(client, actor, case, node),
                new_expense(client, actor, case, node),
            )
            for state in ("draft", "withdrawn"):
                create_metadata(
                    client,
                    actor,
                    "/claims",
                    {
                        "case_id": case["id"],
                        "policy_id": policy["id"],
                        "expense_ids": [cited["id"]],
                        "claim_state": state,
                    },
                )
            path = f"/medical-expenses?case_id={case['id']}&claim_policy_id={policy['id']}"
            assert [r["id"] for r in read(client, actor, path + "&claimed=true")["items"]] == [
                cited["id"]
            ]
            assert [r["id"] for r in read(client, actor, path + "&claimed=false")["items"]] == [
                other["id"]
            ]
            second_path = f"/medical-expenses?case_id={case['id']}&claim_policy_id={second['id']}"
            assert read(client, actor, second_path + "&claimed=true")["items"] == []
            assert len(read(client, actor, second_path + "&claimed=false")["items"]) == 2
            create_metadata(
                client,
                actor,
                "/claims",
                {"case_id": case["id"], "policy_id": second["id"], "expense_ids": [cited["id"]]},
            )
            assert read(client, actor, f"/cases/{case['id']}/summary")["medical_paid_krw"] == "200"
            assert (
                client.get(
                    f"{BASE}/medical-expenses?claimed=false", headers=actor.headers
                ).status_code
                == 422
            )
            assert (
                client.get(
                    f"{BASE}/medical-expenses?claim_policy_id={hidden['id']}&claimed=false",
                    headers=actor.headers,
                ).status_code
                == 404
            )
            assert (
                client.get(
                    f"{BASE}/medical-expenses?claim_policy_id={policy['id']}&claimed=true",
                    headers=foreign.headers,
                ).status_code
                == 404
            )

    def test_claims_can_be_listed_by_cited_expense(self, app, actors):
        actor, _, foreign = actors
        with TestClient(app) as client:
            case, policy = new_case(client, actor), new_policy(client, actor)
            node = new_node(client, actor, case)
            cited, other = (
                new_expense(client, actor, case, node),
                new_expense(client, actor, case, node),
            )
            claim = create_metadata(
                client,
                actor,
                "/claims",
                {"case_id": case["id"], "policy_id": policy["id"], "expense_ids": [cited["id"]]},
            )
            create_metadata(
                client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
            )
            found = read(client, actor, f"/claims?case_id={case['id']}&expense_id={cited['id']}")
            assert [row["id"] for row in found["items"]] == [claim["id"]]
            assert read(client, actor, f"/claims?expense_id={other['id']}")["items"] == []
            hidden_case = new_case(client, foreign)
            hidden = new_expense(
                client, foreign, hidden_case, new_node(client, foreign, hidden_case)
            )
            assert (
                client.get(
                    f"{BASE}/claims?expense_id={hidden['id']}", headers=actor.headers
                ).status_code
                == 404
            )

    def test_claim_create_key_replays_the_original_version_once(self, app, actors, db_engine):
        actor, _, foreign = actors
        with TestClient(app) as client:
            case, policy = new_case(client, actor), new_policy(client, actor)
            body = {
                "case_id": case["id"],
                "policy_id": policy["id"],
                "claim_reference": "SYN-CLAIM-1",
                "requested_krw": "1000",
            }
            keyed = {**actor.headers, "Idempotency-Key": "synthetic-claim-create-1"}
            first = client.post(BASE + "/claims", headers=keyed, json=body)
            assert first.status_code == 201, first.text
            claim = first.json()
            again = client.post(BASE + "/claims", headers=keyed, json=body)
            assert again.status_code == 201 and again.json() == claim
            assert again.headers["etag"] == '"1"'
            assert again.headers["location"].endswith(f"/claims/{claim['id']}")
            changed = client.patch(
                f"{BASE}/claims/{claim['id']}",
                headers=headers(actor, version=1),
                json={"requested_krw": "2000", "claim_state": "submitted", "reason": "합성 정정"},
            )
            assert changed.status_code == 200 and changed.json()["version"] == 2
            # A late retry receives the claim as it was created, not the newer edit.
            late = client.post(BASE + "/claims", headers=keyed, json=body)
            assert late.status_code == 201 and late.json() == claim
            assert late.headers["etag"] == '"1"'
            conflict = client.post(
                BASE + "/claims", headers=keyed, json={**body, "requested_krw": "999"}
            )
            assert conflict.status_code == 409
            assert conflict.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
            bad_key = client.post(
                BASE + "/claims", headers={**actor.headers, "Idempotency-Key": "bad key"}, json=body
            )
            assert bad_key.status_code == 400
            hidden = new_policy(client, foreign)
            failed_key = {**actor.headers, "Idempotency-Key": "synthetic-claim-create-2"}
            refused = client.post(
                BASE + "/claims", headers=failed_key, json={**body, "policy_id": hidden["id"]}
            )
            assert refused.status_code == 404
            # Older clients send no key and keep their previous behaviour.
            unkeyed = create_metadata(client, actor, "/claims", body)
            assert unkeyed["id"] != claim["id"]
            listed = read(client, actor, f"/claims?case_id={case['id']}")["items"]
            assert {row["id"] for row in listed} == {claim["id"], unkeyed["id"]}
        with Session(db_engine) as session:
            records = session.scalars(
                select(IdempotencyRecord).where(IdempotencyRecord.actor_id == actor.user_id)
            ).all()
            assert [(r.operation, r.key, r.resource_version) for r in records] == [
                ("insurance.claim.create", "synthetic-claim-create-1", 1)
            ]

    @pytest.mark.parametrize("source", ["refund", "return"])
    def test_return_dated_before_original_is_rejected(self, app, actors, source):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            if source == "refund":
                parent = new_expense(client, actor, case, new_node(client, actor, case))
                create_path, collection = (
                    f"/medical-expenses/{parent['id']}/refunds",
                    "/medical-refunds",
                )
                extra = {}
            else:
                parent = new_payout(client, actor, [allocation(case["id"])])
                create_path, collection = f"/payouts/{parent['id']}/returns", "/returns"
                extra = {"original_allocation_id": parent["allocations"][0]["id"]}
            # The original is dated 2026-01-31.
            early = client.post(
                BASE + create_path,
                headers=headers(actor, version=1),
                json=actual("30", occurred_on="2026-01-30", reason="합성 이른 반환", **extra),
            )
            assert early.status_code == 422, early.text
            assert early.json()["error"]["code"] == "INVALID_REVERSAL"
            assert early.json()["error"]["message"] == "반환일은 원본 날짜보다 빠를 수 없어요."
            first = money(
                client,
                actor,
                create_path,
                actual("30", reason="합성 당일 반환", **extra),
                version=1,
            )
            # A correction is held to the same rule.
            corrected = client.post(
                BASE + f"{collection}/{first['id']}/correct",
                headers=headers(actor, version=1),
                json=actual("30", occurred_on="2026-01-30", reason="합성 날짜 정정", **extra),
            )
            assert corrected.status_code == 422, corrected.text
            assert corrected.json()["error"]["code"] == "INVALID_REVERSAL"
            money(
                client,
                actor,
                f"{collection}/{first['id']}/correct",
                actual("30", occurred_on="2026-01-31", reason="합성 날짜 확인", **extra),
                version=1,
            )

    @pytest.mark.parametrize("source", ["refund", "return"])
    def test_reversal_correction_keeps_its_original_reason(self, app, actors, source):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            if source == "refund":
                parent = new_expense(client, actor, case, new_node(client, actor, case))
                create_path = f"/medical-expenses/{parent['id']}/refunds"
                collection, body = "/medical-refunds", actual("30", reason="합성 본인부담 환불")
            else:
                parent = new_payout(client, actor, [allocation(case["id"])])
                create_path, collection = f"/payouts/{parent['id']}/returns", "/returns"
                body = actual(
                    "30",
                    original_allocation_id=parent["allocations"][0]["id"],
                    reason="합성 중복 수령 반환",
                )
            first = money(client, actor, create_path, body, version=1)
            replacement = money(
                client,
                actor,
                f"{collection}/{first['id']}/correct",
                body | {"amount_krw": "20", "reason": "합성 금액 오타 정정"},
                version=1,
            )
            corrected = read(client, actor, f"{collection}/{replacement['id']}")
            assert corrected["reason"] == body["reason"]
            voided = read(client, actor, f"{collection}/{first['id']}/history")["items"][0]
            assert voided["state"] == "void" and voided["reason"] == "합성 금액 오타 정정"
            created = read(client, actor, f"{collection}/{replacement['id']}/history")["items"][0]
            assert created["reason"] == "합성 금액 오타 정정"

    @pytest.mark.parametrize("source", ["expense", "refund", "payout", "return"])
    def test_correction_keeps_a_link_that_closed_after_the_original(
        self, app, actors, db_engine, source
    ):
        actor = actors[0]
        account = make_account(db_engine, actor)
        linked = {"account_id": str(account.id), "occurred_on": "2026-01-20"}
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)
            if source == "expense":
                collection = "/medical-expenses"
                body = expense_payload(case["id"], node["id"]) | actual(**linked)
                first = money(client, actor, collection, body)
            elif source == "refund":
                parent = new_expense(client, actor, case, node, occurred_on="2026-01-10")
                collection = "/medical-refunds"
                body = actual("30", reason="합성 환불", **linked)
                first = money(
                    client, actor, f"/medical-expenses/{parent['id']}/refunds", body, version=1
                )
            elif source == "payout":
                collection = "/payouts"
                body = actual(allocations=[allocation(case["id"])], **linked)
                first = money(client, actor, collection, body)
            else:
                parent = new_payout(
                    client, actor, [allocation(case["id"])], occurred_on="2026-01-10"
                )
                collection = "/returns"
                body = actual(
                    "30",
                    original_allocation_id=parent["allocations"][0]["id"],
                    reason="합성 반환",
                    **linked,
                )
                first = money(client, actor, f"/payouts/{parent['id']}/returns", body, version=1)
            close_account(db_engine, actor, account, "2026-01-25")
            fixed = body | {"occurred_on": "2026-01-31", "reason": "합성 날짜 정정"}
            replacement = money(
                client, actor, f"{collection}/{first['id']}/correct", fixed, version=1
            )
            corrected = read(client, actor, f"{collection}/{replacement['id']}")
            assert corrected["cash"]["account_id"] == str(account.id)
            assert corrected["cash"]["occurred_on"] == "2026-01-31"
            if source == "expense":
                # A new fact on the closed account still has to be dated on or before its end.
                late = client.post(
                    BASE + collection,
                    headers=headers(actor),
                    json=body | {"occurred_on": "2026-01-26"},
                )
                assert late.status_code == 422
                assert late.json()["error"]["code"] == "ACCOUNT_UNAVAILABLE"
                money(client, actor, collection, body | {"occurred_on": "2026-01-25"})

    def test_record_dated_before_card_or_account_start_is_rejected(self, app, actors, db_engine):
        actor = actors[0]
        with Session(db_engine) as session:
            account = accounts.create_account(
                session,
                actor.principal,
                AccountCreate(
                    institution_name="합성 시작 기관",
                    account_type="checking",
                    opened_on="2026-01-15",
                    asset={
                        "name": "합성 시작 자산",
                        "kind": "asset",
                        "category": "financial",
                        "ownership_kind": "joint",
                        "amount_basis": "owned",
                        "started_on": "2025-01-01",
                    },
                ),
                None,
            )
            card = card_service.create_card(
                session,
                actor.principal,
                CardCreate(
                    owner_member_id=actor.member_id,
                    issuer_name="합성 카드사",
                    product_name="합성 시작 카드",
                    card_type="credit",
                    started_on="2026-01-20",
                ),
            )
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)

            def create(link, day):
                return client.post(
                    BASE + "/medical-expenses",
                    headers=headers(actor),
                    json=expense_payload(case["id"], node["id"])
                    | actual("100", occurred_on=day, **link),
                )

            for link, start, code in (
                ({"account_id": str(account.id)}, "2026-01-15", "ACCOUNT_UNAVAILABLE"),
                ({"card_id": str(card.id)}, "2026-01-20", "CARD_UNAVAILABLE"),
            ):
                day = date.fromisoformat(start)
                early = create(link, (day - timedelta(days=1)).isoformat())
                assert early.status_code == 422, early.text
                assert early.json()["error"]["code"] == code
                created = create(link, start)
                assert created.status_code == 201, created.text
                # A correction cannot move a record in front of the start either.
                moved = client.post(
                    BASE + f"/medical-expenses/{created.json()['id']}/correct",
                    headers=headers(actor, version=1),
                    json=expense_payload(case["id"], node["id"])
                    | actual(
                        "100",
                        occurred_on=(day - timedelta(days=1)).isoformat(),
                        reason="합성 날짜 정정",
                        **link,
                    ),
                )
                assert moved.status_code == 422, moved.text
                assert moved.json()["error"]["code"] == code

    def test_correcting_a_record_that_already_precedes_the_start_keeps_its_standing(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        account = make_account(db_engine, actor)
        linked = {"account_id": str(account.id)}
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)

            def spend(day):
                return money(
                    client,
                    actor,
                    "/medical-expenses",
                    expense_payload(case["id"], node["id"])
                    | actual("100", occurred_on=day, **linked),
                )

            old, new = spend("2026-01-10"), spend("2026-02-10")
            # Opening dates were never checked before, so the old expense predates the start.
            set_opened_on(db_engine, account, "2026-02-01")

            def correct(record, day, amount="90"):
                return client.post(
                    BASE + f"/medical-expenses/{record['id']}/correct",
                    headers=headers(actor, version=record["version"]),
                    json=expense_payload(case["id"], node["id"])
                    | actual(amount, occurred_on=day, reason="합성 정정", **linked),
                )

            # Staying linked, the old record may be corrected and keep a date before the start.
            same_day = correct(old, "2026-01-10")
            assert same_day.status_code == 201, same_day.text
            earlier = correct(same_day.json(), "2026-01-05", "80")
            assert earlier.status_code == 201, earlier.text
            # A record dated on or after the start cannot be moved in front of it.
            moved = correct(new, "2026-01-31")
            assert moved.status_code == 422, moved.text
            assert moved.json()["error"]["code"] == "ACCOUNT_UNAVAILABLE"
            assert correct(new, "2026-02-01").status_code == 201

    def test_insurance_child_lists_have_stable_order(self, app, actors, db_engine):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)
            # Receipt lines come back in the order they were entered.
            labels = [f"합성 항목 {n}" for n in (4, 1, 5, 2, 6, 3)]
            expense = new_expense(
                client,
                actor,
                case,
                node,
                "60",
                lines=[{"label": label, "amount_krw": "10"} for label in labels],
            )
            assert [line["label"] for line in expense["lines"]] == labels
            assert [
                line["label"]
                for line in read(client, actor, f"/medical-expenses/{expense['id']}")["lines"]
            ] == labels
            # Payout allocations follow their creation time, then their id.
            cases = [new_case(client, actor) for _ in range(3)]
            payout = new_payout(
                client, actor, [allocation(c["id"], str(10 * (n + 1))) for n, c in enumerate(cases)]
            )
            by_case = {row["case_id"]: row["id"] for row in payout["allocations"]}
            expected = [by_case[cases[n]["id"]] for n in (2, 0, 1)]
            with Session(db_engine) as session:
                # The isolated test schema may lift the immutability trigger to backdate rows.
                session.execute(
                    text(
                        "ALTER TABLE payout_allocations "
                        "DISABLE TRIGGER payout_allocations_source_immutable"
                    )
                )
                for rank, allocation_id in enumerate(expected):
                    session.execute(
                        update(PayoutAllocation)
                        .where(PayoutAllocation.id == UUID(allocation_id))
                        .values(created_at=datetime(2026, 1, 1 + rank, tzinfo=UTC))
                    )
                session.commit()
            listed = read(client, actor, f"/payouts/{payout['id']}")["allocations"]
            assert [row["id"] for row in listed] == expected
            # Claim evidence is listed by expense id, whatever order the claim cited them in.
            policy = new_policy(client, actor)
            cited = [new_expense(client, actor, case, node)["id"] for _ in range(3)]
            claim = create_metadata(
                client,
                actor,
                "/claims",
                {
                    "case_id": case["id"],
                    "policy_id": policy["id"],
                    "expense_ids": list(reversed(sorted(cited))),
                },
            )
            assert claim["expense_ids"] == sorted(cited)
            assert read(client, actor, f"/claims/{claim['id']}")["expense_ids"] == sorted(cited)

    def test_future_claim_date_is_rejected(self, app, actors, monkeypatch):
        actor = actors[0]
        # 00:30 on 2026-02-01 in Seoul is still 2026-01-31 in UTC: the claim date is judged
        # on the Seoul day, and a frozen clock cannot straddle midnight mid-test.
        monkeypatch.setattr(service, "utcnow", lambda: datetime(2026, 1, 31, 15, 30, tzinfo=UTC))
        today, tomorrow = "2026-02-01", "2026-02-02"
        with TestClient(app) as client:
            case, policy = new_case(client, actor), new_policy(client, actor)
            body = {"case_id": case["id"], "policy_id": policy["id"]}
            future = client.post(
                BASE + "/claims", headers=headers(actor), json=body | {"submitted_on": tomorrow}
            )
            assert future.status_code == 422, future.text
            assert future.json()["error"]["code"] == "INVALID_SUBMISSION_DATE"
            claim = create_metadata(client, actor, "/claims", body | {"submitted_on": today})
            moved = client.patch(
                BASE + f"/claims/{claim['id']}",
                headers=headers(actor, version=1),
                json={"submitted_on": tomorrow, "reason": "합성 날짜 정정"},
            )
            assert moved.status_code == 422, moved.text
            assert moved.json()["error"]["code"] == "INVALID_SUBMISSION_DATE"

    def test_claim_evidence_must_be_explicitly_unlinked_before_expense_void(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)
            expense = new_expense(client, actor, case, node)
            policy = new_policy(client, actor)
            claim = create_metadata(
                client,
                actor,
                "/claims",
                {"case_id": case["id"], "policy_id": policy["id"], "expense_ids": [expense["id"]]},
            )
            path = f"/medical-expenses/{expense['id']}"
            rejected = client.post(
                BASE + path + "/void",
                headers=headers(actor, version=1),
                json={"reason": "합성 오등록"},
            )
            assert (
                rejected.status_code == 409
                and rejected.json()["error"]["code"] == "MEDICAL_EXPENSE_IN_CLAIM"
            )
            changed = client.patch(
                f"{BASE}/claims/{claim['id']}",
                headers=headers(actor, version=1),
                json={"expense_ids": [], "claim_state": "withdrawn", "reason": "합성 근거 정정"},
            )
            assert changed.status_code == 200 and changed.json()["expense_ids"] == []
            money(client, actor, path + "/void", {"reason": "합성 오등록"}, version=1, status=200)
            assert read(client, actor, path)["cash"]["state"] == "void"
            history = read(client, actor, f"/claims/{claim['id']}/history")["items"]
            assert history[0]["expense_ids"] == [] and history[1]["expense_ids"] == [expense["id"]]
            assert summary(client, actor, case)["medical_paid_krw"] == "0"
            invalid = client.patch(
                f"{BASE}/claims/{claim['id']}",
                headers=headers(actor, version=2),
                json={"expense_ids": [expense["id"]], "reason": "합성 무효비용 재연결"},
            )
            assert invalid.status_code == 422
        with Session(db_engine) as session:
            assert session.scalar(select(func.count()).select_from(ClaimExpense)) == 0
            assert session.scalar(select(func.count()).select_from(ClaimRevisionExpense)) == 1
            assert session.scalar(select(func.count()).select_from(InsuranceClaimRevision)) == 2

    @pytest.mark.parametrize("source", ["expense", "payout"])
    def test_atomic_correction_rolls_back_failed_replacement_and_keeps_old_cash_history(
        self, app, actors, db_engine, source
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)
            if source == "expense":
                original = new_expense(client, actor, case, node)
                base = "/medical-expenses"
                valid = expense_payload(case["id"], node["id"]) | actual(
                    "200", reason="합성 비용 정정"
                )
                invalid = valid | {"node_id": str(uuid4())}
            else:
                original = new_payout(client, actor, [allocation(case["id"])])
                base = "/payouts"
                valid = actual(
                    "200", allocations=[allocation(case["id"], "200")], reason="합성 지급 정정"
                )
                invalid = valid | {"allocations": [allocation(uuid4(), "200")]}
            path = f"{base}/{original['id']}"
            failed = client.post(
                BASE + path + "/correct",
                headers=headers(actor, "synthetic-correction", 1),
                json=invalid,
            )
            assert failed.status_code == 404
            still = read(client, actor, path)
            assert still["cash"]["state"] == "active" and still["version"] == 1
            result = money(
                client, actor, path + "/correct", valid, version=1, key="synthetic-correction"
            )
            assert (
                money(
                    client, actor, path + "/correct", valid, version=1, key="synthetic-correction"
                )
                == result
            )
            replacement = read(client, actor, f"{base}/{result['id']}")
            assert replacement["correction_of_id"] == original["id"]
            assert (
                replacement["cash"]["amount_krw"] == "200"
                and replacement["cash"]["state"] == "active"
            )
            history = read(client, actor, path + "/history")["items"]
            assert [r["state"] for r in history] == ["void", "active"]
            assert all(r["amount_krw"] == "100" for r in history)
            assert history[0]["reason"] == valid["reason"]
        with Session(db_engine) as session:
            assert session.scalar(select(func.count()).select_from(CashRecord)) == 2
            assert session.scalar(select(func.count()).select_from(CashRecordRevision)) == 3
            assert session.scalar(select(func.count()).select_from(IdempotencyRecord)) == 2

    @pytest.mark.parametrize("source", ["refund", "return"])
    def test_reversal_correction_void_and_parent_guard(self, app, actors, db_engine, source):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            if source == "refund":
                parent = new_expense(client, actor, case, new_node(client, actor, case))
                parent_path, collection = f"/medical-expenses/{parent['id']}", "/medical-refunds"
                create_path = parent_path + "/refunds"
                body = actual("30", reason="합성 환불")
            else:
                parent = new_payout(client, actor, [allocation(case["id"])])
                parent_path, collection = f"/payouts/{parent['id']}", "/returns"
                create_path = parent_path + "/returns"
                body = actual(
                    "30", original_allocation_id=parent["allocations"][0]["id"], reason="합성 반환"
                )
            first = money(client, actor, create_path, body, version=1)
            rejected = client.post(
                BASE + parent_path + "/void",
                headers=headers(actor, version=2),
                json={"reason": "합성 취소"},
            )
            assert rejected.status_code == 409
            replacement = money(
                client,
                actor,
                f"{collection}/{first['id']}/correct",
                body | {"amount_krw": "20", "reason": "합성 반환금 정정"},
                version=1,
            )
            corrected = read(client, actor, f"{collection}/{replacement['id']}")
            assert (
                corrected["correction_of_id"] == first["id"]
                and corrected["cash"]["amount_krw"] == "20"
            )
            assert read(client, actor, f"{collection}/{first['id']}")["cash"]["state"] == "void"
            totals = summary(client, actor, case)
            assert (
                totals["medical_refunded_krw" if source == "refund" else "insurance_returned_krw"]
                == "20"
            )
            money(
                client,
                actor,
                f"{collection}/{replacement['id']}/void",
                {"reason": "합성 전체 오등록"},
                version=1,
                status=200,
            )
            current = read(client, actor, parent_path)
            money(
                client,
                actor,
                parent_path + "/void",
                {"reason": "합성 원본 오등록"},
                version=current["version"],
                status=200,
            )
            assert summary(client, actor, case)["net_burden_krw"] == "0"
        with Session(db_engine) as session:
            assert session.scalar(select(func.count()).select_from(CashRecord)) == 3

    @pytest.mark.parametrize("status", ["ended", "lapsed"])
    def test_inactive_policy_accepts_late_claim_and_direct_allocation(self, app, actors, status):
        actor, _, foreign = actors
        with TestClient(app) as client:
            case, policy = new_case(client, actor), new_policy(client, actor)
            changed = client.patch(
                f"{BASE}/policies/{policy['id']}",
                headers=headers(actor, version=1),
                json={"status": status},
            )
            assert changed.status_code == 200
            claim = create_metadata(
                client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
            )
            assert claim["policy_id"] == policy["id"]
            direct = new_payout(client, actor, [allocation(case["id"], policy_id=policy["id"])])
            assert direct["allocations"][0]["policy_id"] == policy["id"]
            assert direct["allocations"][0]["claim_id"] is None
            loose = new_payout(client, actor, [allocation(case["id"])])
            linked = client.patch(
                f"{BASE}/payout-allocations/{loose['allocations'][0]['id']}",
                headers=headers(actor, version=1),
                json={"policy_id": policy["id"], "reason": "합성 종료 계약 연결"},
            )
            assert linked.status_code == 200
            other = new_policy(client, foreign)
            assert (
                client.post(
                    BASE + "/claims",
                    headers=actor.headers,
                    json={"case_id": case["id"], "policy_id": other["id"]},
                ).status_code
                == 404
            )
            assert (
                client.post(
                    BASE + "/payouts",
                    headers=headers(actor),
                    json=actual(allocations=[allocation(case["id"], policy_id=other["id"])]),
                ).status_code
                == 404
            )

    def test_direct_receipt_later_claim_link_has_history_and_no_second_cash(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case, policy = new_case(client, actor), new_policy(client, actor)
            claim = create_metadata(
                client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
            )
            payout = new_payout(client, actor, [allocation(case["id"], benefit_type="fixed")])
            allocated = payout["allocations"][0]
            ended = client.patch(
                f"{BASE}/policies/{policy['id']}",
                headers=headers(actor, version=1),
                json={"status": "ended"},
            )
            assert ended.status_code == 200
            path = f"{BASE}/payout-allocations/{allocated['id']}"
            body = {
                "policy_id": policy["id"],
                "claim_id": claim["id"],
                "reason": "합성 접수번호 확인",
            }
            first = client.patch(path, headers=headers(actor, "synthetic-later-link", 1), json=body)
            assert first.status_code == 200 and first.json()["version"] == 2
            assert (
                client.patch(
                    path, headers=headers(actor, "synthetic-later-link", 1), json=body
                ).json()
                == first.json()
            )
            history = read(client, actor, f"/payout-allocations/{allocated['id']}/history")["items"]
            assert history[0]["claim_id"] == claim["id"] and history[1]["claim_id"] is None
            late = new_payout(
                client,
                actor,
                [allocation(case["id"], policy_id=policy["id"], claim_id=claim["id"])],
            )
            assert late["cash"]["state"] == "active"
            assert summary(client, actor, case)["insurance_received_krw"] == "200"
            assert (
                client.patch(
                    path,
                    headers=headers(actor, version=2),
                    json={"amount_krw": "999", "reason": "합성"},
                ).status_code
                == 422
            )
        with Session(db_engine) as session:
            assert session.scalar(select(func.count()).select_from(CashRecord)) == 2
            assert session.scalar(select(func.count()).select_from(PayoutAllocationRevision)) == 3

    def test_prescription_expense_and_later_kind_change_remain_forbidden(self, app, actors):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            prescription = new_node(client, actor, case, kind="prescription")
            rejected = client.post(
                BASE + "/medical-expenses",
                headers=headers(actor),
                json=expense_payload(case["id"], prescription["id"]),
            )
            assert rejected.status_code == 422
            node = new_node(client, actor, case)
            expense = new_expense(client, actor, case, node)
            node_path = f"{BASE}/cases/{case['id']}/nodes/{node['id']}"
            assert (
                client.patch(
                    node_path, headers=headers(actor, version=1), json={"kind": "prescription"}
                ).status_code
                == 409
            )
            assert client.delete(node_path, headers=headers(actor, version=1)).status_code == 409
            money(
                client,
                actor,
                f"/medical-expenses/{expense['id']}/void",
                {"reason": "합성 오등록"},
                version=1,
                status=200,
            )
            assert (
                client.patch(
                    node_path, headers=headers(actor, version=1), json={"kind": "prescription"}
                ).status_code
                == 409
            )

    def test_payout_filters_must_match_one_allocation(self, app, actors):
        actor = actors[0]
        with TestClient(app) as client:
            cases, policies = (
                [new_case(client, actor) for _ in range(2)],
                [new_policy(client, actor) for _ in range(2)],
            )
            claims = [
                create_metadata(
                    client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
                )
                for case, policy in zip(cases, policies, strict=True)
            ]
            payout = new_payout(
                client,
                actor,
                [
                    allocation(
                        cases[i]["id"], policy_id=policies[i]["id"], claim_id=claims[i]["id"]
                    )
                    for i in range(2)
                ],
            )
            matching = read(
                client,
                actor,
                f"/payouts?case_id={cases[0]['id']}&policy_id={policies[0]['id']}&claim_id={claims[0]['id']}",
            )
            assert [row["id"] for row in matching["items"]] == [payout["id"]]
            for filters in (
                f"case_id={cases[0]['id']}&policy_id={policies[1]['id']}",
                f"policy_id={policies[0]['id']}&claim_id={claims[1]['id']}",
            ):
                assert read(client, actor, "/payouts?" + filters)["items"] == []

    def test_payouts_name_each_case_once_in_lists_and_detail(self, app, actors):
        actor = actors[0]
        with TestClient(app) as client:
            later = new_case(client, actor, title="합성 나중 사건", start_on="2026-02-01")
            first = new_case(client, actor, title="합성 먼저 사건", start_on="2026-01-01")
            payout = new_payout(
                client,
                actor,
                [
                    allocation(later["id"], "300"),
                    allocation(first["id"], "200"),
                    allocation(later["id"], "100", benefit_type="fixed"),
                ],
            )
            single = new_payout(client, actor, [allocation(later["id"], "50")])
            both = [
                {"id": first["id"], "title": "합성 먼저 사건"},
                {"id": later["id"], "title": "합성 나중 사건"},
            ]
            assert payout["cases"] == both
            # A case filter picks the payouts, not which of their cases are named.
            for query in ("", f"?case_id={later['id']}"):
                listed = read(client, actor, "/payouts" + query)["items"]
                assert {row["id"]: row["cases"] for row in listed} == {
                    payout["id"]: both,
                    single["id"]: both[1:],
                }

    def test_receipts_say_what_came_back_and_whether_a_claim_still_cites_them(self, app, actors):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            node = new_node(client, actor, case)
            shared, spare = (new_expense(client, actor, case, node, "1000") for _ in range(2))
            path = f"/medical-expenses/{shared['id']}/refunds"
            money(client, actor, path, actual("200", reason="합성 환불"), version=1)
            mistake = money(client, actor, path, actual("300", reason="합성 환불"), version=2)
            money(
                client,
                actor,
                f"/medical-refunds/{mistake['id']}/void",
                {"reason": "합성 오등록"},
                version=1,
                status=200,
            )

            def claim():
                return create_metadata(
                    client,
                    actor,
                    "/claims",
                    {
                        "case_id": case["id"],
                        "policy_id": new_policy(client, actor)["id"],
                        "expense_ids": [shared["id"]],
                    },
                )

            def withdraw(row):
                response = client.patch(
                    f"{BASE}/claims/{row['id']}",
                    headers=headers(actor, version=row["version"]),
                    json={"claim_state": "withdrawn"},
                )
                assert response.status_code == 200, response.text

            def receipts():
                rows = read(client, actor, f"/medical-expenses?case_id={case['id']}")["items"]
                assert (
                    rows
                    == read(client, actor, f"/cases/{case['id']}/workspace")["expenses"]["items"]
                )
                for row in rows:
                    detail = read(client, actor, f"/medical-expenses/{row['id']}")
                    assert (detail["refunded_krw"], detail["claimed"]) == (
                        row["refunded_krw"],
                        row["claimed"],
                    )
                left = read(client, actor, "/cases")["items"][0]["follow_up"]
                assert left["unlinked_expense_count"] == sum(not row["claimed"] for row in rows)
                return {row["id"]: (row["refunded_krw"], row["claimed"]) for row in rows}

            # Two claims for one receipt do not hide that the other one was never claimed.
            claims = [claim(), claim()]
            assert receipts() == {shared["id"]: ("200", True), spare["id"]: ("0", False)}
            withdraw(claims[0])
            assert receipts()[shared["id"]] == ("200", True)
            withdraw(claims[1])
            assert receipts()[shared["id"]] == ("200", False)

    def test_payouts_say_the_share_of_a_claim_and_what_went_back(self, app, actors):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            claims = [
                create_metadata(
                    client,
                    actor,
                    "/claims",
                    {"case_id": case["id"], "policy_id": new_policy(client, actor)["id"]},
                )
                for _ in range(2)
            ]

            def share(claim, amount, **changes):
                return allocation(
                    case["id"],
                    amount,
                    claim_id=claim["id"],
                    policy_id=claim["policy_id"],
                    **changes,
                )

            payout = new_payout(
                client,
                actor,
                [
                    share(claims[0], "500"),
                    share(claims[1], "300"),
                    share(claims[0], "100", benefit_type="fixed"),
                ],
            )
            path = f"/payouts/{payout['id']}/returns"

            def give_back(amount, version, **changes):
                body = actual(
                    amount,
                    original_allocation_id=payout["allocations"][0]["id"],
                    reason="합성 반환",
                    **changes,
                )
                return money(client, actor, path, body, version=version)

            kept = give_back("50", 1, occurred_on="2026-03-02")
            mistake = give_back("70", 2)
            money(
                client,
                actor,
                f"/returns/{mistake['id']}/void",
                {"reason": "합성 오등록"},
                version=1,
                status=200,
            )
            returned = [{"id": kept["id"], "occurred_on": "2026-03-02", "amount_krw": "50"}]
            assert read(client, actor, f"/payouts/{payout['id']}")["returns"] == returned

            def listed(query):
                (row,) = read(client, actor, "/payouts" + query)["items"]
                assert (row["cash"]["amount_krw"], row["returns"]) == ("900", returned)
                return row["case_amount_krw"], row["claim_amount_krw"]

            assert listed("") == (None, None)
            assert listed(f"?case_id={case['id']}") == ("900", None)
            assert listed(f"?claim_id={claims[0]['id']}") == (None, "600")
            assert listed(f"?case_id={case['id']}&claim_id={claims[1]['id']}") == ("900", "300")


@pytest.mark.database
class TestInsuranceEventBoundaries:
    def test_event_lists_follow_cash_dates_then_entry_order_across_pages(self, app, actors):
        actor = actors[0]
        days = ["2026-02-02", "2026-02-01", "2026-02-02", "2026-02-03", "2026-02-01"]
        by_date = (3, 2, 0, 4, 1)
        with TestClient(app) as client:
            case, other_case = new_case(client, actor), new_case(client, actor)
            policy = new_policy(client, actor)
            node, other_node = new_node(client, actor, case), new_node(client, actor, case)
            expenses = [new_expense(client, actor, case, node, occurred_on=d)["id"] for d in days]
            payouts = [
                new_payout(client, actor, [allocation(case["id"])], occurred_on=d)["id"]
                for d in days
            ]
            claims = [
                create_metadata(
                    client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
                )["id"]
                for _ in days
            ]
            source = new_expense(client, actor, case, other_node, "500", occurred_on="2026-01-31")
            paid = new_payout(
                client, actor, [allocation(other_case["id"], "500")], occurred_on="2026-01-31"
            )
            expense_path = f"/medical-expenses/{source['id']}"
            payout_path = f"/payouts/{paid['id']}"
            refunds, returns = [], []
            for day in days:
                body = actual("100", occurred_on=day, reason="합성 환불")
                version = read(client, actor, expense_path)["version"]
                refunds.append(
                    money(client, actor, expense_path + "/refunds", body, version=version)
                )
                body = actual(
                    "100",
                    occurred_on=day,
                    original_allocation_id=paid["allocations"][0]["id"],
                    reason="합성 반환",
                )
                version = read(client, actor, payout_path)["version"]
                returns.append(
                    money(client, actor, payout_path + "/returns", body, version=version)
                )
            for path, params, rows in (
                ("/medical-expenses", {"node_id": node["id"]}, expenses),
                ("/medical-expenses", {"node_id": node["id"], "state": "active"}, expenses),
                ("/payouts", {"case_id": case["id"]}, payouts),
                ("/payouts", {"case_id": case["id"], "state": "active"}, payouts),
                (expense_path + "/refunds", {}, [row["id"] for row in refunds]),
                (payout_path + "/returns", {}, [row["id"] for row in returns]),
            ):
                pages = api_pages(client, actor, BASE + path, **params)
                assert ids(pages) == pairs([rows[i] for i in by_date]), (path, params)
            claimed = api_pages(client, actor, BASE + "/claims", case_id=case["id"])
            assert ids(claimed) == pairs(claims[::-1])

    def test_claim_detail_counts_only_its_own_allocations_and_returns(self, app, actors, db_engine):
        actor = actors[0]
        with TestClient(app) as client:
            case, other, policy = (
                new_case(client, actor),
                new_case(client, actor),
                new_policy(client, actor),
            )
            claim = create_metadata(
                client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
            )
            assert (claim["received_krw"], claim["returned_krw"], claim["net_received_krw"]) == (
                "0",
                "0",
                "0",
            )
            deposit = new_payout(
                client,
                actor,
                [
                    allocation(case["id"], "600", policy_id=policy["id"], claim_id=claim["id"]),
                    allocation(case["id"], "100"),
                    allocation(other["id"], "300"),
                ],
            )
            linked = next(row for row in deposit["allocations"] if row["claim_id"] == claim["id"])
            money(
                client,
                actor,
                f"/payouts/{deposit['id']}/returns",
                actual("50", original_allocation_id=linked["id"], reason="합성 일부 반환"),
                version=1,
            )
            detail = read(client, actor, f"/claims/{claim['id']}")
            assert (detail["received_krw"], detail["returned_krw"], detail["net_received_krw"]) == (
                "600",
                "50",
                "550",
            )
            listed = read(client, actor, f"/claims?case_id={case['id']}")["items"][0]
            assert (listed["received_krw"], listed["returned_krw"], listed["net_received_krw"]) == (
                "600",
                "50",
                "550",
            )
            assert "expense_ids" not in listed

            # Adding claims does not multiply reads or spread one deposit across claims.
            for target in (case, other):
                create_metadata(
                    client,
                    actor,
                    "/claims",
                    {
                        "case_id": target["id"],
                        "policy_id": policy["id"],
                        "claim_state": "documents_required",
                    },
                )

            def counted(limit):
                queries = []

                def capture(conn, cursor, statement, *args):
                    if statement.startswith("SELECT"):
                        queries.append(statement)

                event.listen(db_engine, "before_cursor_execute", capture)
                try:
                    items = read(client, actor, f"/claims?limit={limit}")["items"]
                finally:
                    event.remove(db_engine, "before_cursor_execute", capture)
                return items, len(queries)

            all_claims, many = counted(50)
            _, one = counted(1)
            assert many == one
            assert len(all_claims) == 3
            assert sum(int(row["received_krw"]) for row in all_claims) == 600
            assert sum(int(row["returned_krw"]) for row in all_claims) == 50
            tasks = read(client, actor, "/claims?claim_state=documents_required")["items"]
            assert len(tasks) == 2
            assert all(row["received_krw"] == "0" for row in tasks)

    def test_case_list_shows_each_case_net_burden_with_constant_queries(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            first, second, empty = (new_case(client, actor) for _ in range(3))
            new_expense(client, actor, first, new_node(client, actor, first), "1000")
            new_expense(client, actor, second, new_node(client, actor, second), "500")
            # One deposit split across two cases counts once in each case.
            new_payout(
                client, actor, [allocation(first["id"], "300"), allocation(second["id"], "700")]
            )

            def listed(limit):
                queries = []

                def capture(conn, cursor, statement, *args):
                    if statement.startswith("SELECT"):
                        queries.append(statement)

                event.listen(db_engine, "before_cursor_execute", capture)
                try:
                    items = read(client, actor, f"/cases?limit={limit}")["items"]
                finally:
                    event.remove(db_engine, "before_cursor_execute", capture)
                return {row["id"]: row["net_burden_krw"] for row in items}, len(queries)

            burdens, many = listed(50)
            follow = {
                item["id"]: item["follow_up"] for item in read(client, actor, "/cases")["items"]
            }
            assert follow[first["id"]]["unlinked_expense_count"] == 1
            assert follow[second["id"]]["unlinked_expense_count"] == 1
            assert follow[empty["id"]]["unlinked_expense_count"] == 0
            assert burdens == {first["id"]: "700", second["id"]: "-200", empty["id"]: "0"}
            for case in (first, second, empty):
                assert summary(client, actor, case)["net_burden_krw"] == burdens[case["id"]]
            assert listed(1)[1] == many

    def test_partial_refund_total_cap_exact_limit_and_immutable_replay(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            expense = new_expense(client, actor, case, new_node(client, actor, case))
            path = f"/medical-expenses/{expense['id']}"
            body = actual("60", reason="합성 부분 환불")
            first = money(
                client, actor, path + "/refunds", body, version=1, key="synthetic-refund-once"
            )
            assert (
                money(
                    client, actor, path + "/refunds", body, version=1, key="synthetic-refund-once"
                )
                == first
            )
            too_much = client.post(
                BASE + path + "/refunds", headers=headers(actor, version=2), json=body
            )
            assert (
                too_much.status_code == 409
                and too_much.json()["error"]["code"] == "RETURN_EXCEEDS_ORIGINAL"
            )
            money(
                client, actor, path + "/refunds", actual("40", reason="합성 잔액 환불"), version=2
            )
            assert summary(client, actor, case)["net_medical_krw"] == "0"
            assert (
                client.post(
                    BASE + path + "/refunds",
                    headers=headers(actor, version=3),
                    json=actual("1", reason="합성 초과"),
                ).status_code
                == 409
            )
            assert (
                money(
                    client, actor, path + "/refunds", body, version=1, key="synthetic-refund-once"
                )
                == first
            )
        with Session(db_engine) as session:
            assert session.scalar(select(func.count()).select_from(MedicalRefund)) == 2
            assert session.scalar(select(func.count()).select_from(CashRecord)) == 3

    def test_return_allocation_cap_and_original_cap_and_corrected_allocation(self, app, actors):
        actor = actors[0]
        with TestClient(app) as client:
            a, b = new_case(client, actor), new_case(client, actor)
            payout = new_payout(
                client, actor, [allocation(a["id"], "60"), allocation(b["id"], "40")]
            )
            allocations = {row["case_id"]: row for row in payout["allocations"]}
            path = f"/payouts/{payout['id']}"
            too_much = client.post(
                BASE + path + "/returns",
                headers=headers(actor, version=1),
                json=actual(
                    "61", original_allocation_id=allocations[a["id"]]["id"], reason="합성 배분 초과"
                ),
            )
            assert (
                too_much.status_code == 409
                and too_much.json()["error"]["code"] == "RETURN_EXCEEDS_ALLOCATION"
            )
            first = money(
                client,
                actor,
                path + "/returns",
                actual("30", original_allocation_id=allocations[a["id"]]["id"], reason="합성 반환"),
                version=1,
            )
            money(
                client,
                actor,
                f"/returns/{first['id']}/correct",
                actual(
                    "20", original_allocation_id=allocations[b["id"]]["id"], reason="합성 배분 정정"
                ),
                version=1,
            )
            assert summary(client, actor, a)["net_received_krw"] == "60"
            assert summary(client, actor, b)["net_received_krw"] == "20"
            current = read(client, actor, path)
            money(
                client,
                actor,
                path + "/returns",
                actual(
                    "60", original_allocation_id=allocations[a["id"]]["id"], reason="합성 잔액 반환"
                ),
                version=current["version"],
            )
            current = read(client, actor, path)
            money(
                client,
                actor,
                path + "/returns",
                actual(
                    "20", original_allocation_id=allocations[b["id"]]["id"], reason="합성 잔액 반환"
                ),
                version=current["version"],
            )
            assert (
                summary(client, actor, a)["net_received_krw"]
                == summary(client, actor, b)["net_received_krw"]
                == "0"
            )
            current = read(client, actor, path)
            assert (
                client.post(
                    BASE + path + "/returns",
                    headers=headers(actor, version=current["version"]),
                    json=actual(
                        "1", original_allocation_id=allocations[a["id"]]["id"], reason="합성 초과"
                    ),
                ).status_code
                == 409
            )

    @pytest.mark.parametrize("kind", ["refund", "return"])
    def test_concurrent_reversal_requests_cannot_overrun_source(self, app, actors, db_engine, kind):
        actor, spouse, _ = actors
        with TestClient(app) as client:
            case = new_case(client, actor)
            if kind == "refund":
                parent = new_expense(client, actor, case, new_node(client, actor, case))
                payload = RefundCreate(**actual("70", reason="합성 동시 환불"))
                create_source = service.create_refund
            else:
                parent = new_payout(client, actor, [allocation(case["id"])])
                payload = ReturnCreate(
                    **actual(
                        "70",
                        original_allocation_id=parent["allocations"][0]["id"],
                        reason="합성 동시 반환",
                    )
                )
                create_source = service.create_return
        barrier = Barrier(2)

        def attempt(who):
            with Session(db_engine) as session:
                barrier.wait(timeout=10)
                try:
                    create_source(
                        session, who.principal, UUID(parent["id"]), payload, '"1"', str(uuid4())
                    )
                    return "created"
                except DomainError as error:
                    return error.code

        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(attempt, (actor, spouse))) == ["VERSION_CONFLICT", "created"]
        with TestClient(app) as client:
            total = summary(client, actor, case)
            assert (
                total["medical_refunded_krw" if kind == "refund" else "insurance_returned_krw"]
                == "70"
            )

    def test_foreign_scope_and_cross_case_links_leave_no_partial_money(
        self, app, actors, db_engine
    ):
        actor, _, foreign = actors
        with TestClient(app) as client:
            case, other = new_case(client, actor), new_case(client, actor)
            node, other_node = new_node(client, actor, case), new_node(client, actor, other)
            foreign_case = new_case(client, foreign)
            foreign_node = new_node(client, foreign, foreign_case)
            alien = new_expense(client, foreign, foreign_case, foreign_node)
            for path in (
                f"/medical-expenses/{alien['id']}",
                f"/medical-expenses/{alien['id']}/history",
                f"/medical-expenses/{alien['id']}/refunds",
                f"/cases/{foreign_case['id']}/summary",
            ):
                assert client.get(BASE + path, headers=actor.headers).status_code == 404
            assert client.get(BASE + f"/medical-expenses/{alien['id']}").status_code == 401
            for selected in (other_node, foreign_node):
                assert (
                    client.post(
                        BASE + "/medical-expenses",
                        headers=headers(actor),
                        json=expense_payload(case["id"], selected["id"]),
                    ).status_code
                    == 404
                )
            expense = new_expense(client, actor, case, node)
            policy, foreign_policy = new_policy(client, actor), new_policy(client, foreign)
            for body in (
                {"case_id": other["id"], "policy_id": policy["id"], "expense_ids": [expense["id"]]},
                {"case_id": case["id"], "policy_id": foreign_policy["id"], "expense_ids": []},
            ):
                assert (
                    client.post(BASE + "/claims", headers=actor.headers, json=body).status_code
                    == 404
                )
            claim = create_metadata(
                client, actor, "/claims", {"case_id": case["id"], "policy_id": policy["id"]}
            )
            mismatched = client.post(
                BASE + "/payouts",
                headers=headers(actor),
                json=actual(
                    allocations=[
                        allocation(other["id"], policy_id=policy["id"], claim_id=claim["id"])
                    ]
                ),
            )
            assert mismatched.status_code == 422
            payout = new_payout(client, actor, [allocation(case["id"])])
            unrelated = new_payout(client, actor, [allocation(other["id"])])
            assert (
                client.post(
                    f"{BASE}/payouts/{payout['id']}/returns",
                    headers=headers(actor, version=1),
                    json=actual(
                        "10",
                        original_allocation_id=unrelated["allocations"][0]["id"],
                        reason="합성 다른 지급",
                    ),
                ).status_code
                == 404
            )
            for path in (
                f"/payouts/{payout['id']}",
                f"/payouts/{payout['id']}/returns",
                f"/payout-allocations/{payout['allocations'][0]['id']}",
                f"/claims/{claim['id']}/history",
            ):
                assert client.get(BASE + path, headers=foreign.headers).status_code == 404
            assert (
                client.get(
                    BASE + f"/payouts?policy_id={foreign_policy['id']}", headers=actor.headers
                ).status_code
                == 404
            )
        with Session(db_engine) as session:
            assert (
                session.scalar(
                    select(func.count())
                    .select_from(CashRecord)
                    .where(CashRecord.household_id == actor.household_id)
                )
                == 3
            )

    @pytest.mark.parametrize("collection", ["medical-expenses", "payouts", "claims"])
    def test_list_queries_are_batched_and_cursors_do_not_duplicate(
        self, app, actors, db_engine, collection
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case, policy = new_case(client, actor), new_policy(client, actor)
            node = new_node(client, actor, case)
            counts = []
            for additional in (1, 3):
                for _ in range(additional):
                    if collection == "medical-expenses":
                        new_expense(
                            client,
                            actor,
                            case,
                            node,
                            lines=[{"label": "합성 분해", "amount_krw": "100"}],
                        )
                    elif collection == "payouts":
                        new_payout(client, actor, [allocation(case["id"])])
                    else:
                        create_metadata(
                            client,
                            actor,
                            "/claims",
                            {"case_id": case["id"], "policy_id": policy["id"]},
                        )
                queries = []

                def capture(
                    conn, cursor, statement, parameters, context, executemany, queries=queries
                ):
                    if statement.startswith("SELECT"):
                        queries.append(statement)

                event.listen(db_engine, "before_cursor_execute", capture)
                try:
                    result = read(client, actor, f"/{collection}")
                finally:
                    event.remove(db_engine, "before_cursor_execute", capture)
                counts.append(len(queries))
            assert counts[0] == counts[1]
            first = read(client, actor, f"/{collection}?limit=2")
            second = read(client, actor, f"/{collection}?limit=2&cursor={first['next_cursor']}")
            assert (
                len({r["id"] for r in first["items"] + second["items"]})
                == len(result["items"])
                == 4
            )

    def test_income_projection_is_read_only_and_cash_helper_rejects_manual_income(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        with TestClient(app) as client:
            case = new_case(client, actor)
            payout = new_payout(client, actor, [allocation(case["id"])])
            cash_id = payout["cash"]["id"]
            projected = client.get(f"/api/v1/income/{cash_id}", headers=actor.headers).json()
            assert projected["editable"] is projected["voidable"] is False
            assert (
                client.patch(
                    f"/api/v1/income/{cash_id}",
                    headers=headers(actor, version=1),
                    json={"amount_krw": "200", "reason": "합성 금지"},
                ).status_code
                == 409
            )
            assert (
                client.post(
                    f"/api/v1/income/{cash_id}/void",
                    headers=headers(actor, version=1),
                    json={"reason": "합성 금지"},
                ).status_code
                == 409
            )
            income_sources = []
            for kind in ("salary", "bonus", "other_income"):
                created = client.post(
                    "/api/v1/income", headers=headers(actor), json=income_payload(actor, kind=kind)
                )
                assert created.status_code == 201
                income_sources.append(created.json())
            returned = client.post(
                f"/api/v1/income/{income_sources[0]['id']}/returns",
                headers=headers(actor, version=1),
                json={
                    "amount_krw": "10",
                    "period_month": "2026-01",
                    "date_precision": "day",
                    "occurred_on": "2026-01-31",
                    "reason": "합성 반환",
                },
            )
            assert returned.status_code == 201
            income_sources.append(returned.json())
            rule = post_rule(client, actor)
            generate(client, actor, rule["id"], end="2026-01-31")
            paid = settle(
                client, actor, obligation_for(client, actor, "2026-01"), amount="100"
            ).json()
            canceled = client.post(
                f"/api/v1/settlements/{paid['id']}/void",
                headers=headers(actor, version=1),
                json={"reason": "합성 납부 오등록"},
            )
            assert canceled.status_code == 200 and canceled.json()["cash"]["state"] == "void"
        for row in income_sources:
            with Session(db_engine) as session:
                with pytest.raises(DomainError) as rejected:
                    cash.prepare_void_cash_record(
                        session,
                        actor.principal,
                        UUID(row["id"]),
                        kind=row["kind"],
                        reason="합성 차단",
                    )
                assert rejected.value.code == "SOURCE_DOMAIN_REQUIRED"
                session.rollback()
                assert session.get(CashRecord, UUID(row["id"])).state == "active"

    def test_expense_and_insurance_receipts_do_not_change_account_month_snapshot(
        self, app, actors, db_engine
    ):
        actor = actors[0]
        account = make_account(db_engine, actor)
        with Session(db_engine) as session:
            draft = month_service.create_draft(
                session,
                actor.principal,
                "2026-01",
                MonthDraft(copy_previous=False),
                "synthetic-medical-snapshot",
            )
            month = month_service.get_month(session, actor.principal, "2026-01")
            value = next(row for row in month.values if row.asset_id == account.asset_id)
            month_service.update_value(
                session,
                actor.principal,
                "2026-01",
                account.asset_id,
                MonthValueUpdate(
                    revision_id=draft.revision_id,
                    value_id=value.id,
                    input_amount_krw="5000000",
                    as_of_date="2026-01-31",
                ),
                f'"{value.version}"',
            )
            before = month_service.get_month(session, actor.principal, "2026-01").model_dump(
                mode="json"
            )
        with TestClient(app) as client:
            case = new_case(client, actor)
            expense = new_expense(
                client, actor, case, new_node(client, actor, case), account_id=str(account.id)
            )
            payout = new_payout(client, actor, [allocation(case["id"])], account_id=str(account.id))
            money(
                client,
                actor,
                f"/medical-expenses/{expense['id']}/refunds",
                actual("10", account_id=str(account.id), reason="합성 환불"),
                version=1,
            )
            money(
                client,
                actor,
                f"/payouts/{payout['id']}/returns",
                actual(
                    "10",
                    account_id=str(account.id),
                    original_allocation_id=payout["allocations"][0]["id"],
                    reason="합성 반환",
                ),
                version=1,
            )
        with Session(db_engine) as session:
            assert (
                month_service.get_month(session, actor.principal, "2026-01").model_dump(mode="json")
                == before
            )


@pytest.mark.database
@pytest.mark.parametrize("reference", ["claim", "payout"])
def test_even_withdrawn_claims_and_void_payouts_keep_case_and_policy(app, actors, reference):
    actor = actors[0]
    with TestClient(app) as client:
        case, policy = new_case(client, actor), new_policy(client, actor)
        if reference == "claim":
            create_metadata(
                client,
                actor,
                "/claims",
                {"case_id": case["id"], "policy_id": policy["id"], "claim_state": "withdrawn"},
            )
        else:
            payout = money(
                client,
                actor,
                "/payouts",
                payout_payload(allocations=[allocation(case["id"], policy_id=policy["id"])]),
            )
            money(
                client,
                actor,
                f"/payouts/{payout['id']}/void",
                {"reason": "합성 오등록"},
                version=1,
                status=200,
            )
        for kind, row in (("cases", case), ("policies", policy)):
            response = client.delete(
                f"{BASE}/{kind}/{row['id']}", headers={**actor.headers, "If-Match": '"1"'}
            )
            assert response.status_code == 409, response.text
            assert read(client, actor, f"/{kind}/{row['id']}")["version"] == 1


@pytest.mark.database
def test_income_insurance_source_keeps_all_cases_and_return_origin(app, actors):
    actor, spouse, outsider = actors
    with TestClient(app) as client:
        cases = [new_case(client, actor), new_case(client, actor)]
        payout = new_payout(
            client, actor, [allocation(cases[0]["id"], "100"), allocation(cases[1]["id"], "200")]
        )
        path = f"/api/v1/income/{payout['cash']['id']}/insurance-source"
        for member in (actor, spouse):
            result = client.get(path, headers=member.headers)
            assert result.status_code == 200
            body = result.json()
            assert body["payout_id"] == payout["id"]
            assert body["return_id"] is None
            assert {row["case_id"] for row in body["allocations"]} == {row["id"] for row in cases}
            assert sum(int(row["amount_krw"]) for row in body["allocations"]) == 300
            assert {row["case_title"] for row in body["allocations"]} == {
                row["title"] for row in cases
            }
        assert client.get(path, headers=outsider.headers).status_code == 404
        assert client.get(path).status_code == 401
        returned = money(
            client,
            actor,
            f"/payouts/{payout['id']}/returns",
            actual("20", original_allocation_id=payout["allocations"][0]["id"], reason="합성 반환"),
            version=payout["version"],
        )
        returned = read(client, actor, f"/returns/{returned['id']}")
        payout_after_return = read(client, actor, f"/payouts/{payout['id']}")
        result = client.get(
            f"/api/v1/income/{returned['cash']['id']}/insurance-source", headers=actor.headers
        ).json()
        assert result["return_id"] == returned["id"]
        assert result["payout_id"] == payout["id"]
        assert result["original_allocation_id"] == returned["original_allocation_id"]
        assert len(result["allocations"]) == 2
        assert read(client, actor, f"/payouts/{payout['id']}") == payout_after_return
        assert payout_after_return["cash"] == payout["cash"]


@pytest.mark.database
def test_recurring_rule_insurance_reverse_link_keeps_ended_link(app, actors):
    actor, spouse, outsider = actors
    with TestClient(app) as client:
        rule = post_rule(client, actor)
        path = f"/api/v1/recurring-rules/{rule['id']}/insurance-link"
        assert client.get(path, headers=actor.headers).json() == {
            "rule_id": rule["id"],
            "link": None,
        }
        policy = new_policy(client, actor)
        link = create_metadata(
            client, actor, f"/policies/{policy['id']}/premium-links", {"rule_id": rule["id"]}
        )
        result = client.get(path, headers=spouse.headers)
        assert result.status_code == 200
        assert result.json()["link"]["product_name"] == policy["product_name"]
        assert result.json()["link"]["policy_id"] == policy["id"]
        assert result.json()["link"]["active"] is True
        response = client.patch(
            BASE + f"/policies/{policy['id']}/premium-links/{link['id']}",
            headers=actor.headers | {"If-Match": '"1"'},
            json={"active": False},
        )
        assert response.status_code == 200
        ended = client.get(path, headers=actor.headers).json()["link"]
        assert ended["active"] is False and ended["ended_at"] is not None
        assert client.get(path, headers=outsider.headers).status_code == 404
        assert client.get(path).status_code == 401
