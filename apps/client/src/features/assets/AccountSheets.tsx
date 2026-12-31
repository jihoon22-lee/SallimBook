import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  currentMonthSeoul,
  formatMonthShortKo,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { OwnerSelect, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { PaymentSwitchPanel } from "../../shared/PaymentMethods";
import { useToast } from "../../shared/ToastProvider";
import { ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { accountTail } from "./accountNumber";
import { ACCOUNT_TYPE_KO, INVESTMENT_ACCOUNT_TYPES } from "./assetLabels";
import { endedNotice } from "./holdings";
import { saveInitialBalance } from "./initialBalance";

type Account = components["schemas"]["AccountResponse"];
type AccountType = Account["account_type"];

export function CreateAccountSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (assetId: string) => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [name, setName] = useState("");
  const [institution, setInstitution] = useState("");
  const [accountType, setAccountType] = useState<AccountType>("checking");
  const [ownerId, setOwnerId] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [balance, setBalance] = useState("");
  const [contributed, setContributed] = useState("");
  const [contributedAsOf, setContributedAsOf] = useState(() => todaySeoul());
  const [purpose, setPurpose] = useState("");
  const [excluded, setExcluded] = useState(false);

  const isInvestment = INVESTMENT_ACCOUNT_TYPES.has(accountType);
  const chooseOwner = (next: string) => {
    setOwnerId(next);
    setExcluded(people?.find((p) => p.id === next)?.relation === "parent");
  };
  useEffect(() => {
    if (!open) setAccountNumber("");
  }, [open]);

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const startedOn = todaySeoul();
      const principal = isInvestment ? sanitizeKrwInput(contributed) : "";
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/accounts", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            institution_name: institution.trim(),
            account_type: accountType,
            account_number: accountNumber.trim() || null,
            purpose: purpose.trim() || null,
            ...(principal !== ""
              ? { contributed_krw: principal, contributed_as_of: contributedAsOf || startedOn }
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
      const notice = await saveInitialBalance(created.asset_id, startedOn, balance, "계좌");
      return { assetId: created.asset_id, notice };
    },
    onSuccess: ({ assetId, notice }) => {
      setName("");
      setInstitution("");
      setAccountNumber("");
      setBalance("");
      setContributed("");
      setPurpose("");
      chooseOwner(ownerId);
      toast(notice);
      onCreated(assetId);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="계좌 추가"
      footer={
        <SheetFooter
          formId="account-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="account-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <Field label="이름" htmlFor="acc-name">
          <input
            id="acc-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="생활비 통장"
            className="sb-input"
          />
        </Field>
        <InstitutionAndType
          prefix="acc"
          institution={institution}
          onInstitution={setInstitution}
          accountType={accountType}
          onAccountType={setAccountType}
        />
        <Field label={`${formatMonthShortKo(currentMonthSeoul())} 금액`} htmlFor="acc-bal" optional>
          <MoneyInput id="acc-bal" value={balance} onChange={setBalance} />
        </Field>
        {isInvestment && (
          <Principal
            prefix="acc"
            showsReturn
            krw={contributed}
            onKrw={setContributed}
            asOf={contributedAsOf}
            onAsOf={setContributedAsOf}
          />
        )}
        <Field label="명의" htmlFor="acc-owner">
          <OwnerSelect id="acc-owner" people={people} value={ownerId} onChange={chooseOwner} />
        </Field>
        <Field
          label="계좌번호"
          htmlFor="acc-num"
          hint="서버에 암호화해서 보관하고 목록에는 끝 네 자리만 보여요."
          optional
        >
          <input
            id="acc-num"
            autoComplete="off"
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            className="sb-input tabular-nums"
          />
        </Field>
        <Purpose id="acc-purpose" value={purpose} onChange={setPurpose} />
        <ExcludeCheck checked={excluded} onChange={setExcluded} />
      </form>
    </BottomSheet>
  );
}

/** Mounted per account and keeps the version it opened with, so a later change ends in a 409. */
export function EditAccountSheet({
  account,
  focusField,
  onClose,
  onSaved,
  onRemoved,
}: {
  account: Account;
  focusField?: "number" | "contributed";
  onClose: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [acc] = useState(account);
  const [name, setName] = useState(acc.asset.name);
  const [institution, setInstitution] = useState(acc.institution_name);
  const [accountType, setAccountType] = useState<AccountType>(acc.account_type);
  const [ownerId, setOwnerId] = useState(acc.asset.owner_member_id ?? "");
  const [accountNumber, setAccountNumber] = useState("");
  const [clearNumber, setClearNumber] = useState(false);
  const [contributed, setContributed] = useState(acc.contributed_krw ?? "");
  const [contributedAsOf, setContributedAsOf] = useState(acc.contributed_as_of ?? todaySeoul());
  const [purpose, setPurpose] = useState(acc.purpose ?? "");
  const [excluded, setExcluded] = useState(acc.asset.inclusion_status === "excluded");
  const [ending, setEnding] = useState(false);

  const isInvestment = INVESTMENT_ACCOUNT_TYPES.has(accountType);
  // A principal that was written stays in sight, also for a kind of account that has no return.
  const hasPrincipal = isInvestment || Boolean(acc.contributed_krw);
  const numberRef = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    if (focusField === "number") numberRef.current?.focus();
  }, [focusField]);

  const saveMutation = useWriteMutation({
    mutationFn: async () => {
      const nextName = name.trim();
      const nextInstitution = institution.trim();
      const nextPurpose = purpose.trim() || null;
      const nextNumber = accountNumber.trim();
      const nextOwnership: "individual" | "joint" = ownerId ? "individual" : "joint";
      const nextOwner = ownerId || null;
      const nextInclusion: "included" | "excluded" = excluded ? "excluded" : "included";
      const principal = (hasPrincipal && sanitizeKrwInput(contributed)) || null;
      const principalDate = principal ? contributedAsOf || todaySeoul() : null;

      const patch: components["schemas"]["AccountPatch"] = {};
      if (nextInstitution !== acc.institution_name) patch.institution_name = nextInstitution;
      if (accountType !== acc.account_type) patch.account_type = accountType;
      if (nextPurpose !== (acc.purpose ?? null)) patch.purpose = nextPurpose;
      if (principal !== (acc.contributed_krw ?? null)) {
        patch.contributed_krw = principal;
        patch.contributed_as_of = principalDate;
      } else if (principal && principalDate !== (acc.contributed_as_of ?? null)) {
        patch.contributed_as_of = principalDate;
      }
      if (clearNumber) patch.account_number = null;
      else if (nextNumber) patch.account_number = nextNumber;
      if (
        nextName !== acc.asset.name ||
        nextOwnership !== acc.asset.ownership_kind ||
        nextOwner !== (acc.asset.owner_member_id ?? null) ||
        nextInclusion !== acc.asset.inclusion_status
      ) {
        patch.asset = {
          version: acc.asset.version,
          name: nextName,
          ownership_kind: nextOwnership,
          owner_member_id: nextOwner,
          inclusion_status: nextInclusion,
        };
      }
      if (Object.keys(patch).length === 0) return false;
      await apiCall(() =>
        apiClient.PATCH("/api/v1/accounts/{account_id}", {
          params: {
            path: { account_id: acc.id },
            header: { "If-Match": `"${acc.version}"` },
          },
          body: patch,
        }),
      );
      return true;
    },
    onSuccess: (changed) => {
      toast(changed ? "계좌 정보를 저장했어요." : "바뀐 내용이 없어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.DELETE("/api/v1/accounts/{account_id}", {
          params: {
            path: { account_id: acc.id },
            header: { "If-Match": `"${acc.version}"` },
          },
        }),
      ),
    onSuccess: () => {
      toast("계좌를 삭제했어요.");
      onRemoved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const archiveMutation = useWriteMutation({
    mutationFn: async (links: components["schemas"]["PaymentLinksResponse"]) => {
      if (links.resource_id !== acc.id || links.as_of_date !== todaySeoul())
        throw new Error("연결 내역을 다시 확인해 주세요.");
      const acknowledged = links.requires_confirmation;
      return apiCall(() =>
        apiClient.POST("/api/v1/assets/{asset_id}/archive", {
          params: {
            path: { asset_id: acc.asset.id },
            header: { "If-Match": `"${acc.asset.version}"` },
          },
          body: {
            ended_on: links.as_of_date,
            closure_ack: acknowledged,
            ...(acknowledged ? { usage_digest: links.usage_digest } : {}),
          },
        }),
      );
    },
    onSuccess: (_ended, links) => {
      toast(endedNotice("계좌 사용을 종료했어요", links.as_of_date));
      onRemoved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="계좌 수정"
      footer={
        <SheetFooter
          formId="account-edit"
          submitLabel="저장"
          pending={saveMutation.isPending}
          disabled={saveMutation.disabled}
        />
      }
    >
      <form
        id="account-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
      >
        <Field label="이름" htmlFor="eacc-name">
          <input
            id="eacc-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </Field>
        <InstitutionAndType
          prefix="eacc"
          institution={institution}
          onInstitution={setInstitution}
          accountType={accountType}
          onAccountType={setAccountType}
        />
        {hasPrincipal && (
          <Principal
            prefix="eacc"
            showsReturn={isInvestment}
            krw={contributed}
            onKrw={setContributed}
            asOf={contributedAsOf}
            onAsOf={setContributedAsOf}
            focusOnMount={focusField === "contributed"}
          />
        )}
        <Field label="명의" htmlFor="eacc-owner">
          <OwnerSelect id="eacc-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </Field>
        <Field
          label="계좌번호"
          htmlFor="eacc-num"
          hint={
            acc.has_number
              ? "비워 두면 지금 번호를 그대로 써요."
              : "서버에 암호화해서 보관하고 목록에는 끝 네 자리만 보여요."
          }
          optional={!acc.has_number}
        >
          <input
            ref={numberRef}
            id="eacc-num"
            autoComplete="off"
            disabled={clearNumber}
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            placeholder={acc.has_number ? `•••• ${accountTail(acc.masked_number) ?? ""}` : ""}
            className="sb-input tabular-nums"
          />
        </Field>
        {acc.has_number && (
          <label className="sb-check !-mt-1">
            <input
              type="checkbox"
              checked={clearNumber}
              onChange={(e) => {
                setClearNumber(e.target.checked);
                if (e.target.checked) setAccountNumber("");
              }}
            />
            저장된 계좌번호 지우기
          </label>
        )}
        <Purpose id="eacc-purpose" value={purpose} onChange={setPurpose} />
        <ExcludeCheck checked={excluded} onChange={setExcluded} />
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        {ending ? (
          <>
            <PaymentSwitchPanel
              source={{ source_kind: "account", source_id: acc.id }}
              disabled={archiveMutation.disabled}
              onArchive={(links) => archiveMutation.mutate(links)}
            />
            <button type="button" className="sb-btn-ghost" onClick={() => setEnding(false)}>
              종료하지 않기
            </button>
          </>
        ) : (
          <div className="-ml-2.5 flex flex-wrap">
            {!acc.asset.ended_on && (
              <button type="button" className="sb-btn-ghost" onClick={() => setEnding(true)}>
                사용 종료
              </button>
            )}
            <ConfirmButton
              label="삭제"
              confirmLabel="정말 삭제"
              pendingLabel="삭제 중..."
              pending={deleteMutation.isPending}
              disabled={deleteMutation.disabled}
              onConfirm={() => deleteMutation.mutate()}
            />
          </div>
        )}
      </div>
    </BottomSheet>
  );
}

function InstitutionAndType({
  prefix,
  institution,
  onInstitution,
  accountType,
  onAccountType,
}: {
  prefix: string;
  institution: string;
  onInstitution: (next: string) => void;
  accountType: AccountType;
  onAccountType: (next: AccountType) => void;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="금융기관" htmlFor={`${prefix}-inst`}>
        <input
          id={`${prefix}-inst`}
          required
          value={institution}
          onChange={(e) => onInstitution(e.target.value)}
          placeholder="국민은행"
          className="sb-input"
        />
      </Field>
      <Field label="종류" htmlFor={`${prefix}-type`}>
        <select
          id={`${prefix}-type`}
          value={accountType}
          onChange={(e) => onAccountType(e.target.value as AccountType)}
          className="sb-input"
        >
          {Object.entries(ACCOUNT_TYPE_KO).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

function Principal({
  prefix,
  showsReturn,
  krw,
  onKrw,
  asOf,
  onAsOf,
  focusOnMount,
}: {
  prefix: string;
  showsReturn: boolean;
  krw: string;
  onKrw: (next: string) => void;
  asOf: string;
  onAsOf: (next: string) => void;
  focusOnMount?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field
        label="넣은 원금"
        htmlFor={`${prefix}-contrib`}
        hint={showsReturn && "적으면 수익률이 보여요."}
        optional
      >
        <MoneyInput
          id={`${prefix}-contrib`}
          value={krw}
          onChange={onKrw}
          focusOnMount={focusOnMount}
        />
      </Field>
      <Field label="원금 기준일" htmlFor={`${prefix}-contrib-date`}>
        <input
          id={`${prefix}-contrib-date`}
          type="date"
          value={asOf}
          onChange={(e) => onAsOf(e.target.value)}
          className="sb-input"
        />
      </Field>
    </div>
  );
}

function Purpose({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <Field label="용도" htmlFor={id} optional>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="공과금 자동이체"
        className="sb-input"
      />
    </Field>
  );
}

/** Parents' things start outside the household total and can be put back in. */
export function ExcludeCheck({
  checked,
  onChange,
  children = "우리 집 순자산 합계에서 제외",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <label className="sb-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}
