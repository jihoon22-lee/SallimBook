// Run via services/api/tests/browser_contract.py. Browser requests are served by the
// production bundle and the actual FastAPI router. Only transport failures are injected.
import { Buffer } from "node:buffer";
import process from "node:process";
import { URL } from "node:url";
import { chromium, devices, expect } from "@playwright/test";
import { createInterface } from "node:readline";
import { join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { vector } from "../fixtures.mjs";

const { ids, device, scenario, month, origin } = JSON.parse(process.env.SALLIMBOOK_BROWSER_SETUP);
const dist = resolve(process.env.SALLIMBOOK_TEST_WEB_DIST);
const input = createInterface({ input: process.stdin });
const pending = new Map();
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
let serial = 0;
let stage = "open";
/** End of a path whose next request fails before it reaches the server. */
let failOnce = "";
let loseOneIncome = false;
const incomeAttempts = new Set();
const trace = [];
const errors = [];
input.on("line", (line) => {
  const response = JSON.parse(line);
  pending.get(response.id)?.(response);
  pending.delete(response.id);
});
const request = (options) =>
  new Promise((complete) => {
    const id = ++serial;
    pending.set(id, complete);
    send({ id, ...options });
  });

async function handle(route) {
  const req = route.request();
  const u = new URL(req.url());
  if (u.origin !== origin) return route.abort();
  if (!u.pathname.startsWith("/api/v1/")) {
    const file = u.pathname.startsWith("/assets/")
      ? resolve(dist, "." + u.pathname)
      : join(dist, "index.html");
    if (!file.startsWith(dist + sep)) return route.abort();
    return route.fulfill({ path: file });
  }
  const method = req.method();
  const headers = Object.fromEntries(
    Object.entries(req.headers()).filter(([key]) =>
      [
        "content-type",
        "x-csrf-token",
        "idempotency-key",
        "if-match",
        "x-sallimbook-people",
      ].includes(key),
    ),
  );
  if (failOnce && u.pathname.endsWith(failOnce)) {
    failOnce = "";
    return route.fulfill({
      status: 503,
      json: { error: { code: "DATABASE_UNAVAILABLE", message: "합성 일시 오류" } },
    });
  }
  const url = u.pathname + u.search;
  const binary =
    method === "PUT" && u.pathname.endsWith("/content")
      ? req.postDataBuffer()?.toString("base64")
      : undefined;
  const result = await request({
    url,
    method,
    headers,
    body: binary ? undefined : req.postData(),
    binary,
  });
  trace.push({ path: u.pathname, method, status: result.status });
  if (u.pathname.endsWith("/income") && method === "POST") {
    incomeAttempts.add(headers["idempotency-key"]);
    if (loseOneIncome) {
      loseOneIncome = false;
      // The server already committed. Lose only the browser's response.
      return route.abort("failed");
    }
  }
  return route.fulfill({
    status: result.status,
    contentType: "application/json",
    body: result.body,
  });
}

const browser = await chromium.launch();
const page = await browser.newPage({
  ...devices[device],
  timezoneId: "Asia/Seoul",
  locale: "ko-KR",
});
page.setDefaultTimeout(16000);
page.on("pageerror", () => errors.push(stage));
// A successful mutation can start several background refetches. Keep the
// Python pipe open until each request already sent has consumed its reply.
const routes = new Set();
let finishing = false;
await page.route("**/*", async (route) => {
  if (finishing) return route.abort();
  const task = handle(route);
  routes.add(task);
  try {
    await task;
  } catch {
    errors.push(stage);
    await route.abort();
  } finally {
    routes.delete(task);
  }
});
const button = (name) => page.getByRole("button", { name, exact: typeof name === "string" });
const goto = (path) => page.goto(origin + path);
const visible = (text) =>
  page
    .getByText(text, { exact: typeof text === "string" })
    .first()
    .waitFor();
const save = async (name, path, status = 200) => {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() !== "GET" && new URL(r.url()).pathname.endsWith(path),
    ),
    button(name).click(),
  ]);
  expect(response.status()).toBe(status);
  return response;
};

