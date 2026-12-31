"""Synthetic expected income and compensation; never current asset valuations."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from decimal import Decimal
from threading import Barrier
from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from test_accounts import make_actor

from sallimbook.cashflow import planning_service as service
from sallimbook.cashflow import service as cash_service
from sallimbook.cashflow.calculations import expected_kind, match_receipts
from sallimbook.cashflow.models import CashRecord
from sallimbook.cashflow.planning_schemas import BonusChange, BonusInput, ExpectedInput
from sallimbook.core.audit import AuditEvent
from sallimbook.core.errors import DomainError


def bonus(actor, **values):
    return BonusInput(
        member_id=actor.member_id,
        performance_year=2022,
        award_kind="opi",
        payment_month="2023-01",
        gross_krw="5000000",
        net_cash_krw="3000000",
        stock_grant_value_krw="1000000",
        payout_rate_percent="37.5",
        received=True,
        **values,
    )


@pytest.mark.parametrize("value", [37.5, "-1", "1e2", "01", "1.234", True])
def test_rate_is_exact_decimal_string(value):
    with pytest.raises(ValidationError):
        BonusInput(
            member_id=uuid4(), performance_year=2022, award_kind="opi", payout_rate_percent=value
        )


@pytest.mark.database
def test_expected_and_bonus_idempotency_actual_cash_and_correction(db_session, db_engine):
    actor = make_actor(db_engine)
    expected = ExpectedInput(member_id=actor.member_id, label="합성 월급", amount_krw="2500000")
    first = service.create_expected(db_session, actor.principal, expected, "expected-one")
    assert service.create_expected(db_session, actor.principal, expected, "expected-one") == first
    assert db_session.scalar(select(func.count()).select_from(CashRecord)) == 0
    record = service.create_bonus(db_session, actor.principal, bonus(actor), "bonus-one")
    assert service.create_bonus(db_session, actor.principal, bonus(actor), "bonus-one") == record
    cash = db_session.get(CashRecord, record.cash_record_id)
    assert int(cash.amount_krw) == 3000000
    assert cash.period_month.isoformat() == "2023-01-01" and cash.occurred_on is None
    corrected = BonusChange(
        **(bonus(actor).model_dump() | {"net_cash_krw": "3100000", "reason": "합성 정정"})
    )
    changed = service.change_bonus(
        db_session, actor.principal, record.id, corrected, '"1"', "change-one"
    )
    assert changed.version == 2 and changed.cash_record_id != record.cash_record_id
    assert db_session.get(CashRecord, record.cash_record_id).state == "void"
    assert service.create_bonus(db_session, actor.principal, bonus(actor), "bonus-one") == record
    with pytest.raises(DomainError) as exc:
        service.change_bonus(db_session, actor.principal, record.id, corrected, '"1"', "stale")
    assert exc.value.status == 409
    db_session.rollback()
    stranger = make_actor(db_engine)
    with pytest.raises(DomainError):
        service.change_bonus(db_session, stranger.principal, record.id, corrected, '"2"', "foreign")
    db_session.rollback()


def test_zero_unknown_and_received_validation():
    base = dict(member_id=uuid4(), performance_year=2023, award_kind="tai_h1")
    assert BonusInput(**base, net_cash_krw="0").net_cash_krw == "0"
    assert BonusInput(**base).net_cash_krw is None
    with pytest.raises(ValidationError):
        BonusInput(**base, received=True, net_cash_krw="10")


@pytest.mark.database
def test_http_scope_zero_duplicate_link_protection_and_return_guard(db_engine):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from test_income import headers

    from sallimbook.cashflow.planning_router import router
    from sallimbook.cashflow.router import router as cash_router
    from sallimbook.config import Settings
    from sallimbook.core.http import install_http_contract

    actor, stranger = make_actor(db_engine), make_actor(db_engine)
    app = FastAPI()
    app.state.engine = db_engine
    app.state.settings = Settings(environment="test", _env_file=None)
    install_http_contract(app)
    app.include_router(router)
    app.include_router(cash_router)
    with TestClient(app) as client:
        body = bonus(actor).model_dump(mode="json")
        url = "/api/v1/income-planning/bonuses"
        assert client.post(url, json=body).status_code == 401
        assert (
            client.post(
                url, json=body | {"member_id": str(stranger.member_id)}, headers=headers(actor)
            ).status_code
            == 404
        )
        row = client.post(url, json=body, headers=headers(actor)).json()
        assert client.post(url, json=body, headers=headers(actor)).status_code == 409
        assert client.get(url, headers=stranger.headers).json()["items"] == []
        assert (
            client.put(
                f"{url}/{row['id']}",
                json=body | {"reason": "합성 정정"},
                headers=headers(stranger, version=1),
            ).status_code
            == 404
        )
        cash_id = row["cash_record_id"]
        for method, suffix, patch in [
            ("patch", "", {"reason": "합성 수정", "amount_krw": "1"}),
            ("post", "/void", {"reason": "합성 취소"}),
        ]:
            assert (
                client.request(
                    method,
                    f"/api/v1/income/{cash_id}{suffix}",
                    json=patch,
                    headers=headers(actor, version=1),
                ).status_code
                == 409
            )
        refund = client.post(
            f"/api/v1/income/{cash_id}/returns",
            json={
                "reason": "합성 반환",
                "amount_krw": "100",
                "period_month": "2023-02",
                "date_precision": "month",
            },
            headers=headers(actor, version=1),
        )
        assert refund.status_code == 201
        assert (
            client.put(
                f"{url}/{row['id']}",
                json=body | {"reason": "합성 정정", "net_cash_krw": "3100000"},
                headers=headers(actor, version=1),
            ).status_code
            == 409
        )
        zero = client.post(
            url,
            json=body
            | {"award_kind": "tai_h1", "net_cash_krw": "0", "stock_grant_value_krw": None},
            headers=headers(actor),
        ).json()
        assert (
            zero["cash_record_id"] is None
            and zero["net_cash_krw"] == "0"
            and zero["stock_grant_value_krw"] is None
        )


@pytest.mark.database
@pytest.mark.parametrize(
    "change",
    [
        {"net_cash_krw": "0"},
        {"net_cash_krw": None, "received": False},
        {"received": False},
        {"active": False},
    ],
)
def test_cash_unlink_transitions_are_atomic(db_session, db_engine, change):
    actor = make_actor(db_engine)
    data = bonus(actor)
    saved = service.create_bonus(db_session, actor.principal, data, "create")
    changed = service.change_bonus(
        db_session,
        actor.principal,
        saved.id,
        BonusChange(**(data.model_dump() | change | {"reason": "합성 정정"})),
        '"1"',
        "change",
    )
    assert changed.cash_record_id is None
    assert db_session.get(CashRecord, saved.cash_record_id).state == "void"


@pytest.mark.database
def test_a_deleted_item_can_be_added_again(db_session, db_engine):
    actor = make_actor(db_engine)
    other = make_actor(db_engine)
    salary = ExpectedInput(member_id=actor.member_id, label="합성 월급", amount_krw="2500000")
    first = service.create_expected(db_session, actor.principal, salary, "salary")
    with pytest.raises(DomainError) as exc:
        service.create_expected(db_session, actor.principal, salary, "salary-twice")
    assert exc.value.code == "INCOME_PLANNING_DUPLICATE"
    db_session.rollback()

    def switch(record, payload, key, **values):
        return service.change_expected(
            db_session,
            actor.principal,
            record.id,
            payload.model_copy(update=values),
            f'"{record.version}"',
            key,
        )

    deleted = switch(first, salary, "salary-off", active=False)
    again = service.create_expected(
        db_session,
        actor.principal,
        salary.model_copy(update={"amount_krw": "2700000"}),
        "salary-again",
    )
    assert (again.id, again.active, again.amount_krw) == (first.id, True, "2700000")
    assert again.version == deleted.version + 1
    actions = db_session.scalars(
        select(AuditEvent.action)
        .where(AuditEvent.entity_id == first.id)
        .order_by(AuditEvent.after_version)
    ).all()
    assert actions == ["create", "correct", "create"]

    # Another item cannot take the name of a deleted one, and the answer says what to do instead.
    side = service.create_expected(
        db_session, actor.principal, salary.model_copy(update={"label": "합성 부업"}), "side"
    )
    switch(again, salary, "salary-off-again", active=False)
    with pytest.raises(DomainError) as exc:
        switch(side, salary, "side-to-salary")
    assert "새로 추가" in exc.value.safe_message
    db_session.rollback()

    award = service.create_bonus(db_session, actor.principal, bonus(actor), "award")
    change = BonusChange(**(bonus(actor).model_dump() | {"active": False, "reason": "합성 삭제"}))
    gone = service.change_bonus(
        db_session, actor.principal, award.id, change, f'"{award.version}"', "award-off"
    )
    assert gone.cash_record_id is None
    back = service.create_bonus(db_session, actor.principal, bonus(actor), "award-again")
    assert back.id == award.id and back.cash_record_id != award.cash_record_id
    assert db_session.get(CashRecord, back.cash_record_id).state == "active"
    received = select(func.count()).where(
        CashRecord.household_id == actor.household_id, CashRecord.state == "active"
    )
    assert db_session.scalar(received) == 1
    # What one household deleted never comes back in another.
    theirs = service.create_bonus(db_session, other.principal, bonus(other), "award-again")
    assert theirs.id != award.id


@pytest.mark.database
def test_existing_manual_cash_duplicate_and_failed_correction_roll_back(db_session, db_engine):
    from sallimbook.cashflow import service as cash
    from sallimbook.cashflow.schemas import IncomeCreate

    actor = make_actor(db_engine)
    data = bonus(actor)
    saved = service.create_bonus(db_session, actor.principal, data, "first")
    current = cash.get_income(db_session, actor.principal, saved.cash_record_id)
    assert not current.editable and not current.voidable
    manual = cash.create_income(
        db_session,
        actor.principal,
        IncomeCreate(
            kind="bonus",
            member_id=actor.member_id,
            amount_krw="40",
            period_month="2023-02",
            date_precision="month",
        ),
        "manual",
    )
    with pytest.raises(DomainError) as error:
        service.change_bonus(
            db_session,
            actor.principal,
            saved.id,
            BonusChange(
                **(data.model_dump() | {"payment_month": "2023-02", "reason": "합성 실패"})
            ),
            '"1"',
            "fail-change",
        )
    assert error.value.code == "INCOME_DUPLICATE_SUSPECTED"
    db_session.rollback()
    assert db_session.get(CashRecord, saved.cash_record_id).state == "active"
    with pytest.raises(DomainError):
        service.create_bonus(
            db_session,
            actor.principal,
            BonusInput(
                **(data.model_dump() | {"award_kind": "tai_h1", "payment_month": "2023-02"})
            ),
            "duplicate",
        )
    db_session.rollback()
    assert cash.get_income(db_session, actor.principal, manual.id).amount_krw == "40"


@pytest.mark.database
def test_dashboard_baseline_is_current_scoped_exact_and_never_actual_cash(db_session, db_engine):
    from sallimbook.assets.month_models import AssetMonthRecord
    from sallimbook.cashflow.service import summary

    actor, stranger = make_actor(db_engine), make_actor(db_engine)
    for number, amount in enumerate(["9007199254740993", "0", None]):
        service.create_expected(
            db_session,
            actor.principal,
            ExpectedInput(
                member_id=actor.member_id, label=f"합성 수입 {number}", amount_krw=amount
            ),
            f"dashboard-{number}",
        )
    service.create_expected(
        db_session,
        actor.principal,
        ExpectedInput(member_id=actor.member_id, label="합성 종료", amount_krw="100", active=False),
        "ended",
    )
    service.create_expected(
        db_session,
        stranger.principal,
        ExpectedInput(member_id=stranger.member_id, label="다른 가계", amount_krw="999"),
        "foreign",
    )
    for month in ["2020-01", "2026-10"]:
        result = summary(db_session, actor.principal, month)
        assert result.totals.earned_net_krw == "0" and result.totals.record_count == 0
        assert result.expected.known_amount_krw == "9007199254740993"
        assert result.expected.record_count == 3 and result.expected.unknown_count == 1
        assert len(result.expected.members) == 1
        assert result.expected.members[0].member_id == actor.member_id
        assert result.expected.members[0].known_amount_krw == "9007199254740993"
    assert db_session.scalar(select(func.count()).select_from(CashRecord)) == 0
    assert db_session.scalar(select(func.count()).select_from(AssetMonthRecord)) == 0


@pytest.mark.database
def test_bonus_summary_sums_active_awards_per_year_and_counts_unknown(db_session, db_engine):
    actor, stranger = make_actor(db_engine), make_actor(db_engine)
    rows = [
        (2025, "tai_h1", "9007199254740993", "1", True),
        (2025, "tai_h2", None, "2", True),
        (2025, "opi", "500", None, False),
        (2024, "opi", "0", "0", True),
    ]
    for number, (year, kind, cash, stock, active) in enumerate(rows):
        service.create_bonus(
            db_session,
            actor.principal,
            BonusInput(
                member_id=actor.member_id,
                performance_year=year,
                award_kind=kind,
                net_cash_krw=cash,
                stock_grant_value_krw=stock,
                active=active,
            ),
            f"summary-{number}",
        )
    service.create_bonus(
        db_session,
        stranger.principal,
        BonusInput(
            member_id=stranger.member_id,
            performance_year=2025,
            award_kind="opi",
            net_cash_krw="999",
        ),
        "summary-foreign",
    )
    result = service.bonus_summary(db_session, actor.principal)
    assert result["years"] == [
        {
            "performance_year": 2025,
            "record_count": 2,
            "net_cash_known_krw": "9007199254740993",
            "net_cash_unknown_count": 1,
            "stock_grant_known_krw": "3",
            "stock_grant_unknown_count": 0,
            "known_total_krw": "9007199254740996",
        },
        {
            "performance_year": 2024,
            "record_count": 1,
            "net_cash_known_krw": "0",
            "net_cash_unknown_count": 0,
            "stock_grant_known_krw": "0",
            "stock_grant_unknown_count": 0,
            "known_total_krw": "0",
        },
    ]
    assert service.bonus_summary(db_session, stranger.principal)["years"][0]["record_count"] == 1
    assert db_session.scalar(select(func.count()).select_from(CashRecord)) == 0


@pytest.mark.parametrize(
    ("label", "kind"),
    [
        ("합성 급여", "salary"),
        ("월급", "salary"),
        ("명절 상여금", "bonus"),
        ("성과급 (하반기)", "bonus"),
        ("부수입", "other_income"),
        ("임대료", "other_income"),
    ],
)
def test_an_expected_name_implies_the_kind_of_its_receipt(label, kind):
    assert expected_kind(label) == kind


def test_receipts_pair_by_name_then_by_kind_and_settle_one_item_each():
    me, spouse = uuid4(), uuid4()

    def item(label, amount, member=me):
        amount = None if amount is None else Decimal(amount)
        return SimpleNamespace(id=uuid4(), member_id=member, label=label, amount_krw=amount)

    def record(kind, amount, note=None, member=me, day=None):
        return SimpleNamespace(
            id=uuid4(),
            member_id=member,
            kind=kind,
            amount_krw=Decimal(amount),
            occurred_on=day,
            note=note,
        )

    def pairs(items, records):
        result = match_receipts(items, records)
        assert match_receipts(items[::-1], records[::-1]) == result  # Whatever the input order.
        return {row.label: result[row.id] for row in items if row.id in result}

    # The name decides before the kind or the amount does.
    pay, extra = item("급여", 300), item("부수입", 50)
    noted, plain = record("other_income", 70, note="부수입"), record("salary", 280)
    assert pairs([pay, extra], [noted, plain]) == {"급여": plain, "부수입": noted}
    # A salary varies: any amount settles it, the nearest one first.
    side = item("급여 (부업)", 50)
    small, large = record("salary", 60), record("salary", 290)
    assert pairs([pay, side], [small, large]) == {"급여": large, "급여 (부업)": small}
    # One salary cannot settle two expected ones, and a noted one belongs to its name only.
    assert pairs([pay, side], [large]) == {"급여": large}
    assert pairs([pay, side], [record("salary", 300, note="급여 (부업)")]).keys() == {"급여 (부업)"}
    # Anything else must be the very amount.
    award, unknown = item("상여", 100), item("임대료", None)
    exact = record("bonus", 100)
    assert pairs([award, extra, unknown], [record("bonus", 90), record("other_income", 51)]) == {}
    assert pairs([award, extra], [record("bonus", 90), exact]) == {"상여": exact}
    assert pairs([item("월급", None)], [plain]) == {"월급": plain}
    # The other person's income is never this person's.
    theirs = [record("salary", 300, member=spouse), record("salary", 300, "급여", member=spouse)]
    assert pairs([pay], theirs) == {}
    # Two notes of one name: the earlier dated one is the receipt.
    dated = [record("salary", 1, "급여", day=date(2026, 1, day)) for day in (20, 10)]
    assert pairs([pay], [record("salary", 1, "급여"), *dated]) == {"급여": dated[1]}


@pytest.fixture
def income_client(db_engine, monkeypatch):
    """The income and planning API at one in the morning of 3 January 2026 in Seoul."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from sallimbook.cashflow.planning_router import router
    from sallimbook.cashflow.router import router as cash_router
    from sallimbook.config import Settings
    from sallimbook.core.http import install_http_contract

    monkeypatch.setattr(cash_service, "utcnow", lambda: datetime(2026, 1, 2, 16, tzinfo=UTC))
    app = FastAPI()
    app.state.engine = db_engine
    app.state.settings = Settings(environment="test", _env_file=None)
    install_http_contract(app)
    app.include_router(router)
    app.include_router(cash_router)
    with TestClient(app) as client:
        yield client


