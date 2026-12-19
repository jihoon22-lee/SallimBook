import { Capacitor, registerPlugin } from "@capacitor/core";
import type {
  NativeApiRequestOptions,
  NativeApiResponse,
  NativeAppLockState,
  NativeAuthErrorCode,
  NativeAuthResult,
  NativeDownloadOptions,
  NativeDownloadResult,
  NativeReminderItem,
  NativeWidgetPayload,
  SallimBookAuth,
} from "../../../../plugins/sallimbook-auth/src/definitions";

export type {
  NativeApiRequestOptions,
  NativeApiResponse,
  NativeAppLockState,
  NativeDownloadOptions,
  NativeDownloadResult,
  NativeReminderItem,
  NativeWidgetPayload,
};

export const nativeAuthPlugin = registerPlugin<SallimBookAuth>("SallimBookAuth");

export const isNativeAuth = () => Capacitor.isNativePlatform();
export const hasNativeAuth = () =>
  Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("SallimBookAuth");

export class NativeBridgeError extends Error {
  readonly code: NativeAuthErrorCode | "NATIVE_AUTH_UNAVAILABLE";
  readonly status: number;

  constructor(status: number, code: NativeAuthErrorCode | "NATIVE_AUTH_UNAVAILABLE") {
    super(code);
    this.name = "NativeBridgeError";
    this.status = status;
    this.code = code;
  }
}

function mapNativeCode(code: NativeAuthErrorCode): NativeBridgeError {
  switch (code) {
    case "REGISTRATION_CONFLICT":
    case "LOGIN_UNAVAILABLE":
    case "SETUP_COMPLETE":
    case "HOUSEHOLD_FULL":
    case "PASSKEY_REQUIRED":
    case "VERSION_CONFLICT":
      return new NativeBridgeError(409, code);
    case "VALIDATION_ERROR":
    case "INVALID_REQUEST":
      return new NativeBridgeError(422, code);
    case "SETUP_UNAVAILABLE":
    case "ACCESS_DENIED":
    case "REAUTHENTICATION_REQUIRED":
      return new NativeBridgeError(403, code);
    case "INVALID_CONNECTION_CODE":
      return new NativeBridgeError(400, code);
    case "RATE_LIMITED":
      return new NativeBridgeError(429, code);
    case "SESSION_EXPIRED":
    case "KEY_INVALIDATED":
      return new NativeBridgeError(401, code);
    default:
      return new NativeBridgeError(0, code);
  }
}

async function invoke<T>(action: () => Promise<NativeAuthResult<T>>): Promise<T> {
  if (!hasNativeAuth()) throw new NativeBridgeError(0, "NATIVE_AUTH_UNAVAILABLE");
  let result: NativeAuthResult<T>;
  try {
    result = await action();
  } catch {
    throw new NativeBridgeError(0, "NATIVE_AUTH_UNAVAILABLE");
  }
  if (result.ok) return result.value;
  throw mapNativeCode(result.code);
}

export const nativeAuth = {
  apiRequest: (options: NativeApiRequestOptions) =>
    invoke(() => nativeAuthPlugin.apiRequest(options)),
  cancelApiRequest: (requestId: string) =>
    invoke(() => nativeAuthPlugin.cancelApiRequest({ requestId })),
  downloadFile: (options: NativeDownloadOptions) =>
    invoke(() => nativeAuthPlugin.downloadFile(options)),
  openDownloadedFile: (uri: string, mimeType?: string) =>
    invoke(() => nativeAuthPlugin.openDownloadedFile({ uri, mimeType })),
  shareDownloadedFile: (uri: string, mimeType?: string) =>
    invoke(() => nativeAuthPlugin.shareDownloadedFile({ uri, mimeType })),
  getSession: () => invoke(() => nativeAuthPlugin.getSession()),
  getSetupStatus: () => invoke(() => nativeAuthPlugin.getSetupStatus()),
  createHousehold: () => invoke(() => nativeAuthPlugin.createHousehold()),
  connectHousehold: () => invoke(() => nativeAuthPlugin.connectHousehold()),
  createConnectionCode: () => invoke(() => nativeAuthPlugin.createConnectionCode()),
  login: () => invoke(() => nativeAuthPlugin.login()),
  loginWithPasskey: () => invoke(() => nativeAuthPlugin.loginWithPasskey()),
  acceptInvitation: () => invoke(() => nativeAuthPlugin.acceptInvitation()),
  createInvitation: () => invoke(() => nativeAuthPlugin.createInvitation()),
  createInvitationWithPasskey: () => invoke(() => nativeAuthPlugin.createInvitationWithPasskey()),
  reauthenticate: () => invoke(() => nativeAuthPlugin.reauthenticate()),
  changePassword: () => invoke(() => nativeAuthPlugin.changePassword()),
  revokeOtherDevices: () => invoke(() => nativeAuthPlugin.revokeOtherDevices()),
  logout: () => invoke(() => nativeAuthPlugin.logout()),
  registerPasskey: () => invoke(() => nativeAuthPlugin.registerPasskey()),
  revokePasskey: (passkeyId: string, ifMatch: string) =>
    invoke(() => nativeAuthPlugin.revokePasskey({ passkeyId, ifMatch })),
  revokeDeviceWithPasskey: (deviceId: string, ifMatch: string) =>
    invoke(() => nativeAuthPlugin.revokeDeviceWithPasskey({ deviceId, ifMatch })),

  getAppLock: () => invoke(() => nativeAuthPlugin.getAppLock()),
  setAppLockSettings: (enabled: boolean, graceMillis?: number) =>
    invoke(() => nativeAuthPlugin.setAppLockSettings({ enabled, graceMillis })),
  lockApp: () => invoke(() => nativeAuthPlugin.lockApp()),
  onAppLock: (listener: (state: NativeAppLockState) => void) =>
    nativeAuthPlugin.addListener("appLockChanged", listener),
  onDeepLink: (listener: (event: { route: string }) => void) =>
    nativeAuthPlugin.addListener("deepLink", listener),
  getNotificationPermission: () => invoke(() => nativeAuthPlugin.getNotificationPermission()),
  requestNotificationPermission: () =>
    invoke(() => nativeAuthPlugin.requestNotificationPermission()),

  async copySensitiveText(text: string, label = "살림북"): Promise<boolean> {
    if (hasNativeAuth()) {
      try {
        const res = await invoke(() => nativeAuthPlugin.copySensitiveText({ text, label }));
        return res.copied;
      } catch {
        return false;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  },

  async scheduleReminders(items: NativeReminderItem[]): Promise<void> {
    if (!hasNativeAuth()) return;
    const result = await invoke(() => nativeAuthPlugin.scheduleReminders({ items }));
    if (result.scheduled !== items.length)
      throw new Error("기기 알림 설정과 권한을 확인해 주세요.");
  },

  async updateWidgetData(payload: NativeWidgetPayload): Promise<void> {
    if (!hasNativeAuth()) return;
    try {
      await invoke(() => nativeAuthPlugin.updateWidgetData(payload));
    } catch {
      // Best effort on Android
    }
  },
};
