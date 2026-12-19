import type { components } from "../../../packages/api-client/src/schema";

/**
 * Slim v2 Android native bridge contract.
 *
 * - Native owns Keystore refresh tokens, login/onboarding/passkey UI, optional App Lock,
 *   sensitive clipboard, local reminder scheduling, and the home screen widget.
 * - All business API calls flow through ONE generic parallel `apiRequest` proxy,
 *   so React + generated OpenAPI types are the single source of truth on Web and Android.
 */
export type NativeAuthErrorCode =
  | "SETUP_UNAVAILABLE"
  | "SETUP_COMPLETE"
  | "INVALID_CONNECTION_CODE"
  | "HOUSEHOLD_FULL"
  | "RATE_LIMITED"
  | "REGISTRATION_CONFLICT"
  | "LOGIN_UNAVAILABLE"
  | "VALIDATION_ERROR"
  | "AUTH_UNAVAILABLE"
  | "AUTH_CANCELLED"
  | "ACCESS_DENIED"
  | "SESSION_EXPIRED"
  | "KEY_INVALIDATED"
  | "NETWORK_UNAVAILABLE"
  | "INVALID_REQUEST"
  | "AUTH_FAILED"
  | "REGISTRATION_FAILED"
  | "PASSKEYS_DISABLED"
  | "PASSKEY_REQUIRED"
  | "PASSKEY_CANCELLED"
  | "PASSKEY_FAILED"
  | "REAUTHENTICATION_REQUIRED"
  | "VERSION_CONFLICT"
  | "APP_LOCKED";

export type NativeAuthResult<T> = { ok: true; value: T } | { ok: false; code: NativeAuthErrorCode };

export interface NativeSessionState {
  available: boolean;
  /** Local presence only. An online session requires a successful GET /me. */
  hasLocalSession: boolean;
}

export interface NativeAppLockState {
  enabled: boolean;
  locked: boolean;
  graceMillis: number;
}

export interface NativeApiRequestOptions {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  headers?: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  responseAsBase64?: boolean;
  requestId?: string;
}

export interface NativeApiResponse {
  status: number;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
}

export interface NativeDownloadOptions {
  method: "GET" | "POST";
  path: string;
  bodyText?: string;
  filename: string;
  mimeType?: string;
}

export interface NativeDownloadResult {
  uri: string;
  filename: string;
  sizeBytes: number;
  mimeType: string;
}

export interface NativeReminderItem {
  id: string;
  title: string;
  body: string;
  triggerAtMillis: number;
  route?: string;
}

export interface NativeWidgetPayload {
  netWorth: string;
  margin: string;
  dueSummary: string;
  updatedLabel: string;
}

export interface SallimBookAuth {
  apiRequest(options: NativeApiRequestOptions): Promise<NativeAuthResult<NativeApiResponse>>;
  cancelApiRequest(options: {
    requestId: string;
  }): Promise<NativeAuthResult<{ cancelled: boolean }>>;
  downloadFile(options: NativeDownloadOptions): Promise<NativeAuthResult<NativeDownloadResult>>;
  openDownloadedFile(options: {
    uri: string;
    mimeType?: string;
  }): Promise<NativeAuthResult<{ opened: boolean }>>;
  shareDownloadedFile(options: {
    uri: string;
    mimeType?: string;
  }): Promise<NativeAuthResult<{ shared: boolean }>>;

  getSession(): Promise<NativeAuthResult<NativeSessionState>>;
  getSetupStatus(): Promise<NativeAuthResult<components["schemas"]["SetupStatusResponse"]>>;
  createHousehold(): Promise<NativeAuthResult<{ status: "authenticated" | "cancelled" }>>;
  connectHousehold(): Promise<NativeAuthResult<{ status: "authenticated" | "cancelled" }>>;
  createConnectionCode(): Promise<NativeAuthResult<{ status: "created" | "cancelled" }>>;
  login(): Promise<NativeAuthResult<{ status: "authenticated" | "cancelled" }>>;
  loginWithPasskey(): Promise<NativeAuthResult<{ status: "authenticated" | "cancelled" }>>;
  acceptInvitation(): Promise<NativeAuthResult<{ status: "accepted" | "cancelled" }>>;
  createInvitation(): Promise<NativeAuthResult<{ status: "created" | "cancelled" }>>;
  createInvitationWithPasskey(): Promise<NativeAuthResult<{ status: "created" | "cancelled" }>>;
  reauthenticate(): Promise<NativeAuthResult<{ status: "authenticated" | "cancelled" }>>;
  changePassword(): Promise<NativeAuthResult<{ status: "changed" | "cancelled" }>>;
  revokeOtherDevices(): Promise<NativeAuthResult<{ status: "revoked" | "cancelled" }>>;
  logout(): Promise<NativeAuthResult<{ status: "signedOut"; serverRevoked: boolean }>>;
  registerPasskey(): Promise<NativeAuthResult<{ status: "registered" | "cancelled" }>>;
  revokePasskey(options: {
    passkeyId: string;
    ifMatch: string;
  }): Promise<NativeAuthResult<{ status: "revoked" | "cancelled" }>>;
  revokeDeviceWithPasskey(options: {
    deviceId: string;
    ifMatch: string;
  }): Promise<NativeAuthResult<{ status: "revoked" | "cancelled" }>>;

  getAppLock(): Promise<NativeAuthResult<NativeAppLockState>>;
  setAppLockSettings(options: {
    enabled: boolean;
    graceMillis?: number;
  }): Promise<NativeAuthResult<NativeAppLockState>>;
  lockApp(): Promise<NativeAuthResult<{ locked: boolean }>>;

  getNotificationPermission(): Promise<NativeAuthResult<{ granted: boolean; canRequest: boolean }>>;
  requestNotificationPermission(): Promise<NativeAuthResult<{ granted: boolean }>>;

  copySensitiveText(options: {
    text: string;
    label?: string;
  }): Promise<NativeAuthResult<{ copied: boolean }>>;
  scheduleReminders(options: {
    items: NativeReminderItem[];
  }): Promise<NativeAuthResult<{ scheduled: number }>>;
  updateWidgetData(options: NativeWidgetPayload): Promise<NativeAuthResult<{ updated: boolean }>>;

  addListener(
    eventName: "appLockChanged",
    listenerFunc: (state: NativeAppLockState) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  addListener(
    eventName: "deepLink",
    listenerFunc: (event: { route: string }) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}
