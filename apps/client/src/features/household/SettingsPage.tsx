import { useId, useState } from "react";
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, downloadAuthenticatedFile, errorMessageKo } from "../../platform/api";
import { isNativeAuth, nativeAuth } from "../../platform/nativeAuth";
import { isRemindersOptedIn, setRemindersOptedIn } from "../../platform/navigation";
import { reminderItems } from "../../platform/reminders";
import { currentMonthSeoul, formatRelativeKo } from "../../shared/format";
import {
  relationLabelKo,
  useHouseholdPeople,
  type HouseholdPerson,
} from "../../shared/OwnerFilterBar";
import { allPages } from "../../shared/pages";
import { ErrorBanner } from "../../shared/Skeleton";
import { useTheme, type ThemeMode } from "../../shared/ThemeProvider";
import { useToast } from "../../shared/ToastProvider";
import {
  Choice,
  ConfirmButton,
  Field,
  HeaderAction,
  PageHeader,
  Row,
  Rows,
  Section,
  SectionColumns,
  Status,
} from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { useAuth } from "../auth/AuthProvider";
import { APP_VERSION_LABEL } from "./settingsLabels";
import {
  AddPersonSheet,
  ChangePasswordSheet,
  EditPersonSheet,
  RemovedPeopleSheet,
  RevokeOtherDevicesSheet,
} from "./SettingsSheets";

type Device = components["schemas"]["DeviceResponse"];
type Passkey = components["schemas"]["CredentialResponse"];

const DEVICES_KEY = ["security", "devices"] as const;
const PASSKEYS_KEY = ["security", "passkeys"] as const;

const THEMES: Array<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "기기에 맞춤" },
  { value: "light", label: "밝게" },
  { value: "dark", label: "어둡게" },
];
/** How long the app stays open after it leaves the screen. */
const GRACE = [
  { value: "60000", label: "1분" },
  { value: "180000", label: "3분" },
  { value: "300000", label: "5분" },
  { value: "900000", label: "15분" },
  { value: "1800000", label: "30분" },
  { value: "3600000", label: "1시간" },
];

export function SettingsPage() {
  const { logout } = useAuth();
  const { mode, setMode } = useTheme();
  return (
    <>
      <PageHeader title="설정" back="/more" />
      <div className="pt-1">
        <SectionColumns>
          <FamilySection />
          <Section title="화면 색">
            <div className="pt-1 pb-3">
              <Choice label="화면 색" value={mode} onChange={setMode} options={THEMES} />
            </div>
          </Section>
          {isNativeAuth() && <LockAndReminders />}
          <SignInSection />
          <DevicesSection />
          <ExportSection />
        </SectionColumns>
        <div className="mt-2 flex items-center justify-between gap-3 px-1">
          <button
            type="button"
            className="sb-btn-ghost text-[var(--danger)]"
            onClick={() => void logout()}
          >
            로그아웃
          </button>
          <span className="px-2.5 text-xs text-[var(--text-muted)] tabular-nums">
            SallimBook {APP_VERSION_LABEL}
          </span>
        </div>
      </div>
    </>
  );
}

