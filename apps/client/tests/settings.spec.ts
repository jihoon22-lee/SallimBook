import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { MEMBER_ME, PERSON_ME, PERSON_PARENT, mockV2Api } from "./v2Fixture";

// All credentials are ephemeral. Never persist field values in browser traces or screenshots.
test.use({ trace: "off", screenshot: "off", video: "off" });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const row = (page: Page, text: string) => page.getByRole("listitem").filter({ hasText: text });
const list = (items: unknown[]) => ({ items, next_cursor: null });
const otherDevice = {
  id: "00000000-0000-4000-8000-000000000102",
  version: 3,
  login_state: "active",
  platform: "android",
  current: false,
  label: "시험 기기",
  last_seen_at: "2026-01-01T00:00:00Z",
};
const credential = {
  id: "00000000-0000-4000-8000-000000000103",
  version: 2,
  label: "시험 패스키",
  created_at: "2026-01-01T00:00:00Z",
};

test("Settings lists are independently recoverable and a missing family never offers a code", async ({
  page,
}) => {
  await mockV2Api(page);
  const paths = new Map<string, unknown[]>([
    ["/api/v1/household/people", [PERSON_ME, PERSON_PARENT]],
    ["/api/v1/devices", [otherDevice]],
    ["/api/v1/auth/passkeys", [credential]],
  ]);
  let fail = true;
  let homeRequests = 0;
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/household-overview") homeRequests++;
    const items = paths.get(path);
    if (!items) return route.fallback();
    if (fail) return route.fulfill({ status: 403, json: { error: { code: "ACCESS_DENIED" } } });
    return route.fulfill({ json: list(items) });
  });
  await page.goto("/settings");
  const invite = button(page, "배우자 연결 코드 만들기");
  await expect(page.getByRole("alert").filter({ hasText: "불러오지 못했어요" })).toHaveCount(3);
  await expect(invite).toHaveCount(0);
  fail = false;
  for (const label of ["등록된 패스키", "로그인된 기기", "가족 구성원"]) {
    const warning = page.getByRole("alert").filter({ hasText: label });
    await warning.getByRole("button", { name: "다시 시도" }).click();
    await expect(warning).toHaveCount(0);
  }
  await expect(row(page, credential.label)).toBeVisible();
  await expect(row(page, otherDevice.label)).toBeVisible();
  await expect(invite).toBeVisible();
  expect(homeRequests).toBe(0);
});

test("A device named after its kind says so once", async ({ page }) => {
  await mockV2Api(page);
  const browser = {
    ...otherDevice,
    id: randomUUID(),
    platform: "web",
    current: true,
    label: "웹 브라우저",
  };
  await page.route(/\/api\/v1\/devices(\?|$)/, (route) =>
    route.fulfill({ json: list([browser, otherDevice]) }),
  );
  await page.goto("/settings");
  await expect(row(page, browser.label).getByText(browser.label, { exact: true })).toHaveCount(1);
  await expect(row(page, otherDevice.label)).toContainText("Android 앱");
});

test("Settings family edits use a version, invalidate the list and keep the selected theme", async ({
  page,
}) => {
  await mockV2Api(page);
  let relative = { ...PERSON_PARENT };
  let added = false;
  let version: string | undefined;
  let keySent = false;
  let refresh = Promise.resolve();
  let arrive = () => {};
  await page.route("**/api/v1/household/people**", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      added = true;
      keySent = !!req.headers()["idempotency-key"];
      return route.fulfill({ status: 201, json: { ...PERSON_PARENT, ...req.postDataJSON() } });
    }
    if (req.method() === "PATCH") {
      version = req.headers()["if-match"];
      relative = { ...relative, ...req.postDataJSON(), version: relative.version + 1 };
      return route.fulfill({ json: relative });
    }
    await refresh;
    return route.fulfill({
      json: list([
        PERSON_ME,
        relative,
        ...(added
          ? [{ ...PERSON_PARENT, id: "child", display_name: "첫째", relation: "child" }]
          : []),
      ]),
    });
  });
  await page.goto("/settings");
  for (const name of ["밝게", "기기에 맞춤", "어둡게"]) {
    await page.getByRole("radio", { name }).click();
    await expect(page.getByRole("radio", { name })).toBeChecked();
  }
  await button(page, "가족 추가").click();
  await page.locator("#fp-name").fill("첫째");
  await page.getByRole("radio", { name: "자녀" }).click();
  await button(page, "저장").click();
  await expect(button(page, "첫째 수정")).toBeVisible();
  expect(keySent).toBe(true);
  // The next change is saved while the refreshed list is still on its way.
  refresh = new Promise((resolve) => (arrive = resolve));
  await button(page, "어머니 수정").click();
  await page.locator("#efp-name").fill("시어머니");
  await button(page, "저장").click();
  await button(page, "시어머니 수정").click();
  expect(version).toBe('"1"');
  await page.locator("#efp-name").fill("부모님");
  await button(page, "저장").click();
  await expect(button(page, "부모님 수정")).toBeVisible();
  expect(version).toBe('"2"');
  arrive();
  await button(page, "부모님 수정").click();
  await page.locator("#efp-name").fill("취소할 이름");
  await button(page, "창 닫기").click();
  await expect(button(page, "부모님 수정")).toBeVisible();
});

