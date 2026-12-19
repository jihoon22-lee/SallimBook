import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

const MEMBER_ME = {
  user_id: "00000000-0000-4000-8000-000000000001",
  member_id: "00000000-0000-4000-8000-000000000011",
  household_id: "00000000-0000-4000-8000-000000000100",
  display_name: "지훈",
  role: "owner",
};

const PERSON_ME = {
  id: "00000000-0000-4000-8000-000000000011",
  household_id: MEMBER_ME.household_id,
  member_id: MEMBER_ME.member_id,
  display_name: "지훈",
  relation: "member",
  active: true,
  archived_at: null,
  version: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  created_by_member_id: MEMBER_ME.member_id,
  updated_by_member_id: MEMBER_ME.member_id,
};

const PERSON_SPOUSE = {
  ...PERSON_ME,
  id: "00000000-0000-4000-8000-000000000012",
  member_id: "00000000-0000-4000-8000-000000000012",
  display_name: "수진",
  relation: "member",
};

const PERSON_PARENT = {
  ...PERSON_ME,
  id: "00000000-0000-4000-8000-000000000013",
  member_id: null,
  display_name: "어머니",
  relation: "parent",
};

const ASSET_CHECKING = "00000000-0000-4000-8000-000000000201";
const ASSET_LOAN = "00000000-0000-4000-8000-000000000202";
const ASSET_MG = "00000000-0000-4000-8000-000000000203";
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000301";
const ACCOUNT_MG_ID = "00000000-0000-4000-8000-000000000302";
const CARD_ID = "00000000-0000-4000-8000-000000000401";
const PLAN_ID = "00000000-0000-4000-8000-000000000501";
const POLICY_ID = "00000000-0000-4000-8000-000000000601";
const CASE_ID = "00000000-0000-4000-8000-000000000701";
const LINK_ID = "00000000-0000-4000-8000-000000000801";
const REPLACEMENT_ID = "00000000-0000-4000-8000-000000000899";