async function login() {
  stage = "login";
  await goto("/login");
  // Python substitutes the temporary test identity at the transport boundary.
  await page.locator("#login-email").fill("synthetic");
  await page.locator("#login-password").fill(randomUUID());
  await page.locator("form button[type=submit]").click();
  await visible("우리 집 순자산");
  stage = "first login cache";
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise((done, reject) => {
              const req = globalThis.indexedDB.open("sallimbook_readonly_cache_v2");
              req.onerror = () => reject();
              req.onsuccess = () => {
                const db = req.result;
                const keys = db.transaction("queries").objectStore("queries").getAllKeys();
                keys.onsuccess = () => {
                  db.close();
                  done(keys.result.filter((k) => k.startsWith("[")).map((k) => JSON.parse(k)[0]));
                };
                keys.onerror = () => reject();
              };
            }),
        ),
      { timeout: 15000 },
    )
    .toEqual(expect.arrayContaining(["overview", "people", "trends"]));
}

async function balances() {
  const house = vector("T-03");
  stage = "household share";
  await goto("/assets?tab=monthly");
  const amount = page.getByLabel("합성 주택 금액 (원)");
  await amount.fill(house.inputs.valuation_krw);
  await expect(page.locator("section", { hasText: "예상 순자산" }).first()).toContainText(
    "300,000,000원",
  );
  const first = await (await save("이 달 마감", "/batch-values")).json();
  expect(first.state).toBe("draft");
  await visible(/아직 적지 않은 1개를 채우면 마감할 수 있어요/);
  stage = "draft conflict";
  await amount.fill(house.inputs.valuation_krw);
  await page.getByLabel("합성 대출 금액 (원)").fill("0");
  const reply = await request({
    partner: true,
    url: "/api/v1/asset-months/" + month + "/batch-values",
    version: '"' + first.version + '"',
    body: {
      revision_id: first.revision_id,
      items: [{ asset_id: ids.house, input_amount_krw: "400000000" }],
    },
  });
  expect(reply.status).toBe(200);
  await save("이 달 마감", "/batch-values", 409);
  await visible("최신 400,000,000원");
  await visible("내 입력 600,000,000원");
  await button("합성 대출 최신값 사용").click();
  await expect(amount).toHaveValue("600,000,000");
  await expect(page.getByLabel("합성 대출 금액 (원)")).toHaveValue("");
  await button("내 입력 유지 후 검토").click();
  await page.getByLabel("합성 대출 금액 (원)").fill("0");
  stage = "review and confirm";
  const second = await (await save("이 달 마감", "/batch-values")).json();
  expect(second.state).toBe("confirmed");
  expect(second.totals.net_assets_krw).toBe(house.expected.household_total_krw);
  stage = "new asset does not reopen a confirmed month";
  await goto("/assets");
  await button("계좌나 자산 추가").click();
  await button("부동산, 보증금, 대출").click();
  await page.locator("#ast-name").fill("마감 후 합성 자산");
  await page.locator("#ast-bal").fill("777");
  const start = trace.length;
  await save("저장", "/assets", 201);
  await visible(/마감한 달이라 금액은 저장하지 않았어요/);
  expect(trace.slice(start).some((r) => r.path.endsWith("/batch-values"))).toBe(false);
}