/** Asks once more before it acts on `name`. Its quiet text lines up with the edge of the card. */
function RowConfirm({
  name,
  action,
  pending,
  disabled,
  onConfirm,
}: {
  name: string;
  action: string;
  pending: boolean;
  disabled: boolean;
  onConfirm: () => void;
}) {
  return (
    <div className="-mr-2.5 shrink-0 has-[.sb-btn-danger]:mr-0">
      <ConfirmButton
        label={
          <>
            <span className="sr-only">{name} </span>
            {action}
          </>
        }
        confirmLabel={`정말 ${action}`}
        pendingLabel={`${action} 중...`}
        pending={pending}
        disabled={disabled}
        onConfirm={onConfirm}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ 가족 */

function FamilySection() {
  const { toast } = useToast();
  const { member, runWithReauth } = useAuth();
  const query = useHouseholdPeople();
  const [sheet, setSheet] = useState<"add" | "removed" | HouseholdPerson | null>(null);
  const [code, setCode] = useState<string | null>(null);

  const people = (query.data ?? []).filter((person) => person.active);
  const removed = (query.data ?? []).filter((person) => !person.active);
  // Only one of the two accounts exists so far.
  const canInvite =
    member?.role === "owner" &&
    query.isSuccess &&
    people.filter((person) => person.relation === "member").length === 1;

  const invite = useWriteMutation({
    mutationFn: async () => {
      if (isNativeAuth()) {
        // Android shows the code in a window of its own.
        await runWithReauth(() => nativeAuth.createConnectionCode());
        return null;
      }
      const created = await runWithReauth(() =>
        apiCall(() => apiClient.POST("/api/v1/household/connection-code")),
      );
      return created.code;
    },
    onSuccess: setCode,
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const close = () => setSheet(null);

  return (
    <Section
      title="가족"
      aside={
        <div className="-my-2 -mr-2.5">
          <HeaderAction onClick={() => setSheet("add")}>가족 추가</HeaderAction>
        </div>
      }
    >
      {query.isError && (
        <ErrorBanner
          message="가족 구성원을 불러오지 못했어요."
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isLoading && <div aria-hidden className="sb-skeleton mb-3 h-32" />}
      <Rows label="가족">
        {people.map((person) =>
          person.relation === "member" ? (
            <Row
              key={person.id}
              title={person.display_name}
              sub={person.member_id === member?.member_id ? "나" : "배우자"}
            />
          ) : (
            <Row
              key={person.id}
              title={person.display_name}
              sub={relationLabelKo(person.relation)}
              openLabel={`${person.display_name} 수정`}
              onOpen={() => setSheet(person)}
              chevron
            />
          ),
        )}
        {canInvite && (
          <Row
            title="배우자 연결"
            sub="배우자가 자기 기기에서 코드를 넣으면 같은 가계부를 함께 써요."
            end={
              <button
                type="button"
                className="sb-btn-secondary shrink-0"
                aria-label="배우자 연결 코드 만들기"
                disabled={invite.disabled}
                onClick={() => invite.mutate()}
              >
                코드 만들기
              </button>
            }
          />
        )}
      </Rows>
      {code && (
        <div role="status" className="mb-3 rounded-xl bg-[var(--accent-soft)] p-3.5 text-center">
          <p className="text-xs text-[var(--accent-text)]">
            15분 안에 배우자 기기에서 넣어 주세요.
          </p>
          <p className="mt-1 text-2xl font-bold tracking-widest text-[var(--accent-text)] tabular-nums">
            {code}
          </p>
        </div>
      )}
      {removed.length > 0 && (
        <button type="button" className="sb-btn-ghost -ml-2.5" onClick={() => setSheet("removed")}>
          목록에서 뺀 가족 {removed.length}명 보기
        </button>
      )}

      {sheet === "add" ? (
        <AddPersonSheet onClose={close} />
      ) : sheet === "removed" ? (
        <RemovedPeopleSheet people={removed} onClose={close} />
      ) : (
        sheet && <EditPersonSheet person={sheet} onClose={close} />
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ 잠금과 알림 */

/** An on/off setting. The switch shows what is really saved, so a refused change springs back. */
function ToggleRow({
  title,
  sub,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  sub: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <li className="sb-row">
      <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
        <span id={`${id}-title`} className="sb-row-title block">
          {title}
        </span>
        <span id={`${id}-sub`} className="sb-row-sub block">
          {sub}
        </span>
      </label>
      <input
        id={id}
        type="checkbox"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-sub`}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.checked)}
        className="relative h-7 w-12 shrink-0 cursor-pointer appearance-none rounded-full bg-[var(--border-strong)] transition-colors before:absolute before:top-0.5 before:left-0.5 before:h-6 before:w-6 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-[var(--accent)] after:absolute after:-inset-2 checked:before:translate-x-5 disabled:opacity-55"
      />
    </li>
  );
}

function LockAndReminders() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { appLock, updateAppLock, lockNow } = useAuth();
  const [lockBusy, setLockBusy] = useState(false);
  const [remindersBusy, setRemindersBusy] = useState(false);
  const [reminders, setReminders] = useState(isRemindersOptedIn);

  const changeLock = async (action: () => Promise<unknown>) => {
    if (lockBusy) return;
    setLockBusy(true);
    try {
      await action();
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      setLockBusy(false);
    }
  };

  const changeReminders = async (enabled: boolean) => {
    setRemindersBusy(true);
    try {
      if (!enabled) {
        await nativeAuth.scheduleReminders([]);
        setRemindersOptedIn(false);
        setReminders(false);
        toast("매일 오전 9시 알림을 껐어요.");
        return;
      }
      const allowed =
        (await nativeAuth.getNotificationPermission()).granted ||
        (await nativeAuth.requestNotificationPermission()).granted;
      if (!allowed) {
        toast({
          message: "알림 권한이 꺼져 있어요. 기기 설정에서 알림을 허용해 주세요.",
          tone: "error",
        });
        return;
      }
      const month = currentMonthSeoul();
      const summary = await apiCall(() =>
        apiClient.GET("/api/v1/household-overview", { params: { query: { month } } }),
      );
      await nativeAuth.scheduleReminders(reminderItems(summary));
      qc.setQueryData(["overview", month], summary);
      setRemindersOptedIn(true);
      setReminders(true);
      toast("매일 오전 9시 알림을 켰어요.");
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      setRemindersBusy(false);
    }
  };

  return (
    <Section title="잠금과 알림">
      <Rows label="잠금과 알림">
        <ToggleRow
          title="앱 잠금"
          sub="고른 시간 넘게 앱을 보지 않으면 지문이나 얼굴로 다시 열어요."
          checked={Boolean(appLock?.enabled)}
          disabled={lockBusy}
          onChange={(enabled) =>
            void changeLock(() => updateAppLock(enabled, appLock?.graceMillis ?? 60_000))
          }
        />
        {appLock?.enabled && (
          <li className="space-y-3 py-3">
            <Field label="잠기기까지">
              <Choice
                label="잠기기까지"
                value={String(appLock.graceMillis)}
                disabled={lockBusy}
                onChange={(ms) => void changeLock(() => updateAppLock(true, Number(ms)))}
                options={GRACE}
                columns={3}
              />
            </Field>
            <button
              type="button"
              className="sb-btn-secondary"
              disabled={lockBusy}
              onClick={() => void changeLock(lockNow)}
            >
              지금 잠그기
            </button>
          </li>
        )}
        <ToggleRow
          title="매일 오전 9시 알림"
          sub="바꿀 소모품이나 챙길 보험 서류가 있는 날에만 알려 드려요. 기기 절전 설정에 따라 조금 늦을 수 있어요."
          checked={reminders}
          disabled={remindersBusy}
          onChange={(enabled) => void changeReminders(enabled)}
        />
      </Rows>
    </Section>
  );
}

/* ------------------------------------------------------------------ 로그인 */

function SignInSection() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member, registerPasskey, runWithReauth } = useAuth();
  const [changingPassword, setChangingPassword] = useState(false);
  const passkeys = useQuery({
    queryKey: PASSKEYS_KEY,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/auth/passkeys", { params: { query: { cursor, limit: 50 } } }),
        ),
      ),
  });
  const fail = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });
  const refreshPasskeys = () => qc.invalidateQueries({ queryKey: PASSKEYS_KEY });
  const refreshDevices = () => qc.invalidateQueries({ queryKey: DEVICES_KEY });

  const changePassword = async () => {
    if (!isNativeAuth()) {
      setChangingPassword(true);
      return;
    }
    try {
      const res = await nativeAuth.changePassword();
      if (res.status !== "changed") return;
      toast("비밀번호를 변경했어요.");
      await refreshDevices();
    } catch (err) {
      fail(err);
    }
  };
  const register = useWriteMutation({
    mutationFn: () => registerPasskey(`${member?.display_name ?? "내"} 기기`),
    onSuccess: async (registered) => {
      if (!registered) return;
      toast("패스키를 등록했어요.");
      await refreshPasskeys();
    },
    onError: fail,
  });
  const remove = useWriteMutation({
    mutationFn: async (passkey: Passkey) => {
      const version = `"${passkey.version}"`;
      if (isNativeAuth()) {
        await runWithReauth(() => nativeAuth.revokePasskey(passkey.id, version));
        return;
      }
      await runWithReauth(() =>
        apiCall(() =>
          apiClient.DELETE("/api/v1/auth/passkeys/{credential_id}", {
            params: { path: { credential_id: passkey.id }, header: { "If-Match": version } },
          }),
        ),
      );
    },
    onSuccess: async () => {
      await refreshPasskeys();
      toast("패스키를 삭제했어요.");
    },
    onError: fail,
  });

  return (
    <Section title="로그인">
      {passkeys.isError && (
        <ErrorBanner
          message="등록된 패스키를 불러오지 못했어요."
          onRetry={() => void passkeys.refetch()}
        />
      )}
      <Rows label="로그인">
        <Row title="비밀번호 변경" onOpen={() => void changePassword()} chevron />
        <Row
          title="패스키"
          sub="비밀번호 대신 지문이나 얼굴로 로그인해요."
          end={
            <button
              type="button"
              className="sb-btn-secondary shrink-0"
              aria-label="이 기기에 패스키 등록"
              disabled={register.disabled}
              onClick={() => register.mutate()}
            >
              패스키 등록
            </button>
          }
        />
        {(passkeys.data?.items ?? []).map((passkey) => (
          <Row
            key={passkey.id}
            title={passkey.label}
            sub={[
              "패스키",
              passkey.last_used_at
                ? `${formatRelativeKo(passkey.last_used_at)} 사용`
                : `${formatRelativeKo(passkey.created_at)} 등록`,
            ]}
            end={
              <RowConfirm
                name={passkey.label}
                action="삭제"
                pending={remove.isPending && remove.variables.id === passkey.id}
                disabled={remove.disabled}
                onConfirm={() => remove.mutate(passkey)}
              />
            }
          />
        ))}
      </Rows>
      {changingPassword && (
        <ChangePasswordSheet
          onClose={() => setChangingPassword(false)}
          onChanged={() => {
            setChangingPassword(false);
            void refreshDevices();
          }}
        />
      )}
    </Section>
  );
}

function DevicesSection() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { runWithReauth } = useAuth();
  const [revokingOthers, setRevokingOthers] = useState(false);
  const query = useQuery({
    queryKey: DEVICES_KEY,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/devices", { params: { query: { cursor, limit: 50 } } }),
        ),
      ),
  });
  const devices = (query.data?.items ?? [])
    .filter((device) => device.login_state === "active")
    .sort((a, b) => Number(b.current) - Number(a.current));
  const refresh = () => qc.invalidateQueries({ queryKey: DEVICES_KEY });
  const fail = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });

  const revoke = useWriteMutation({
    mutationFn: (device: Device) =>
      runWithReauth(() =>
        apiCall(() =>
          apiClient.DELETE("/api/v1/devices/{device_id}", {
            params: {
              path: { device_id: device.id },
              header: { "If-Match": `"${device.version}"` },
            },
          }),
        ),
      ),
    onSuccess: async (_res, device) => {
      await refresh();
      toast(`${device.label}에서 로그아웃했어요.`);
    },
    onError: fail,
  });
  const revokeOthers = async () => {
    if (!isNativeAuth()) {
      setRevokingOthers(true);
      return;
    }
    try {
      const res = await nativeAuth.revokeOtherDevices();
      if (res.status !== "revoked") return;
      toast("다른 기기에서 모두 로그아웃했어요.");
      await refresh();
    } catch (err) {
      fail(err);
    }
  };

  if (devices.length === 0 && !query.isError && !query.isLoading) return null;
  return (
    <Section
      title="로그인한 기기"
      aside={
        devices.some((device) => !device.current) && (
          <div className="-my-2 -mr-2.5">
            <button type="button" className="sb-btn-ghost" onClick={() => void revokeOthers()}>
              다른 기기 모두 로그아웃
            </button>
          </div>
        )
      }
    >
      {query.isError && (
        <ErrorBanner
          message="로그인된 기기를 불러오지 못했어요."
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isLoading && <div aria-hidden className="sb-skeleton mb-3 h-24" />}
      <Rows label="로그인한 기기">
        {devices.map((device) => {
          const kind = device.platform === "android" ? "Android 앱" : "웹 브라우저";
          return (
            <Row
              key={device.id}
              title={device.label}
              sub={[
                device.current && <Status tone="accent">이 기기</Status>,
                kind !== device.label && kind,
                `${formatRelativeKo(device.last_seen_at)} 사용`,
              ]}
              end={
                !device.current && (
                  <RowConfirm
                    name={device.label}
                    action="로그아웃"
                    pending={revoke.isPending && revoke.variables.id === device.id}
                    disabled={revoke.disabled}
                    onConfirm={() => revoke.mutate(device)}
                  />
                )
              }
            />
          );
        })}
      </Rows>
      {revokingOthers && (
        <RevokeOtherDevicesSheet
          onClose={() => setRevokingOthers(false)}
          onRevoked={() => {
            setRevokingOthers(false);
            void refresh();
          }}
        />
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ 자료 */

function ExportSection() {
  const { toast } = useToast();
  const exportAll = useWriteMutation({
    mutationFn: () =>
      downloadAuthenticatedFile("/api/v1/exports", {
        method: "POST",
        filename: "sallimbook-export.zip",
        mimeType: "application/zip",
        body: {
          formats: ["json", "csv"],
          readable: {
            domains: ["assets", "accounts", "cards", "income", "fixed", "insurance", "homecare"],
          },
        },
      }),
    onSuccess: ({ native, uri }) => {
      if (!native || !uri) {
        toast("전체 자료를 내려받았어요.");
        return;
      }
      toast({
        message: "Downloads/SallimBook 폴더에 저장했어요.",
        durationMs: 6500,
        actionLabel: "열기",
        onAction: () => {
          void nativeAuth
            .openDownloadedFile(uri, "application/zip")
            .catch(() => nativeAuth.shareDownloadedFile(uri, "application/zip"));
        },
      });
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <Section title="자료">
      <Rows label="자료">
        <Row
          title="전체 자료"
          sub="진료 기록까지 모두 담긴 ZIP 파일이에요. 첨부한 서류와 카드, 계좌의 전체 번호는 빠져요."
          end={
            <button
              type="button"
              className="sb-btn-secondary shrink-0"
              aria-label="전체 자료 내려받기"
              disabled={exportAll.disabled}
              onClick={() => exportAll.mutate()}
            >
              {exportAll.isPending ? "준비 중..." : "내려받기"}
            </button>
          }
        />
      </Rows>
    </Section>
  );
}