test("Settings retries revocation only after confirmation and a cancel never removes a device", async ({
  page,
}) => {
  await mockV2Api(page);
  let verified = false;
  let deleted = false;
  let attempts = 0;
  const versions: string[] = [];
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/v1/devices") return route.fulfill({ json: list([otherDevice]) });
    if (path === "/api/v1/auth/passkeys")
      return route.fulfill({ json: list(deleted ? [] : [credential]) });
    if (req.method() === "DELETE") {
      ++attempts;
      versions.push(req.headers()["if-match"] ?? "");
      if (!verified)
        return route.fulfill({
          status: 403,
          json: { error: { code: "REAUTHENTICATION_REQUIRED" } },
        });
      deleted = path.endsWith(credential.id);
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/v1/auth/web/reauthenticate") {
      verified = true;
      return route.fulfill({ status: 204 });
    }
    return route.fallback();
  });
  await page.goto("/settings");
  await button(page, "시험 기기 로그아웃").click();
  const signOut = button(page, "정말 로그아웃");
  await expect(signOut).toBeVisible();
  expect(attempts).toBe(0);
  await signOut.click();
  await page.locator("#reauth-pw").waitFor();
  await button(page, "취소").click();
  await expect(row(page, otherDevice.label)).toBeVisible();
  expect(attempts).toBe(1);
  await button(page, "시험 패스키 삭제").click();
  await button(page, "정말 삭제").click();
  await page.locator("#reauth-pw").fill(randomUUID());
  await button(page, "확인하고 계속").click();
  await expect(row(page, credential.label)).toHaveCount(0);
  await expect(row(page, otherDevice.label)).toBeVisible();
  expect(versions).toEqual(['"3"', '"2"', '"2"']);
});

test("Settings password mismatch is local, export downloads once and failed logout warns", async ({
  page,
}) => {
  await mockV2Api(page);
  let changes = 0;
  let exports = 0;
  let revoked = false;
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/devices")
      return route.fulfill({ json: list(revoked ? [] : [otherDevice]) });
    if (path === "/api/v1/devices/revoke-others") {
      revoked = true;
      return route.fulfill({ json: { revoked_devices: 1 } });
    }
    if (path === "/api/v1/auth/password") {
      changes++;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/v1/exports") {
      exports++;
      return route.fulfill({
        status: 200,
        body: Buffer.from("test"),
        contentType: "application/zip",
      });
    }
    if (path === "/api/v1/auth/web/logout")
      return route.fulfill({ status: 503, json: { error: { code: "NETWORK_UNAVAILABLE" } } });
    return route.fallback();
  });
  await page.goto("/settings");
  await button(page, "다른 기기 모두 로그아웃").click();
  await page.locator("#rod-pw").fill(randomUUID());
  await button(page, "모두 로그아웃").click();
  await expect(row(page, otherDevice.label)).toHaveCount(0);
  expect(revoked).toBe(true);
  const change = button(page, "비밀번호 변경");
  await change.click();
  const next = randomUUID();
  await page.locator("#pw-cur").fill(randomUUID());
  await page.locator("#pw-new").fill(next);
  await page.locator("#pw-cf").fill(randomUUID());
  await change.last().click();
  await expect(page.getByText(/새 비밀번호 확인이 일치하지 않아요/)).toBeVisible();
  expect(changes).toBe(0);
  await page.locator("#pw-cf").fill(next);
  await change.last().click();
  await expect(page.locator("#pw-cur")).not.toBeVisible();
  expect(changes).toBe(1);
  const download = page.waitForEvent("download");
  await button(page, "전체 자료 내려받기").click();
  const file = await download;
  expect(file.suggestedFilename()).toContain(".zip");
  await file.delete();
  expect(exports).toBe(1);
  await button(page, "로그아웃").click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText(/로그아웃을 확인하지 못했어요/)).toBeVisible();
});

test("Home loads only after session confirmation and shares one in-flight overview", async ({
  page,
}) => {
  await mockV2Api(page);
  let requests = 0;
  let signedIn = false;
  let early = false;
  await page.route("**/api/v1/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v1/me" && !signedIn)
      return route.fulfill({ status: 503, json: { error: { code: "REQUEST_FAILED" } } });
    if (path === "/api/v1/household-overview") {
      requests++;
      early ||= !signedIn;
    }
    return route.fallback();
  });
  await page.goto("/");
  await expect(button(page, "다시 시도")).toBeVisible();
  expect(requests).toBe(0);
  signedIn = true;
  await button(page, "다시 시도").click();
  await expect(page.getByText("180,000,000원").first()).toBeVisible();
  expect(early).toBe(false);
  expect(requests).toBe(1);
});