async function cashflow() {
  stage = "current plan total";
  await goto("/living?tab=plans");
  await expect(page.locator("section", { hasText: "한 달에 나가는 돈" }).first()).toContainText(
    "30,000원",
  );
  await visible("며칠마다 내는 1건은 한 달 금액으로 나눌 수 없어 빠져 있어요.");
  await expect(page.locator("section", { hasText: "시작 전" }).last()).toContainText("합성 예정");
  stage = "offline writes";
  await goto("/living?tab=calendar");
  const pay = button("합성 관리비 납부 체크");
  await pay.waitFor();
  await page.context().setOffline(true);
  await visible(/연결이 끊겨 보기만 할 수 있어요/);
  await expect(pay).toBeDisabled();
  await page.context().setOffline(false);
  await expect(pay).toBeEnabled();
  expect(trace.some((r) => r.method === "POST" && r.path.endsWith("/paid-check"))).toBe(false);
  stage = "paid and unchecked";
  await save("합성 관리비 납부 체크", "/paid-check");
  await visible("합성 관리비 납부를 체크했어요.");
  await expect(pay).toHaveAttribute("aria-pressed", "true");
  await save("합성 관리비 납부 체크", "/paid-check", 204);
  await expect(pay).toHaveAttribute("aria-pressed", "false");
  stage = "take the unchecking back, then uncheck from the detail";
  await save("되돌리기", "/paid-check");
  await expect(pay).toHaveAttribute("aria-pressed", "true");
  await button("합성 관리비").click();
  await save("체크 풀기", "/paid-check", 204);
  await button("납부 체크").waitFor();
  stage = "101 income rows";
  await goto("/living?tab=income");
  await visible("1,010,000원");
  expect(trace.filter((r) => r.path.endsWith("/income") && r.method === "GET").length).toBe(2);
  await button("수입 추가").click();
  await button("받은 수입").click();
  await page.locator("#inc-label").fill("합성 추가 수입");
  await page.locator("#inc-amt").fill("100000");
  stage = "confirm monthly and daily income overlap";
  await save("저장", "/income", 409);
  await button("따로 받은 수입으로 저장").waitFor();
  stage = "changed income form requires a fresh acknowledgement";
  await page.locator("#inc-label").fill("수정된 합성 추가 수입");
  await expect(button("따로 받은 수입으로 저장")).toHaveCount(0);
  await save("저장", "/income", 409);
  await button("따로 받은 수입으로 저장").waitFor();
  incomeAttempts.clear();
  stage = "lost income response";
  loseOneIncome = true;
  await Promise.all([
    page.waitForEvent("requestfailed", (r) => r.url().endsWith("/income")),
    button("따로 받은 수입으로 저장").click(),
  ]);
  await save("따로 받은 수입으로 저장", "/income", 201);
  expect(incomeAttempts.size).toBe(1);
  await visible("1,110,000원");
}

async function connections() {
  stage = "account with linked asset";
  await goto("/assets");
  await button("합성 금융 자산").click();
  await button("번호 추가").click();
  await page.locator("#eacc-inst").fill("수정된 은행");
  await page.locator("#eacc-name").fill("수정된 통장");
  await save("저장", "/accounts/" + ids.account);
  expect(trace.filter((r) => r.method === "PATCH").length).toBe(1);
  for (const cadence of ["매월", "매년"]) {
    stage = "preserve " + cadence;
    await goto("/living?tab=plans");
    await button("합성 " + cadence).click();
    await button("수정").click();
    await page.locator("#eep-amt").fill("101000");
    const resp = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "PATCH" && r.url().includes("/expense-plans/"),
      ),
      button("저장").click(),
    ]);
    expect(resp[0].status()).toBe(200);
    expect(resp[0].request().postDataJSON().anchor_date).toBe("2025-01-25");
  }
  stage = "days to monthly";
  await goto("/living?tab=plans");
  await button("지출 계획 추가").click();
  await page.locator("#ep-title").fill("합성 주기 변경");
  await page.locator("#ep-amt").fill("140000");
  await page.locator("#ep-freq").selectOption("days");
  await page.locator("#ep-day").fill("14");
  await page.locator("#ep-freq").selectOption("monthly");
  const [created] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/expense-plans"),
    ),
    button("저장").click(),
  ]);
  expect(created.status()).toBe(201);
  expect(created.request().postDataJSON().interval_count).toBe(1);
  stage = "settlement account";
  await goto("/living?tab=cards");
  await button("합성 교통카드").click();
  await button("번호 추가").click();
  await page.getByRole("combobox", { name: "결제계좌" }).selectOption("account:" + ids.account);
  await page.locator("#ec-pan").fill("4000000000000002");
  await page.locator("#ec-expiry").fill("9/31");
  stage = "card details and number in one save";
  const cardWrites = trace.length;
  await save("저장", "/stored-details");
  await visible("카드 정보를 저장했어요.");
  expect(
    trace
      .slice(cardWrites)
      .flatMap((r) => (r.path.includes("/cards/") && r.method !== "GET" ? r.method : [])),
  ).toEqual(["PATCH", "PUT"]);
  await visible("수정된 통장");
  await visible("•••• 0002");
  stage = "switch preview and application";
  await button("수정").click();
  await button("사용 종료").click();
  await page.getByLabel("변경할 결제수단").selectOption("account:" + ids.account);
  await save("합성 보험료 변경 적용", "/expense-plan-payment-switch/" + ids.linked);
  stage = "premium link";
  await goto("/insurance?tab=policies");
  await button("합성 보험상품").click();
  await button("보험료 적기").click();
  await page.getByRole("radio", { name: "적어 둔 지출 고르기" }).click();
  await page.locator("#pm-plan").selectOption(ids.linked);
  await save("연결", "/premium-links", 201);
  await visible("보험료 지출을 연결했어요.");
  await expect(page.getByRole("dialog")).toContainText("한 달 보험료30,000원");
  stage = "policy and plan open each other";
  await page.getByRole("link", { name: "합성 보험료" }).click();
  await page.getByRole("link", { name: "합성 보험상품" }).click();
  await visible("한 달 보험료");
}

