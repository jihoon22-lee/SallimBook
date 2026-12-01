import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { components } from "@sallimbook/api-client";
import {
  apiCall,
  apiClient,
  isNativeAuthUnavailable,
  registerAuthHooks,
  setWebCsrfToken,
  toApiError,
} from "../../platform/api";
import type { ApiError } from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import type { NativeAppLockState } from "../../platform/nativeAuth";
import { createPasskey, getPasskey } from "../../platform/webauthn";
import { hydrateOfflineCache, resetAllClientCaches } from "../../app/queryClient";

export type Member = components["schemas"]["MemberResponse"];
export type SetupStatus = components["schemas"]["SetupStatusResponse"];

export type AuthState =
  | { status: "loading" }
  | { status: "locked" }
  | { status: "signed-out" }
  | { status: "authenticated"; member: Member }
  | { status: "error"; error: ApiError }
  | { status: "native-unavailable" };

interface AuthContextValue {
  state: AuthState;
  member: Member | null;
  appLock: NativeAppLockState | null;
  reloadSession: () => Promise<void>;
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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(() => ({
    status: isNativeAuthUnavailable() ? "native-unavailable" : "loading",
  }));
  const [appLock, setAppLock] = useState<NativeAppLockState | null>(null);
  const mounted = useRef(true);
  const restoreFlight = useRef<Promise<void> | null>(null);

  const reloadSession = useCallback(async () => {
    if (isNativeAuthUnavailable()) {
      setState({ status: "native-unavailable" });
      return;
    }
    if (restoreFlight.current) return restoreFlight.current;

    const task = (async () => {
      try {
        if (isNativeAuth()) {
          const [session, lockState] = await Promise.all([
            nativeAuth.getSession(),
            nativeAuth.getAppLock().catch(() => null),
          ]);
          if (!mounted.current) return;
          if (lockState) setAppLock(lockState);
          if (!session.available) {
            setState({ status: "native-unavailable" });
            return;
          }
          if (lockState?.locked) {
            setState({ status: "locked" });
            return;
          }
          if (!session.authenticated) {
            setState({ status: "signed-out" });
            return;
          }
        }

        const currentMember = await apiCall(() => apiClient.GET("/api/v1/me"));
        if (!mounted.current) return;

        if (!isNativeAuth()) {
          const csrf = await apiCall(() => apiClient.GET("/api/v1/auth/web/csrf")).catch(
            () => null,
          );
          if (csrf?.csrf_token) setWebCsrfToken(csrf.csrf_token);
        }

        await hydrateOfflineCache();
        if (!mounted.current) return;
        setState({ status: "authenticated", member: currentMember });
      } catch (err) {
        if (!mounted.current) return;
        const failure = toApiError(err);
        if (failure.code === "APP_LOCKED") {
          setState({ status: "locked" });
        } else if (failure.status === 401) {
          setWebCsrfToken(null);
          setState({ status: "signed-out" });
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
  }, []);

  useEffect(() => {
    mounted.current = true;
    const unregister = registerAuthHooks({
      onUnauthorized: () => {
        setWebCsrfToken(null);
        if (mounted.current) setState({ status: "signed-out" });
      },
      onAppLocked: () => {
        if (mounted.current) setState({ status: "locked" });
      },
    });
    void reloadSession();
    return () => {
      mounted.current = false;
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
          setState({ status: "locked" });
        } else {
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
    await hydrateOfflineCache();
    setState({ status: "authenticated", member: res.member });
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
    await hydrateOfflineCache();
    setState({ status: "authenticated", member: res.member });
  }, []);

  const setupHouseholdWeb = useCallback(async (input: components["schemas"]["SetupRequest"]) => {
    const res = await apiCall(() => apiClient.POST("/api/v1/auth/web/setup", { body: input }));
    setWebCsrfToken(res.csrf_token);
    setState({ status: "authenticated", member: res.member });
  }, []);

  const connectHouseholdWeb = useCallback(
    async (input: components["schemas"]["ConnectionRequest"]) => {
      const res = await apiCall(() => apiClient.POST("/api/v1/auth/web/connect", { body: input }));
      setWebCsrfToken(res.csrf_token);
      setState({ status: "authenticated", member: res.member });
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
        await nativeAuth.logout();
      } else {
        await apiCall(() => apiClient.POST("/api/v1/auth/web/logout")).catch(() => {});
      }
    } finally {
      setWebCsrfToken(null);
      await resetAllClientCaches();
      setState({ status: "signed-out" });
    }
  }, []);

  const registerPasskey = useCallback(async (label: string) => {
    if (isNativeAuth()) {
      const res = await nativeAuth.registerPasskey();
      return res.status === "registered";
    }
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
  }, []);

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

  return (
    <AuthContext.Provider
      value={{
        state,
        member,
        appLock,
        reloadSession,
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
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("AuthProvider is missing");
  return ctx;
}
