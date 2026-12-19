import { setRemindersOptedIn } from "../../platform/navigation";
import { setCachedSession } from "../../platform/writePolicy";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FormEvent, ReactNode } from "react";
import type { components } from "@sallimbook/api-client";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  isNativeAuthUnavailable,
  registerAuthHooks,
  setWebCsrfToken,
  toApiError,
} from "../../platform/api";
import type { ApiError } from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import type { NativeAppLockState } from "../../platform/nativeAuth";
import { loadOfflineMember, saveOfflineMember } from "../../platform/offlineCache";
import { createPasskey, getPasskey } from "../../platform/webauthn";
import { hydrateOfflineCache, queryClient, resetAllClientCaches } from "../../app/queryClient";
import { currentMonthSeoul } from "../../shared/format";
import { overviewOptions } from "../../shared/overviewQuery";
import { useToast } from "../../shared/ToastProvider";
import { BottomSheet } from "../../shared/BottomSheet";

export type Member = components["schemas"]["MemberResponse"];
export type SetupStatus = components["schemas"]["SetupStatusResponse"];

export type AuthState =
  | { status: "loading" }
  | { status: "locked" }
  | { status: "signed-out" }
  | { status: "authenticated"; member: Member; offline?: boolean }
  | { status: "error"; error: ApiError }
  | { status: "native-unavailable" };

interface AuthContextValue {
  state: AuthState;
  member: Member | null;
  appLock: NativeAppLockState | null;
  reloadSession: () => Promise<void>;
  runWithReauth: <T>(action: () => Promise<T>) => Promise<T>;
  loginWeb: (email: string, password: string) => Promise<void>;
  loginWebPasskey: (email?: string) => Promise<void>;
  setupHouseholdWeb: (input: components["schemas"]["SetupRequest"]) => Promise<void>;
  connectHouseholdWeb: (input: components["schemas"]["ConnectionRequest"]) => Promise<void>;
  acceptInvitationWeb: (input: components["schemas"]["InvitationAcceptance"]) => Promise<void>;
  loginNative: (passkey?: boolean) => Promise<boolean>;
  setupNative: (mode: "setup" | "connect") => Promise<boolean>;
  logout: () => Promise<void>;
  registerPasskey: (label: string) => Promise<boolean>;
  updateAppLock: (enabled: boolean, graceMillis?: number) => Promise<NativeAppLockState | null>;
  lockNow: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function prepareMember(member: Member) {
  await hydrateOfflineCache(member.household_id);
  await saveOfflineMember(member);
  setCachedSession(false);
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() => ({
    status: isNativeAuthUnavailable() ? "native-unavailable" : "loading",
  }));
  const [appLock, setAppLock] = useState<NativeAppLockState | null>(null);
  const stateRef = useRef<AuthState>(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const mounted = useRef(true);
  const { toast } = useToast();
  const restoreFlight = useRef<Promise<void> | null>(null);

  // Web password reauthentication prompt state
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthPassword, setReauthPassword] = useState("");
  const [reauthError, setReauthError] = useState<string | null>(null);
  const [reauthBusy, setReauthBusy] = useState(false);
  const reauthResolver = useRef<((confirmed: boolean) => void) | null>(null);
  const reauthFlight = useRef<Promise<boolean> | null>(null);

  const requestWebReauth = useCallback((): Promise<boolean> => {
    if (reauthFlight.current) return reauthFlight.current;
    const promise = new Promise<boolean>((resolve) => {
      reauthResolver.current = resolve;
      setReauthPassword("");
      setReauthError(null);
      setReauthOpen(true);
    });
    reauthFlight.current = promise;
    return promise;
  }, []);

  const closeReauth = useCallback((confirmed: boolean) => {
    setReauthOpen(false);
    setReauthPassword("");
    setReauthError(null);
    const resolve = reauthResolver.current;
    reauthResolver.current = null;
    reauthFlight.current = null;
    resolve?.(confirmed);
  }, []);