async function insurance() {
  const route = "/insurance/cases/" + ids.first;
  const dialog = page.getByRole("dialog");
  const list = (name) => page.getByRole("list", { name, exact: true });
  const close = () => button("창 닫기").click();
  stage = "server error must not look empty";
  failOnce = "/workspace";
  await goto(route);
  await button("다시 시도").click();
  await expect(list("진료와 영수증").getByRole("listitem")).toHaveCount(1);
  stage = "receipt correction";
  await button("합성 기관").click();
  await button("수정").click();
  await page.locator("#ex-prov").fill("수정된 기관");
  await save("저장", "/correct", 201);
  await visible("영수증을 고쳤어요.");
  // Nothing is reloaded in between: each action has to know the version the last one made.
  stage = "medical refund right after the correction";
  await button("환불 기록").click();
  await page.locator("#rv-amt").fill("10000");
  await save("저장", "/refunds", 201);
  await visible("환불을 적었어요.");
  await expect(dialog).toContainText("환불을 뺀 금액40,000원");
  await close();
  stage = "multi-case direct payout";
  await button("받은 보험금 추가").click();
  const split = vector("T-18");
  await page.locator("#po-amt").fill(split.inputs.receipt_krw);
  await button("다른 사건이나 종류로 나누기").click();
  await page.locator("#po-alloc-0").fill(split.inputs.allocations[0].amount_krw);
  await page.locator("#po-case-1").selectOption(ids.second);
  await page.getByRole("radio", { name: "정액" }).last().click();
  await expect(button("저장")).toBeDisabled();
  await page.locator("#po-alloc-1").fill(split.inputs.allocations[1].amount_krw);
  await save("저장", "/payouts", 201);
  await visible("받은 보험금을 적었어요.");
  await expect(list("받은 보험금")).toContainText("입금 500,000원 중");
  await expect(list("받은 보험금")).toContainText("300,000원");
  stage = "correct split payout without losing allocations";
  await list("받은 보험금").getByRole("button").click();
  await button("수정").click();
  await expect(page.locator("#epo-alloc-1")).toHaveValue("200,000");
  await page.locator("#epo-note").fill("합성 정정");
  await save("저장", "/correct", 201);
  await visible("받은 보험금을 고쳤어요.");
  stage = "allocation return right after the correction";
  await button("돌려준 보험금 기록").click();
  await page.locator("#rv-amt").fill("20000");
  await save("저장", "/returns", 201);
  await visible("보험사에 돌려준 돈을 적었어요.");
  await expect(dialog).toContainText("돌려준 보험금");
  stage = "payout opens its other case";
  await page.getByRole("link", { name: "합성 사건 B" }).click();
  await page.waitForURL("**/insurance/cases/" + ids.second);
  await expect(dialog).toHaveCount(0);
  await goto(route);
  await expect(page.locator("section", { hasText: "보험금으로 더 받은 돈" })).toContainText(
    "240,000원",
  );
  stage = "second case initial requests";
  await page.waitForLoadState("networkidle");
  const count = trace.length;
  await goto("/insurance/cases/" + ids.second);
  await expect(list("받은 보험금")).toContainText("입금 500,000원 중");
  await expect(list("받은 보험금")).toContainText("200,000원");
  await page.waitForLoadState("networkidle");
  stage = "case detail requests " + (trace.length - count);
  expect(trace.length - count).toBeLessThanOrEqual(6);
  stage = "household review and insurance follow-up";
  const start = trace.length;
  await goto("/more/review");
  await visible("데이터 점검");
  stage = "household review missing amount panel";
  await visible("오래된 금액");
  await page.getByRole("link", { name: "덜 받은 보험금" }).click();
  await expect(button(/^확인할 사건/)).toHaveAttribute("aria-pressed", "true");
  stage = "insurance allocation return in case list";
  await visible("돌려준 보험금 20,000원");
  stage = "unlinked cost remaining after partial refund";
  await visible("청구 안 한 영수증 1건");
  expect(trace.slice(start).some((r) => r.path.endsWith("/insurance/cases"))).toBe(true);
  expect(trace.slice(start).every((r) => r.method === "GET")).toBe(true);
  stage = "partner edit must not silently advance the case editor version";
  await page.getByRole("link", { name: "합성 사건 A" }).click();
  const caseUrl = "/api/v1/insurance/cases/" + ids.first;
  const [detail] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === caseUrl),
    button("합성 사건 A 수정").click(),
  ]);
  await expect(button("저장")).toBeEnabled();
  await page.locator("#eic-title").fill("내 합성 수정");
  const reply = await request({
    partner: true,
    url: caseUrl,
    version: '"' + (await detail.json()).version + '"',
    body: { title: "배우자의 합성 수정", reason: "합성 동시 수정" },
  });
  expect(reply.status).toBe(200);
  await save("저장", caseUrl, 409);
  await visible(/사건이 바뀌었어요/);
  await expect(page.locator("#eic-title")).toHaveValue("내 합성 수정");
  await expect(button("저장")).toBeDisabled();
  await claimFromStart({ dialog, close });
}