def expect(client, actor, label, amount, **changes):
    from test_income import headers

    response = client.post(
        "/api/v1/income-planning/expected",
        headers=headers(actor),
        json={"member_id": str(actor.member_id), "label": label, "amount_krw": amount} | changes,
    )
    assert response.status_code == 201, response.text
    return response.json()


def receive(client, actor, item, month, *, key=None, **body):
    from test_income import headers

    return client.post(
        f"/api/v1/income-planning/expected/{item['id']}/receive",
        headers=headers(actor, key),
        json={"period_month": month} | body,
    )


def refused(response, status, code):
    assert (response.status_code, response.json()["error"]["code"]) == (status, code)
    return True


def receipts(client, actor, month):
    response = client.get("/api/v1/income/summary", params={"month": month}, headers=actor.headers)
    assert response.status_code == 200, response.text
    return response.json()["expected_receipts"]


@pytest.mark.database
def test_an_expected_income_is_received_once_a_month_for_the_household(income_client, db_engine):
    from test_income import close_account, headers, make_account, post_income

    from sallimbook.assets.month_models import AssetMonthRecord

    client = income_client
    actor = make_actor(db_engine)
    spouse, stranger = make_actor(db_engine, actor.household_id), make_actor(db_engine)
    account, foreign_account = make_account(db_engine, actor), make_account(db_engine, stranger)
    pay = expect(client, actor, "합성 월급", "3000000")
    extra = expect(client, actor, "합성 부수입", None)

    for who, item in ((stranger, pay), (actor, {"id": uuid4()})):
        assert refused(receive(client, who, item, "2025-12"), 404, "NOT_FOUND")
    assert receive(
        client, actor, pay, "2025-12", account_id=str(foreign_account.id)
    ).status_code in (404, 422)
    assert receipts(client, actor, "2025-12") == []

    # December's pay, noted in January by the other person.
    body = {"occurred_on": "2026-01-02", "account_id": str(account.id)}
    first = receive(client, spouse, pay, "2025-12", key="december", **body)
    assert first.status_code == 201, first.text
    row = first.json()
    assert first.headers["etag"] == '"1"'
    assert first.headers["location"] == f"/api/v1/income/{row['id']}"
    assert {
        "kind": "salary",
        "amount_krw": "3000000",
        "period_month": "2025-12",
        "occurred_on": "2026-01-02",
        "date_precision": "day",
        "member_id": str(actor.member_id),
        "account_id": str(account.id),
        "note": "합성 월급",
        "created_by_member_id": str(spouse.member_id),
        "state": "active",
    }.items() <= row.items()
    paired = {
        "expected_income_id": pay["id"],
        "cash_record_id": row["id"],
        "amount_krw": "3000000",
        "occurred_on": "2026-01-02",
    }
    assert receipts(client, actor, "2025-12") == receipts(client, spouse, "2025-12") == [paired]
    assert receipts(client, stranger, "2025-12") == receipts(client, actor, "2026-01") == []

    # The same request again is the same record; anything else is refused.
    again = receive(client, spouse, pay, "2025-12", key="december", **body)
    assert (again.status_code, again.json()) == (201, row)
    changed = receive(client, spouse, pay, "2025-12", key="december", **body, amount_krw="1")
    assert refused(changed, 409, "IDEMPOTENCY_CONFLICT")
    for who in (actor, spouse):
        assert refused(receive(client, who, pay, "2025-12"), 409, "EXPECTED_ALREADY_RECEIVED")

    # Without an account the last one of the same name is used while it is open; null means none.
    january = receive(client, actor, pay, "2026-01").json()
    assert (january["account_id"], january["occurred_on"]) == (str(account.id), None)
    assert january["date_precision"] == "month"
    november = receive(client, actor, pay, "2025-11", account_id=None, amount_krw="2900000").json()
    assert (november["account_id"], november["amount_krw"]) == (None, "2900000")
    close_account(db_engine, actor, account, "2026-01-03")
    october = receive(client, actor, pay, "2025-10")
    assert october.status_code == 201 and october.json()["account_id"] is None

    # An unknown amount has to be given; it is income of another kind, not a salary.
    for body in ({}, {"amount_krw": "0"}, {"amount_krw": None}):
        response = receive(client, actor, extra, "2026-01", **body)
        assert refused(response, 422, "EXPECTED_AMOUNT_REQUIRED")
    given = receive(client, actor, extra, "2026-01", amount_krw="70000").json()
    assert (given["kind"], given["note"]) == ("other_income", "합성 부수입")
    assert {row["cash_record_id"] for row in receipts(client, actor, "2026-01")} == {
        january["id"],
        given["id"],
    }

    # Nothing is recorded ahead of time, without a retry key or for an item no longer in use.
    assert refused(receive(client, actor, pay, "2026-02"), 422, "INVALID_OCCURRED_DATE")
    ahead = receive(client, actor, extra, "2025-12", amount_krw="1", occurred_on="2026-01-04")
    assert refused(ahead, 422, "INVALID_OCCURRED_DATE")
    path = f"/api/v1/income-planning/expected/{extra['id']}/receive"
    unkeyed = client.post(path, headers=actor.headers, json={"period_month": "2025-12"})
    assert unkeyed.status_code == 400
    stopped = expect(client, actor, "합성 멈춘 수입", "1000", active=False)
    assert refused(receive(client, actor, stopped, "2026-01"), 409, "EXPECTED_INCOME_INACTIVE")

    # A salary typed in by hand settles the expected one, until it is taken back.
    theirs = expect(client, spouse, "합성 급여", "2000000")
    typed = post_income(client, spouse, amount_krw="2100000", period_month="2026-01").json()
    assert refused(receive(client, actor, theirs, "2026-01"), 409, "EXPECTED_ALREADY_RECEIVED")
    settled = {row["expected_income_id"]: row for row in receipts(client, actor, "2026-01")}
    assert settled[theirs["id"]]["cash_record_id"] == typed["id"]
    assert settled[theirs["id"]]["amount_krw"] == "2100000"
    taken_back = client.post(
        f"/api/v1/income/{typed['id']}/void",
        headers=headers(spouse, version=1),
        json={"reason": "합성 취소"},
    )
    assert taken_back.status_code == 200, taken_back.text
    assert receive(client, spouse, theirs, "2026-01").status_code == 201
    # A bonus of another amount is another income.
    award = expect(client, spouse, "합성 상여", "500000")
    post_income(client, spouse, kind="bonus", amount_krw="400000", period_month="2026-01")
    assert receive(client, spouse, award, "2026-01").json()["kind"] == "bonus"
    with Session(db_engine) as session:
        assert session.scalar(select(func.count()).select_from(AssetMonthRecord)) == 0