  const submitWebReauth = async (e: FormEvent) => {
    e.preventDefault();
    setReauthError(null);
    setReauthBusy(true);
    try {
      await apiCall(() =>
        apiClient.POST("/api/v1/auth/web/reauthenticate", {
          body: { password: reauthPassword },
        }),
      );
      closeReauth(true);
    } catch (err) {
      setReauthError(errorMessageKo(err));
    } finally {
      setReauthBusy(false);
    }
  };

  const runWithReauth = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      try {
        return await action();
      } catch (err) {
        const apiErr = toApiError(err);
        if (apiErr.code !== "REAUTHENTICATION_REQUIRED") throw err;
        if (isNativeAuth()) {
          const res = await nativeAuth.reauthenticate();
          if (res.status !== "authenticated") {
            throw err;
          }
          return await action();
        }
        const confirmed = await requestWebReauth();
        if (!confirmed) throw err;
        return await action();
      }
    },
    [requestWebReauth],
  );

  const tryOfflineFallback = useCallback(async (): Promise<boolean> => {
    const cached = await loadOfflineMember();
    if (!cached || !mounted.current) return false;
    setCachedSession(true);
    await hydrateOfflineCache(cached.household_id);
    if (!mounted.current) return false;
    setState({ status: "authenticated", member: cached as Member, offline: true });
    return true;
  }, []);

  const reloadSession = useCallback(async () => {
    if (isNativeAuthUnavailable()) {
      setState({ status: "native-unavailable" });
      return;
    }
    if (restoreFlight.current) return restoreFlight.current;

    const task = (async () => {
      // A native cache must never be shown before both the lock and local session are known.
      let cacheAllowed = !isNativeAuth();
      try {
        if (isNativeAuth()) {
          const lockState = await nativeAuth.getAppLock();
          if (!mounted.current) return;
          setAppLock(lockState);
          if (lockState.locked) {
            if (stateRef.current.status !== "authenticated") {
              setState({ status: "locked" });
            }
            return;
          }
          const session = await nativeAuth.getSession();
          if (!mounted.current) return;
          if (!session.available) {
            setState({ status: "native-unavailable" });
            return;
          }
          if (!session.hasLocalSession) {
            setState({ status: "signed-out" });
            return;
          }
          cacheAllowed = true;
        }

        const currentMember = await apiCall(() => apiClient.GET("/api/v1/me"));
        if (!mounted.current) return;

        // CSRF is issued lazily by the common adapter on the first write.
        await prepareMember(currentMember);
        if (!mounted.current) return;
        // Only start the first home request after the session and household
        // cache are verified. HomePage shares this query, including in flight.
        if (
          stateRef.current.status === "loading" &&
          window.location.pathname === "/" &&
          navigator.onLine
        ) {
          void queryClient.prefetchQuery(overviewOptions(currentMonthSeoul()));
        }
        setState({ status: "authenticated", member: currentMember, offline: false });
      } catch (err) {
        if (!mounted.current) return;
        const failure = toApiError(err);
        if (failure.code === "APP_LOCKED") {
          if (stateRef.current.status !== "authenticated") {
            setState({ status: "locked" });
          }
        } else if (failure.status === 401) {
          setWebCsrfToken(null);
          await resetAllClientCaches();
          if (mounted.current) setState({ status: "signed-out" });
        } else if (failure.code === "NETWORK_UNAVAILABLE" || failure.status === 0) {
          if (
            cacheAllowed &&
            failure.code === "NETWORK_UNAVAILABLE" &&
            (await tryOfflineFallback())
          )
            return;
          setState({ status: "error", error: failure });
        } else {
          setState({ status: "error", error: failure });
        }
      }
    })();

    restoreFlight.current = task;
    try {
      await task;
    } finally {
      if (restoreFlight.current === task) restoreFlight.current = null;
    }
  }, [tryOfflineFallback]);

  useEffect(() => {
    mounted.current = true;
    const unregister = registerAuthHooks({
      onUnauthorized: () => {
        setWebCsrfToken(null);
        void resetAllClientCaches();
        if (mounted.current) setState({ status: "signed-out" });
      },
      onAppLocked: () => {
        // Keep AppShell mounted when already authenticated so unsaved form inputs survive App Lock.
        if (mounted.current && stateRef.current.status !== "authenticated") {
          setState({ status: "locked" });
        }
      },
    });
    const onOnline = () => {
      if (stateRef.current.status === "authenticated" && stateRef.current.offline) {
        void reloadSession();
      } else if (stateRef.current.status === "error") {
        void reloadSession();
      }
    };
    window.addEventListener("online", onOnline);
    void reloadSession();
    return () => {
      mounted.current = false;
      window.removeEventListener("online", onOnline);
      unregister();
    };
  }, [reloadSession]);

  useEffect(() => {
    if (!isNativeAuth() || isNativeAuthUnavailable()) return;
    let disposed = false;
    let handle: { remove: () => Promise<void> } | undefined;
    void nativeAuth
      .onAppLock((next) => {
        if (disposed || !mounted.current) return;
        setAppLock(next);
        if (next.locked) {
          if (stateRef.current.status !== "authenticated") {
            setState({ status: "locked" });
          }
        } else if (stateRef.current.status !== "authenticated") {
          void reloadSession();
        }
      })
      .then((h) => {
        if (disposed) void h.remove();
        else handle = h;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      void handle?.remove();
    };
  }, [reloadSession]);

  const loginWeb = useCallback(async (loginName: string, password: string) => {
    const res = await apiCall(() =>
      apiClient.POST("/api/v1/auth/web/login", {
        body: { login_name: loginName, password, device_label: "웹 브라우저" },
      }),
    );
    setWebCsrfToken(res.csrf_token);
    await prepareMember(res.member);
    setState({ status: "authenticated", member: res.member, offline: false });
  }, []);

  const loginWebPasskey = useCallback(async (loginName?: string) => {
    const controller = new AbortController();
    const options = await apiCall(() =>
      apiClient.POST("/api/v1/auth/web/passkeys/options", {
        body: { login_name: loginName?.trim() || "", device_label: "웹 브라우저" },
      }),
    );
    const credential = await getPasskey(options, controller.signal);
    const res = await apiCall(() =>
      apiClient.POST("/api/v1/auth/web/passkeys/verify", {
        body: { challenge_id: options.challenge_id, credential },
      }),
    );
    setWebCsrfToken(res.csrf_token);
    await prepareMember(res.member);
    setState({ status: "authenticated", member: res.member, offline: false });
  }, []);

  const setupHouseholdWeb = useCallback(async (input: components["schemas"]["SetupRequest"]) => {
    const res = await apiCall(() => apiClient.POST("/api/v1/auth/web/setup", { body: input }));
    setWebCsrfToken(res.csrf_token);
    await prepareMember(res.member);
    setState({ status: "authenticated", member: res.member, offline: false });
  }, []);

  const connectHouseholdWeb = useCallback(
    async (input: components["schemas"]["ConnectionRequest"]) => {
      const res = await apiCall(() => apiClient.POST("/api/v1/auth/web/connect", { body: input }));
      setWebCsrfToken(res.csrf_token);
      await prepareMember(res.member);
      setState({ status: "authenticated", member: res.member, offline: false });
    },
    [],
  );

  const acceptInvitationWeb = useCallback(
    async (input: components["schemas"]["InvitationAcceptance"]) => {
      await apiCall(() => apiClient.POST("/api/v1/auth/invitations/accept", { body: input }));
    },
    [],
  );

  const loginNative = useCallback(
    async (passkey = false) => {
      const result = passkey ? await nativeAuth.loginWithPasskey() : await nativeAuth.login();
      if (result.status !== "authenticated") return false;
      await reloadSession();
      return true;
    },
    [reloadSession],
  );

  const setupNative = useCallback(
    async (mode: "setup" | "connect") => {
      const result =
        mode === "setup" ? await nativeAuth.createHousehold() : await nativeAuth.connectHousehold();
      if (result.status !== "authenticated") return false;
      await reloadSession();
      return true;
    },
    [reloadSession],
  );

  const logout = useCallback(async () => {
    try {
      if (isNativeAuth()) {
        const { serverRevoked } = await nativeAuth.logout();
        if (!serverRevoked) {
          toast({
            message: "이 기기에서 로그아웃했어요. 서버의 세션 종료는 확인하지 못했어요.",
            tone: "error",
          });
        }
      } else {
        await apiCall(() => apiClient.POST("/api/v1/auth/web/logout"));
      }
    } catch (err) {
      if (toApiError(err).status !== 401) {
        toast({
          message: "로그아웃을 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.",
          tone: "error",
          durationMs: 8000,
        });
      }
    } finally {
      if (isNativeAuth()) setRemindersOptedIn(false);
      setWebCsrfToken(null);
      await resetAllClientCaches();
      setState({ status: "signed-out" });
    }
  }, [toast]);

  const registerPasskey = useCallback(
    async (label: string) => {
      if (isNativeAuth()) {
        const res = await runWithReauth(() => nativeAuth.registerPasskey());
        return res.status === "registered";
      }
      return runWithReauth(async () => {
        const controller = new AbortController();
        const options = await apiCall(() =>
          apiClient.POST("/api/v1/auth/passkeys/register/options", { body: { label } }),
        );
        const credential = await createPasskey(options, controller.signal);
        await apiCall(() =>
          apiClient.POST("/api/v1/auth/passkeys/register/verify", {
            body: { challenge_id: options.challenge_id, credential },
          }),
        );
        return true;
      });
    },
    [runWithReauth],
  );

  const updateAppLock = useCallback(async (enabled: boolean, graceMillis?: number) => {
    if (!isNativeAuth()) return null;
    const next = await nativeAuth.setAppLockSettings(enabled, graceMillis);
    setAppLock(next);
    return next;
  }, []);

  const lockNow = useCallback(async () => {
    if (!isNativeAuth()) return;
    await nativeAuth.lockApp();
  }, []);

  const member = state.status === "authenticated" ? state.member : null;

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      member,
      appLock,
      reloadSession,
      runWithReauth,
      loginWeb,
      loginWebPasskey,
      setupHouseholdWeb,
      connectHouseholdWeb,
      acceptInvitationWeb,
      loginNative,
      setupNative,
      logout,
      registerPasskey,
      updateAppLock,
      lockNow,
    }),
    [
      state,
      member,
      appLock,
      reloadSession,
      runWithReauth,
      loginWeb,
      loginWebPasskey,
      setupHouseholdWeb,
      connectHouseholdWeb,
      acceptInvitationWeb,
      loginNative,
      setupNative,
      logout,
      registerPasskey,
      updateAppLock,
      lockNow,
    ],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      <BottomSheet
        open={reauthOpen}
        onClose={() => closeReauth(false)}
        title="비밀번호 확인"
        subtitle="보안을 위해 계정 비밀번호를 한 번 더 확인해 주세요."
      >
        <form onSubmit={(e) => void submitWebReauth(e)} className="space-y-4">
          {reauthError && (
            <p className="rounded-xl bg-[var(--danger-soft)] px-3 py-2 text-xs font-medium text-[var(--danger)]">
              {reauthError}
            </p>
          )}
          <div>
            <label
              htmlFor="reauth-pw"
              className="mb-1 block text-xs font-semibold text-[var(--text-secondary)]"
            >
              현재 비밀번호
            </label>
            <input
              id="reauth-pw"
              type="password"
              required
              autoComplete="current-password"
              value={reauthPassword}
              onChange={(e) => setReauthPassword(e.target.value)}
              placeholder="비밀번호 입력"
              className="sb-input"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => closeReauth(false)}
              className="sb-btn-secondary flex-1"
            >
              취소
            </button>
            <button type="submit" disabled={reauthBusy} className="sb-btn-primary flex-1">
              {reauthBusy ? "확인 중..." : "확인하고 계속"}
            </button>
          </div>
        </form>
      </BottomSheet>
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider is missing");
  return ctx;
}