/** One hospital visit from a new case to the money: every step leads to the next. */
async function claimFromStart({ dialog, close }) {
  stage = "new case opens at once";
  await goto("/insurance");
  await button("보험 사건 추가").click();
  await page.locator("#ic-title").fill("합성 사건 C");
  const opened = await (await save("사건 만들기", "/cases", 201)).json();
  await page.waitForURL("**/insurance/cases/" + opened.id);
  const addVisit = async (kind, name, amount, pharmacy) => {
    await button("진료와 영수증 추가").click();
    await page.locator("#qv-kind").selectOption(kind);
    await page.locator("#qv-hosp").fill(name);
    await page.locator("#qv-hamt").fill(amount);
    if (pharmacy) {
      await page.locator("#qv-pharm").fill(pharmacy[0]);
      await page.locator("#qv-pamt").fill(pharmacy[1]);
    }
    await save("저장", "/quick-visit", 201);
    await expect(dialog).toHaveCount(0);
  };
  await addVisit("outpatient", "합성 의원", "30000", ["합성 약국", "5000"]);
  stage = "claim without a policy adds the policy and its premium";
  await button("청구하기").click();
  await button("보험 계약 추가").click();
  await page.locator("#ip-co").fill("합성 보험사");
  await page.locator("#ip-name").fill("합성 실손보험");
  await page.locator("#ip-premium").fill("20000");
  await page.locator("#ip-day").fill("25");
  const writes = trace.length;
  failOnce = "/premium-links";
  await save("저장", "/premium-links", 503);
  await visible("보험 계약과 보험료 지출은 저장했는데 둘을 연결하지 못했어요.");
  await save("다시 시도", "/premium-links", 201);
  await visible("보험 계약과 보험료 지출을 추가했어요.");
  // What went through the first time is not sent again.
  expect(
    trace
      .slice(writes)
      .flatMap((r) => (r.method === "GET" ? [] : r.path.slice(r.path.lastIndexOf("/") + 1))),
  ).toEqual(["policies", "expense-plans", "premium-links"]);
  stage = "unclaimed receipts are chosen beforehand";
  const chosen = page.getByRole("checkbox", { checked: true });
  await expect(page.locator("#cl-pol")).toContainText("합성 실손보험");
  await expect(chosen).toHaveCount(2);
  await expect(page.locator("#cl-req")).toHaveValue("35,000");
  const claim = await (await save("저장", "/claims", 201)).json();
  expect(claim.expense_count).toBe(2);
  await expect(dialog).toHaveCount(0);
  await addVisit("pharmacy", "합성 새 약국", "7000");
  await button("보험 청구 추가").click();
  await expect(chosen).toHaveCount(1);
  await expect(dialog.getByText("이미 청구했어요")).toHaveCount(2);
  await expect(page.locator("#cl-req")).toHaveValue("7,000");
  await close();
  stage = "insurer asks for documents";
  await button("합성 실손보험").click();
  await button("수정").click();
  await page.locator("#ec-st").selectOption("documents_required");
  await page.locator("#ec-note").fill("합성 진단서");
  await save("저장", "/claims/" + claim.id);
  await visible("보험 청구를 저장했어요.");
  stage = "home opens the claim that needs documents";
  await goto("/");
  await page.getByRole("link", { name: "합성 사건 C 청구 서류" }).click();
  await expect(dialog).toContainText("보험사가 요청한 서류합성 진단서");
  await save("서류 냈어요", "/claims/" + claim.id);
  await expect(dialog).toContainText("심사 중");
  stage = "money for the claim, then closing it at once";
  await button("받은 보험금 기록").click();
  await expect(page.locator("#po-amt")).toHaveValue("35,000");
  await page.locator("#po-amt").fill("28000");
  await save("저장", "/payouts", 201);
  await visible("받은 보험금을 적었어요.");
  await save("청구 마치기", "/claims/" + claim.id);
  await visible("청구를 마쳤어요.");
  await expect(dialog).toContainText("종결");
  stage = "claim opens its policy, which names its premium and its claims";
  await dialog.getByRole("link", { name: "합성 실손보험" }).click();
  await expect(dialog).toContainText("한 달 보험료20,000원");
  await dialog.getByRole("link", { name: "합성 실손보험료" }).waitFor();
  await dialog.getByRole("link", { name: "합성 사건 C" }).click();
  await expect(dialog).toContainText("합성 실손보험 청구");
  stage = "income opens the benefit it came from";
  await goto("/living?tab=income");
  await page.locator('a[href^="/insurance?tab=payouts&focus="]').first().click();
  await dialog.getByRole("link", { name: "합성 사건 C" }).click();
  await expect(dialog).toContainText("종결");
}

