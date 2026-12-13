import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  ArrowRight,
  BarChart3,
  Bell,
  Clock,
  Download,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Moon,
  Pencil,
  Plus,
  Settings,
  Shield,
  Smartphone,
  Sun,
  Trash2,
  UserPlus,
  Users,
  Wrench,
} from "lucide-react";
import {
  apiCall,
  apiClient,
  downloadAuthenticatedFile,
  errorMessageKo,
  newIdempotencyKey,
} from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import { useAuth } from "../auth/AuthProvider";
import { useTheme } from "../../shared/ThemeProvider";
import type { ThemeMode } from "../../shared/ThemeProvider";
import { personLabel, relationLabelKo, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { formatActivityLabel, formatRelativeKo } from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import { BottomSheet } from "../../shared/BottomSheet";
import { Badge, ErrorBanner, PageSkeleton } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

const REMINDERS_OPT_IN_KEY = "sallimbook_reminders_enabled";
const APP_VERSION_LABEL = "v2.1.0";

export function MorePage() {
  const { member } = useAuth();
  const tiles = [
    {
      to: "/homecare",
      title: "가전·소모품",
      desc: "원탭 교체 기록, 재고, 구매 계획, 보증 만료 관리",
      icon: Wrench,
    },
    {
      to: "/reports/annual",
      title: "연간 가계 리포트",
      desc: "연간 순자산 증감, 수입·상여, 의료비 보험 회수율 요약",
      icon: BarChart3,
    },
    {
      to: "/activity",
      title: "우리 집 최근 활동",
      desc: "부부가 최근에 등록·수정한 살림 기록 한눈에 보기",
      icon: Clock,
    },
    {
      to: "/settings",
      title: "설정·가족·내보내기",
      desc: "가족 구성원, 테마, 앱 잠금, 패스키, 자료 내보내기",
      icon: Settings,
    },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">생활·설정</h1>
        <p className="text-xs text-[var(--text-muted)]">
          {member ? `${member.display_name}님` : "우리 집"} 생활 관리와 가계 설정을 모아 두었어요.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {tiles.map((t) => {
          const TileIcon = t.icon;
          return (
            <Link
              key={t.to}
              to={t.to}
              className="sb-card p-5 flex items-center justify-between gap-4 transition-all hover:border-[var(--accent)]/60"
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
                  <TileIcon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-[var(--text)]">{t.title}</h2>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">{t.desc}</p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            </Link>
          );
        })}
      </div>
    </div>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member, appLock, updateAppLock, lockNow, registerPasskey, runWithReauth, logout } =
    useAuth();
  const { mode, setMode } = useTheme();
  const { data: people } = useHouseholdPeople();

  const [addPersonOpen, setAddPersonOpen] = useState(false);
  const [editingPerson, setEditingPerson] = useState<
    components["schemas"]["PersonResponse"] | null
  >(null);
  const [personName, setPersonName] = useState("");
  const [personRelation, setPersonRelation] = useState<"child" | "parent" | "other">("child");
  const [connectionCode, setConnectionCode] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
  const [remindersEnabled, setRemindersEnabled] = useState(() => {
    try {
      return localStorage.getItem(REMINDERS_OPT_IN_KEY) === "true";
    } catch {
      return false;
    }
  });

  const devicesQuery = useQuery({
    queryKey: ["security", "devices"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/devices", {
          params: { query: { limit: 50 } },
        }),
      ),
  });

  const passkeysQuery = useQuery({
    queryKey: ["security", "passkeys"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/auth/passkeys", {
          params: { query: { limit: 50 } },
        }),
      ),
  });

  const activeLoginMembers = (people ?? []).filter((p) => p.active && p.relation === "member");
  const canGenerateSpouseCode = member?.role === "owner" && activeLoginMembers.length < 2;

  const addPersonMutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/household/people", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            display_name: personName.trim(),
            relation: personRelation,
          },
        }),
      ),
    onSuccess: () => {
      setPersonName("");
      setAddPersonOpen(false);
      toast("가족 구성원을 추가했어요.");
      void invalidateFinancial(qc, [["people"]]);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const handleToggleReminders = async (enabled: boolean) => {
    if (!enabled) {
      try {
        localStorage.setItem(REMINDERS_OPT_IN_KEY, "false");
      } catch {
        // ignore storage restrictions
      }
      setRemindersEnabled(false);
      await nativeAuth.scheduleReminders([]).catch(() => {});
      toast("매일 오전 9시 알림을 껐어요.");
      return;
    }
    try {
      const status = await nativeAuth.getNotificationPermission();
      let granted = status.granted;
      if (!granted) {
        const asked = await nativeAuth.requestNotificationPermission();
        granted = asked.granted;
      }
      if (!granted) {
        toast({
          message: "알림 권한이 꺼져 있어요. 기기 설정에서 알림을 허용해 주세요.",
          tone: "error",
        });
        return;
      }
      try {
        localStorage.setItem(REMINDERS_OPT_IN_KEY, "true");
      } catch {
        // ignore
      }
      setRemindersEnabled(true);
      void qc.invalidateQueries({ queryKey: ["overview"] });
      toast("매일 오전 9시 챙길 일 알림을 켰어요.");
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const handleGenerateCode = async () => {
    try {
      if (isNativeAuth()) {
        await runWithReauth(() => nativeAuth.createConnectionCode());
        return;
      }
      const res = await runWithReauth(() =>
        apiCall(() => apiClient.POST("/api/v1/household/connection-code")),
      );
      setConnectionCode(res.code);
      toast("배우자 연결 코드를 발급했어요. 15분 안에 입력해 주세요.");
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const result = await downloadAuthenticatedFile("/api/v1/exports", {
        method: "POST",
        filename: "sallimbook-export.zip",
        mimeType: "application/zip",
        body: {
          formats: ["json", "csv"],
          readable: {
            domains: ["assets", "accounts", "cards", "income", "fixed", "insurance", "homecare"],
          },
        },
      });
      if (result.native && result.uri) {
        const savedUri = result.uri;
        toast({
          message: "Downloads/SallimBook 폴더에 저장했어요.",
          durationMs: 6500,
          actionLabel: "열기",
          onAction: () => {
            void nativeAuth
              .openDownloadedFile(savedUri, "application/zip")
              .catch(() => nativeAuth.shareDownloadedFile(savedUri, "application/zip"));
          },
        });
      } else {
        toast("가계 자료를 내려받았어요.");
      }
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      setExporting(false);
    }
  };

  const handleRegisterPasskey = async () => {
    try {
      const ok = await runWithReauth(() => registerPasskey(`${member?.display_name ?? "내"} 기기`));
      if (ok) {
        toast("패스키를 등록했어요.");
        void qc.invalidateQueries({ queryKey: ["security", "passkeys"] });
      }
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const handleRevokePasskey = async (cred: components["schemas"]["CredentialResponse"]) => {
    try {
      if (isNativeAuth()) {
        await runWithReauth(() => nativeAuth.revokePasskey(cred.id, `"${cred.version}"`));
      } else {
        await runWithReauth(() =>
          apiCall(() =>
            apiClient.DELETE("/api/v1/auth/passkeys/{credential_id}", {
              params: {
                path: { credential_id: cred.id },
                header: { "If-Match": `"${cred.version}"` },
              },
            }),
          ),
        );
      }
      toast("패스키를 해제했어요.");
      void qc.invalidateQueries({ queryKey: ["security", "passkeys"] });
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const handleRevokeDevice = async (dev: components["schemas"]["DeviceResponse"]) => {
    try {
      await runWithReauth(() =>
        apiCall(() =>
          apiClient.DELETE("/api/v1/devices/{device_id}", {
            params: {
              path: { device_id: dev.id },
              header: { "If-Match": `"${dev.version}"` },
            },
          }),
        ),
      );
      toast(`${dev.label} 기기의 로그인을 해제했어요.`);
      void qc.invalidateQueries({ queryKey: ["security", "devices"] });
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const handleChangePassword = async () => {
    if (isNativeAuth()) {
      try {
        await nativeAuth.changePassword();
        toast("비밀번호를 변경했어요.");
        void qc.invalidateQueries({ queryKey: ["security", "devices"] });
      } catch (err) {
        toast({ message: errorMessageKo(err), tone: "error" });
      }
      return;
    }
    setPasswordOpen(true);
  };

  const handleRevokeOtherDevices = async () => {
    if (isNativeAuth()) {
      try {
        await nativeAuth.revokeOtherDevices();
        toast("다른 기기의 로그인을 모두 해제했어요.");
        void qc.invalidateQueries({ queryKey: ["security", "devices"] });
      } catch (err) {
        toast({ message: errorMessageKo(err), tone: "error" });
      }
      return;
    }
    setRevokeOthersOpen(true);
  };

  const themeOptions: Array<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
    { id: "system", label: "시스템", icon: Monitor },
    { id: "light", label: "라이트", icon: Sun },
    { id: "dark", label: "다크", icon: Moon },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">설정</h1>
        <p className="text-xs text-[var(--text-muted)]">
          가족 구성원, 화면 테마, 보안 옵션, 자료 백업을 관리해요.
        </p>
      </div>

      {/* 1. Family Members (household_people) */}
      <section className="sb-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4.5 w-4.5 text-[var(--accent)]" />
            <h2 className="text-base font-bold text-[var(--text)]">우리 집 가족 구성원</h2>
          </div>
          <button
            type="button"
            onClick={() => setAddPersonOpen(true)}
            className="sb-btn-secondary !min-h-8 !px-3 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> 가족 추가
          </button>
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          자녀·부모님 명의를 추가하면 계좌, 자산, 카드, 보험, 지출 계획에서 바로 선택해 필터링할 수
          있어요. (부모님 자산은 기본 별도 관리)
        </p>
        <div className="divide-y divide-[var(--border)]/70">
          {(people ?? [])
            .filter((p) => p.active)
            .map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-2 py-2.5 text-sm">
                <span className="font-semibold text-[var(--text)]">{p.display_name}</span>
                <div className="flex items-center gap-1.5">
                  <Badge tone={p.relation === "member" ? "accent" : "neutral"}>
                    {relationLabelKo(p.relation)}
                  </Badge>
                  {p.relation !== "member" && (
                    <button
                      type="button"
                      onClick={() => setEditingPerson(p)}
                      aria-label={`${p.display_name} 수정`}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
        </div>
      </section>

      {/* 2. Appearance Theme */}
      <section className="sb-card p-5 space-y-3">
        <h2 className="text-base font-bold text-[var(--text)]">화면 테마</h2>
        <div className="grid grid-cols-3 gap-2">
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(opt.id)}
                className={`flex items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold transition-all ${
                  active
                    ? "bg-[var(--accent)] text-white"
                    : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                <Icon className="h-4 w-4" />
                {opt.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* 3. Optional Biometric App Lock & Local Reminders (Android) */}
      {isNativeAuth() && (
        <section className="sb-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Shield className="h-4.5 w-4.5 text-[var(--accent)]" />
              <div>
                <h2 className="text-base font-bold text-[var(--text)]">생체 앱 잠금 (선택)</h2>
                <p className="text-xs text-[var(--text-muted)]">
                  기본은 꺼져 있어요. 켜면 백그라운드 전환 후 생체 인증을 요청해요.
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              aria-label="생체 앱 잠금 사용"
              checked={Boolean(appLock?.enabled)}
              onChange={(e) => void updateAppLock(e.target.checked, appLock?.graceMillis ?? 60_000)}
              className="h-5 w-5 accent-[var(--accent)]"
            />
          </div>

          {appLock?.enabled && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] pt-3">
              <div className="flex items-center gap-1.5">
                {[60_000, 180_000, 300_000].map((ms) => (
                  <button
                    key={ms}
                    type="button"
                    onClick={() => void updateAppLock(true, ms)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-semibold ${
                      appLock.graceMillis === ms
                        ? "bg-[var(--accent)] text-white"
                        : "border border-[var(--border)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {ms / 60_000}분 유예
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void lockNow()}
                className="sb-btn-secondary !min-h-8 text-xs"
              >
                <Lock className="h-3.5 w-3.5" /> 지금 잠그기
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
            <div className="flex items-center gap-2">
              <Bell className="h-4.5 w-4.5 text-[var(--accent)]" />
              <div>
                <h2 className="text-base font-bold text-[var(--text)]">
                  매일 오전 9시 챙길 일 알림
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  교체 예정 소모품이나 보완 필요한 보험 청구가 있을 때 기기 알림을 보내드려요.
                </p>
              </div>
            </div>
            <input
              type="checkbox"
              aria-label="매일 오전 9시 챙길 일 알림 사용"
              checked={remindersEnabled}
              onChange={(e) => void handleToggleReminders(e.target.checked)}
              className="h-5 w-5 accent-[var(--accent)]"
            />
          </div>
        </section>
      )}

      {/* 4. Account, Spouse Connection & Data Export */}
      <section className="sb-card p-5 space-y-4">
        <h2 className="text-base font-bold text-[var(--text)]">계정·보안·자료 백업</h2>
        <div className="flex flex-wrap gap-2">
          {canGenerateSpouseCode && (
            <button
              type="button"
              onClick={() => void handleGenerateCode()}
              className="sb-btn-secondary text-xs"
            >
              <UserPlus className="h-4 w-4" /> 배우자 연결 코드 발급
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleRegisterPasskey()}
            className="sb-btn-secondary text-xs"
          >
            <KeyRound className="h-4 w-4" /> 이 기기에 패스키 등록
          </button>
          <button
            type="button"
            onClick={() => void handleChangePassword()}
            className="sb-btn-secondary text-xs"
          >
            <Lock className="h-4 w-4" /> 비밀번호 변경
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExport()}
            className="sb-btn-secondary text-xs"
          >
            <Download className="h-4 w-4" /> {exporting ? "준비 중..." : "전체 자료 내보내기 (ZIP)"}
          </button>
        </div>

        {connectionCode && (
          <div className="rounded-xl bg-[var(--accent-soft)] p-3.5 text-center">
            <p className="text-xs text-[var(--accent-text)]">배우자 연결 코드 (15분간 유효)</p>
            <p className="mt-1 font-mono text-xl font-extrabold tracking-widest text-[var(--accent-text)]">
              {connectionCode}
            </p>
          </div>
        )}

        {/* Registered Passkeys */}
        {(passkeysQuery.data?.items ?? []).length > 0 && (
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <h3 className="text-xs font-bold text-[var(--text-secondary)]">
              등록된 패스키 ({passkeysQuery.data?.items.length ?? 0})
            </h3>
            <div className="divide-y divide-[var(--border)]/70">
              {(passkeysQuery.data?.items ?? []).map((cred) => (
                <div key={cred.id} className="flex items-center justify-between gap-2 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-[var(--text)]">{cred.label}</p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      {cred.last_used_at
                        ? `최근 사용 ${formatRelativeKo(cred.last_used_at)}`
                        : `등록 ${formatRelativeKo(cred.created_at)}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRevokePasskey(cred)}
                    className="sb-btn-ghost !min-h-8 !px-2 text-xs text-[var(--danger)]"
                  >
                    해제
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Active Devices */}
        {(devicesQuery.data?.items ?? []).filter((d) => d.login_state === "active").length > 0 && (
          <div className="space-y-2 border-t border-[var(--border)] pt-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-bold text-[var(--text-secondary)]">
                <Smartphone className="h-3.5 w-3.5" /> 로그인된 기기
              </h3>
              {(devicesQuery.data?.items ?? []).filter(
                (d) => d.login_state === "active" && !d.current,
              ).length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleRevokeOtherDevices()}
                  className="sb-btn-ghost !min-h-7 !px-2 text-[11px] text-[var(--danger)]"
                >
                  다른 기기 모두 로그아웃
                </button>
              )}
            </div>
            <div className="divide-y divide-[var(--border)]/70">
              {(devicesQuery.data?.items ?? [])
                .filter((d) => d.login_state === "active")
                .map((dev) => (
                  <div
                    key={dev.id}
                    className="flex items-center justify-between gap-2 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-[var(--text)]">
                          {dev.label}
                        </span>
                        {dev.current && <Badge tone="accent">현재 기기</Badge>}
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {dev.platform === "android" ? "Android 앱" : "웹 브라우저"} · 최근 활동{" "}
                        {formatRelativeKo(dev.last_seen_at)}
                      </p>
                    </div>
                    {!dev.current && (
                      <button
                        type="button"
                        onClick={() => void handleRevokeDevice(dev)}
                        className="sb-btn-ghost !min-h-8 !px-2 text-xs text-[var(--danger)]"
                      >
                        해제
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-[var(--border)] pt-3">
          <button type="button" onClick={() => void logout()} className="sb-btn-danger text-xs">
            <LogOut className="h-4 w-4" /> 로그아웃
          </button>
          <span className="text-xs text-[var(--text-muted)] tabular-nums">
            SallimBook {APP_VERSION_LABEL}
          </span>
        </div>
      </section>

      {/* Add Family Person Sheet */}
      <BottomSheet
        open={addPersonOpen}
        onClose={() => setAddPersonOpen(false)}
        title="가족 구성원 추가"
      >
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            addPersonMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label htmlFor="fp-name" className="text-xs font-semibold text-[var(--text-secondary)]">
              이름 (표시명) *
            </label>
            <input
              id="fp-name"
              required
              value={personName}
              onChange={(e) => setPersonName(e.target.value)}
              placeholder="예: 첫째, 친정어머니"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="fp-rel" className="text-xs font-semibold text-[var(--text-secondary)]">
              관계
            </label>
            <select
              id="fp-rel"
              value={personRelation}
              onChange={(e) => setPersonRelation(e.target.value as "child" | "parent" | "other")}
              className="sb-input"
            >
              <option value="child">자녀 (기본 합계 포함)</option>
              <option value="parent">부모님 (기본 별도 관리)</option>
              <option value="other">기타 가족</option>
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddPersonOpen(false)}
              className="sb-btn-secondary"
            >
              취소
            </button>
            <button type="submit" disabled={addPersonMutation.isPending} className="sb-btn-primary">
              추가
            </button>
          </div>
        </form>
      </BottomSheet>

      <EditPersonSheet
        person={editingPerson}
        onClose={() => setEditingPerson(null)}
        onSaved={() => {
          setEditingPerson(null);
          void invalidateFinancial(qc, [["people"]]);
        }}
      />

      <ChangePasswordSheet
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
        onChanged={() => {
          setPasswordOpen(false);
          void qc.invalidateQueries({ queryKey: ["security", "devices"] });
        }}
      />

      <RevokeOtherDevicesSheet
        open={revokeOthersOpen}
        onClose={() => setRevokeOthersOpen(false)}
        onRevoked={() => {
          setRevokeOthersOpen(false);
          void qc.invalidateQueries({ queryKey: ["security", "devices"] });
        }}
      />
    </div>
  );
}

function ChangePasswordSheet({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  useEffect(() => {
    if (!open) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: () => {
      if (newPassword.length < 15) {
        throw new Error("새 비밀번호는 15자 이상으로 입력해 주세요.");
      }
      if (newPassword !== confirmPassword) {
        throw new Error("새 비밀번호 확인이 일치하지 않아요.");
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/auth/password", {
          body: {
            current_password: currentPassword,
            new_password: newPassword,
          },
        }),
      );
    },
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast("비밀번호를 변경했어요. 다른 기기는 자동으로 로그아웃돼요.");
      onChanged();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="비밀번호 변경">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="pw-cur" className="text-xs font-semibold text-[var(--text-secondary)]">
            현재 비밀번호 *
          </label>
          <input
            id="pw-cur"
            type="password"
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="pw-new" className="text-xs font-semibold text-[var(--text-secondary)]">
            새 비밀번호 (15자 이상) *
          </label>
          <input
            id="pw-new"
            type="password"
            required
            minLength={15}
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="pw-cf" className="text-xs font-semibold text-[var(--text-secondary)]">
            새 비밀번호 확인 *
          </label>
          <input
            id="pw-cf"
            type="password"
            required
            minLength={15}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
            {mutation.isPending ? "변경 중..." : "비밀번호 변경"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function RevokeOtherDevicesSheet({
  open,
  onClose,
  onRevoked,
}: {
  open: boolean;
  onClose: () => void;
  onRevoked: () => void;
}) {
  const { toast } = useToast();
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!open) setPassword("");
  }, [open]);

  const mutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/devices/revoke-others", {
          body: { password },
        }),
      ),
    onSuccess: (res) => {
      setPassword("");
      toast(`다른 기기 ${res.revoked_devices}대의 로그인을 해제했어요.`);
      onRevoked();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="다른 기기 모두 로그아웃"
      subtitle="현재 기기를 제외한 모든 기기의 세션을 종료해요."
    >
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="rod-pw" className="text-xs font-semibold text-[var(--text-secondary)]">
            계정 비밀번호 확인 *
          </label>
          <input
            id="rod-pw"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.isPending} className="sb-btn-danger">
            {mutation.isPending ? "해제 중..." : "모두 로그아웃"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditPersonSheet({
  person,
  onClose,
  onSaved,
}: {
  person: components["schemas"]["PersonResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<"child" | "parent" | "other">("child");
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (!person) return;
    setName(person.display_name);
    setRelation(
      person.relation === "parent" || person.relation === "other" ? person.relation : "child",
    );
    setConfirmRemove(false);
  }, [person]);

  const mutation = useMutation({
    mutationFn: (active: boolean) => {
      if (!person) throw new Error("missing person");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/household/people/{person_id}", {
          params: {
            path: { person_id: person.id },
            header: { "If-Match": `"${person.version}"` },
          },
          body: active ? { display_name: name.trim(), relation } : { active: false },
        }),
      );
    },
    onSuccess: (_res, active) => {
      toast(active ? "가족 구성원 정보를 수정했어요." : "가족 구성원을 비활성화했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!person) return null;

  return (
    <BottomSheet open={Boolean(person)} onClose={onClose} title="가족 구성원 수정">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate(true);
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="efp-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            이름 (표시명) *
          </label>
          <input
            id="efp-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="efp-rel" className="text-xs font-semibold text-[var(--text-secondary)]">
            관계
          </label>
          <select
            id="efp-rel"
            value={relation}
            onChange={(e) => setRelation(e.target.value as "child" | "parent" | "other")}
            className="sb-input"
          >
            <option value="child">자녀 (기본 합계 포함)</option>
            <option value="parent">부모님 (기본 별도 관리)</option>
            <option value="other">기타 가족</option>
          </select>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmRemove ? (
            <button
              type="button"
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(false)}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              비활성화 확인
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmRemove(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 비활성화
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.isPending} className="sb-btn-primary">
              {mutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

export function ActivityPage() {
  const { data: people } = useHouseholdPeople();
  const query = useQuery({
    queryKey: ["activity"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/activity-events", {
          params: { query: { limit: 60 } },
        }),
      ),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">
          우리 집 최근 활동
        </h1>
        <p className="text-xs text-[var(--text-muted)]">
          부부가 최근에 등록하거나 수정한 살림 기록을 시간순으로 보여드려요.
        </p>
      </div>

      <div className="sb-card divide-y divide-[var(--border)]/70">
        {items.length === 0 ? (
          <p className="p-8 text-center text-sm text-[var(--text-muted)]">
            아직 기록된 활동이 없어요.
          </p>
        ) : (
          items.map((ev) => (
            <div key={ev.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-semibold text-[var(--text)]">
                  {formatActivityLabel(ev.entity_type, ev.action, ev.target_name)}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {personLabel(people, ev.actor_member_id, "individual")}
                </p>
              </div>
              <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                {formatRelativeKo(ev.occurred_at)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
