import { canWrite, writeAttempts } from "./writePolicy";
import { Capacitor } from "@capacitor/core";
import { createApiClient } from "@sallimbook/api-client";
import type { components } from "@sallimbook/api-client";
import { isNativeAuth, nativeAuth, NativeBridgeError } from "./nativeAuth";

export type ErrorResponse = components["schemas"]["ErrorResponse"];
export type ApiFieldError = string | { field: string; code?: string };

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: ApiFieldError[];

  constructor(status: number, code: string, message?: string, fields?: ApiFieldError[]) {
    super(message || code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export function isNativeAuthUnavailable(): boolean {
  return (
    Capacitor.isNativePlatform() &&
    (Capacitor.getPlatform() !== "android" || !Capacitor.isPluginAvailable("SallimBookAuth"))
  );
}

export function requireWebAuth(): void {
  if (Capacitor.isNativePlatform()) throw new ApiError(0, "NATIVE_AUTH_UNAVAILABLE");
}

// Web CSRF + Session expiry hooks registered by AuthProvider
let webCsrfToken: string | null = null;
let csrfRefreshPromise: Promise<string | null> | null = null;
let onUnauthorizedCallback: (() => void) | null = null;
let onAppLockedCallback: (() => void) | null = null;

export function setWebCsrfToken(token: string | null): void {
  webCsrfToken = token;
}

export function getWebCsrfToken(): string | null {
  return webCsrfToken;
}

export function registerAuthHooks(hooks: {
  onUnauthorized: () => void;
  onAppLocked: () => void;
}): () => void {
  onUnauthorizedCallback = hooks.onUnauthorized;
  onAppLockedCallback = hooks.onAppLocked;
  return () => {
    if (onUnauthorizedCallback === hooks.onUnauthorized) onUnauthorizedCallback = null;
    if (onAppLockedCallback === hooks.onAppLocked) onAppLockedCallback = null;
  };
}

async function refreshWebCsrf(): Promise<string | null> {
  if (csrfRefreshPromise) return csrfRefreshPromise;
  csrfRefreshPromise = (async () => {
    try {
      const res = await fetch("/api/v1/auth/web/csrf", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { csrf_token?: string };
      webCsrfToken = body.csrf_token ?? null;
      return webCsrfToken;
    } catch {
      return null;
    } finally {
      csrfRefreshPromise = null;
    }
  })();
  return csrfRefreshPromise;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isBinaryDownloadPath(path: string): boolean {
  return path.includes("/download") || path.startsWith("/api/v1/exports");
}

function normalizePath(input: RequestInfo | URL): string {
  if (typeof input === "string") {
    if (input.startsWith("http://") || input.startsWith("https://")) {
      const parsed = new URL(input);
      return `${parsed.pathname}${parsed.search}`;
    }
    return input;
  }
  if (input instanceof URL) {
    return `${input.pathname}${input.search}`;
  }
  const parsed = new URL(input.url, window.location.origin);
  return `${parsed.pathname}${parsed.search}`;
}

async function extractRequestPayload(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  headers: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
}> {
  const req = input instanceof Request ? input : null;
  const rawMethod = (init?.method ?? req?.method ?? "GET").toUpperCase();
  const method = (
    ["GET", "POST", "PUT", "PATCH", "DELETE"].includes(rawMethod) ? rawMethod : "GET"
  ) as "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  const path = normalizePath(input);
  const headerObj = new Headers(req?.headers);
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => headerObj.set(key, value));
  }
  const headers: Record<string, string> = {};
  headerObj.forEach((value, key) => {
    headers[key] = value;
  });

  let bodyText: string | undefined;
  let bodyBase64: string | undefined;

  const rawBody = init?.body;
  if (rawBody !== undefined && rawBody !== null) {
    if (typeof rawBody === "string") {
      bodyText = rawBody;
    } else if (rawBody instanceof ArrayBuffer) {
      bodyBase64 = bytesToBase64(new Uint8Array(rawBody));
    } else if (ArrayBuffer.isView(rawBody)) {
      bodyBase64 = bytesToBase64(
        new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength),
      );
    } else if (rawBody instanceof Blob) {
      const buf = await rawBody.arrayBuffer();
      bodyBase64 = bytesToBase64(new Uint8Array(buf));
    } else {
      bodyText = String(rawBody);
    }
  } else if (req && method !== "GET" && method !== "DELETE") {
    const contentType = headers["content-type"] ?? headers["Content-Type"] ?? "";
    if (
      contentType.includes("application/json") ||
      contentType.startsWith("text/") ||
      contentType === ""
    ) {
      const text = await req.clone().text();
      if (text.length > 0) bodyText = text;
    } else {
      const buf = await req.clone().arrayBuffer();
      if (buf.byteLength > 0) bodyBase64 = bytesToBase64(new Uint8Array(buf));
    }
  }

  return { method, path, headers, bodyText, bodyBase64 };
}

/**
 * Unified Fetch adapter:
 * - On Android: routes EVERY /api/v1/* request through the parallel SallimBookAuth.apiRequest proxy.
 * - On Web: uses standard fetch with automatic X-CSRF-Token injection & 1x CSRF retry.
 */
export function requireOnlineWrite() {
  if (!canWrite()) throw new ApiError(0, "OFFLINE_READ_ONLY");
}

export const unifiedFetch: typeof fetch = async (input, init) => {
  const req = input instanceof Request ? input : null;
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return sendRequest(input, init);
  const path = normalizePath(input);
  if (!path.startsWith("/api/v1/auth/")) requireOnlineWrite();
  const headers = new Headers(req?.headers);
  new Headers(init?.headers).forEach((v, k) => headers.set(k, v));
  const key = headers.get("Idempotency-Key");
  if (!key) return sendRequest(input, init);

  const attempt = writeAttempts.begin(method + " " + path, key);
  if (!attempt) throw new ApiError(409, "OPERATION_IN_PROGRESS");
  headers.set("Idempotency-Key", attempt.key);
  try {
    const response = await sendRequest(input, { ...init, headers });
    if (
      response.ok &&
      response.status !== 204 &&
      response.headers.get("content-type")?.includes("json")
    ) {
      // A connection can also drop after the response headers arrived.
      await response.clone().json();
    }
    const uncertain =
      response.status >= 500 || response.status === 408 || (attempt.retry && !response.ok);
    attempt.finish(uncertain ? "uncertain" : "settled");
    return response;
  } catch (error) {
    attempt.finish("uncertain");
    throw error;
  }
};

const sendRequest: typeof fetch = async (input, init) => {
  if (isNativeAuth()) {
    const payload = await extractRequestPayload(input, init);
    if (!payload.headers["X-SallimBook-People"] && !payload.headers["x-sallimbook-people"]) {
      payload.headers["X-SallimBook-People"] = "1";
    }
    const wantsBinary = isBinaryDownloadPath(payload.path);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const requestId = signal ? newIdempotencyKey() : undefined;
    const onAbort = () => {
      if (requestId) void nativeAuth.cancelApiRequest(requestId).catch(() => {});
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const nativeRes = await nativeAuth.apiRequest({
        method: payload.method,
        path: payload.path,
        headers: payload.headers,
        ...(payload.bodyText !== undefined ? { bodyText: payload.bodyText } : {}),
        ...(payload.bodyBase64 !== undefined ? { bodyBase64: payload.bodyBase64 } : {}),
        ...(wantsBinary ? { responseAsBase64: true } : {}),
        ...(requestId ? { requestId } : {}),
      });
      if (
        nativeRes.status === 401 &&
        !payload.path.startsWith("/api/v1/auth/") &&
        !payload.path.startsWith("/api/v1/me")
      ) {
        onUnauthorizedCallback?.();
      }
      const responseHeaders = new Headers(nativeRes.headers);
      if (nativeRes.status === 204 || nativeRes.status === 304) {
        return new Response(null, { status: nativeRes.status, headers: responseHeaders });
      }
      if (nativeRes.bodyBase64 !== undefined) {
        const bytes = base64ToBytes(nativeRes.bodyBase64);
        const arrayBuf = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        return new Response(arrayBuf, { status: nativeRes.status, headers: responseHeaders });
      }
      return new Response(nativeRes.bodyText ?? "", {
        status: nativeRes.status,
        headers: responseHeaders,
      });
    } catch (err) {
      if (err instanceof NativeBridgeError) {
        if (err.code === "APP_LOCKED") onAppLockedCallback?.();
        if (
          err.status === 401 &&
          !payload.path.startsWith("/api/v1/auth/") &&
          !payload.path.startsWith("/api/v1/me")
        ) {
          onUnauthorizedCallback?.();
        }
        return new Response(JSON.stringify({ error: { code: err.code, message: err.code } }), {
          status: err.status || 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw err;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  // Web path: attach CSRF token on mutating methods
  const req = input instanceof Request ? input : null;
  const method = (init?.method ?? req?.method ?? "GET").toUpperCase();
  const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const path = normalizePath(input);
  const skipCsrf =
    path.startsWith("/api/v1/auth/web/login") ||
    path.startsWith("/api/v1/auth/web/setup") ||
    path.startsWith("/api/v1/auth/web/connect") ||
    path.startsWith("/api/v1/auth/web/passkeys/") ||
    path.startsWith("/api/v1/auth/invitations/accept");

  const runFetch = async (csrfToken: string | null) => {
    const headers = new Headers(req?.headers);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (path.startsWith("/api/v1/") && !headers.has("X-SallimBook-People")) {
      headers.set("X-SallimBook-People", "1");
    }
    if (isMutation && !skipCsrf && csrfToken && !headers.has("X-CSRF-Token")) {
      headers.set("X-CSRF-Token", csrfToken);
    }
    if (req) {
      const cloned = req.clone();
      return fetch(
        new Request(cloned, {
          ...init,
          headers,
          credentials: "include",
          cache: "no-store",
        }),
      );
    }
    return fetch(input, {
      ...init,
      headers,
      credentials: "include",
      cache: "no-store",
    });
  };

  let token = webCsrfToken;
  if (isMutation && !skipCsrf && !token) {
    token = await refreshWebCsrf();
  }

  let response = await runFetch(token);

  // Auto-retry once on CSRF_FAILED
  if (isMutation && !skipCsrf && response.status === 403) {
    const cloned = response.clone();
    try {
      const body = (await cloned.json()) as { error?: { code?: string } };
      if (body?.error?.code === "CSRF_FAILED") {
        const refreshed = await refreshWebCsrf();
        if (refreshed) {
          response = await runFetch(refreshed);
        }
      }
    } catch {
      // ignore non-json 403
    }
  }

  if (
    response.status === 401 &&
    !path.startsWith("/api/v1/auth/") &&
    !path.startsWith("/api/v1/me")
  ) {
    onUnauthorizedCallback?.();
  }

  return response;
};

export const apiClient = createApiClient("", unifiedFetch);

export type ApiResult<T> = {
  data?: T;
  error?: ErrorResponse;
  response: Response;
};

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof NativeBridgeError) return new ApiError(errStatus(error), error.code);
  if (error instanceof DOMException && error.name === "AbortError") {
    return new ApiError(0, "REQUEST_CANCELLED");
  }
  if (error instanceof Error && error.message && /[가-힣]/.test(error.message)) {
    return new ApiError(422, "VALIDATION_ERROR", error.message);
  }
  return new ApiError(0, error instanceof TypeError ? "NETWORK_UNAVAILABLE" : "REQUEST_FAILED");
}

/** The answer never came, so what was sent may be saved or not. */
export function isUnanswered(error: unknown): boolean {
  const { status } = toApiError(error);
  return status === 0 || status === 408 || status >= 500;
}

function errStatus(error: NativeBridgeError): number {
  return error.status;
}

export async function apiCall<T>(request: () => Promise<ApiResult<T>>): Promise<T> {
  try {
    const result = await request();
    if (!result.response.ok) {
      const errObj = result.error?.error as
        { code?: string; message?: string; fields?: ApiFieldError[] } | undefined;
      const code =
        errObj?.code ?? (result.response.status === 401 ? "UNAUTHENTICATED" : "REQUEST_FAILED");
      throw new ApiError(result.response.status, code, errObj?.message, errObj?.fields);
    }
    return result.data as T;
  } catch (error) {
    throw toApiError(error);
  }
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `sb-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Upload raw bytes to PUT /api/v1/documents/{id}/content through the unified fetch layer. */
export async function uploadDocumentContent(
  documentId: string,
  version: number,
  fileOrBuffer: File | ArrayBuffer,
): Promise<components["schemas"]["DocumentMutationReference"]> {
  const buf = fileOrBuffer instanceof ArrayBuffer ? fileOrBuffer : await fileOrBuffer.arrayBuffer();
  const res = await unifiedFetch(`/api/v1/documents/${documentId}/content`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/octet-stream",
      "If-Match": `"${version}"`,
      "Idempotency-Key": newIdempotencyKey(),
      "X-SallimBook-People": "1",
    },
    body: buf,
  });
  if (!res.ok) {
    let code = "REQUEST_FAILED";
    let message: string | undefined;
    try {
      const err = (await res.json()) as { error?: { code?: string; message?: string } };
      if (err?.error?.code) code = err.error.code;
      if (err?.error?.message) message = err.error.message;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, code, message);
  }
  return (await res.json()) as components["schemas"]["DocumentMutationReference"];
}

/** Download binary content (documents or exports) and trigger a browser download or return Blob. */
export async function downloadBinary(
  path: string,
  options?: { method?: "GET" | "POST"; body?: unknown },
): Promise<{ blob: Blob; filename: string; contentType: string }> {
  const method = options?.method ?? "GET";
  const headers: Record<string, string> = { "X-SallimBook-People": "1" };
  let body: string | undefined;
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const res = await unifiedFetch(path, { method, headers, body });
  if (!res.ok) {
    let code = "REQUEST_FAILED";
    try {
      const err = (await res.json()) as { error?: { code?: string } };
      if (err?.error?.code) code = err.error.code;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, code);
  }
  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") ?? "";
  const match =
    /filename\*=UTF-8''([^;]+)/i.exec(disposition) ?? /filename="?([^";]+)"?/i.exec(disposition);
  const filename = match?.[1] ? decodeURIComponent(match[1]) : "sallimbook-download";
  return {
    blob,
    filename,
    contentType: res.headers.get("content-type") ?? "application/octet-stream",
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface DownloadedFileInfo {
  native: boolean;
  filename: string;
  uri?: string;
  mimeType: string;
}

/**
 * Unified file download:
 * - On Android: streams directly via OkHttp into Downloads/SallimBook (no WebView blob/Base64 OOM).
 * - On Web: downloads Blob and triggers browser download.
 */
export async function downloadAuthenticatedFile(
  path: string,
  options: {
    method?: "GET" | "POST";
    body?: unknown;
    filename: string;
    mimeType?: string;
  },
): Promise<DownloadedFileInfo> {
  const method = options.method ?? "GET";
  if (isNativeAuth()) {
    try {
      const saved = await nativeAuth.downloadFile({
        method,
        path,
        ...(options.body !== undefined ? { bodyText: JSON.stringify(options.body) } : {}),
        filename: options.filename,
        ...(options.mimeType ? { mimeType: options.mimeType } : {}),
      });
      return {
        native: true,
        filename: saved.filename,
        uri: saved.uri,
        mimeType: saved.mimeType,
      };
    } catch (err) {
      if (err instanceof NativeBridgeError) {
        if (err.code === "APP_LOCKED") onAppLockedCallback?.();
        if (err.status === 401) onUnauthorizedCallback?.();
      }
      throw toApiError(err);
    }
  }
  const { blob, filename, contentType } = await downloadBinary(path, {
    method,
    body: options.body,
  });
  const finalName = filename !== "sallimbook-download" ? filename : options.filename;
  triggerBlobDownload(blob, finalName);
  return {
    native: false,
    filename: finalName,
    mimeType: contentType,
  };
}

const FIELD_LABEL_KO: Record<string, string> = {
  password: "비밀번호",
  current_password: "현재 비밀번호",
  new_password: "새 비밀번호",
  login_name: "로그인 아이디",
  display_name: "이름",
  code: "연결 코드",
  name: "이름",
  title: "제목",
  alias: "카드 별칭",
  institution_name: "금융기관",
  account_number: "계좌번호",
  card_number: "카드번호",
  expiry_month: "유효기간(월)",
  expiry_year: "유효기간(년)",
  cvc: "CVC",
  policy_number: "증권번호",
  amount_krw: "금액",
  expected_amount_krw: "예정 금액",
  input_amount_krw: "금액",
  net_cash_krw: "실수령액",
  payment_month: "지급월",
  occurred_on: "발생일",
  start_on: "시작일",
  end_on: "종료일",
  started_on: "시작일",
  ended_on: "종료일",
  effective_from: "적용 시작일",
  due_day: "납부일",
  annual_month: "연간 납부월",
  interval_count: "주기 간격",
  loan_asset_id: "연결 대출",
  items: "항목",
  size_bytes: "파일 크기",
};

function formatFieldErrors(fields: ApiFieldError[]): string {
  const labels = fields
    .map((entry) => {
      const raw = typeof entry === "string" ? entry : entry.field;
      const tail = raw.split(".").pop() ?? raw;
      return FIELD_LABEL_KO[tail] ?? tail;
    })
    .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
  return labels.join(", ");
}

/** Natural, helpful Korean error copy for API failures. */
export function errorMessageKo(error: unknown): string {
  const err = toApiError(error);
  switch (err.code) {
    case "OFFLINE_READ_ONLY":
      return "오프라인에서는 조회만 가능해요. 연결한 뒤 다시 저장해 주세요.";
    case "IDEMPOTENCY_CONFLICT":
      return "이전 저장 결과를 먼저 확인해 주세요. 다른 내용은 새 입력으로 시작해 주세요.";
    case "OPERATION_IN_PROGRESS":
      return "이전 요청을 처리하고 있어요. 잠시 후 확인해 주세요.";
    case "NETWORK_UNAVAILABLE":
      return "네트워크 연결을 확인해 주세요.";
    case "UNAUTHENTICATED":
    case "SESSION_EXPIRED":
      return "로그인이 필요해요. 다시 로그인해 주세요.";
    case "APP_LOCKED":
      return "앱 잠금을 해제한 뒤 계속해 주세요.";
    case "VERSION_CONFLICT":
    case "VERSION_REQUIRED":
    case "REVISION_CONFLICT":
    case "VALUE_CONFLICT":
      return "그사이 다른 기기에서 내용이 바뀌었어요. 창을 닫았다 다시 열면 최신 내용이 보여요.";
    case "VALIDATION_ERROR": {
      if (
        err.message &&
        err.message !== err.code &&
        /[가-힣]/.test(err.message) &&
        !err.fields?.length
      ) {
        return err.message;
      }
      const fieldText = err.fields?.length ? formatFieldErrors(err.fields) : "";
      return fieldText
        ? `입력 내용을 확인해 주세요. (${fieldText})`
        : "입력 내용을 다시 확인해 주세요.";
    }
    case "DOCUMENT_TOO_LARGE":
      return "파일이 너무 커요. PDF는 50MB, 사진은 15MB까지 올릴 수 있어요.";
    case "DOCUMENT_PASSWORD_REQUIRED":
      return "열 때 비밀번호가 필요한 PDF예요. 비밀번호를 푼 파일로 올려 주세요.";
    case "DOCUMENT_MALWARE":
      return "스크립트가 들어 있는 PDF는 안전을 위해 올릴 수 없어요. 인쇄 메뉴에서 PDF로 저장한 파일은 올릴 수 있어요.";
    case "DOCUMENT_UNSAFE":
      return "PDF를 읽지 못했어요. 파일이 손상되지 않았는지 확인해 주세요.";
    case "DOCUMENT_IMAGE_UNSUPPORTED":
      return "사진을 읽지 못했어요. 갤러리에서 다시 저장한 뒤 올려 주세요.";
    case "INSUFFICIENT_STOCK":
      return "재고가 부족해요. 먼저 재고를 입고해 주세요.";
    case "RATE_LIMITED":
      return "요청이 잠시 많아요. 몇 초 뒤에 다시 시도해 주세요.";
    case "HOUSEHOLD_FULL":
      return "이미 부부 2계정이 모두 연결되어 있어요.";
    case "INVALID_CONNECTION_CODE":
      return "연결 코드가 맞지 않거나 만료되었어요. 새 코드를 발급받아 주세요.";
    case "ASSET_IN_USE":
    case "ACCOUNT_IN_USE":
    case "CARD_IN_USE":
    case "APPLIANCE_IN_USE":
    case "CONSUMABLE_IN_USE":
    case "INSURANCE_CASE_IN_USE":
    case "INSURANCE_POLICY_IN_USE":
      return "연결된 기록이 있어 삭제할 수 없어요. 보관하거나 사용을 종료하면 목록에서 빠져요.";
    case "RULE_IN_USE":
      return "납부 기록이나 보험 연결이 있어 삭제할 수 없어요. 종료하면 앞으로는 나오지 않고 지난 기록은 남아요.";
    case "MONTH_CONFIRMED":
      return "이미 마감된 달이에요. 수정하려면 마감을 잠시 열어 주세요.";
    case "REAUTHENTICATION_REQUIRED":
      return "보안을 위해 비밀번호 확인이 필요해요.";
    case "ACCESS_DENIED":
      return "잠시 후 다시 시도해 주세요. 화면이 전환되는 중일 수 있어요.";
    case "PASSKEY_CANCELLED":
    case "AUTH_CANCELLED":
    case "REQUEST_CANCELLED":
      return "작업이 취소되었어요.";
    default:
      if (err.message && err.message !== err.code && /[가-힣]/.test(err.message)) {
        return err.message;
      }
      return "요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.";
  }
}