async function homecare() {
  stage = "90-day purchase window";
  await goto("/homecare?tab=orders");
  const toBuy = page.getByRole("list", { name: "사야 할 것" });
  // 1, 30, 89 and 90 days ahead count; the one 91 days ahead is listed for its low stock only.
  await expect(toBuy.getByText("90일 안에 1개 필요")).toHaveCount(4);
  await expect(toBuy.getByRole("listitem")).toHaveCount(5);
  await expect(page.getByRole("list", { name: "사는 중" })).toContainText("합성 필터 0");
  stage = "replacement and undo";
  await goto("/homecare");
  const created = await save("합성 여분 교체했어요", "/replacements", 201);
  const body = await created.json();
  expect(body.id).not.toBe(body.replacement_id);
  await save("되돌리기", "/" + body.replacement_id + "/cancel");
  await visible("교체 기록을 되돌렸어요.");
  stage = "short stock bought just now";
  await button("합성 필터 1 교체했어요").click();
  await save("재고에 더하고 교체 기록", "/replacements", 201);
  await visible("합성 필터 1 교체를 기록했어요.");
  stage = "short stock taken from an open purchase";
  await button("합성 필터 0 교체했어요").click();
  await expect(page.getByRole("radio", { name: "사는 중이던 1개" })).toBeChecked();
  await save("재고에 더하고 교체 기록", "/replacements", 201);
  await visible("합성 필터 0 교체를 기록했어요.");
  // Only the last change offers a way back.
  await expect(button("되돌리기")).toHaveCount(1);
  await page.getByRole("tab", { name: "구매" }).click();
  await toBuy.waitFor();
  await expect(page.getByRole("list", { name: "사는 중" })).toHaveCount(0);
}

