import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { MEMBER_ME, PERSON_ME, POLICY_ID, CASE_ID, mockV2Api } from "./v2Fixture";

test.describe("SallimBook v2 Overhaul E2E", () => {
  test("Home shows what we have, what is left, what is due and what to look after", async ({
    page,
  }) => {
    await mockV2Api(page);
    await page.goto("/");

    await expect(page.getByText("1억 8,000만 원")).toBeVisible();
    await expect(page.getByText("일부는 11월에 적은 금액이에요.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "이번 달 남는 돈" })).toBeVisible();
    await expect(page.getByText("190만 원")).toBeVisible();
    await expect(page.getByText("7일 안 2건 320,000원")).toBeVisible();
    await expect(page.getByRole("link", { name: "나노필터 교체" })).toBeVisible();
    await expect(page.getByText("11월 자산 금액 입력")).toBeVisible();
    await expect(page.getByText("수진", { exact: true })).toBeVisible();
    // Nothing on the first screen asks for month-end input.
    await expect(page.getByRole("button", { name: /마감|저장|업데이트/ })).toHaveCount(0);

    // Another month changes only its own card.
    await page.getByRole("button", { name: "다음 달" }).click();
    await expect(page.getByRole("heading", { name: "2027년 1월 남는 돈" })).toBeVisible();
    await expect(page.getByText("1억 8,000만 원")).toBeVisible();
  });

  test("No screen is wider than the phone", async ({ page }) => {
    await mockV2Api(page);
    for (const path of ["/", "/assets", "/assets?tab=monthly", "/assets?tab=compare", "/more"]) {
      await page.goto(path);
      await expect(page.locator(".sb-skeleton")).toHaveCount(0);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, path).toBe(false);
    }
  });

  test("Each line on the home screen opens the item it is about", async ({ page }) => {
    await mockV2Api(page);
    await page.goto("/");
    await page.getByRole("link", { name: "발목 염좌 통원 치료 청구 서류" }).click();
    await expect(page).toHaveURL(new RegExp(`/insurance/cases/${CASE_ID}`));
    await page.goBack();
    await page.getByRole("link", { name: "11월 자산 금액 입력" }).click();
    await expect(page.getByRole("tab", { name: "월말 금액" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByText("11월", { exact: true })).toBeVisible();
  });

  test("Home and assets still open from an answer without the newer fields", async ({ page }) => {
    await mockV2Api(page, { olderServer: true });
    await page.goto("/");
    await expect(page.getByText("1억 8,000만 원")).toBeVisible();
    await expect(page.getByText("월말 금액 수정")).toBeVisible();
    await expect(page.getByRole("heading", { name: "곧 나갈 돈" })).toHaveCount(0);
    await page.goto("/assets");
    await expect(page.getByRole("heading", { name: "입출금" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "대출" })).toBeVisible();
  });

  test("The theme chosen in settings wins over the device", async ({ page }) => {
    await mockV2Api(page);
    await page.goto("/settings");
    await page.getByRole("button", { name: "라이트" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("button", { name: "다크" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("Assets: account number, one amount, the month at once and the comparison", async ({
    page,
  }) => {
    const state = await mockV2Api(page);
    await page.goto("/assets");

    await expect(page.getByRole("heading", { name: "예·적금" })).toBeVisible();
    await page.getByRole("button", { name: "우리집 생활비 통장", exact: true }).click();
    const detail = page.getByRole("dialog", { name: "우리집 생활비 통장" });
    await detail.getByRole("button", { name: "계좌번호 보기" }).click();
    await expect(detail.getByText("110-123-456789")).toBeVisible();
    // The detail also shows what is paid from this account.
    await expect(detail.getByText("생활비 주력카드")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);

    // Our own share only: the filter keeps the same groups.
    await page.getByLabel("누구 것을 볼지").selectOption({ label: "지훈" });
    await expect(page.getByText("주택담보대출")).toBeVisible();
    await expect(page.getByText("우리집 생활비 통장")).toHaveCount(0);
    await page.getByLabel("누구 것을 볼지").selectOption({ label: "가족 전체" });

    await page.getByRole("button", { name: /새마을금고 비상금 금액 적기/ }).click();
    await page.getByRole("dialog").getByRole("textbox").fill("5000000");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("새마을금고 비상금 12월 금액을 저장했어요.")).toBeVisible();
    expect(state.getBatchSavedCount()).toBe(1);

    await page.getByRole("tab", { name: "월말 금액" }).click();
    await page.getByLabel("우리집 생활비 통장 금액 (원)").fill("285000000");
    await page.getByRole("button", { name: "1건 저장" }).click();
    await expect(page.getByText("12월 금액을 저장했어요.", { exact: true })).toBeVisible();
    expect(state.getBatchSavedCount()).toBe(2);

    await page.getByRole("tab", { name: "월간 비교" }).click();
    await expect(page.getByRole("heading", { name: "순자산 변화" })).toBeVisible();
    await expect(page.getByText("+11,000,000원")).toBeVisible();
    await expect(page.getByText("6.51%")).toBeVisible();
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
    await expect(page.getByText("2026년", { exact: true })).toBeVisible();
    await expect(page.getByText("+35,000,000원")).toBeVisible();
    await expect(page.getByText("75.0%")).toBeVisible();
  });

  test("Offline read-only banner displays cleanly when network drops", async ({
    page,
    context,
  }) => {
    await mockV2Api(page);
    await page.goto("/");
    await expect(page.getByText("1억 8,000만 원")).toBeVisible();

    await context.setOffline(true);
    await expect(page.getByText(/연결이 끊겨 보기만 할 수 있어요/)).toBeVisible();
    await context.setOffline(false);
  });

  test("v2.0.2: add account number & rename without 409 conflict, 4-digit card mask & people header", async ({
    page,
  }) => {
    const state = await mockV2Api(page);
    await page.goto("/assets");

    // The detail of an account without a number offers to add one.
    await page.getByRole("button", { name: "새마을금고 비상금", exact: true }).click();
    await page.getByRole("button", { name: "번호 추가" }).click();

    await page.getByRole("textbox", { name: /계좌번호/ }).fill("9002-1234-56789");
    await page.getByLabel("이름", { exact: true }).fill("새마을금고 저축통장");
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
    await expect(page.getByText("그중 상여")).toBeVisible();
    await expect(page.getByText("12,000,000원", { exact: true })).toBeVisible();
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
    await page.getByRole("button", { name: "발목 염좌 통원 치료 수정" }).click();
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
    await page.getByRole("button", { name: "계좌나 자산 추가" }).click();
    await page.getByRole("button", { name: "부동산, 보증금, 대출" }).click();
    await page.getByLabel("이름", { exact: true }).fill("테스트");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("입력 내용을 확인해 주세요. (이름)")).toBeVisible();
    await expect(page.getByText("[object Object]")).toHaveCount(0);

    // 4. "이 달 마감" works with 0 edits
    await page.getByRole("button", { name: "창 닫기" }).click();
    await page.getByRole("tab", { name: "월말 금액" }).click();
    await page.getByRole("button", { name: "이 달 마감" }).click();
    await expect(page.getByText("12월을 마감했어요.")).toBeVisible();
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
          if (method === "getSession")
            return success({ available: true, hasLocalSession: authenticated });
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
  await expect(page.getByText("1억 8,000만 원")).toBeVisible();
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