async function mockV2Api(page: Page) {
  let calendarChecked = false;
  let batchSavedCount = 0;
  let quickVisitCreated = false;
  let replacementCancelled = false;
  let mgAccountVersion = 1;
  let mgAssetVersion = 1;
  let mgAccountNumber: string | null = null;
  let mgAccountName = "새마을금고 비상금";
  let sawPeopleHeader = false;

  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    if (req.headers()["x-sallimbook-people"] === "1") {
      sawPeopleHeader = true;
    }
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });

    if (path === "/api/v1/me") return json(MEMBER_ME);
    if (path === "/api/v1/auth/web/csrf") return json({ csrf_token: "synthetic-csrf-token" });
    if (path === "/api/v1/household/people") {
      return json({ items: [PERSON_ME, PERSON_SPOUSE, PERSON_PARENT], next_cursor: null });
    }

    if (path === "/api/v1/household-overview") {
      return json({
        month: url.searchParams.get("month") || "2026-12",
        holdings: {
          assets_krw: "280000000",
          liabilities_krw: "100000000",
          net_assets_krw: "180000000",
          item_count: 2,
          known_count: 2,
          current_count: 1,
          stale_count: 1,
          missing_count: 0,
          oldest_basis_month: "2026-11",
          groups: [
            {
              group: "accounts",
              assets_krw: "280000000",
              liabilities_krw: "0",
              count: 1,
              known_count: 1,
            },
            {
              group: "loan",
              assets_krw: "0",
              liabilities_krw: "100000000",
              count: 1,
              known_count: 1,
            },
          ],
          items: [
            {
              asset_id: ASSET_CHECKING,
              account_id: ACCOUNT_ID,
              name: "우리집 생활비 통장",
              kind: "asset",
              category: "financial",
              group: "accounts",
              ownership_kind: "joint",
              owner_member_id: null,
              included: true,
              owned_amount_krw: "280000000",
              basis_month: "2026-12",
              as_of_date: "2026-12-01",
              stale: false,
            },
            {
              asset_id: ASSET_LOAN,
              account_id: null,
              name: "주택담보대출",
              kind: "liability",
              category: "loan",
              group: "loan",
              ownership_kind: "individual",
              owner_member_id: PERSON_ME.id,
              included: true,
              owned_amount_krw: "100000000",
              basis_month: "2026-11",
              as_of_date: "2026-11-30",
              stale: true,
            },
          ],
        },
        investments: {
          count: 2,
          value_krw: "85000000",
          contributed_krw: "75000000",
          gain_krw: "10000000",
          return_percent: "13.3",
          missing_contribution_count: 0,
          items: [],
        },
        cards: { count: 2, items: [] },
        appliances: { count: 3, items: [] },
        insurance: {
          active_policy_count: 3,
          open_case_count: 1,
          claims_in_progress_count: 1,
          documents_required_count: 1,
          policies: [],
        },
        homecare: {
          overdue_count: 1,
          due_soon_count: 0,
          warranty_expiring_count: 1,
        },
        plan: {
          as_of: "2026-12-01",
          expected_income_count: 2,
          expected_income_known_krw: "8200000",
          expected_income_unknown_count: 0,
          spending_known_krw: "3200000",
          loan_known_krw: "1100000",
          transfer_known_krw: "2000000",
          excluded_known_krw: "0",
          planned_unknown_count: 0,
          unconverted_count: 0,
          margin_before_transfers_krw: "3900000",
          margin_after_transfers_krw: "1900000",
        },
        recent_activity: [
          {
            id: "act-1",
            action: "asset_month.batch_update",
            entity_type: "asset_month",
            entity_id: "m1",
            actor_user_id: PERSON_SPOUSE.id,
            occurred_at: new Date(Date.now() - 180_000).toISOString(),
          },
        ],
      });
    }

    if (path === "/api/v1/household-trends") {
      return json({
        to_month: "2026-12",
        months: 12,
        net_assets: [
          {
            month: "2026-10",
            assets_krw: "260000000",
            liabilities_krw: "102000000",
            net_assets_krw: "158000000",
            confirmed: true,
            item_count: 2,
            known_count: 2,
            entered_count: 2,
          },
          {
            month: "2026-11",
            assets_krw: "270000000",
            liabilities_krw: "101000000",
            net_assets_krw: "169000000",
            confirmed: true,
            item_count: 2,
            known_count: 2,
            entered_count: 2,
          },
          {
            month: "2026-12",
            assets_krw: "280000000",
            liabilities_krw: "100000000",
            net_assets_krw: "180000000",
            confirmed: false,
            item_count: 2,
            known_count: 2,
            entered_count: 2,
          },
        ],
        plan: [
          {
            month: "2026-11",
            as_of: "2026-11-30",
            income_count: 2,
            income_known_krw: "8200000",
            income_unknown_count: 0,
            actual_income_krw: "8200000",
            spending_known_krw: "3100000",
            loan_known_krw: "1100000",
            transfer_known_krw: "2000000",
            planned_unknown_count: 0,
            margin_before_transfers_krw: "4000000",
            margin_after_transfers_krw: "2000000",
          },
          {
            month: "2026-12",
            as_of: "2026-12-01",
            income_count: 2,
            income_known_krw: "8200000",
            income_unknown_count: 0,
            actual_income_krw: "8500000",
            spending_known_krw: "3200000",
            loan_known_krw: "1100000",
            transfer_known_krw: "2000000",
            planned_unknown_count: 0,
            margin_before_transfers_krw: "3900000",
            margin_after_transfers_krw: "1900000",
          },
        ],
      });
    }

    if (path === "/api/v1/accounts") {
      return json({
        items: [
          {
            id: ACCOUNT_ID,
            household_id: MEMBER_ME.household_id,
            asset_id: ASSET_CHECKING,
            institution_name: "국민은행",
            account_type: "checking",
            masked_number: "110-***-7890",
            has_number: true,
            purpose: "생활비 자동이체",
            opened_on: "2024-01-01",
            closed_on: null,
            status: "active",
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
            asset: {
              id: ASSET_CHECKING,
              household_id: MEMBER_ME.household_id,
              name: "우리집 생활비 통장",
              kind: "asset",
              category: "financial",
              ownership_kind: "joint",
              owner_member_id: null,
              household_share: "1",
              amount_basis: "owned",
              inclusion_status: "included",
              started_on: "2024-01-01",
              ended_on: null,
              status: "active",
              archived_at: null,
              note: null,
              version: 1,
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
              created_by_member_id: MEMBER_ME.member_id,
              updated_by_member_id: MEMBER_ME.member_id,
            },
          },
          {
            id: ACCOUNT_MG_ID,
            household_id: MEMBER_ME.household_id,
            asset_id: ASSET_MG,
            institution_name: "새마을금고",
            account_type: "savings",
            masked_number: mgAccountNumber ? "**** 6789" : null,
            has_number: mgAccountNumber !== null,
            purpose: null,
            opened_on: "2024-01-01",
            closed_on: null,
            status: "active",
            version: mgAccountVersion,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
            asset: {
              id: ASSET_MG,
              household_id: MEMBER_ME.household_id,
              name: mgAccountName,
              kind: "asset",
              category: "financial",
              ownership_kind: "joint",
              owner_member_id: null,
              household_share: "1",
              amount_basis: "owned",
              inclusion_status: "included",
              started_on: "2024-01-01",
              ended_on: null,
              status: "active",
              archived_at: null,
              note: null,
              version: mgAssetVersion,
              created_at: "2026-01-01T00:00:00Z",
              updated_at: "2026-01-01T00:00:00Z",
              created_by_member_id: MEMBER_ME.member_id,
              updated_by_member_id: MEMBER_ME.member_id,
            },
          },
        ],
        next_cursor: null,
      });
    }

    if (path === `/api/v1/accounts/${ACCOUNT_MG_ID}` && method === "PATCH") {
      if (req.headers()["if-match"] !== `"${mgAccountVersion}"`) {
        return json(
          { error: { code: "VERSION_CONFLICT", message: "다른 기기에서 수정했습니다." } },
          409,
        );
      }
      const body = req.postDataJSON() as {
        account_number?: string | null;
        asset?: { name: string; version: number };
      };
      if (body.asset) {
        if (body.asset.version !== mgAssetVersion)
          return json({ error: { code: "VERSION_CONFLICT" } }, 409);
        mgAccountName = body.asset.name;
        mgAssetVersion++;
      }
      if ("account_number" in body) mgAccountNumber = body.account_number ?? null;
      mgAccountVersion += 1;
      return json({
        id: ACCOUNT_MG_ID,
        version: mgAccountVersion,
        has_number: mgAccountNumber !== null,
      });
    }

    if (path === `/api/v1/assets/${ASSET_MG}` && method === "PATCH") {
      if (req.headers()["if-match"] !== `"${mgAssetVersion}"`) {
        return json(
          { error: { code: "VERSION_CONFLICT", message: "다른 기기에서 수정했습니다." } },
          409,
        );
      }
      const body = req.postDataJSON() as { name?: string };
      if (body.name) mgAccountName = body.name;
      mgAssetVersion += 1;
      // Mirrors real backend: PATCH /assets bumps linked account.version!
      mgAccountVersion += 1;
      return json({ id: ASSET_MG, name: mgAccountName, version: mgAssetVersion });
    }

    if (path === `/api/v1/accounts/${ACCOUNT_MG_ID}/reveal` && method === "POST") {
      return json({
        id: ACCOUNT_MG_ID,
        account_number: mgAccountNumber ?? "",
        display_for_seconds: 60,
      });
    }

    if (path === `/api/v1/accounts/${ACCOUNT_ID}/reveal` && method === "POST") {
      return json({ id: ACCOUNT_ID, account_number: "110-123-456789", display_for_seconds: 60 });
    }

    if (path === "/api/v1/assets") {
      return json({
        items: [
          {
            id: ASSET_CHECKING,
            household_id: MEMBER_ME.household_id,
            name: "우리집 생활비 통장",
            kind: "asset",
            category: "financial",
            ownership_kind: "joint",
            owner_member_id: null,
            household_share: "1",
            amount_basis: "owned",
            inclusion_status: "included",
            started_on: "2024-01-01",
            ended_on: null,
            status: "active",
            archived_at: null,
            note: null,
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
          {
            id: ASSET_LOAN,
            household_id: MEMBER_ME.household_id,
            name: "주택담보대출",
            kind: "liability",
            category: "loan",
            ownership_kind: "individual",
            owner_member_id: PERSON_ME.id,
            household_share: "1",
            amount_basis: "owned",
            inclusion_status: "included",
            started_on: "2024-01-01",
            ended_on: null,
            status: "active",
            archived_at: null,
            note: "고정금리 3.8%",
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
        ],
        next_cursor: null,
      });
    }

    if (
      path.startsWith("/api/v1/asset-months/") &&
      path.endsWith("/batch-values") &&
      method === "PUT"
    ) {
      batchSavedCount++;
      return json({
        month: "2026-12",
        revision_id: "rev-2",
        revision_no: 2,
        version: 2,
        state: "draft",
        previous_revision_id: null,
        reopened_reason: null,
        confirmed_at: null,
        confirmed_by_member_id: null,
        created_at: "2026-12-01T00:00:00Z",
        scope_stale: false,
        totals: {
          assets_krw: "285000000",
          liabilities_krw: "100000000",
          net_assets_krw: "185000000",
        },
        values: [],
        next_cursor: null,
      });
    }

    if (path.startsWith("/api/v1/asset-months/")) {
      const m = path.split("/").pop() || "2026-12";
      return json({
        month: m,
        revision_id: `rev-${m}`,
        revision_no: 1,
        version: 1,
        state: m === "2026-11" ? "confirmed" : "draft",
        previous_revision_id: null,
        reopened_reason: null,
        confirmed_at: null,
        confirmed_by_member_id: null,
        created_at: "2026-12-01T00:00:00Z",
        scope_stale: false,
        totals: {
          assets_krw: "280000000",
          liabilities_krw: "100000000",
          net_assets_krw: "180000000",
        },
        values: [
          {
            id: "mv-1",
            asset_id: ASSET_CHECKING,
            name: "우리집 생활비 통장",
            kind: "asset",
            category: "financial",
            ownership_kind: "joint",
            owner_member_id: null,
            household_share: "1",
            amount_basis: "owned",
            inclusion_status: "included",
            started_on: "2024-01-01",
            ended_on: null,
            source_asset_version: 1,
            input_amount_krw: m === "2026-11" ? "270000000" : "280000000",
            owned_amount_krw: m === "2026-11" ? "270000000" : "280000000",
            as_of_date: "2026-12-01",
            verification_state: "entered",
            origin: "manual",
            origin_revision_id: null,
            change_reason: null,
            version: 1,
          },
        ],
        next_cursor: null,
      });
    }

    if (path === "/api/v1/household-comparison") {
      return json({
        from_month: "2026-11",
        to_month: "2026-12",
        from_confirmed: true,
        to_confirmed: false,
        from_assets_krw: "270000000",
        from_liabilities_krw: "101000000",
        from_net_assets_krw: "169000000",
        to_assets_krw: "280000000",
        to_liabilities_krw: "100000000",
        to_net_assets_krw: "180000000",
        net_delta_krw: "11000000",
        change_percent: "6.51",
        filters: {},
        items: [
          {
            asset_id: ASSET_CHECKING,
            name: "우리집 생활비 통장",
            kind: "asset",
            category: "financial",
            ownership_kind: "joint",
            owner_member_id: null,
            included: true,
            from_amount_krw: "270000000",
            from_basis_month: "2026-11",
            to_amount_krw: "280000000",
            to_basis_month: "2026-12",
            delta_krw: "10000000",
            net_assets_delta_krw: "10000000",
            status: "changed",
          },
        ],
      });
    }

    if (path === "/api/v1/expense-plan-summary") return json({ combined_known_krw: "320000" });
    if (path === "/api/v1/income/summary")
      return json({
        totals: { earned_net_krw: "0", insurance_net_krw: "0", net_inflow_krw: "0" },
        members: [],
        expected: { known_amount_krw: "0", unknown_count: 0, members: [] },
      });
    if (path === "/api/v1/expense-plans") {
      return json({
        items: [
          {
            id: PLAN_ID,
            household_id: MEMBER_ME.household_id,
            version: 1,
            ended_on: null,
            end_reason: null,
            history: [],
            versions: [
              {
                id: "pv-1",
                effective_from: "2024-01-01",
                effective_until: null,
                monthly_equivalent_krw: "320000",
                budget_treatment: "included",
                tracking_mode: "plan_only",
                plan_kind: "recurring",
                title: "아파트 관리비",
                category: "주거·관리비",
                economic_type: "expense",
                frequency: "monthly",
                interval_count: 1,
                due_day: 25,
                expected_amount_krw: "320000",
                subject_member_id: null,
              },
            ],
          },
        ],
        next_cursor: null,
      });
    }

    if (path === "/api/v1/expense-plans/calendar") {
      return json({
        month: "2026-12",
        total_due_krw: "320000",
        paid_krw: calendarChecked ? "320000" : "0",
        remaining_krw: calendarChecked ? "0" : "320000",
        checked_count: calendarChecked ? 1 : 0,
        total_count: 1,
        items: [
          {
            rule_id: PLAN_ID,
            version_id: "pv-1",
            title: "아파트 관리비",
            category: "주거·관리비",
            economic_type: "expense",
            plan_kind: "recurring",
            budget_treatment: "included",
            subject_member_id: null,
            account_id: ACCOUNT_ID,
            card_id: null,
            expected_amount_krw: "320000",
            due_date: "2026-12-25",
            due_day: 25,
            checked: calendarChecked,
            check_id: calendarChecked ? "00000000-0000-4000-8000-000000000678" : null,
            check_version: calendarChecked ? 1 : null,
            paid_on: calendarChecked ? "2026-12-01" : null,
            checked_by_member_id: calendarChecked ? MEMBER_ME.member_id : null,
          },
        ],
      });
    }

    if (path === `/api/v1/expense-plans/${PLAN_ID}/paid-check`) {
      calendarChecked = method === "POST";
      return json({ checked: calendarChecked });
    }

    if (path === "/api/v1/cards") {
      return json({
        items: [
          {
            id: CARD_ID,
            household_id: MEMBER_ME.household_id,
            owner_member_id: PERSON_ME.id,
            issuer_name: "현대카드",
            product_name: "ZERO Edition3",
            alias: "생활비 주력카드",
            card_type: "credit",
            annual_fee_krw: "15000",
            is_family_card: false,
            last_four: "0002",
            masked_number: "4000-****-****-0002",
            has_secret: true,
            has_stored_details: true,
            settlement_day: 14,
            settlement_account_id: ACCOUNT_ID,
            settlement_account_status: "active",
            started_on: "2025-01-01",
            ended_on: null,
            status: "active",
            note: null,
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
        ],
        next_cursor: null,
      });
    }

    if (path === `/api/v1/cards/${CARD_ID}/stored-details/reveal` && method === "POST") {
      return json({
        card_id: CARD_ID,
        household_id: MEMBER_ME.household_id,
        pan: "4000000000000002",
        expiry_month: 12,
        expiry_year: 2029,
        cvc: "789",
        checksum_valid: true,
        version: 1,
      });
    }

    if (path === "/api/v1/insurance/cases") {
      return json({
        items: [
          {
            id: CASE_ID,
            household_id: MEMBER_ME.household_id,
            title: "발목 염좌 통원 치료",
            patient_member_id: PERSON_ME.id,
            start_on: "2026-11-20",
            end_on: null,
            treatment_state: "ongoing",
            financial_state: "open",
            net_burden_krw: "57500",
            version: 1,
            created_at: "2026-11-20T00:00:00Z",
            updated_at: "2026-11-20T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
        ],
        next_cursor: null,
      });
    }

    // Exercise compatibility with a server exposing only the original collections.
    if (path === `/api/v1/insurance/cases/${CASE_ID}/workspace`)
      return json({ error: { code: "NOT_FOUND", message: "기존 경로 사용" } }, 404);
    if (path === `/api/v1/insurance/cases/${CASE_ID}`) {
      return json({
        id: CASE_ID,
        household_id: MEMBER_ME.household_id,
        title: "발목 염좌 통원 치료",
        patient_member_id: PERSON_ME.id,
        start_on: "2026-11-20",
        end_on: null,
        diagnosis_note: "정형외과 물리치료",
        treatment_state: "ongoing",
        financial_state: "open",
        version: 1,
        created_at: "2026-11-20T00:00:00Z",
        updated_at: "2026-11-20T00:00:00Z",
        created_by_member_id: MEMBER_ME.member_id,
        updated_by_member_id: MEMBER_ME.member_id,
      });
    }

    if (path === `/api/v1/insurance/cases/${CASE_ID}/summary`) {
      return json({
        case_id: CASE_ID,
        medical_paid_krw: quickVisitCreated ? "115000" : "57500",
        medical_refunded_krw: "0",
        net_medical_krw: quickVisitCreated ? "115000" : "57500",
        insurance_received_krw: "30000",
        insurance_returned_krw: "0",
        net_received_krw: "30000",
        net_burden_krw: quickVisitCreated ? "85000" : "27500",
        benefits: [],
      });
    }

    if (path === `/api/v1/insurance/cases/${CASE_ID}/quick-visit` && method === "POST") {
      quickVisitCreated = true;
      return json({ hospital_node: {}, pharmacy_node: {}, expenses: [] }, 201);
    }

    if (path === `/api/v1/insurance/cases/${CASE_ID}/nodes`) {
      return json({ items: [], next_cursor: null });
    }

    if (path === "/api/v1/insurance/medical-expenses" || path === "/api/v1/insurance/claims") {
      return json({ items: [], next_cursor: null });
    }

    if (path === "/api/v1/insurance/policies") {
      return json({
        items: [
          {
            id: POLICY_ID,
            household_id: MEMBER_ME.household_id,
            insurer: "삼성화재",
            product_name: "4세대 실손의료보험",
            coverage_start: "2023-01-01",
            coverage_end: null,
            insured_member_id: PERSON_ME.id,
            policyholder_member_id: PERSON_ME.id,
            has_number: true,
            masked_number: "1234-****-9012",
            status: "active",
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
        ],
        next_cursor: null,
      });
    }

    if (path === `/api/v1/insurance/policies/${POLICY_ID}/reveal` && method === "POST") {
      return json({ id: POLICY_ID, policy_number: "1234-5678-9012", display_for_seconds: 60 });
    }

    if (path === "/api/v1/documents") {
      return json({ items: [], next_cursor: null });
    }

    if (path === "/api/v1/homecare/status") {
      return json({
        as_of: "2026-12-01",
        items: [
          {
            id: LINK_ID,
            household_id: MEMBER_ME.household_id,
            appliance_id: "app-1",
            appliance_name: "주방 정수기",
            appliance_location: "주방",
            consumable_id: "con-1",
            consumable_name: "나노필터",
            unit: "개",
            quantity_per_replacement: 1,
            interval_count: 6,
            interval_unit: "months",
            last_replaced_on: "2026-05-01",
            last_replacement_id: null,
            next_check_on: "2026-11-01",
            next_check_override: null,
            next_check_source: "interval",
            stock_quantity: 2,
            stock_version: 3,
            as_of: "2026-12-01",
            replacement_due: true,
            purchase_needed: false,
            low_stock: false,
            low_stock_threshold: 1,
            active: true,
            sku_or_model: null,
            note: null,
            version: 1,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
        ],
        next_cursor: null,
      });
    }

    if (path === `/api/v1/appliance-consumables/${LINK_ID}/replacements` && method === "POST") {
      return json(
        {
          id: "00000000-0000-4000-8000-000000000898",
          replacement_id: REPLACEMENT_ID,
          stock_version: 4,
        },
        201,
      );
    }

    if (
      path === `/api/v1/appliance-consumables/${LINK_ID}/replacements/${REPLACEMENT_ID}/cancel` &&
      method === "POST"
    ) {
      replacementCancelled = true;
      return json({ cancelled: true });
    }

    if (path === "/api/v1/search") {
      return json({
        query: url.searchParams.get("q") || "",
        total: 1,
        items: [
          {
            kind: "insurance_case",
            id: CASE_ID,
            title: "발목 염좌 통원 치료",
            subtitle: "2026-11-20 · 진행 중",
            route: `/insurance/cases/${CASE_ID}`,
          },
        ],
      });
    }

    if (path === "/api/v1/reports/annual") {
      return json({
        year: 2026,
        as_of_month: "2026-12",
        start_net_assets_krw: "145000000",
        end_net_assets_krw: "180000000",
        net_assets_change_krw: "35000000",
        total_actual_income_krw: "96000000",
        total_bonus_received_krw: "12000000",
        annual_planned_spending_krw: "38400000",
        annual_planned_loan_krw: "13200000",
        annual_planned_transfer_krw: "24000000",
        annual_card_fees_krw: "45000",
        medical: {
          medical_paid_krw: "1200000",
          medical_refunded_krw: "0",
          net_medical_krw: "1200000",
          insurance_received_krw: "900000",
          insurance_returned_krw: "0",
          net_received_krw: "900000",
          recovery_percent: "75.0",
        },
        months: [
          {
            month: "2026-01",
            assets_krw: "245000000",
            liabilities_krw: "100000000",
            net_assets_krw: "145000000",
            actual_income_krw: "8000000",
            planned_spending_krw: "3200000",
            planned_loan_krw: "1100000",
            planned_transfer_krw: "2000000",
          },
          {
            month: "2026-12",
            assets_krw: "280000000",
            liabilities_krw: "100000000",
            net_assets_krw: "180000000",
            actual_income_krw: "8500000",
            planned_spending_krw: "3200000",
            planned_loan_krw: "1100000",
            planned_transfer_krw: "2000000",
          },
        ],
        owners: [
          {
            owner_member_id: null,
            ownership_kind: "joint",
            display_name: "공동",
            assets_krw: "280000000",
            liabilities_krw: "0",
            net_assets_krw: "280000000",
            included_count: 1,
          },
        ],
      });
    }

    return json({ items: [], next_cursor: null });
  });

  return {
    getBatchSavedCount: () => batchSavedCount,
    isCalendarChecked: () => calendarChecked,
    isQuickVisitCreated: () => quickVisitCreated,
    isReplacementCancelled: () => replacementCancelled,
    getMgAccountNumber: () => mgAccountNumber,
    sawPeopleHeader: () => sawPeopleHeader,
  };
}

test.describe("SallimBook v2 Overhaul E2E", () => {
  test("Home dashboard, owner filter, theme toggle & zero horizontal overflow", async ({
    page,
  }) => {
    await mockV2Api(page);
    await page.goto("/");

    await expect(page.getByText("180,000,000원").first()).toBeVisible();
    await expect(page.getByText("오늘 챙길 일")).toBeVisible();
    await expect(page.getByText("소모품 교체 기한 경과 1건")).toBeVisible();
    await expect(page.getByText("우리 집 최근 활동")).toBeVisible();

    // Filter by 공동
    await page.getByRole("button", { name: "공동", exact: true }).click();
    await expect(page.getByText("280,000,000원").first()).toBeVisible();

    // Toggle theme (system -> light -> dark)
    const themeBtn = page.getByRole("button", { name: /화면 테마 전환/ });
    await themeBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await themeBtn.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Verify no horizontal overflow on viewport (critical for mobile!)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow).toBe(false);
  });

  test("Assets: frictionless account reveal, batch balance update & live comparison", async ({
    page,
  }) => {
    const state = await mockV2Api(page);
    await page.goto("/assets");

    // 1-tap account reveal (no 5-min re-login!)
    await expect(page.getByText("우리집 생활비 통장")).toBeVisible();
    await page.getByRole("button", { name: "계좌번호 보기" }).click();
    await expect(page.getByText("110-123-456789")).toBeVisible();

    // Switch to inline batch balance update
    await page.getByRole("tab", { name: "월말 업데이트" }).click();
    const input = page.getByLabel("우리집 생활비 통장 금액 (원)");
    await input.fill("285000000");
    await page.getByRole("button", { name: "변경사항 일괄 저장" }).click();
    await expect(page.getByText("변경사항을 일괄 저장했어요.")).toBeVisible();
    expect(state.getBatchSavedCount()).toBe(1);

    // Switch to unconfirmed live comparison
    await page.getByRole("tab", { name: "월간 비교" }).click();
    await expect(page.getByText("실시간 월간 순자산 비교")).toBeVisible();
    await expect(page.getByText("+11,000,000원 (6.51%)")).toBeVisible();
  });

  test("Money Flow: auto payment calendar 1-tap toggle & passwordless card reveal", async ({
    page,
  }) => {
    const state = await mockV2Api(page);
    await page.goto("/living?tab=calendar");

    await expect(page.getByText("0 / 1건 완료 (0%)")).toBeVisible();
    await page.getByRole("button", { name: /아파트 관리비/ }).click();
    await expect(page.getByText("1 / 1건 완료 (100%)")).toBeVisible();
    expect(state.isCalendarChecked()).toBe(true);

    // Cards tab: passwordless 1-tap PAN + CVC reveal
    await page.getByRole("tab", { name: "카드" }).click();
    await page.getByRole("button", { name: /생활비 주력카드/ }).click();
    await page.getByRole("button", { name: "카드번호·CVC 보기" }).click();
    await expect(page.getByText("4000 0000 0000 0002")).toBeVisible();
    await expect(page.getByText("CVC 789")).toBeVisible();
  });

  test("Insurance: policy reveal & one-stop Case Workspace quick-visit", async ({ page }) => {
    const state = await mockV2Api(page);
    await page.goto("/insurance?tab=policies");

    await page.getByRole("button", { name: "증권번호 보기" }).click();
    await expect(page.getByText("1234-5678-9012")).toBeVisible();

    await page.goto(`/insurance/cases/${CASE_ID}`);
    await expect(page.getByText("발목 염좌 통원 치료")).toBeVisible();
    // Ensure NO "no card photo" upload checkbox exists
    await expect(page.getByText("카드 사진이 아님")).toHaveCount(0);

    await page.getByRole("button", { name: "진료 + 약국 한 번에 추가" }).click();
    await page.getByLabel("병원 이름 *").fill("연세정형외과");
    await page.getByLabel("병원비 (원)").fill("45000");
    await page.getByLabel("약국 이름 (선택)").fill("온누리약국");
    await page.getByLabel("약제비 (원)").fill("12500");
    await page.getByRole("button", { name: "한 번에 저장" }).click();

    await expect(page.getByText("진료·약국 기록을 한 번에 저장했어요.")).toBeVisible();
    expect(state.isQuickVisitCreated()).toBe(true);
  });

  test("Homecare 1-tap replace with 5s Undo, Global Search & Annual Report", async ({ page }) => {
    const state = await mockV2Api(page);
    await page.goto("/homecare");

    await page.getByRole("button", { name: "지금 교체 완료" }).click();
    await expect(page.getByText(/나노필터 교체 완료!/)).toBeVisible();
    await page.getByRole("button", { name: "되돌리기" }).click();
    await expect(page.getByText("교체 기록을 되돌렸어요.")).toBeVisible();
    expect(state.isReplacementCancelled()).toBe(true);

    // Global Search modal
    await page.getByRole("button", { name: "전체 검색 열기" }).click();
    await page.getByPlaceholder("계좌, 카드, 지출, 보험, 가전·소모품 검색...").fill("발목");
    await page.getByRole("button", { name: /발목 염좌 통원 치료/ }).click();
    await expect(page).toHaveURL(new RegExp(`/insurance/cases/${CASE_ID}`));

    // Annual Report
    await page.goto("/reports/annual");
    await expect(page.getByText("2026년 우리 집 결산")).toBeVisible();
    await expect(page.getByText("+35,000,000원")).toBeVisible();
    await expect(page.getByText("회수율 75.0%")).toBeVisible();
  });

  test("Offline read-only banner displays cleanly when network drops", async ({
    page,
    context,
  }) => {
    await mockV2Api(page);
    await page.goto("/");
    await expect(page.getByText("180,000,000원").first()).toBeVisible();

    await context.setOffline(true);
    await expect(page.getByText(/오프라인 읽기 전용 모드예요/)).toBeVisible();
    await context.setOffline(false);
  });

  test("v2.0.2: add account number & rename without 409 conflict, 4-digit card mask & people header", async ({
    page,
  }) => {
    const state = await mockV2Api(page);
    await page.goto("/assets");

    // Existing account without number shows "+ 번호 추가"
    await expect(page.getByText("새마을금고 비상금")).toBeVisible();
    await page.getByRole("button", { name: /계좌번호 미등록/ }).click();

    await page.getByRole("textbox", { name: /계좌번호/ }).fill("9002-1234-56789");
    await page.getByLabel("계좌 이름 *").fill("새마을금고 저축통장");
    await page.getByRole("button", { name: "저장", exact: true }).click();

    await expect(page.getByText("계좌 정보를 저장했어요.")).toBeVisible();
    expect(state.getMgAccountNumber()).toBe("9002-1234-56789");
    expect(state.sawPeopleHeader()).toBe(true);

    // Card list renders 4-digit grouped masked PAN
    await page.goto("/living?tab=cards");
    await expect(page.getByText(/•••• •••• •••• 0002/)).toBeVisible();
  });

  test("v2.1.0: 422 Korean error, EditCaseSheet preserves diagnosis_note, CLAIM_STATE_KO, RecordPayout clear & retype, and zero-edit confirm", async ({
    page,
  }) => {
    await mockV2Api(page);

    let patchedCaseBody: Record<string, unknown> | null = null;
    let recordedPayoutAmount: string | null = null;
    let confirmedMonth = false;
    const CLAIM_REVIEW_ID = "00000000-0000-4000-8000-000000000901";
    const CLAIM_DECIDED_ID = "00000000-0000-4000-8000-000000000902";
    const CLAIM_CLOSED_ID = "00000000-0000-4000-8000-000000000903";

    await page.route("**/api/v1/insurance/cases/" + CASE_ID, async (route) => {
      if (route.request().method() === "PATCH") {
        patchedCaseBody = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: CASE_ID,
            household_id: MEMBER_ME.household_id,
            title: patchedCaseBody.title ?? "발목 염좌 통원 치료",
            patient_member_id: PERSON_ME.id,
            start_on: "2026-11-20",
            end_on: null,
            diagnosis_note: patchedCaseBody.diagnosis_note ?? null,
            treatment_state: "ongoing",
            financial_state: "open",
            version: 2,
          }),
        });
      }
      return route.fallback();
    });

    await page.route("**/api/v1/insurance/claims**", async (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            items: [
              {
                id: CLAIM_REVIEW_ID,
                household_id: MEMBER_ME.household_id,
                case_id: CASE_ID,
                policy_id: POLICY_ID,
                claim_state: "reviewing",
                submitted_on: "2026-11-22",
                requested_krw: "57500",
                decided_krw: null,
                claim_ref: "CLM-1",
                decision_note: null,
                evidence_summaries: [],
                version: 1,
              },
              {
                id: CLAIM_DECIDED_ID,
                household_id: MEMBER_ME.household_id,
                case_id: CASE_ID,
                policy_id: POLICY_ID,
                claim_state: "decided",
                submitted_on: "2026-11-23",
                requested_krw: "40000",
                decided_krw: "35000",
                claim_ref: "CLM-2",
                decision_note: null,
                evidence_summaries: [],
                version: 1,
              },
              {
                id: CLAIM_CLOSED_ID,
                household_id: MEMBER_ME.household_id,
                case_id: CASE_ID,
                policy_id: POLICY_ID,
                claim_state: "closed",
                submitted_on: "2026-11-24",
                requested_krw: "20000",
                decided_krw: "20000",
                claim_ref: "CLM-3",
                decision_note: null,
                evidence_summaries: [],
                version: 1,
              },
            ],
            next_cursor: null,
          }),
        });
      }
      return route.fallback();
    });

    await page.route("**/api/v1/insurance/payouts", async (route) => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON() as { amount_krw?: string };
        recordedPayoutAmount = body.amount_krw ?? null;
        return route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ id: "po-1", version: 1 }),
        });
      }
      return route.fallback();
    });

    await page.route("**/api/v1/asset-months/*/confirm", async (route) => {
      confirmedMonth = true;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          month: "2026-12",
          revision_id: "rev-2026-12",
          revision_no: 1,
          version: 2,
          state: "confirmed",
          totals: {
            assets_krw: "280000000",
            liabilities_krw: "100000000",
            net_assets_krw: "180000000",
          },
          values: [],
          next_cursor: null,
        }),
      });
    });

    // 1. AnnualReportPage: bonus is included in actual income, never double-counted
    await page.goto("/reports/annual");
    await expect(page.getByText("96,000,000원")).toBeVisible();
    await expect(page.getByText("상여 수령 12,000,000원 포함")).toBeVisible();
    await expect(page.getByText("108,000,000원")).toHaveCount(0);

    // 2. CaseWorkspacePage: CLAIM_STATE_KO labels + RecordPayoutSheet clear & retype + EditCaseSheet preserves diagnosis_note
    await page.goto(`/insurance/cases/${CASE_ID}`);
    await expect(page.getByText("심사 중")).toBeVisible();
    await expect(page.getByText("지급 결정")).toBeVisible();
    await expect(page.getByText("종결")).toBeVisible();

    // RecordPayoutSheet: open on decided claim (prefilled 35,000), clear, type 32000, submit
    const payoutButtons = page.getByRole("button", { name: "수령 기록" });
    await payoutButtons.nth(1).click();
    const payoutInput = page.getByLabel("수령 금액 (원) *");
    await expect(payoutInput).toHaveValue("35,000");
    await payoutInput.fill("");
    await expect(payoutInput).toHaveValue("");
    await payoutInput.fill("32000");
    await page.getByRole("button", { name: "수령 완료 저장" }).click();
    await expect(page.getByText("보험금 수령을 기록했어요.")).toBeVisible();
    expect(recordedPayoutAmount).toBe("32000");

    // EditCaseSheet: open, change only title, ensure diagnosis_note is preserved in PATCH payload
    await page.getByRole("button", { name: "사건 수정" }).click();
    await expect(page.getByLabel("진단·메모 (선택)")).toHaveValue("정형외과 물리치료");
    await page.getByLabel("사건 이름 *").fill("발목 염좌 물리치료");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("보험 사건을 수정했어요.")).toBeVisible();
    expect(patchedCaseBody).toMatchObject({
      title: "발목 염좌 물리치료",
      diagnosis_note: "정형외과 물리치료",
    });

    // 3. FastAPI 422 FieldError list renders clean Korean message (never [object Object])
    await page.route("**/api/v1/assets", async (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill({
          status: 422,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "VALIDATION_ERROR",
              message: "입력 값을 확인해 주세요.",
              fields: [{ field: "body.name", code: "string_too_short" }],
            },
          }),
        });
      }
      return route.fallback();
    });

    await page.goto("/assets");
    await page.getByRole("button", { name: "부동산·대출·기타 자산 추가" }).click();
    await page.getByLabel("이름 *").fill("테스트");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("입력 내용을 확인해 주세요. (이름)")).toBeVisible();
    await expect(page.getByText("[object Object]")).toHaveCount(0);

    // 4. "이 달 마감" works with 0 edits
    await page.getByRole("button", { name: "취소" }).click();
    await page.getByRole("tab", { name: "월말 업데이트" }).click();
    await page.getByRole("button", { name: "이 달 마감" }).click();
    await expect(page.getByText(/마감 저장했어요/)).toBeVisible();
    expect(confirmedMonth).toBe(true);
  });
});

