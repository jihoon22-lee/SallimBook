import { expect, type Page } from "@playwright/test";

export const MEMBER_ME = {
  user_id: "00000000-0000-4000-8000-000000000001",
  member_id: "00000000-0000-4000-8000-000000000011",
  household_id: "00000000-0000-4000-8000-000000000100",
  display_name: "지훈",
  role: "owner",
};

export const PERSON_ME = {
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

export const PERSON_SPOUSE = {
  ...PERSON_ME,
  id: "00000000-0000-4000-8000-000000000012",
  member_id: "00000000-0000-4000-8000-000000000012",
  display_name: "수진",
  relation: "member",
};

export const PERSON_PARENT = {
  ...PERSON_ME,
  id: "00000000-0000-4000-8000-000000000013",
  member_id: null,
  display_name: "어머니",
  relation: "parent",
};

export const ASSET_CHECKING = "00000000-0000-4000-8000-000000000201";
const ASSET_LOAN = "00000000-0000-4000-8000-000000000202";
const ASSET_MG = "00000000-0000-4000-8000-000000000203";
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000301";
const ACCOUNT_MG_ID = "00000000-0000-4000-8000-000000000302";
export const CARD_ID = "00000000-0000-4000-8000-000000000401";
const PLAN_ID = "00000000-0000-4000-8000-000000000501";
const CARD_PLAN_ID = "00000000-0000-4000-8000-000000000502";
const SALARY_ID = "00000000-0000-4000-8000-000000000551";
const SALARY_RECORD_ID = "00000000-0000-4000-8000-000000000561";
export const POLICY_ID = "00000000-0000-4000-8000-000000000601";
const CAR_POLICY_ID = "00000000-0000-4000-8000-000000000602";
export const CASE_ID = "00000000-0000-4000-8000-000000000701";
const LINK_ID = "00000000-0000-4000-8000-000000000801";
const REPLACEMENT_ID = "00000000-0000-4000-8000-000000000899";
export const CLAIM_ID = "00000000-0000-4000-8000-000000000901";

/** A claim the insurer wants more documents for. */
const CLAIM = {
  id: CLAIM_ID,
  household_id: MEMBER_ME.household_id,
  case_id: CASE_ID,
  policy_id: POLICY_ID,
  claim_state: "documents_required",
  submitted_on: "2026-12-01",
  requested_krw: "57500",
  decided_krw: null,
  claim_reference: null,
  decision_note: "진단서 원본",
  expense_count: 0,
  received_krw: "0",
  returned_krw: "0",
  net_received_krw: "0",
  version: 1,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  created_by_member_id: MEMBER_ME.member_id,
  updated_by_member_id: MEMBER_ME.member_id,
};

/** The mock household lives on one day, so no test depends on the date it runs. */
const NOW = "2026-12-15T09:00:00+09:00";

type Body = Record<string, unknown>;

export async function mockV2Api(
  page: Page,
  {
    olderServer = false,
    activity = [],
    answers = {},
  }: {
    olderServer?: boolean;
    activity?: object[];
    /** What one test needs answered differently, by path. */
    answers?: Record<string, (body: Body) => Body>;
  } = {},
) {
  await page.clock.setFixedTime(NOW);
  // Two sheets under one key leave a copy behind that no button closes.
  page.on("console", (message) => {
    if (message.type() === "error") expect.soft(message.text()).not.toContain("same key");
  });
  let calendarChecked = false;
  let salaryReceived = false;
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
        body: JSON.stringify(answers[path]?.(body as Body) ?? body),
      });

    if (path === "/api/v1/me") return json(MEMBER_ME);
    if (path === "/api/v1/auth/web/csrf") return json({ csrf_token: "synthetic-csrf-token" });
    if (path === "/api/v1/household/people") {
      // The server lists the newest first; the screens put them in the family's order.
      return json({ items: [PERSON_PARENT, PERSON_SPOUSE, PERSON_ME], next_cursor: null });
    }

    if (path === "/api/v1/household-overview") {
      const added = {
        upcoming_payments: {
          from_date: "2026-12-15",
          through: "2026-12-22",
          count: 2,
          known_krw: "320000",
          unknown_count: 1,
          items: [
            {
              rule_id: PLAN_ID,
              month: "2026-12",
              title: "아파트 관리비",
              due_date: "2026-12-20",
              expected_amount_krw: "320000",
              economic_type: "expense",
              account_id: ACCOUNT_ID,
              card_id: null,
              payment_method_name: "우리집 생활비 통장",
            },
            {
              rule_id: "00000000-0000-4000-8000-000000000502",
              month: "2026-12",
              title: "도시가스",
              due_date: "2026-12-22",
              expected_amount_krw: null,
              economic_type: "expense",
              account_id: null,
              card_id: null,
              payment_method_name: null,
            },
          ],
        },
        attention: [
          {
            kind: "replacement",
            id: LINK_ID,
            title: "나노필터 교체",
            detail: "주방 정수기, 재고 2개",
            due_on: "2026-12-11",
            days_left: -4,
            route: `/homecare?tab=due&focus=${LINK_ID}`,
          },
          {
            kind: "claim_documents",
            id: CLAIM_ID,
            title: "발목 염좌 통원 치료 청구 서류",
            detail: "초진 차트",
            due_on: null,
            days_left: null,
            route: `/insurance/cases/${CASE_ID}?focus=${CLAIM_ID}`,
          },
        ],
      };
      return json({
        ...(olderServer ? {} : added),
        month: url.searchParams.get("month") || "2026-12",
        holdings: {
          assets_krw: "280000000",
          liabilities_krw: "100000000",
          net_assets_krw: "180000000",
          item_count: 3,
          known_count: 2,
          current_count: 1,
          stale_count: 1,
          missing_count: 1,
          oldest_basis_month: "2026-11",
          groups: [
            {
              group: "accounts",
              assets_krw: "280000000",
              liabilities_krw: "0",
              count: 2,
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
              ...(olderServer ? {} : { display_group: "cash" }),
              ownership_kind: "joint",
              owner_member_id: null,
              included: true,
              input_amount_krw: "280000000",
              household_share: "1",
              amount_basis: "owned",
              owned_amount_krw: "280000000",
              basis_month: "2026-12",
              as_of_date: "2026-12-01",
              stale: false,
            },
            {
              asset_id: ASSET_MG,
              account_id: ACCOUNT_MG_ID,
              name: mgAccountName,
              kind: "asset",
              category: "financial",
              group: "accounts",
              ...(olderServer ? {} : { display_group: "savings" }),
              ownership_kind: "joint",
              owner_member_id: null,
              included: true,
              input_amount_krw: null,
              household_share: "1",
              amount_basis: "owned",
              owned_amount_krw: null,
              basis_month: null,
              as_of_date: null,
              stale: false,
            },
            {
              asset_id: ASSET_LOAN,
              account_id: null,
              name: "주택담보대출",
              kind: "liability",
              category: "loan",
              group: "loan",
              ...(olderServer ? {} : { display_group: "loan" }),
              ownership_kind: "individual",
              owner_member_id: PERSON_ME.id,
              included: true,
              input_amount_krw: "100000000",
              household_share: "1",
              amount_basis: "owned",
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
          ...activity,
          {
            id: "act-1",
            action: "update",
            entity_type: "asset_month",
            entity_id: "m1",
            actor_user_id: PERSON_SPOUSE.id,
            occurred_at: "2026-12-14T23:57:00Z",
            ...(olderServer
              ? {}
              : {
                  actor_member_id: PERSON_SPOUSE.id,
                  target_name: "2026년 11월 자산",
                  target_path: "/assets?tab=monthly&month=2026-11",
                  related_count: 0,
                }),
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
            status: "common",
          },
        ],
      });
    }

    if (path === "/api/v1/expense-plan-summary") return json({ combined_known_krw: "320000" });
    if (path === "/api/v1/income/summary")
      return json({
        totals: {
          earned_net_krw: salaryReceived ? "4000000" : "0",
          insurance_net_krw: "0",
          net_inflow_krw: salaryReceived ? "4000000" : "0",
          record_count: salaryReceived ? 1 : 0,
        },
        members: [],
        expected: { known_amount_krw: "4000000", unknown_count: 0, record_count: 1, members: [] },
        expected_receipts: salaryReceived
          ? [
              {
                expected_income_id: SALARY_ID,
                cash_record_id: SALARY_RECORD_ID,
                amount_krw: "4000000",
                occurred_on: "2026-12-15",
              },
            ]
          : [],
      });
    const salaryRecord = {
      id: SALARY_RECORD_ID,
      household_id: MEMBER_ME.household_id,
      member_id: MEMBER_ME.member_id,
      kind: "salary",
      flow: "in",
      amount_krw: "4000000",
      period_month: "2026-12",
      date_precision: "day",
      occurred_on: "2026-12-15",
      note: "월급",
      state: "active",
      editable: true,
      version: 1,
    };
    if (path === "/api/v1/income")
      return json({ items: salaryReceived ? [salaryRecord] : [], next_cursor: null });
    if (path === "/api/v1/income-planning/expected")
      return json({
        items: [
          {
            id: SALARY_ID,
            household_id: MEMBER_ME.household_id,
            member_id: MEMBER_ME.member_id,
            label: "월급",
            amount_krw: "4000000",
            note: null,
            active: true,
            version: 1,
          },
        ],
        next_cursor: null,
      });
    if (path === `/api/v1/income-planning/expected/${SALARY_ID}/receive`) {
      salaryReceived = true;
      return json(salaryRecord, 201);
    }
    if (path === `/api/v1/income/${SALARY_RECORD_ID}/void`) {
      salaryReceived = false;
      return json({ ...salaryRecord, state: "voided", version: 2 });
    }
    if (path === "/api/v1/expense-plans") {
      const plan = (id: string, terms: object) => ({
        id,
        household_id: MEMBER_ME.household_id,
        version: 1,
        ended_on: null,
        end_reason: null,
        history: [],
        versions: [
          {
            id: `pv-${id}`,
            effective_from: "2024-01-01",
            effective_until: null,
            budget_treatment: "included",
            tracking_mode: "plan_only",
            plan_kind: "recurring",
            economic_type: "expense",
            interval_count: 1,
            annual_month: null,
            anchor_date: null,
            subject_member_id: null,
            loan_asset_id: null,
            account_id: null,
            card_id: null,
            foreign_amount_reference: null,
            currency_reference: null,
            note: null,
            ...terms,
          },
        ],
      });
      return json({
        items: [
          plan(PLAN_ID, {
            title: "아파트 관리비",
            category: "주거·관리비",
            frequency: "monthly",
            due_day: 25,
            expected_amount_krw: "320000",
            monthly_equivalent_krw: "320000",
            account_id: ACCOUNT_ID,
          }),
          plan(CARD_PLAN_ID, {
            title: "자동차보험",
            category: "보험",
            frequency: "annual",
            annual_month: 3,
            due_day: 10,
            expected_amount_krw: "600000",
            monthly_equivalent_krw: "50000",
            card_id: CARD_ID,
          }),
        ],
        next_cursor: null,
      });
    }

    if (path === `/api/v1/recurring-rules/${CARD_PLAN_ID}/insurance-link`)
      return json({
        rule_id: CARD_PLAN_ID,
        link: {
          id: "00000000-0000-4000-8000-000000000571",
          policy_id: CAR_POLICY_ID,
          product_name: "다이렉트 자동차보험",
          insurer: "합성화재",
          policy_status: "active",
          active: true,
          ended_at: null,
        },
      });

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
      return json({
        checked: calendarChecked,
        check_id: calendarChecked ? "00000000-0000-4000-8000-000000000678" : null,
        check_version: calendarChecked ? 1 : null,
        paid_on: calendarChecked ? "2026-12-15" : null,
      });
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
            follow_up: {
              unlinked_expense_count: 0,
              documents_required_count: 1,
              reviewing_count: 0,
              below_decision_count: 0,
              insurance_returned_krw: "0",
            },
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
      return json(
        {
          hospital_node_id: "00000000-0000-4000-8000-000000000711",
          hospital_expense_id: "00000000-0000-4000-8000-000000000712",
          pharmacy_node_id: "00000000-0000-4000-8000-000000000713",
          pharmacy_expense_id: "00000000-0000-4000-8000-000000000714",
        },
        201,
      );
    }

    if (path === `/api/v1/insurance/cases/${CASE_ID}/nodes`) {
      return json({ items: [], next_cursor: null });
    }

    if (path === "/api/v1/insurance/claims") {
      const policy = url.searchParams.get("policy_id") ?? POLICY_ID;
      return json({ items: policy === POLICY_ID ? [CLAIM] : [], next_cursor: null });
    }
    if (path === `/api/v1/insurance/claims/${CLAIM_ID}`)
      return json({ ...CLAIM, expense_ids: [], evidence_summaries: [] });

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
          {
            id: CAR_POLICY_ID,
            household_id: MEMBER_ME.household_id,
            insurer: "합성화재",
            product_name: "다이렉트 자동차보험",
            coverage_start: "2026-03-10",
            coverage_end: null,
            insured_member_id: PERSON_ME.id,
            policyholder_member_id: PERSON_ME.id,
            has_number: false,
            masked_number: null,
            status: "active",
            version: 1,
            created_at: "2026-03-10T00:00:00Z",
            updated_at: "2026-03-10T00:00:00Z",
            created_by_member_id: MEMBER_ME.member_id,
            updated_by_member_id: MEMBER_ME.member_id,
          },
        ],
        next_cursor: null,
      });
    }

    if (path === "/api/v1/insurance/summary") {
      const money = {
        status: "active",
        monthly_premium_krw: "0",
        paid_before_krw: null,
        paid_through: null,
        paid_estimated_krw: "0",
        paid_total_krw: null,
        estimated_from_month: null,
        estimated_months: 0,
        unknown_months: 0,
        received_krw: "0",
        recovery_percent: null,
      };
      return json({
        as_of: "2026-12-15",
        policy_count: 2,
        paid_unknown_count: 1,
        monthly_premium_krw: "50000",
        paid_total_krw: "500000",
        received_krw: "0",
        matched_received_krw: "0",
        unassigned_received_krw: "0",
        recovery_percent: null,
        policies: [
          {
            ...money,
            policy_id: POLICY_ID,
            insurer: "삼성화재",
            product_name: "4세대 실손의료보험",
          },
          {
            ...money,
            policy_id: CAR_POLICY_ID,
            insurer: "합성화재",
            product_name: "다이렉트 자동차보험",
            monthly_premium_krw: "50000",
            paid_estimated_krw: "500000",
            paid_total_krw: "500000",
            estimated_from_month: "2026-03",
            estimated_months: 10,
          },
        ],
      });
    }

    if (path === `/api/v1/insurance/policies/${CAR_POLICY_ID}/premium-links`) {
      return json({
        items: [
          {
            id: "00000000-0000-4000-8000-000000000571",
            household_id: MEMBER_ME.household_id,
            policy_id: CAR_POLICY_ID,
            rule_id: CARD_PLAN_ID,
            rule: { id: CARD_PLAN_ID, versions: [{ title: "자동차보험" }] },
            active: true,
            ended_at: null,
            version: 1,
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