@pytest.mark.database
def test_two_phones_receiving_at_once_leave_one_record(income_client, db_engine):
    actor = make_actor(db_engine)
    spouse = make_actor(db_engine, actor.household_id)
    pay = expect(income_client, actor, "합성 월급", "3000000")

    def at_once(month, *taps):
        barrier = Barrier(len(taps))

        def tap(attempt):
            who, key = attempt
            barrier.wait(timeout=10)
            return receive(income_client, who, pay, month, key=key)

        with ThreadPoolExecutor(max_workers=len(taps)) as pool:
            return list(pool.map(tap, taps))

    def records(month):
        with Session(db_engine) as session:
            return session.scalar(
                select(func.count())
                .select_from(CashRecord)
                .where(CashRecord.period_month == cash_service.month_start(month))
            )

    # Both people tap: one is recorded, the other is told so.
    results = at_once("2026-01", (actor, "mine"), (spouse, "theirs"))
    assert sorted(result.status_code for result in results) == [201, 409]
    refusal = next(result for result in results if result.status_code == 409)
    assert refused(refusal, 409, "EXPECTED_ALREADY_RECEIVED")
    assert records("2026-01") == 1
    # One person's request sent twice is one record with the same answer.
    results = at_once("2025-12", (actor, "same"), (actor, "same"))
    assert [result.status_code for result in results] == [201, 201]
    assert results[0].json() == results[1].json()
    assert records("2025-12") == 1