async function family() {
  stage = "family member creation";
  await goto("/settings");
  await button("가족 추가").click();
  await page.locator("#fp-name").fill("합성 부모님");
  await page.getByRole("radio", { name: "부모님" }).click();
  const person = await (await save("저장", "/household/people", 201)).json();
  stage = "family name change";
  await button("합성 부모님 수정").click();
  await page.locator("#efp-name").fill("변경한 합성 부모님");
  await save("저장", "/people/" + person.id);
  await visible("가족 정보를 저장했어요.");
  stage = "family member taken off the list and put back";
  await button("변경한 합성 부모님 수정").click();
  await button("목록에서 빼기").click();
  await save("정말 빼기", "/people/" + person.id);
  await expect(button("변경한 합성 부모님 수정")).toHaveCount(0);
  await button("목록에서 뺀 가족 1명 보기").click();
  await save("변경한 합성 부모님 다시 넣기", "/people/" + person.id);
  await expect(button("변경한 합성 부모님 수정")).toBeVisible();
  stage = "parent asset is excluded by default";
  await goto("/assets");
  // An empty list offers the same action again below the header.
  await button("계좌나 자산 추가").first().click();
  await button("부동산, 보증금, 대출").click();
  await page.locator("#ast-name").fill("합성 부모님 자산");
  await page.locator("#ast-owner").selectOption(person.id);
  await expect(page.getByRole("checkbox", { name: /순자산 합계에서 제외/ })).toBeChecked();
  await page.locator("#ast-bal").fill("1000000");
  await save("저장", "/assets", 201);
  await visible(/금액도 저장했어요/);
  await expect(page.locator("section", { hasText: "합계에서 뺀 항목" })).toContainText(
    "합성 부모님 자산",
  );
  await goto("/");
  await visible("0원");
}