// Exercise the actual test-APK predicates against React. The device job separately
// verifies native forms, local session state and the HTTPS connection.
test("Android onboarding probes follow login, cancellation and the authenticated home", async ({
  page,
}) => {
  const asset = (name: string) =>
    readFileSync(`android/app/src/androidTest/assets/sallimbook_cloud_${name}.js`, "utf8");
  const setup = asset("setup");
  const home = asset("authenticated_home");
  await mockV2Api(page);
  await page.addInitScript(() => {
    let attempts = 0;
    let authenticated = false;
    const methods = [
      "getAppLock",
      "getSession",
      "getSetupStatus",
      "createHousehold",
      "apiRequest",
      "cancelApiRequest",
      "updateWidgetData",
      "getNotificationPermission",
      "scheduleReminders",
      "removeListener",
    ].map((name) => ({ name, rtype: "promise" }));
    Object.assign(window, {
      CapacitorCustomPlatform: { name: "android" },
      Capacitor: {
        PluginHeaders: [{ name: "SallimBookAuth", methods: [...methods, { name: "addListener" }] }],
        nativeCallback: () => "synthetic-listener",
        nativePromise: async (
          _: string,
          method: string,
          options: { path: string; method: string; headers: Record<string, string> },
        ) => {
          const success = (value: unknown) => ({ ok: true, value });
          if (method === "getSession") return success({ available: true, authenticated });
          if (method === "getAppLock")
            return success({ enabled: false, locked: false, graceMillis: 60000 });
          if (method === "getSetupStatus") return success({ available: !authenticated });
          if (method === "createHousehold") {
            authenticated = ++attempts === 2;
            return success({ status: authenticated ? "authenticated" : "cancelled" });
          }
          if (method === "apiRequest") {
            if (!authenticated || options.method !== "GET")
              throw new Error("Unexpected test request");
            const response = await fetch(options.path, { headers: options.headers });
            return success({
              status: response.status,
              headers: { "content-type": "application/json" },
              bodyText: await response.text(),
            });
          }
          return success({});
        },
      },
    });
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(home)).toBe(false);
  const start = page.getByRole("button", { name: "가계 시작하기" });
  await page.waitForFunction(`(${setup})(false)`);
  await expect(start).toBeEnabled();
  expect(await page.evaluate(`(${setup})(true)`)).toBe(true);
  await expect(start).toBeEnabled();
  expect(await page.evaluate(home)).toBe(false);
  await page.waitForFunction(`(${setup})(false)`);
  expect(await page.evaluate(`(${setup})(true)`)).toBe(true);
  await expect(page.getByText("180,000,000원").first()).toBeVisible();
  expect(await page.evaluate(home)).toBe(true);
  expect(await page.evaluate(asset("home_state"))).toBe("1111000111");
  expect(await page.evaluate(asset("care_error"))).toBe("NONE");
  await page.locator("main").evaluate((main) => {
    const error = document.createElement("div");
    error.setAttribute("role", "alert");
    main.append(error);
  });
  expect(await page.evaluate(home)).toBe(false);
  expect(await page.evaluate(asset("care_error"))).toBe("OTHER");
});