for (const mode of ["login", "setup", "connect"]) {
  test("Session " + mode + " verifies the member before opening the home", async ({ page }) => {
    await mockV2Api(page);
    let successful = false;
    let submissions = 0;
    let invalid = false;
    await page.route("**/api/v1/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/v1/me" && !successful)
        return route.fulfill({ status: 401, json: { error: { code: "UNAUTHENTICATED" } } });
      if (path === "/api/v1/household/setup") return route.fulfill({ json: { available: true } });
      if (path === "/api/v1/auth/web/" + mode) {
        submissions++;
        successful = true;
        return route.fulfill({ json: { member: MEMBER_ME, csrf_token: randomUUID() } });
      }
      if (path === "/api/v1/household-overview" && !successful) invalid = true;
      return route.fallback();
    });
    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);
    if (mode === "login") {
      await page.locator("#login-email").fill("synthetic");
      await page.locator("#login-password").fill(randomUUID());
      await button(page, "로그인").click();
    } else {
      const connect = mode === "connect";
      await page
        .getByRole("link", { name: connect ? /배우자 연결 코드/ : /처음 시작하기/ })
        .click();
      await page.locator("#onb-name").fill("테스트");
      await page.locator("#onb-pw").fill(randomUUID());
      const submit = button(page, connect ? "연결하고 시작하기" : "가계 만들고 시작하기");
      if (connect) {
        await page.locator("#onb-code").fill("12");
        await submit.click();
        await expect(page.getByRole("alert")).toContainText("숫자 8자리");
        expect(submissions).toBe(0);
        await page.locator("#onb-code").fill(String(10000000 + randomBytes(3).readUIntBE(0, 3)));
      }
      await submit.click();
    }
    await expect(page.getByText("180,000,000원").first()).toBeVisible();
    expect(submissions).toBe(1);
    expect(invalid).toBe(false);
  });
}

test("Browser passkey uses a disposable WebAuthn authenticator for registration and login", async ({
  page,
}) => {
  await mockV2Api(page);
  const session = await page.context().newCDPSession(page);
  await session.send("WebAuthn.enable");
  const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  let signedIn = true;
  let registered = false;
  let assertions = 0;
  const rpId = "localhost";
  const origin = "http://localhost:18743";
  // Resolve the loopback origin under a WebAuthn-valid RP even on IPv4-only runners.
  await page.route(origin + "/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/")) return route.fallback();
    url.hostname = "127.0.0.1";
    return route.continue({ url: url.href });
  });
  await page.route("**/api/v1/**", (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/v1/me" && !signedIn)
      return route.fulfill({ status: 401, json: { error: { code: "UNAUTHENTICATED" } } });
    if (path === "/api/v1/auth/web/logout") {
      signedIn = false;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/options")) {
      const fields = path.endsWith("/register/options")
        ? {
            rp: { id: rpId, name: "SallimBook Test" },
            user: {
              id: randomBytes(16).toString("base64url"),
              name: "synthetic",
              displayName: "시험",
            },
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
          }
        : { rpId, userVerification: "required" };
      return route.fulfill({
        json: {
          challenge_id: randomUUID(),
          expires_at: new Date(Date.now() + 60000).toISOString(),
          public_key: { challenge: randomBytes(32).toString("base64url"), ...fields },
        },
      });
    }
    if (path.endsWith("/verify")) {
      const cred = req.postDataJSON().credential;
      if (path.endsWith("/register/verify")) {
        registered = !!cred.response.attestationObject && cred.type === "public-key";
        return route.fulfill({ json: credential });
      }
      signedIn = registered && !!cred.response.authenticatorData && !!cred.response.signature;
      assertions++;
      return route.fulfill({ json: { member: MEMBER_ME, csrf_token: randomUUID() } });
    }
    return route.fallback();
  });
  try {
    await page.goto(origin + "/settings");
    await button(page, "이 기기에 패스키 등록").click();
    await expect(page.getByText("패스키를 등록했어요.")).toBeVisible();
    expect(registered).toBe(true);
    await button(page, "로그아웃").click();
    await button(page, "패스키로 빠르게 로그인").click();
    await expect(page.getByRole("alert")).toContainText("아이디를 먼저 입력");
    await page.locator("#login-email").fill("synthetic");
    await button(page, "패스키로 빠르게 로그인").click();
    await expect(page.getByText("180,000,000원").first()).toBeVisible();
    expect(assertions).toBe(1);
    expect(signedIn).toBe(true);
  } finally {
    await session.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
    await session.send("WebAuthn.disable");
    await session.detach();
  }
});
