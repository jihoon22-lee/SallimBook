import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CARD_ID, CASE_ID, MEMBER_ME, PERSON_ME, POLICY_ID, mockV2Api } from "./v2Fixture";

async function expectNoSideways(page: Page, paths: string[]) {
  // Often the first to open these screens, so the dev server still has to compile each of them.
  test.slow();
  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator(".sb-skeleton")).toHaveCount(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(overflow, path).toBe(false);
  }
}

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
    await expectNoSideways(page, [
      "/",
      "/assets",
      "/assets?tab=monthly",
      "/assets?tab=compare",
      "/living",
      "/living?tab=calendar",
      "/living?tab=income",
      "/living?tab=cards",
      "/living?tab=flow",
    ]);
  });

  test("No homecare or settings screen is wider than the phone", async ({ page }) => {
    await mockV2Api(page);
    await expectNoSideways(page, [
      "/homecare",
      "/homecare?tab=stock",
      "/homecare?tab=orders",
      "/homecare?tab=appliances",
      "/more",
      "/more/review",
      "/activity",
      "/reports/annual",
      "/settings",
    ]);
  });

  test("No insurance screen is wider than the phone", async ({ page }) => {
    await mockV2Api(page);
    await expectNoSideways(page, [
      "/insurance",
      "/insurance?tab=policies",
      "/insurance?tab=payouts",
      `/insurance/cases/${CASE_ID}`,
    ]);
  });

  test("Larger text on the phone keeps every amount in one piece", async ({ page }) => {
    await mockV2Api(page);
    // An Android web view scales the root size by the text size chosen on the phone.
    await page.addInitScript(() => {
      new MutationObserver(() =>
        document.documentElement?.style.setProperty("font-size", "130%"),
      ).observe(document, { childList: true });
    });
    await page.goto("/");
    await expect(page.locator(".sb-skeleton")).toHaveCount(0);
    const total = page.getByText("1억 8,000만 원");
    expect(await total.evaluate((amount) => amount.getClientRects().length)).toBe(1);
    for (const path of ["/", "/assets", "/assets?tab=monthly"]) {
      await page.goto(path);
      await expect(page.locator(".sb-skeleton")).toHaveCount(0);
      await expect(page.getByText(/\d원/).first()).toBeVisible();
      const cut = await page.evaluate(() => {
        const found: string[] = [];
        const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (texts.nextNode()) {
          const node = texts.currentNode as Text;
          if (node.parentElement?.closest(".sr-only, script, style")) continue;
          for (const amount of node.data.matchAll(/\d[\d,]*(만\u00a0원|만|억|원)?/g)) {
            const range = document.createRange();
            range.setStart(node, amount.index);
            range.setEnd(node, amount.index + amount[0].length);
            const lines = Array.from(range.getClientRects(), (box) => Math.round(box.top));
            if (new Set(lines).size > 1) found.push(amount[0]);
          }
        }
        return found;
      });
      expect(cut, path).toEqual([]);
    }
  });

  test("Each line on the home screen opens the item it is about", async ({ page }) => {
    await mockV2Api(page);
    await page.goto("/");
    await page.getByRole("link", { name: "발목 염좌 통원 치료 청구 서류" }).click();
    await expect(page).toHaveURL(new RegExp(`/insurance/cases/${CASE_ID}`));
    const claim = page.getByRole("dialog", { name: "4세대 실손의료보험 청구" });
    await expect(claim).toContainText("진단서 원본");
    await expect(claim.getByRole("button", { name: "서류 냈어요" })).toBeEnabled();
    await page.goBack();
    await page.getByRole("link", { name: "11월 자산 금액 입력" }).click();
    await expect(page.getByRole("tab", { name: "월말 금액" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByText("11월", { exact: true })).toBeVisible();
  });

  test("An item opened by a link stays closed after a look at another tab", async ({ page }) => {
    await mockV2Api(page);
    await page.goto(`/living?tab=cards&focus=${CARD_ID}`);
    const detail = page.getByRole("dialog", { name: "생활비 주력카드" });
    await expect(detail).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);

    await page.getByRole("tab", { name: "납부 일정" }).click();
    await expect(page.getByRole("heading", { name: /납부/ }).first()).toBeVisible();
    await page.getByRole("tab", { name: "카드", exact: true }).click();
    await expect(page.getByText("14일 결제")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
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
    await page.getByRole("radio", { name: "밝게" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.getByRole("radio", { name: "어둡게" }).click();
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

    // The amount and the editor each close back to the one detail under them.
    await page.getByRole("button", { name: "주택담보대출", exact: true }).click();
    for (const name of ["금액 고치기", "수정"]) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(1);
    }
    await page.keyboard.press("Escape");

    // Our own share only: the filter keeps the same groups.
    const whose = page.getByLabel("누구 것을 볼지");
    await expect(whose.getByRole("option")).toHaveText([
      "가족 전체",
      "공동",
      "지훈",
      "수진",
      "어머니",
    ]);
    await whose.selectOption({ label: "지훈" });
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

  test("Payments: the round button checks, the name opens the plan", async ({ page }) => {
    const state = await mockV2Api(page);
    await page.goto("/living?tab=calendar");

    await expect(page.getByRole("heading", { name: "12월에 남은 납부" })).toBeVisible();
    await expect(page.getByText("1건 중 0건 냄")).toBeVisible();
    await page.getByRole("button", { name: "아파트 관리비 납부 체크" }).click();
    await expect(page.getByRole("heading", { name: "12월 납부를 모두 마쳤어요" })).toBeVisible();
    expect(state.isCalendarChecked()).toBe(true);
    await page.getByRole("button", { name: "되돌리기" }).click();
    await expect(page.getByText("1건 중 0건 냄")).toBeVisible();
    expect(state.isCalendarChecked()).toBe(false);

    // Opening the row must not mark it, and the detail leads to what pays for it.
    await page.getByRole("button", { name: "아파트 관리비", exact: true }).click();
    const plan = page.getByRole("dialog", { name: "아파트 관리비" });
    await expect(plan.getByText("매월 25일")).toBeVisible();
    expect(state.isCalendarChecked()).toBe(false);
    await plan.getByRole("link").click();
    await expect(page).toHaveURL(/\/assets$/);
    await expect(page.getByRole("heading", { name: "이 계좌로 나가는 돈" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "이 계좌에서 결제되는 카드" })).toBeVisible();
    await expect(page.getByRole("link", { name: "아파트 관리비" })).toBeVisible();
  });

  test("Cards: the number, its copy and what the card pays for", async ({ page }) => {
    await mockV2Api(page);
    await page.goto("/living?tab=cards");
    await expect(page.getByText("14일 결제")).toBeVisible();
    await expect(page.getByText("4000 0000 0000 0002")).toHaveCount(0);

    await page.getByRole("button", { name: "생활비 주력카드", exact: true }).click();
    await page.getByRole("button", { name: "카드번호 보기" }).click();
    await expect(page.getByText("4000 0000 0000 0002")).toBeVisible();
    await expect(page.getByText("12/29")).toBeVisible();
    await expect(page.getByText("789", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "카드번호 숨기기" }).click();
    await expect(page.getByText("4000 0000 0000 0002")).toHaveCount(0);

    // Closing the editor leaves the card's detail open, once.
    await page.getByRole("button", { name: "수정", exact: true }).click();
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("바뀐 내용이 없어요.")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(1);

    await page.getByRole("link", { name: "자동차보험" }).click();
    const plan = page.getByRole("dialog", { name: "자동차보험" });
    await expect(plan).toContainText("매년 3월 10일");
    await plan.getByRole("link", { name: "다이렉트 자동차보험" }).click();
    await expect(page).toHaveURL(/\/insurance\?tab=policies/);
    // The policy leads back to the plan that pays for it.
    const policy = page.getByRole("dialog", { name: "다이렉트 자동차보험" });
    await expect(policy).toContainText("50,000원");
    await policy.getByRole("link", { name: "자동차보험" }).click();
    await expect(page).toHaveURL(/\/living\?tab=plans/);
    await expect(page.getByRole("dialog", { name: "자동차보험" })).toContainText("매년 3월 10일");
  });

  test("A shown number and a half-typed card number survive a look at another app", async ({
    page,
  }) => {
    // Installed before anything else, so ten minutes run every timer the page has set.
    await page.clock.install({ time: "2026-12-15T09:00:00+09:00" });
    await mockV2Api(page);
    const lookElsewhere = async () => {
      for (const state of ["hidden", "visible"]) {
        await page.evaluate((visibilityState) => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: visibilityState,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        }, state);
        await page.clock.fastForward("10:00");
      }
    };
    const number = page.getByText("4000 0000 0000 0002");
    await page.goto("/living?tab=cards");
    await page.getByRole("button", { name: "생활비 주력카드", exact: true }).click();
    await page.getByRole("button", { name: "카드번호 보기" }).click();
    await expect(number).toBeVisible();
    await lookElsewhere();
    await expect(number).toBeVisible();

    await page.getByRole("button", { name: "수정", exact: true }).click();
    await page.getByRole("button", { name: "바꾸기", exact: true }).click();
    const typed = page.getByRole("textbox", { name: "카드번호" });
    await typed.fill("4000 0000 1");
    await lookElsewhere();
    await expect(typed).toHaveValue("4000 0000 1");

    // Closing is what puts them away.
    for (const left of [1, 0]) {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(left);
    }
    await page.getByRole("button", { name: "생활비 주력카드", exact: true }).click();
    await expect(page.getByRole("button", { name: "카드번호 보기" })).toBeVisible();
    await expect(number).toHaveCount(0);
  });

  test("Attachments go by what a file is, and a refusal says why", async ({ page }) => {
    await mockV2Api(page);
    const declared: string[] = [];
    await page.route("**/api/v1/documents", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const { original_name, mime_type } = route.request().postDataJSON() as Record<string, string>;
      declared.push(`${original_name}: ${mime_type}`);
      return route.fulfill({ status: 201, json: { id: "document-1", version: 1 } });
    });
    let refusal: string | null = null;
    await page.route("**/api/v1/documents/*/content", (route) =>
      refusal
        ? route.fulfill({ status: 422, json: { error: { code: refusal } } })
        : route.fulfill({ json: { id: "document-1", version: 2 } }),
    );
    await page.goto(`/insurance/cases/${CASE_ID}`);
    const attach = (name: string, mimeType: string, start: string) =>
      page
        .locator("input[type=file]")
        .setInputFiles({ name, mimeType, buffer: Buffer.from(start, "latin1") });

    await attach("카카오톡 사진.jpg", "image/jpeg", "\x89PNG\r\n\x1a\n");
    await expect(page.getByText("서류를 첨부했어요.")).toBeVisible();
    await attach("IMG_0001.HEIC", "", "\x00\x00\x00\x18ftypheic\x00\x00\x00\x00");
    await expect.poll(() => declared).toHaveLength(2);
    expect(declared).toEqual(["카카오톡 사진.jpg: image/png", "IMG_0001.HEIC: image/heic"]);

    await attach("메모.pdf", "application/pdf", "PDF라고 적힌 글");
    await expect(page.getByText(/PDF나 사진 파일만 올릴 수 있어요/)).toBeVisible();
    expect(declared).toHaveLength(2);
    refusal = "DOCUMENT_PASSWORD_REQUIRED";
    await attach("증권.pdf", "application/pdf", "%PDF-1.7");
    await expect(page.getByText(/열 때 비밀번호가 필요한 PDF예요/)).toBeVisible();
    refusal = "DOCUMENT_MALWARE";
    await attach("약관.pdf", "application/pdf", "%PDF-1.7");
    await expect(page.getByText(/스크립트나 다른 파일이 들어 있는 PDF/)).toBeVisible();
  });

  test("Income: one tap records what was expected and one takes it back", async ({ page }) => {
    await mockV2Api(page);
    await page.goto("/living?tab=income");
    await expect(page.getByText("12월에 받은 수입이 아직 없어요.")).toBeVisible();

    await page.getByRole("button", { name: "월급 받았어요" }).click();
    await expect(page.getByText("월급 4,000,000원을 받은 수입에 적었어요.")).toBeVisible();
    await expect(page.getByText("12월 15일에 받음")).toBeVisible();
    await expect(page.getByRole("button", { name: "월급 받았어요" })).toHaveCount(0);

    await page.getByRole("button", { name: "되돌리기" }).click();
    await expect(page.getByRole("button", { name: "월급 받았어요" })).toBeVisible();
    await expect(page.getByText("12월에 받은 수입이 아직 없어요.")).toBeVisible();
  });

  test("Insurance: policy reveal & one-stop Case Workspace quick-visit", async ({ page }) => {
    const state = await mockV2Api(page);
    await page.goto("/insurance?tab=policies");
    // A premium nobody wrote down is not a premium of 0 won.
    await expect(page.getByText("보험료를 적지 않은 1개는 합계에서 뺐어요.")).toBeVisible();
    await expect(page.getByText("1234-5678-9012")).toHaveCount(0);

    await page.getByRole("button", { name: "4세대 실손의료보험", exact: true }).click();
    await page.getByRole("button", { name: "증권번호 보기" }).click();
    await expect(page.getByText("1234-5678-9012")).toBeVisible();
    await page.getByRole("button", { name: "증권번호 숨기기" }).click();
    await expect(page.getByText("1234-5678-9012")).toHaveCount(0);

    await page.goto(`/insurance/cases/${CASE_ID}`);
    await expect(page.getByRole("heading", { name: "발목 염좌 통원 치료" })).toBeVisible();
    await expect(page.getByText("27,500원")).toBeVisible();
    // Ensure NO "no card photo" upload checkbox exists
    await expect(page.getByText("카드 사진이 아님")).toHaveCount(0);

    await page.getByRole("button", { name: "진료와 영수증 추가" }).click();
    await page.getByLabel("병원 이름").fill("연세정형외과");
    await page.getByLabel("병원비").fill("45000");
    await page.getByLabel("약국 이름 (선택)").fill("온누리약국");
    await page.getByLabel("약값 (선택)").fill("12500");
    await page.getByRole("button", { name: "저장", exact: true }).click();

    await expect(page.getByText("진료와 영수증을 저장했어요.")).toBeVisible();
    expect(state.isQuickVisitCreated()).toBe(true);
    // The page already shows what the visit added.
    await expect(page.getByText("85,000원")).toBeVisible();
  });

  test("Homecare 1-tap replace with 5s Undo, Global Search & Annual Report", async ({ page }) => {
    const state = await mockV2Api(page);
    await page.goto("/homecare");

    await page.getByRole("button", { name: "나노필터 교체했어요" }).click();
    await expect(page.getByText("나노필터 교체를 기록했어요.")).toBeVisible();
    await page.getByRole("button", { name: "되돌리기" }).click();
    await expect(page.getByText("교체 기록을 되돌렸어요.")).toBeVisible();
    expect(state.isReplacementCancelled()).toBe(true);

    // Global Search modal
    await page.getByRole("button", { name: "전체 검색 열기" }).click();
    await page.getByRole("searchbox", { name: "전체 검색" }).fill("발목");
    await page.getByRole("button", { name: /발목 염좌 통원 치료/ }).click();
    await expect(page).toHaveURL(new RegExp(`/insurance/cases/${CASE_ID}`));

    // Annual Report
    await page.goto("/reports/annual");
    await expect(page.getByText("2026년", { exact: true })).toBeVisible();
    await expect(page.getByText("+35,000,000원")).toBeVisible();
    await expect(page.getByText("75.0%")).toBeVisible();
  });

  test("Homecare: what was just saved can be changed again before the list is refreshed", async ({
    page,
  }) => {
    await mockV2Api(page);
    let filter = {
      id: "consumable-1",
      name: "나노필터",
      sku_or_model: null,
      unit: "개",
      stock_quantity: 2,
      low_stock_threshold: 1,
      low_stock: false,
      status: "active",
      ended_on: null,
      note: null,
      version: 3,
    };
    let listed = false;
    const versions: Array<string | undefined> = [];
    await page.route("**/api/v1/consumables**", (route) => {
      const req = route.request();
      if (req.method() === "GET") {
        // Only the first list arrives; every refresh stays on its way.
        if (listed) return;
        listed = true;
        return route.fulfill({ json: { items: [filter], next_cursor: null } });
      }
      versions.push(req.headers()["if-match"]);
      const version = filter.version + 1;
      if (req.method() === "PATCH") {
        filter = { ...filter, ...req.postDataJSON(), version };
        return route.fulfill({ json: filter });
      }
      filter = { ...filter, version };
      return route.fulfill({
        status: 201,
        json: {
          id: `movement-${version}`,
          consumable_id: filter.id,
          replacement_id: null,
          stock_version: version,
        },
      });
    });
    await page.goto("/homecare?tab=stock");

    await page.getByRole("button", { name: "나노필터", exact: true }).click();
    await page.getByRole("button", { name: "수정" }).click();
    await page.getByLabel("이름").fill("새 나노필터");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.getByLabel("산 수량").fill("4");
    await page.getByRole("button", { name: "재고에 더하기" }).click();
    await expect(page.getByText("새 나노필터 재고를 바꿨어요. 지금 6개")).toBeVisible();
    const less = page.getByRole("button", { name: "새 나노필터 하나 빼기" });
    await less.click();
    await expect(page.getByText("새 나노필터 재고를 바꿨어요. 지금 5개")).toBeVisible();
    await less.click();
    await expect(page.getByText("새 나노필터 재고를 바꿨어요. 지금 4개")).toBeVisible();
    // Only the last change can be taken back.
    await expect(page.getByRole("button", { name: "되돌리기" })).toHaveCount(1);
    expect(versions).toEqual(['"3"', '"4"', '"5"', '"6"']);
  });

  test("Search by keyboard: arrows walk the results, Enter opens one, Escape closes", async ({
    page,
  }) => {
    await mockV2Api(page);
    const hit = (kind: string, title: string, route: string) => ({
      kind,
      id: title,
      title,
      subtitle: null,
      route,
    });
    const items = [
      hit("consumable", "나노필터", "/homecare?tab=stock"),
      hit("expense_plan", "필터 정기배송", "/living?tab=plans"),
    ];
    await page.route("**/api/v1/search**", (route) =>
      route.fulfill({ json: { query: "필터", total: items.length, items } }),
    );
    await page.goto("/more");
    await expect(page.getByRole("heading", { name: "더보기" })).toBeVisible();

    const box = page.getByRole("searchbox", { name: "전체 검색" });
    const last = page.getByRole("button", { name: "필터 정기배송" });
    await page.keyboard.press("Control+k");
    await expect(box).toBeFocused();
    await page.keyboard.type("필터");
    await expect(last).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("button", { name: "나노필터" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(last).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(box).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);

    // With a single result, Enter in the box is enough.
    items.shift();
    await page.keyboard.press("Control+k");
    await expect(box).toBeFocused();
    await page.keyboard.type("정기배송");
    await expect(last).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/living\?tab=plans/);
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

    // A number on screen goes away once another one replaced it.
    const detail = page.getByRole("dialog", { name: "새마을금고 저축통장" });
    await detail.getByRole("button", { name: "계좌번호 보기" }).click();
    await expect(detail.getByText("9002-1234-56789")).toBeVisible();
    await detail.getByRole("button", { name: "수정", exact: true }).click();
    await page.getByRole("textbox", { name: /계좌번호/ }).fill("9002-9876-54321");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(detail.getByRole("button", { name: "계좌번호 보기" })).toBeVisible();
    await expect(detail.getByText("9002-1234-56789")).toHaveCount(0);
    await detail.getByRole("button", { name: "계좌번호 보기" }).click();
    await expect(detail.getByText("9002-9876-54321")).toBeVisible();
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

    const claimRows = [
      {
        id: CLAIM_REVIEW_ID,
        claim_state: "reviewing",
        submitted_on: "2026-11-22",
        requested_krw: "57500",
        decided_krw: null,
        claim_reference: "CLM-1",
      },
      {
        id: CLAIM_DECIDED_ID,
        claim_state: "decided",
        submitted_on: "2026-11-23",
        requested_krw: "40000",
        decided_krw: "35000",
        claim_reference: "CLM-2",
      },
      {
        id: CLAIM_CLOSED_ID,
        claim_state: "closed",
        submitted_on: "2026-11-24",
        requested_krw: "20000",
        decided_krw: "20000",
        claim_reference: "CLM-3",
      },
    ].map((row) => ({
      ...row,
      household_id: MEMBER_ME.household_id,
      case_id: CASE_ID,
      policy_id: POLICY_ID,
      decision_note: null,
      expense_count: 0,
      received_krw: "0",
      returned_krw: "0",
      net_received_krw: "0",
      version: 1,
    }));
    await page.route("**/api/v1/insurance/claims**", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const { pathname } = new URL(route.request().url());
      const one = claimRows.find((row) => pathname.endsWith(row.id));
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          one
            ? { ...one, expense_ids: [], evidence_summaries: [] }
            : { items: claimRows, next_cursor: null },
        ),
      });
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
    const claims = page.getByRole("list", { name: "보험 청구" });
    await expect(claims.getByText("심사 중")).toBeVisible();
    await expect(claims.getByText("지급 결정")).toBeVisible();
    await expect(claims.getByText("종결")).toBeVisible();

    // RecordPayoutSheet: open on decided claim (prefilled 35,000), clear, type 32000, submit
    await claims.getByRole("listitem").filter({ hasText: "지급 결정" }).getByRole("button").click();
    await page.getByRole("button", { name: "받은 보험금 기록" }).click();
    const payoutInput = page.getByLabel("받은 금액");
    await expect(payoutInput).toHaveValue("35,000");
    await payoutInput.fill("");
    await expect(payoutInput).toHaveValue("");
    await payoutInput.fill("32000");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("받은 보험금을 적었어요.")).toBeVisible();
    expect(recordedPayoutAmount).toBe("32000");
    // The claim stays open under the form, once.
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await page.getByRole("button", { name: "창 닫기" }).click();

    // EditCaseSheet: open, change only title, ensure diagnosis_note is preserved in PATCH payload
    await page.getByRole("button", { name: "발목 염좌 통원 치료 수정" }).click();
    await expect(page.getByLabel("진단과 메모 (선택)")).toHaveValue("정형외과 물리치료");
    await page.getByLabel("사건 이름").fill("발목 염좌 물리치료");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("사건을 저장했어요.")).toBeVisible();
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
