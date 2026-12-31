import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { CASE_ID, mockV2Api } from "./v2Fixture";

test.use({ trace: "off", screenshot: "off", video: "off" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function nativeSettings(
  page: Page,
  initial: "retry" | "locked" | "login" | "active" = "active",
) {
  await mockV2Api(page);
  await page.addInitScript((start) => {
    const calls: string[] = [];
    let active = start !== "login";
    let lock = { enabled: start === "locked", locked: start === "locked", graceMillis: 60000 };
    let firstLock =
      start === "retry" || sessionStorage.getItem("test-network") === "unavailable-lock";
    let firstPermission = true;
    let reauthenticated = false;
    let changeFailed = false;
    const methods = [
      "getAppLock",
      "setAppLockSettings",
      "lockApp",
      "getSession",
      "login",
      "loginWithPasskey",
      "getSetupStatus",
      "reauthenticate",
      "registerPasskey",
      "logout",
      "changePassword",
      "revokeOtherDevices",
      "downloadFile",
      "openDownloadedFile",
      "shareDownloadedFile",
      "apiRequest",
      "cancelApiRequest",
      "updateWidgetData",
      "getNotificationPermission",
      "requestNotificationPermission",
      "scheduleReminders",
      "removeListener",
    ].map((name) => ({ name, rtype: "promise" }));
    Object.assign(window, {
      nativeTestCalls: calls,
      CapacitorCustomPlatform: { name: "android" },
      Capacitor: {
        PluginHeaders: [{ name: "SallimBookAuth", methods: [...methods, { name: "addListener" }] }],
        nativeCallback: (
          _: string,
          _method: string,
          { eventName }: { eventName: string },
          listener: (event: unknown) => void,
        ) => {
          if (eventName === "appLockChanged") Object.assign(window, { nativeTestLock: listener });
          return "synthetic-listener";
        },
        nativePromise: async (
          _: string,
          method: string,
          options: {
            method: string;
            path: string;
            headers: Record<string, string>;
            enabled: boolean;
            graceMillis: number;
            items: unknown[];
            bodyText?: string;
          },
        ) => {
          calls.push(method);
          const success = (value: unknown) => ({ ok: true, value });
          const failure = (code: string) => ({ ok: false, code });
          switch (method) {
            case "getAppLock":
              if (firstLock) {
                firstLock = false;
                return failure("AUTH_UNAVAILABLE");
              }
              if (lock.locked) {
                const saved = { ...lock };
                lock.locked = false;
                return success(saved);
              }
              return success(lock);
            case "getSession":
              return success({ available: true, hasLocalSession: active });
            case "getSetupStatus":
              return success({ available: false });
            case "login":
              active = true;
              return success({ status: "authenticated" });
            case "loginWithPasskey":
              return failure("AUTH_CANCELLED");
            case "setAppLockSettings":
              if (!changeFailed) {
                changeFailed = true;
                return failure("AUTH_CANCELLED");
              }
              lock = { enabled: options.enabled, graceMillis: options.graceMillis, locked: false };
              return success(lock);
            case "lockApp":
              return failure("AUTH_CANCELLED");
            case "changePassword":
              return success({ status: "changed" });
            case "reauthenticate":
              reauthenticated = true;
              return success({ status: "authenticated" });
            case "registerPasskey":
              return reauthenticated
                ? success({ status: "registered" })
                : failure("REAUTHENTICATION_REQUIRED");
            case "logout":
              active = false;
              return success({ status: "signedOut", serverRevoked: false });
            case "apiRequest": {
              const { method, headers } = options;
              if (!active || (method !== "GET" && !/\/(reveal|documents)$/.test(options.path)))
                throw new Error("Unexpected call");
              calls.push(new URL(options.path, location.origin).pathname);
              const network = sessionStorage.getItem("test-network");
              if (network === "lost") return failure("NETWORK_UNAVAILABLE");
              if (network === "expired") return failure("SESSION_EXPIRED");
              const response = await fetch(options.path, {
                method,
                headers,
                body: options.bodyText,
              });
              return success({
                status: response.status,
                headers: { "content-type": "application/json" },
                bodyText: await response.text(),
              });
            }
            case "getNotificationPermission":
              return success({ granted: false });
            case "requestNotificationPermission": {
              const granted = !firstPermission;
              firstPermission = false;
              return success({ granted });
            }
            case "scheduleReminders":
              calls.push(options.items.length ? "scheduled" : "cleared");
              return success({ scheduled: options.items.length });
            case "downloadFile":
              return success({
                uri: "content://example.invalid/downloads/export",
                filename: "export.zip",
                mimeType: "application/zip",
              });
            case "openDownloadedFile":
              return failure("AUTH_UNAVAILABLE");
            case "shareDownloadedFile":
              return success({ shared: true });
            default:
              return success({});
          }
        },
      },
    });
  }, initial);
  return () =>
    page.evaluate(() => (window as Window & { nativeTestCalls?: string[] }).nativeTestCalls ?? []);
}

for (const state of ["retry", "locked"] as const) {
  test(
    "Android session waits for the lock before restoring a member - " + state,
    async ({ page }) => {
      const calls = await nativeSettings(page, state);
      await page.goto("/");
      const retry = button(page, state === "retry" ? "다시 시도" : "잠금 해제 확인");
      await expect(retry).toBeVisible();
      expect(await calls()).not.toContain("getSession");
      expect(await calls()).not.toContain("/api/v1/me");
      await retry.click();
      await expect(page.getByText("180,000,000원").first()).toBeVisible();
      const events = await calls();
      expect(events.filter((item) => item === "/api/v1/me")).toHaveLength(1);
      expect(events.filter((item) => item === "/api/v1/household-overview")).toHaveLength(1);
      expect(events.indexOf("/api/v1/me")).toBeLessThan(
        events.indexOf("/api/v1/household-overview"),
      );
    },
  );
}

test("Android settings handle cancelled lock, grace period, permission denial and notification removal", async ({
  page,
}) => {
  const calls = await nativeSettings(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await page.goto("/settings");
  const lock = page.getByRole("checkbox", { name: "앱 잠금" });
  await lock.click();
  await expect(page.getByText("작업이 취소되었어요.")).toBeVisible();
  await expect(lock).not.toBeChecked();
  await lock.click();
  await expect(lock).toBeChecked();
  for (const grace of ["3분", "1시간"]) {
    await page.getByRole("radio", { name: grace, exact: true }).click();
    await expect(page.getByRole("radio", { name: grace, exact: true })).toBeChecked();
  }
  await button(page, "지금 잠그기").click();
  await lock.click();
  await expect(lock).not.toBeChecked();
  const reminders = page.getByRole("checkbox", { name: "매일 오전 9시 알림" });
  await reminders.click();
  await expect(page.getByText(/알림 권한이 꺼져 있어요/)).toBeVisible();
  await expect(reminders).not.toBeChecked();
  await reminders.click();
  await expect(reminders).toBeChecked();
  expect(await calls()).toContain("scheduled");
  await reminders.click();
  await expect(reminders).not.toBeChecked();
  expect((await calls()).filter((e) => ["scheduled", "cleared"].includes(e)).at(-1)).toBe(
    "cleared",
  );
  expect(errors).toEqual([]);
});

test("Android hides a shown number when the app locks and keeps what is being typed", async ({
  page,
}) => {
  await nativeSettings(page);
  const setLock = (locked: boolean) =>
    page.evaluate((next) => {
      const { nativeTestLock } = window as Window & { nativeTestLock?: (state: object) => void };
      nativeTestLock?.({ enabled: true, locked: next, graceMillis: 60000 });
    }, locked);
  await page.goto("/living?tab=cards");
  await button(page, "생활비 주력카드").click();
  await button(page, "카드번호 보기").click();
  const number = page.getByText("4000 0000 0000 0002");
  await expect(number).toBeVisible();
  await button(page, "수정").click();
  await button(page, "바꾸기").click();
  const typed = page.getByRole("textbox", { name: "카드번호" });
  await typed.fill("4000 0000 1");

  await setLock(true);
  await expect(number).toHaveCount(0);
  await setLock(false);
  await expect(typed).toHaveValue("4000 0000 1");
  await page.keyboard.press("Escape");
  await expect(button(page, "카드번호 보기")).toBeVisible();
  await expect(number).toHaveCount(0);
});

test("Android takes a photo of a receipt with the camera and names it by the time", async ({
  page,
}) => {
  await nativeSettings(page);
  const names: string[] = [];
  await page.route("**/api/v1/documents", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    names.push((route.request().postDataJSON() as { original_name: string }).original_name);
    return route.fulfill({ status: 201, json: { id: "document-1", version: 1 } });
  });
  await page.goto(`/insurance/cases/${CASE_ID}`);
  const camera = page.locator("input[capture]");
  // Capacitor opens the camera for this exact type only.
  await expect(camera).toHaveAttribute("accept", "image/*");
  await camera.setInputFiles({
    name: "JPEG_20261215_090000_8237492374.jpg",
    mimeType: "image/jpeg",
    buffer: Buffer.from("\xff\xd8\xff\xe1", "latin1"),
  });
  await expect.poll(() => names).toEqual(["촬영 2026-12-15 0900.jpg"]);
});

test("Android login, passkey reauthentication, native download fallback and local logout", async ({
  page,
}) => {
  const calls = await nativeSettings(page, "login");
  await page.goto("/");
  await button(page, "패스키(생체 인증)로 로그인").click();
  await expect(page.getByRole("alert")).toContainText("취소");
  await button(page, "비밀번호로 로그인").click();
  await expect(page.getByText("180,000,000원").first()).toBeVisible();
  await page.evaluate(() => {
    history.pushState({}, "", "/settings");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await button(page, "비밀번호 변경").click();
  await expect(page.getByText("비밀번호를 변경했어요.")).toBeVisible();
  await button(page, "이 기기에 패스키 등록").click();
  await expect(page.getByText("패스키를 등록했어요.")).toBeVisible();
  expect((await calls()).filter((e) => ["reauthenticate", "registerPasskey"].includes(e))).toEqual([
    "registerPasskey",
    "reauthenticate",
    "registerPasskey",
  ]);
  await button(page, "전체 자료 내려받기").click();
  await button(page, "열기").click();
  await expect.poll(calls).toContain("shareDownloadedFile");
  await button(page, "로그아웃").click();
  await expect(page.getByText(/서버의 세션 종료는 확인하지 못했어요/)).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test("Android reads saved data only after a verified lock and a network failure, never after expiry", async ({
  page,
}) => {
  const calls = await nativeSettings(page);
  const balance = page.getByText("180,000,000원").first();
  await page.goto("/");
  await expect(balance).toBeVisible();
  const simulate = async (value: string) => {
    await page.evaluate((mode) => sessionStorage.setItem("test-network", mode), value);
    await page.reload();
  };
  await simulate("unavailable-lock");
  await expect(button(page, "다시 시도")).toBeVisible();
  await expect(balance).toHaveCount(0);
  expect(await calls()).not.toContain("getSession");
  await simulate("lost");
  await expect(page.getByText(/연결이 끊겨 보기만 할 수 있어요/).first()).toBeVisible();
  await expect(balance).toBeVisible();
  await simulate("expired");
  await expect(page).toHaveURL(/\/login$/);
  await expect(balance).toHaveCount(0);
  await simulate("lost");
  await expect(button(page, "다시 시도")).toBeVisible();
  await expect(balance).toHaveCount(0);
});