async function inventory() {
  stage = "appliance and warranty";
  await goto("/homecare?tab=appliances");
  // An empty list offers the same action again below the header.
  await button("가전 추가").first().click();
  await page.locator("#app-name").fill("합성 정수기");
  await page.locator("#app-mfr").fill("합성 제조사");
  await page.locator("#app-loc").fill("거실");
  await page.locator("#app-war").fill("2029-01-01");
  const appliance = await (await save("저장", "/appliances", 201)).json();
  await button("합성 정수기").click();
  await button("수정").click();
  await page.locator("#eapp-mod").fill("합성 모델");
  await save("저장", "/appliances/" + appliance.id);
  await visible("가전 정보를 저장했어요.");
  stage = "synthetic document upload and deletion";
  const data = await page.evaluate(() => {
    const canvas = globalThis.document.createElement("canvas");
    canvas.width = canvas.height = 16;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const file = page.locator("input[type=file]").first();
  await file.setInputFiles({
    name: "synthetic.png",
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64"),
  });
  await visible("서류를 안전하게 첨부했어요.");
  await button("synthetic.png 삭제").click();
  await button("정말 삭제").click();
  await visible("첨부 파일을 삭제했어요.");
  stage = "appliance put away and taken back";
  await button("수정").click();
  await button("보관").click();
  await save("보관하기", "/appliances/" + appliance.id);
  await button("보관한 가전 1개 보기").click();
  await save("합성 정수기 다시 쓰기", "/appliances/" + appliance.id);
  await button("합성 정수기").waitFor();
  stage = "supply incoming and correction";
  await goto("/homecare?tab=stock");
  await button("소모품 추가").first().click();
  await page.locator("#con-name").fill("합성 필터");
  await page.locator("#con-thr").fill("1");
  const stock = await (await save("저장", "/consumables", 201)).json();
  await expect(button("합성 필터 하나 빼기")).toBeDisabled();
  await save("합성 필터 하나 더하기", "/stock-movements", 201);
  await visible(/지금 1개/);
  await save("합성 필터 하나 빼기", "/stock-movements", 201);
  await visible(/지금 0개/);
  await expect(button("합성 필터 하나 빼기")).toBeDisabled();
  stage = "several at once, then counted again";
  await button("합성 필터").click();
  await page.locator("#stk-add").fill("12");
  await save("재고에 더하기", "/stock-movements", 201);
  await visible(/지금 12개/);
  await button("합성 필터").click();
  await page.getByRole("radio", { name: "세어 봤어요" }).click();
  await page.locator("#stk-left").fill("0");
  await save("이 수량으로 맞추기", "/stock-movements", 201);
  await visible(/지금 0개/);
  await button("합성 필터").click();
  await button("수정").click();
  await page.locator("#econ-name").fill("수정한 합성 필터");
  await save("저장", "/consumables/" + stock.id);
  await visible("소모품 정보를 저장했어요.");
}

async function planning() {
  stage = "expected income correction keeps note";
  await goto("/living?tab=income");
  await button("합성 예상 수입 수정").click();
  await expect(page.locator("#eexp-note")).toHaveValue("합성 유지 메모");
  await page.locator("#eexp-amt").fill("2400000");
  await save("저장", "/expected/" + ids.expected);
  await visible("들어올 수입을 고쳤어요.");
  stage = "received as expected, then taken back";
  await save("합성 예상 수입 받았어요", "/receive", 201);
  await visible("합성 예상 수입 2,400,000원을 받은 수입에 적었어요.");
  await expect(button("합성 예상 수입 받았어요")).toHaveCount(0);
  await save("되돌리기", "/void");
  await button("합성 예상 수입 받았어요").waitFor();
  stage = "bonus correction keeps noncash grant and rate";
  await button(/^\d{4}년 OPI$/).click();
  await expect(page.locator("#bn-grant")).toHaveValue("1,000,000");
  await expect(page.locator("#bn-rate")).toHaveValue("37.5");
  await page.locator("#bn-net").fill("3100000");
  await save("저장", "/bonuses/" + ids.bonus);
  await visible("상여를 고쳤어요.");
  await expect(page.locator("section", { hasText: "상여·성과급" }).last()).toContainText(
    "3,100,000",
  );
}

async function orders() {
  stage = "planned order and cancellation";
  await goto("/homecare?tab=orders");
  const toBuy = page.getByRole("list", { name: "사야 할 것" });
  await save("합성 주문 필터 1개 살 목록에 담기", "/consumable-orders", 201);
  await expect(toBuy).toHaveCount(0);
  await button("합성 주문 필터").click();
  await button("구매 취소").click();
  await save("정말 취소", "/cancel");
  await visible("합성 주문 필터 구매를 취소했어요.");
  stage = "submit and receive only adds one item";
  await save("합성 주문 필터 1개 살 목록에 담기", "/consumable-orders", 201);
  await button("합성 주문 필터").click();
  await save("주문했어요", "/submit");
  await visible("주문함");
  await save("받았어요, 재고에 더하기", "/receive");
  await visible("합성 주문 필터 1개 받았어요. 재고에 더했어요.");
  await expect(page.getByRole("list", { name: "사는 중" })).toHaveCount(0);
}

let ok = false;
try {
  await login();
  await {
    balances,
    cashflow,
    connections,
    insurance,
    homecare,
    inventory,
    family,
    planning,
    orders,
  }[scenario]();
  finishing = true;
  await Promise.allSettled([...routes]);
  expect(pending.size).toBe(0);
  expect(errors).toEqual([]);
  ok = true;
} catch (error) {
  // Report only the test step and status. Never persist headers, form fields or bodies.
  const line = [...(error.stack?.matchAll(/contract\.mjs:(\d+)/g) ?? [])]
    .map((m) => m[1])
    .join("/");
  stage +=
    " line " +
    line +
    " HTTP " +
    trace
      .slice(-3)
      .map((r) => r.status)
      .join(",");
} finally {
  finishing = true;
  await Promise.allSettled([...routes]);
  await browser.close();
  send({ done: true, stage, ok });
  // The parent closes stdin after reading the terminal frame.
}
