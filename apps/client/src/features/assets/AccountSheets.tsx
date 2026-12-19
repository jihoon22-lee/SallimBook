import { saveInitialBalance } from "./initialBalance";
import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople, OwnerSelect } from "../../shared/OwnerFilterBar";
import { useState, useEffect, type FormEvent, useRef } from "react";
import { type components } from "@sallimbook/api-client";
import { todaySeoul, sanitizeKrwInput, formatKrwInputDisplay } from "../../shared/format";
import { INVESTMENT_ACCOUNT_TYPES, ACCOUNT_TYPE_KO } from "./assetLabels";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { PaymentSwitchPanel } from "../../shared/PaymentMethods";
import { Trash2, Archive } from "lucide-react";

export function CreateAccountSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [accountType, setAccountType] =
    useState<components["schemas"]["AccountCreate"]["account_type"]>("checking");
  const [ownerId, setOwnerId] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [initialBalance, setInitialBalance] = useState("");
  const [contributedKrw, setContributedKrw] = useState("");
  const [contributedAsOf, setContributedAsOf] = useState(() => todaySeoul());
  const [purpose, setPurpose] = useState("");
  const [excluded, setExcluded] = useState(false);

  const isInvestment = INVESTMENT_ACCOUNT_TYPES.has(accountType);
  const selectedPerson = people?.find((p) => p.id === ownerId);
  useEffect(() => {
    if (!open) {
      setAccountNumber("");
    }
  }, [open]);
  const selectedPersonId = selectedPerson?.id ?? "";
  const selectedPersonRelation = selectedPerson?.relation ?? null;
  useEffect(() => {
    if (selectedPersonId) {
      setExcluded(selectedPersonRelation === "parent");
    } else {
      setExcluded(false);
    }
  }, [selectedPersonId, selectedPersonRelation]);

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const startedOn = todaySeoul();
      const cleanContrib = isInvestment ? sanitizeKrwInput(contributedKrw) : "";
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/accounts", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            institution_name: institution.trim(),
            account_type: accountType,
            account_number: accountNumber.trim() || null,
            purpose: purpose.trim() || null,
            ...(cleanContrib !== ""
              ? {
                  contributed_krw: cleanContrib,
                  contributed_as_of: contributedAsOf || todaySeoul(),
                }
              : {}),
            asset: {
              name: name.trim(),
              kind: "asset",
              category: "financial",
              ownership_kind: ownerId ? "individual" : "joint",
              owner_member_id: ownerId || null,
              household_share: "1",
              amount_basis: "owned",
              inclusion_status: excluded ? "excluded" : "included",
              started_on: startedOn,
            },
          },
        }),
      );
      return saveInitialBalance(created.asset_id, startedOn, initialBalance, "계좌");
    },
    onSuccess: (notice) => {
      setName("");
      setInstitution("");
      setAccountNumber("");
      setInitialBalance("");
      setContributedKrw("");
      setPurpose("");
      toast(notice);
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    mutation.mutate();
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="새 계좌 추가">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1">
          <label htmlFor="acc-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            계좌 이름 *
          </label>
          <input
            id="acc-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 생활비 통장, 미국주식 위탁계좌"
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="acc-inst"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              금융기관 *
            </label>
            <input
              id="acc-inst"
              required
              value={institution}
              onChange={(e) => setInstitution(e.target.value)}
              placeholder="예: 국민은행, 토스증권"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="acc-type"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              계좌 종류
            </label>
            <select
              id="acc-type"
              value={accountType}
              onChange={(e) =>
                setAccountType(
                  e.target.value as components["schemas"]["AccountCreate"]["account_type"],
                )
              }
              className="sb-input"
            >
              {Object.entries(ACCOUNT_TYPE_KO).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="acc-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            소유자 (명의)
          </label>
          <OwnerSelect id="acc-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="acc-num" className="text-xs font-semibold text-[var(--text-secondary)]">
              계좌번호 (선택 · 암호화)
            </label>
            <input
              id="acc-num"
              inputMode="text"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="예: 110-123-456789"
              className="sb-input font-mono tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="acc-bal" className="text-xs font-semibold text-[var(--text-secondary)]">
              현재 잔액 (원 · 선택) · {todaySeoul().slice(0, 7)}
            </label>
            <input
              id="acc-bal"
              inputMode="numeric"
              value={formatKrwInputDisplay(initialBalance)}
              onChange={(e) => setInitialBalance(sanitizeKrwInput(e.target.value))}
              placeholder="예: 5,000,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        {isInvestment && (
          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3">
            <div className="space-y-1">
              <label
                htmlFor="acc-contrib"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                투자 원금 (납입 총액 · 선택)
              </label>
              <input
                id="acc-contrib"
                inputMode="numeric"
                value={formatKrwInputDisplay(contributedKrw)}
                onChange={(e) => setContributedKrw(sanitizeKrwInput(e.target.value))}
                placeholder="예: 10,000,000"
                className="sb-input text-right tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="acc-contrib-date"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                원금 기준일
              </label>
              <input
                id="acc-contrib-date"
                type="date"
                value={contributedAsOf}
                onChange={(e) => setContributedAsOf(e.target.value)}
                className="sb-input"
              />
            </div>
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="acc-purpose"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            용도 메모 (선택)
          </label>
          <input
            id="acc-purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="예: 공과금 자동이체"
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={excluded}
            onChange={(e) => setExcluded(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>우리 집 순자산 합계에서 제외 (별도 관리 · 부모님 명의 기본값)</span>
        </label>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "계좌 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function EditAccountSheet({
  target,
  onClose,
  onSaved,
}: {
  target: {
    account: components["schemas"]["AccountResponse"];
    focusNumber?: boolean;
  } | null;
  onClose: () => void;
  onSaved: (accountId?: string) => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const acc = target?.account ?? null;

  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [accountType, setAccountType] =
    useState<components["schemas"]["AccountCreate"]["account_type"]>("checking");
  const [ownerId, setOwnerId] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [clearNumber, setClearNumber] = useState(false);
  const [contributedKrw, setContributedKrw] = useState("");
  const [contributedAsOf, setContributedAsOf] = useState("");
  const [purpose, setPurpose] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);

  const numberInputRef = useRef<HTMLInputElement>(null);
  const isInvestment = INVESTMENT_ACCOUNT_TYPES.has(accountType);

  useEffect(() => {
    if (!acc) return;
    setName(acc.asset.name);
    setInstitution(acc.institution_name);
    setAccountType(acc.account_type);
    setOwnerId(acc.asset.owner_member_id ?? "");
    setAccountNumber("");
    setClearNumber(false);
    setContributedKrw(acc.contributed_krw ?? "");
    setContributedAsOf(acc.contributed_as_of ?? todaySeoul());
    setPurpose(acc.purpose ?? "");
    setExcluded(acc.asset.inclusion_status === "excluded");
    setConfirmAction(null);
    if (target?.focusNumber) {
      queueMicrotask(() => numberInputRef.current?.focus());
    }
  }, [acc, target?.focusNumber]);

  const saveMutation = useWriteMutation({
    mutationFn: async () => {
      if (!acc) return false;
      const trimmedInst = institution.trim();
      const trimmedPurpose = purpose.trim() || null;
      const trimmedNum = accountNumber.trim();
      const trimmedName = name.trim();
      const nextOwnershipKind: "individual" | "joint" = ownerId ? "individual" : "joint";
      const nextOwnerId = ownerId || null;
      const nextInclusion: "included" | "excluded" = excluded ? "excluded" : "included";
      const cleanContrib = isInvestment ? sanitizeKrwInput(contributedKrw) : "";
      const nextContrib = cleanContrib !== "" ? cleanContrib : null;
      const nextContribDate = nextContrib ? contributedAsOf || todaySeoul() : null;

      const accountPatch: components["schemas"]["AccountPatch"] = {};
      if (trimmedInst !== acc.institution_name) accountPatch.institution_name = trimmedInst;
      if (accountType !== acc.account_type) accountPatch.account_type = accountType;
      if (trimmedPurpose !== (acc.purpose ?? null)) accountPatch.purpose = trimmedPurpose;
      if (nextContrib !== (acc.contributed_krw ?? null)) {
        accountPatch.contributed_krw = nextContrib;
        accountPatch.contributed_as_of = nextContribDate;
      } else if (nextContrib && nextContribDate !== (acc.contributed_as_of ?? null)) {
        accountPatch.contributed_as_of = nextContribDate;
      }
      if (clearNumber) {
        accountPatch.account_number = null;
      } else if (trimmedNum) {
        accountPatch.account_number = trimmedNum;
      }

      const assetChanged =
        trimmedName !== acc.asset.name ||
        nextOwnershipKind !== acc.asset.ownership_kind ||
        nextOwnerId !== (acc.asset.owner_member_id ?? null) ||
        nextInclusion !== acc.asset.inclusion_status;

      const accountChanged = Object.keys(accountPatch).length > 0;
      if (!accountChanged && !assetChanged) {
        return false;
      }

      if (assetChanged) {
        accountPatch.asset = {
          version: acc.asset.version,
          name: trimmedName,
          ownership_kind: nextOwnershipKind,
          owner_member_id: nextOwnerId,
          inclusion_status: nextInclusion,
        };
      }
      await apiCall(() =>
        apiClient.PATCH("/api/v1/accounts/{account_id}", {
          params: {
            path: { account_id: acc.id },
            header: { "If-Match": `"${acc.version}"` },
          },
          body: accountPatch,
        }),
      );
      return true;
    },
    onSuccess: (changed) => {
      toast(changed ? "계좌 정보를 저장했어요." : "변경된 내용이 없어요.");
      onSaved(acc?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: async () => {
      if (!acc) return;
      await apiCall(() =>
        apiClient.DELETE("/api/v1/accounts/{account_id}", {
          params: {
            path: { account_id: acc.id },
            header: { "If-Match": `"${acc.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("계좌를 삭제했어요.");
      onSaved(acc?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const archiveMutation = useWriteMutation({
    mutationFn: async (links: components["schemas"]["PaymentLinksResponse"]) => {
      if (!acc || links.resource_id !== acc.id || links.as_of_date !== todaySeoul())
        throw new Error("연결 내역을 다시 확인해 주세요.");
      const endedOn = links.as_of_date;
      const closureAck = links.requires_confirmation;
      const usageDigest = closureAck ? links.usage_digest : null;
      return apiCall(() =>
        apiClient.POST("/api/v1/assets/{asset_id}/archive", {
          params: {
            path: { asset_id: acc.asset.id },
            header: { "If-Match": `"${acc.asset.version}"` },
          },
          body: {
            ended_on: endedOn,
            closure_ack: closureAck,
            ...(usageDigest ? { usage_digest: usageDigest } : {}),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("계좌를 사용 종료(보관) 처리했어요.");
      onSaved(acc?.id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!acc) return null;

  return (
    <BottomSheet
      open={Boolean(acc)}
      onClose={onClose}
      title="계좌 정보 수정"
      subtitle={`${acc.institution_name} · ${acc.asset.name}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="eacc-num" className="text-xs font-semibold text-[var(--text-secondary)]">
            계좌번호{" "}
            {acc.has_number ? "(새 번호 입력 시 교체 · 암호화)" : "(추가 · 서버 암호화 저장)"}
          </label>
          <input
            ref={numberInputRef}
            id="eacc-num"
            inputMode="text"
            disabled={clearNumber}
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            placeholder={
              acc.has_number
                ? `현재: ${acc.masked_number ?? "저장됨"} (비워두면 유지)`
                : "예: 110-123-456789"
            }
            className="sb-input font-mono tabular-nums"
          />
          {acc.has_number && (
            <label className="mt-1 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <input
                type="checkbox"
                checked={clearNumber}
                onChange={(e) => {
                  setClearNumber(e.target.checked);
                  if (e.target.checked) setAccountNumber("");
                }}
                className="h-3.5 w-3.5 accent-[var(--danger)]"
              />
              <span>저장된 계좌번호 지우기</span>
            </label>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="eacc-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            계좌 이름 *
          </label>
          <input
            id="eacc-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eacc-inst"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              금융기관 *
            </label>
            <input
              id="eacc-inst"
              required
              value={institution}
              onChange={(e) => setInstitution(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eacc-type"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              계좌 종류
            </label>
            <select
              id="eacc-type"
              value={accountType}
              onChange={(e) =>
                setAccountType(
                  e.target.value as components["schemas"]["AccountCreate"]["account_type"],
                )
              }
              className="sb-input"
            >
              {Object.entries(ACCOUNT_TYPE_KO).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="eacc-owner"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            소유자 (명의)
          </label>
          <OwnerSelect id="eacc-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        {isInvestment && (
          <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3">
            <div className="space-y-1">
              <label
                htmlFor="eacc-contrib"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                투자 원금 (납입 총액)
              </label>
              <input
                id="eacc-contrib"
                inputMode="numeric"
                value={formatKrwInputDisplay(contributedKrw)}
                onChange={(e) => setContributedKrw(sanitizeKrwInput(e.target.value))}
                placeholder="비워두면 수익률 미계산"
                className="sb-input text-right tabular-nums"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="eacc-contrib-date"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                원금 기준일
              </label>
              <input
                id="eacc-contrib-date"
                type="date"
                value={contributedAsOf}
                onChange={(e) => setContributedAsOf(e.target.value)}
                className="sb-input"
              />
            </div>
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="eacc-purpose"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            용도 메모 (선택)
          </label>
          <input
            id="eacc-purpose"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="예: 공과금 자동이체"
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={excluded}
            onChange={(e) => setExcluded(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>우리 집 순자산 합계에서 제외 (별도 관리)</span>
        </label>

        {confirmAction === "archive" && (
          <PaymentSwitchPanel
            source={{ source_kind: "account", source_id: acc.id }}
            disabled={archiveMutation.disabled}
            onArchive={(links) => archiveMutation.mutate(links)}
          />
        )}
        <div className="flex items-center justify-between gap-2 pt-2">
          <div className="flex items-center gap-1.5">
            {confirmAction === "delete" ? (
              <button
                type="button"
                disabled={deleteMutation.disabled}
                onClick={() => deleteMutation.mutate()}
                className="sb-btn-danger !min-h-9 !px-3 text-xs"
              >
                {deleteMutation.isPending ? "삭제 중..." : "정말 삭제"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction("delete")}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" /> 삭제
              </button>
            )}
            {confirmAction === "archive" ? (
              <button
                type="button"
                className="sb-btn-ghost text-xs"
                onClick={() => setConfirmAction(null)}
              >
                종료 취소
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmAction("archive")}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--text-muted)]"
              >
                <Archive className="h-3.5 w-3.5" /> 사용 종료
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={saveMutation.disabled} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
