import { expect, test, type Page } from "@playwright/test";
import { ASSET_CHECKING, PERSON_PARENT, mockV2Api } from "./v2Fixture";

const rows = (body: Record<string, unknown>) => body.items as Record<string, unknown>[];

/** The app comes to the front again at another moment. */
async function returnAt(page: Page, time: string) {
  await page.clock.setFixedTime(time);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

test.describe("Month-end amounts", () => {
  test("What is being written stays when the month ends meanwhile", async ({ page }) => {
    await mockV2Api(page);
    await page.clock.setFixedTime("2026-12-31T23:50:00+09:00");
    await page.goto("/assets?tab=monthly");
    const amount = page.getByLabel("우리집 생활비 통장 금액 (원)");
    await amount.fill("285000000");
    await returnAt(page, "2027-01-01T00:10:00+09:00");
    await expect(amount).toHaveValue("285,000,000");
    await expect(page.getByText(/^(2026년 )?12월$/)).toBeVisible();

    // Nothing is being written any more: the next look at the app is in the new month.
    await page.getByRole("button", { name: "되돌리기" }).click();
    await returnAt(page, "2027-01-01T00:20:00+09:00");
    await expect(page.getByText("1월", { exact: true })).toBeVisible();
  });

  test("An income typed before midnight keeps its amount and its day", async ({ page }) => {
    await mockV2Api(page);
    await page.clock.setFixedTime("2026-12-31T23:50:00+09:00");
    await page.goto("/living?tab=income");
    await page.getByRole("button", { name: "수입 추가" }).click();
    await page.getByRole("button", { name: "받은 수입" }).click();
    const sheet = page.getByRole("dialog", { name: "받은 수입 추가" });
    await sheet.getByLabel("금액").fill("3000000");
    await sheet.getByLabel("받은 날").fill("2026-12-24");
    await returnAt(page, "2027-01-01T00:10:00+09:00");
    await expect(sheet.getByLabel("금액")).toHaveValue("3,000,000");
    await expect(sheet.getByLabel("받은 날")).toHaveValue("2026-12-24");
  });

  test("What ended during the month stands apart and is not carried over", async ({ page }) => {
    const ended = {
      id: "00000000-0000-4000-8000-000000000209",
      name: "만기 적금",
      ended_on: "2026-12-10",
      archived_at: "2026-12-10T00:00:00Z",
      status: "archived",
    };
    await mockV2Api(page, {
      answers: {
        "/api/v1/assets": (body) => ({
          ...body,
          items: [...rows(body), { ...rows(body)[0], ...ended }],
        }),
        "/api/v1/household-overview": (body) => {
          const holdings = body.holdings as Record<string, unknown>;
          const last = { asset_id: ended.id, name: ended.name, input_amount_krw: "5000000" };
          return {
            ...body,
            holdings: {
              ...holdings,
              items: [...rows(holdings), { ...rows(holdings)[0], ...last }],
            },
          };
        },
      },
    });
    await page.goto("/assets?tab=monthly");
    const total = page.getByRole("region", { name: "예상 순자산" });
    await expect(total).toContainText("180,000,000원");
    await expect(page.getByRole("list", { name: "이 달에 종료한 항목" })).toContainText(
      "12월 10일에 종료",
    );

    let sent: { asset_id: string }[] = [];
    await page.route("**/api/v1/asset-months/*/batch-values", async (route) => {
      sent = (route.request().postDataJSON() as { items: { asset_id: string }[] }).items;
      await route.fallback();
    });
    await page.getByRole("button", { name: "모두 전월 유지" }).click();
    await page.getByRole("button", { name: "2건 저장" }).click();
    await expect(page.getByText("12월 금액을 저장했어요.", { exact: true })).toBeVisible();
    expect(sent.map((item) => item.asset_id)).not.toContain(ended.id);
  });

  test("First amounts written by both are shown side by side", async ({ page }) => {
    await mockV2Api(page);
    let partnerWrote = false;
    const matches: (string | undefined)[] = [];
    await page.route("**/api/v1/asset-months/2026-12**", async (route) => {
      const request = route.request();
      if (request.method() === "PUT") {
        matches.push(request.headers()["if-match"]);
        if (partnerWrote) return route.fallback();
        partnerWrote = true;
        return route.fulfill({
          status: 400,
          json: { error: { code: "VERSION_REQUIRED", message: "수정할 버전을 지정해 주세요." } },
        });
      }
      return partnerWrote
        ? route.fallback()
        : route.fulfill({
            status: 404,
            json: { error: { code: "MONTH_NOT_FOUND", message: "기록이 없습니다." } },
          });
    });
    await page.goto("/assets?tab=monthly");
    await page.getByLabel("우리집 생활비 통장 금액 (원)").fill("285000000");
    await page.getByRole("button", { name: "1건 저장" }).click();
    const changed = page.getByRole("alert").filter({ hasText: "그사이 12월 금액이 바뀌었어요" });
    await expect(changed).toContainText("최신 280,000,000원");
    await expect(changed).toContainText("내 입력 285,000,000원");
    await changed.getByRole("button", { name: "내 입력 유지 후 검토" }).click();
    await page.getByRole("button", { name: "1건 저장" }).click();
    await expect(page.getByText("12월 금액을 저장했어요.", { exact: true })).toBeVisible();
    expect(matches).toEqual([undefined, '"1"']);
  });

  test("Closing a month first takes over what changed in the list", async ({ page }) => {
    await mockV2Api(page, {
      answers: { "/api/v1/asset-months/2026-12": (body) => ({ ...body, scope_stale: true }) },
    });
    const steps: string[] = [];
    await page.route("**/api/v1/asset-months/2026-12/*", async (route) => {
      const step = new URL(route.request().url()).pathname.split("/").pop();
      steps.push(`${step} ${route.request().headers()["if-match"]}`);
      await route.fulfill({ json: { revision_id: "rev-2026-12", version: 2, state: "draft" } });
    });
    await page.goto("/assets?tab=monthly");
    await page.getByRole("button", { name: "이 달 마감" }).click();
    await expect(page.getByText("12월을 마감했어요.")).toBeVisible();
    expect(steps).toEqual(['sync-scope "1"', 'confirm "2"']);
  });
});

test.describe("Holdings", () => {
  test("Ending an item says when it leaves the list", async ({ page }) => {
    await mockV2Api(page);
    const endLoan = async () => {
      await page.getByRole("button", { name: "주택담보대출", exact: true }).click();
      await page.getByRole("button", { name: "수정", exact: true }).click();
      await page.getByRole("button", { name: "보유 종료" }).click();
      await page.getByRole("button", { name: "오늘 날짜로 종료" }).click();
    };
    await page.goto("/assets");
    await endLoan();
    await expect(page.getByText("보유를 종료했어요. 지난 금액은 남아 있어요.")).toBeVisible();
    await page.clock.setFixedTime("2026-12-31T10:00:00+09:00");
    await page.goto("/assets");
    await endLoan();
    await expect(
      page.getByText(
        "보유를 종료했어요. 이 달 마지막 날까지는 합계에 들어가고, 목록에서는 내일 빠져요.",
      ),
    ).toBeVisible();
  });

  test("An item that has ended shows its day and cannot be ended again", async ({ page }) => {
    await mockV2Api(page, {
      answers: {
        "/api/v1/assets": (body) => ({
          ...body,
          items: rows(body).map((item) => ({ ...item, ended_on: "2026-12-14" })),
        }),
      },
    });
    await page.goto("/assets");
    await page.getByRole("button", { name: "주택담보대출", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("2026.12.14");
    await page.getByRole("button", { name: "수정", exact: true }).click();
    await expect(page.getByRole("button", { name: "삭제" })).toBeVisible();
    await expect(page.getByRole("button", { name: "보유 종료" })).toHaveCount(0);
  });

  test("The next item added starts inside the household total again", async ({ page }) => {
    await mockV2Api(page);
    await page.goto("/assets");
    const open = async () => {
      await page.getByRole("button", { name: "계좌나 자산 추가" }).click();
      await page.getByRole("button", { name: "부동산, 보증금, 대출" }).click();
    };
    const excluded = page.getByLabel("우리 집 순자산 합계에서 제외");
    await open();
    await page.getByRole("textbox", { name: "이름" }).fill("친구에게 맡긴 돈");
    await excluded.check();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("항목을 등록했어요.")).toBeVisible();
    await open();
    await expect(excluded).not.toBeChecked();
  });

  test("Only an investment asks for the money put in", async ({ page }) => {
    let type = "cma";
    await mockV2Api(page, {
      answers: {
        "/api/v1/accounts": (body) => ({
          ...body,
          items: rows(body).map((item) => ({ ...item, account_type: type })),
        }),
      },
    });
    const ask = page.getByRole("button", { name: "적으면 수익률이 보여요" });
    for (const [next, count] of [
      ["cma", 0],
      ["brokerage", 1],
    ] as const) {
      type = next;
      await page.goto("/assets");
      await page.getByRole("button", { name: "우리집 생활비 통장", exact: true }).click();
      await expect(page.getByRole("button", { name: "계좌번호 보기" })).toBeVisible();
      await expect(ask).toHaveCount(count);
    }
  });

  test("A parent's things can be compared, and a smaller loan is a gain", async ({ page }) => {
    const item = {
      ownership_kind: "individual",
      owner_member_id: PERSON_PARENT.id,
      included: false,
      net_assets_delta_krw: null,
      status: "excluded",
    };
    await mockV2Api(page, {
      answers: {
        "/api/v1/household-comparison": (body) => ({
          ...body,
          from_net_assets_krw: null,
          to_net_assets_krw: null,
          net_delta_krw: null,
          change_percent: null,
          items: [
            {
              ...rows(body)[0],
              ...item,
              name: "어머니 예금",
              from_amount_krw: "10000000",
              to_amount_krw: "12000000",
              delta_krw: "2000000",
            },
            {
              ...rows(body)[0],
              ...item,
              asset_id: ASSET_CHECKING.replace(/201$/, "208"),
              name: "어머니 대출",
              kind: "liability",
              category: "loan",
              from_amount_krw: "5000000",
              to_amount_krw: "4000000",
              delta_krw: "-1000000",
            },
          ],
        }),
      },
    });
    await page.goto("/assets?tab=compare");
    await page.getByLabel("누구 것을 볼지").selectOption({ label: "어머니" });
    const change = page.getByRole("region", { name: "순자산 변화" });
    await expect(change).toContainText("+3,000,000원");
    await expect(change).toContainText("우리 집 합계에는 넣지 않은 항목이에요.");
    await expect(page.getByRole("list", { name: "바뀐 항목" })).toContainText("+1,000,000");
  });
});

test.describe("Payments and income", () => {
  test("Income opens from an answer kept by an earlier version", async ({ page }) => {
    await mockV2Api(page, {
      answers: {
        "/api/v1/income/summary": ({ expected_receipts: _missing, ...earlier }) => earlier,
      },
    });
    await page.goto("/living?tab=income");
    await expect(page.getByRole("button", { name: "월급 받았어요" })).toBeVisible();
  });

  test("A card whose number failed is added once", async ({ page }) => {
    await mockV2Api(page);
    let cards = 0;
    let numbers = 0;
    await page.route("**/api/v1/cards", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      cards++;
      await route.fulfill({ status: 201, json: { id: "card-new", version: 1 } });
    });
    await page.route("**/api/v1/cards/card-new/stored-details", async (route) => {
      numbers++;
      await route.fulfill(
        numbers === 1
          ? {
              status: 422,
              json: {
                error: { code: "CARD_NUMBER_INVALID", message: "카드번호를 확인해 주세요." },
              },
            }
          : { json: { card_id: "card-new", version: 2 } },
      );
    });
    await page.goto("/living?tab=cards");
    await page.getByRole("button", { name: "카드 추가" }).click();
    const sheet = page.getByRole("dialog", { name: "카드 추가" });
    await sheet.getByLabel("카드사").fill("합성카드");
    await sheet.getByLabel("카드 이름").fill("시험");
    await sheet.getByLabel("카드번호").fill("4000000000000003");
    await sheet.getByLabel("유효기간").fill("1229");
    await sheet.getByRole("button", { name: "저장", exact: true }).click();
    await expect(sheet.getByRole("status")).toHaveText(
      "카드는 추가했어요. 카드번호만 아직 저장하지 못했어요.",
    );
    // Only what is still missing can be typed, so nothing else is lost without a word.
    await expect(sheet.getByLabel("카드사")).toHaveCount(0);
    await sheet.getByLabel("카드번호").fill("4000000000000002");
    await sheet.getByRole("button", { name: "번호 저장" }).click();
    await expect(page.getByText("카드를 추가했어요.")).toBeVisible();
    await expect(sheet).toHaveCount(0);
    expect([cards, numbers]).toEqual([1, 2]);
  });

  test("A plan ended on the day it was paid keeps that payment", async ({ page }) => {
    await mockV2Api(page, {
      answers: {
        "/api/v1/expense-plans/calendar": (body) => ({
          ...body,
          items: rows(body).map((item) => ({ ...item, due_date: "2026-12-15", checked: true })),
        }),
      },
    });
    let body: unknown;
    await page.route("**/api/v1/expense-plans/*/end", async (route) => {
      body = route.request().postDataJSON();
      await route.fulfill({ json: {} });
    });
    await page.goto("/living");
    await page.getByRole("button", { name: "아파트 관리비", exact: true }).click();
    await page.getByRole("button", { name: "수정", exact: true }).click();
    await page.getByRole("button", { name: "종료", exact: true }).click();
    await page.getByRole("button", { name: "내일부터 종료" }).click();
    await expect(
      page.getByText("오늘 낸 것까지 남기고 종료했어요. 목록에서는 내일 빠져요."),
    ).toBeVisible();
    expect(body).toMatchObject({ effective_on: "2026-12-16" });
  });

  test("A plan paid every few months keeps its months when it is changed", async ({ page }) => {
    await mockV2Api(page, {
      answers: {
        "/api/v1/expense-plans": (body) => ({
          ...body,
          items: rows(body).map((plan) => ({
            ...plan,
            versions: (plan.versions as object[]).map((terms) => ({
              ...terms,
              interval_count: 3,
              effective_from: "2026-02-10",
            })),
          })),
        }),
      },
    });
    let body: unknown;
    await page.route("**/api/v1/expense-plans/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      body = route.request().postDataJSON();
      await route.fulfill({ json: {} });
    });
    await page.goto("/living");
    await page.getByRole("button", { name: "아파트 관리비", exact: true }).click();
    await page.getByRole("button", { name: "수정", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "지출 계획 수정" });
    await expect(sheet.getByText("3개월마다 내는 주기는 그대로 둬요.")).toBeVisible();
    await sheet.getByLabel("주기").selectOption({ label: "매년" });
    await sheet.getByLabel("주기").selectOption({ label: "매월" });
    await sheet.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("지출 계획을 저장했어요.")).toBeVisible();
    expect(body).toMatchObject({
      frequency: "monthly",
      interval_count: 3,
      anchor_date: "2026-02-10",
      effective_from: "2026-12-15",
    });
  });

  test("A payment opens with a way to try again when its plan cannot be read", async ({ page }) => {
    await mockV2Api(page);
    let broken = true;
    await page.route("**/api/v1/expense-plans?**", (route) =>
      broken
        ? route.fulfill({ status: 403, json: { error: { code: "FORBIDDEN", message: "안 돼요" } } })
        : route.fallback(),
    );
    await page.goto("/living?tab=calendar");
    await page.getByRole("button", { name: "아파트 관리비", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "지출 계획" });
    await expect(sheet.getByRole("alert")).toBeVisible();
    broken = false;
    await sheet.getByRole("button", { name: "다시 시도" }).click();
    await expect(page.getByRole("dialog", { name: "아파트 관리비" })).toContainText("매월 25일");
  });

  test("A search stays in sight while it narrows the plans", async ({ page }) => {
    await mockV2Api(page, {
      answers: {
        "/api/v1/expense-plans": (body) => ({
          ...body,
          items: Array.from({ length: 9 }, (_, index) => ({
            ...rows(body)[0],
            id: `00000000-0000-4000-8000-0000000005${10 + index}`,
          })),
        }),
      },
    });
    await page.goto("/living");
    const search = page.getByRole("searchbox", { name: "지출 계획 검색" });
    await search.fill("관리비");
    // Nobody else has nine plans, but the word that hides some of them has to stay visible.
    await page.getByLabel("누구 것을 볼지").selectOption({ label: "수진" });
    await expect(search).toHaveValue("관리비");
    await search.fill("");
    await expect(search).toHaveCount(0);
  });
});

test.describe("Home", () => {
  test("What is left says which payments it leaves out", async ({ page }) => {
    await mockV2Api(page, {
      answers: {
        "/api/v1/household-overview": (body) => ({
          ...body,
          plan: { ...(body.plan as object), unconverted_count: 2 },
        }),
      },
    });
    await page.goto("/");
    await expect(page.getByText("며칠마다 내는 2건은 한 달 금액이 없어서 뺐어요.")).toBeVisible();
    await page.getByRole("button", { name: "다음 달" }).click();
    await expect(page.getByText("지금 예상 수입")).toBeVisible();
  });

  test("Offline another month says what is missing instead of showing this one", async ({
    page,
    context,
  }) => {
    await mockV2Api(page);
    await page.goto("/");
    const left = page.getByRole("region", { name: /남는 돈$/ });
    await expect(left).toContainText("예상 수입");
    await context.setOffline(true);
    await left.getByRole("button", { name: "이전 달" }).click();
    await expect(left).toContainText("연결하면 이 달 금액을 볼 수 있어요.");
    await expect(left).not.toContainText("예상 수입");
    await context.setOffline(false);
    await expect(left).toContainText("지금 예상 수입");
  });
});
