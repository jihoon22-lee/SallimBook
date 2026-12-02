import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, ShieldCheck, Sparkles, UserPlus, Wallet } from "lucide-react";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import { useAuth } from "./AuthProvider";
import { ErrorBanner } from "../../shared/Skeleton";

function AuthCardShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] px-4 py-10 pt-safe">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent)] text-white shadow-md">
            <Wallet className="h-7 w-7" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">{title}</h1>
          <p className="mt-1.5 text-sm text-[var(--text-muted)]">{subtitle}</p>
        </div>
        <div className="sb-card p-6">{children}</div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const navigate = useNavigate();
  const { loginWeb, loginWebPasskey, loginNative } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { data: setupStatus } = useQuery({
    queryKey: ["setup-status"],
    staleTime: 60_000,
    queryFn: () =>
      isNativeAuth()
        ? nativeAuth.getSetupStatus()
        : apiCall(() => apiClient.GET("/api/v1/household/setup")),
  });

  const handleWebLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await loginWeb(email.trim(), password);
      navigate("/", { replace: true });
    } catch (err) {
      setError(errorMessageKo(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePasskey = async () => {
    setError(null);
    setBusy(true);
    try {
      if (isNativeAuth()) {
        const ok = await loginNative(true);
        if (ok) navigate("/", { replace: true });
      } else {
        const trimmed = email.trim();
        if (!trimmed) {
          setError("패스키로 로그인할 아이디를 먼저 입력해 주세요.");
          return;
        }
        await loginWebPasskey(trimmed);
        navigate("/", { replace: true });
      }
    } catch (err) {
      setError(errorMessageKo(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCardShell title="살림북" subtitle="부부가 함께 관리하는 우리 집 자산·지출·보험·가전 기록">
      <div className="space-y-4">
        {error && <ErrorBanner message={error} />}

        {isNativeAuth() ? (
          <div className="space-y-3">
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setError(null);
                setBusy(true);
                try {
                  const ok = await loginNative(false);
                  if (ok) navigate("/", { replace: true });
                } catch (err) {
                  setError(errorMessageKo(err));
                } finally {
                  setBusy(false);
                }
              }}
              className="sb-btn-primary w-full"
            >
              비밀번호로 로그인
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePasskey()}
              className="sb-btn-secondary w-full"
            >
              <KeyRound className="h-4 w-4" />
              패스키(생체 인증)로 로그인
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleWebLogin(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="login-email"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                로그인 아이디 (영문·숫자)
              </label>
              <input
                id="login-email"
                type="text"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="예: owner 또는 partner"
                className="sb-input"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                비밀번호
              </label>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="비밀번호 입력"
                className="sb-input"
              />
            </div>

            <button type="submit" disabled={busy} className="sb-btn-primary w-full">
              {busy ? "로그인 중..." : "로그인"}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePasskey()}
              className="sb-btn-secondary w-full"
            >
              <KeyRound className="h-4 w-4" />
              패스키로 빠르게 로그인
            </button>
          </form>
        )}

        <div className="border-t border-[var(--border)] pt-4 flex flex-col gap-2 text-center text-sm">
          {setupStatus?.available && (
            <Link
              to="/onboarding"
              className="inline-flex items-center justify-center gap-1.5 font-semibold text-[var(--accent-text)] hover:underline"
            >
              <Sparkles className="h-4 w-4" />
              처음 시작하기 (우리 집 가계 만들기)
            </Link>
          )}
          <Link
            to="/onboarding/connect"
            className="inline-flex items-center justify-center gap-1.5 text-[var(--text-secondary)] hover:text-[var(--text)] hover:underline"
          >
            <UserPlus className="h-4 w-4" />
            배우자 연결 코드로 참여하기
          </Link>
        </div>
      </div>
    </AuthCardShell>
  );
}

export function OnboardingPage({ connect = false }: { connect?: boolean }) {
  const navigate = useNavigate();
  const { setupHouseholdWeb, connectHouseholdWeb, setupNative } = useAuth();
  const [code, setCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (connect) {
        const digits = code.replace(/\D/g, "");
        if (digits.length !== 8) {
          setError("배우자 연결 코드는 숫자 8자리로 입력해 주세요.");
          return;
        }
        await connectHouseholdWeb({
          code: digits,
          display_name: displayName.trim(),
          password,
          device_label: "웹 브라우저",
        });
      } else {
        await setupHouseholdWeb({
          display_name: displayName.trim(),
          password,
          device_label: "웹 브라우저",
        });
      }
      navigate("/", { replace: true });
    } catch (err) {
      setError(errorMessageKo(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthCardShell
      title={connect ? "배우자 가계 연결" : "우리 집 가계 만들기"}
      subtitle={
        connect
          ? "배우자가 발급한 8자리 연결 코드로 같은 가계에 참여해요."
          : "부부가 함께 쓸 첫 번째 살림북 계정을 만들어요."
      }
    >
      <div className="space-y-4">
        {error && <ErrorBanner message={error} />}

        {isNativeAuth() ? (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const ok = await setupNative(connect ? "connect" : "setup");
                if (ok) navigate("/", { replace: true });
              } catch (err) {
                setError(errorMessageKo(err));
              } finally {
                setBusy(false);
              }
            }}
            className="sb-btn-primary w-full"
          >
            {connect ? "연결 코드 입력하기" : "가계 시작하기"}
          </button>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
            {connect && (
              <div className="space-y-1">
                <label
                  htmlFor="onb-code"
                  className="block text-xs font-semibold text-[var(--text-secondary)]"
                >
                  배우자 연결 코드 (숫자 8자리)
                </label>
                <input
                  id="onb-code"
                  required
                  inputMode="numeric"
                  maxLength={10}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/[^\d-\s]/g, ""))}
                  placeholder="12345678"
                  className="sb-input tracking-widest tabular-nums"
                />
              </div>
            )}

            <div className="space-y-1">
              <label
                htmlFor="onb-name"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                내 이름 (로그인·표시 이름)
              </label>
              <input
                id="onb-name"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="예: 지훈"
                className="sb-input"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="onb-pw"
                className="block text-xs font-semibold text-[var(--text-secondary)]"
              >
                비밀번호 (15자 이상)
              </label>
              <input
                id="onb-pw"
                type="password"
                required
                minLength={15}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="15자 이상 안전한 비밀번호 입력"
                className="sb-input"
              />
            </div>

            <button type="submit" disabled={busy} className="sb-btn-primary w-full">
              {busy ? "처리 중..." : connect ? "연결하고 시작하기" : "가계 만들고 시작하기"}
            </button>
          </form>
        )}

        <div className="border-t border-[var(--border)] pt-3 text-center text-sm">
          <Link to="/login" className="text-[var(--text-secondary)] hover:underline">
            이미 계정이 있나요? 로그인하기
          </Link>
        </div>
      </div>
    </AuthCardShell>
  );
}

export function LockedScreen() {
  const { reloadSession } = useAuth();
  return (
    <AuthCardShell title="앱 잠금 중" subtitle="생체 인증 또는 기기 잠금 해제로 계속해요.">
      <div className="space-y-4 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)]">
          <ShieldCheck className="h-6 w-6" />
        </div>
        <button
          type="button"
          onClick={() => void reloadSession()}
          className="sb-btn-primary w-full"
        >
          잠금 해제 확인
        </button>
      </div>
    </AuthCardShell>
  );
}
