import { useState } from "react";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { currentMonthSeoul, formatMonthShortKo, todaySeoul } from "../../shared/format";
import { OwnerSelect, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { ExcludeCheck } from "./AccountSheets";
import { endedNotice } from "./holdings";
import { saveInitialBalance } from "./initialBalance";

type Asset = components["schemas"]["AssetResponse"];
type Kind = Asset["kind"];
type Category = Asset["category"];

const KINDS: Array<{ value: Kind; label: string }> = [
  { value: "asset", label: "자산" },
  { value: "liability", label: "대출" },
];
const CATEGORIES: Array<{ value: Category; label: string }> = [
  { value: "real_estate", label: "부동산" },
  { value: "deposit", label: "보증금" },
  { value: "financial", label: "현금" },
  { value: "other", label: "기타" },
];

export function CreateAssetSheet({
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
  const [kind, setKind] = useState<Kind>("asset");
  const [category, setCategory] = useState<Category>("real_estate");
  const [ownerId, setOwnerId] = useState("");
  const [balance, setBalance] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [note, setNote] = useState("");

  const chooseOwner = (next: string) => {
    setOwnerId(next);
    setExcluded(people?.find((p) => p.id === next)?.relation === "parent");
  };

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const startedOn = todaySeoul();
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/assets", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            name: name.trim(),
            kind,
            category: kind === "liability" ? "loan" : category,
            ownership_kind: ownerId ? "individual" : "joint",
            owner_member_id: ownerId || null,
            household_share: "1",
            amount_basis: "owned",
            inclusion_status: excluded ? "excluded" : "included",
            started_on: startedOn,
            note: note.trim() || null,
          },
        }),
      );
      const notice = await saveInitialBalance(created.id, startedOn, balance, "항목");
      return { assetId: created.id, notice };
    },
    onSuccess: ({ assetId, notice }) => {
      setName("");
      setBalance("");
      setNote("");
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
      title="자산이나 대출 추가"
      footer={
        <SheetFooter
          formId="asset-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="asset-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <KindAndCategory
          kind={kind}
          onKind={setKind}
          category={category}
          onCategory={setCategory}
        />
        <Field label="이름" htmlFor="ast-name">
          <input
            id="ast-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === "liability" ? "주택담보대출" : "전세 보증금"}
            className="sb-input"
          />
        </Field>
        <Field
          label={
            kind === "liability"
              ? `${formatMonthShortKo(currentMonthSeoul())} 남은 금액`
              : `${formatMonthShortKo(currentMonthSeoul())} 금액`
          }
          htmlFor="ast-bal"
          optional
        >
          <MoneyInput id="ast-bal" value={balance} onChange={setBalance} />
        </Field>
        <Field label="명의" htmlFor="ast-owner">
          <OwnerSelect id="ast-owner" people={people} value={ownerId} onChange={chooseOwner} />
        </Field>
        <Field label="메모" htmlFor="ast-note" optional>
          <input
            id="ast-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={kind === "liability" ? "금리, 만기일" : "만기일"}
            className="sb-input"
          />
        </Field>
        <ExcludeCheck checked={excluded} onChange={setExcluded} />
      </form>
    </BottomSheet>
  );
}

/** Mounted per item and keeps the version it opened with, so a later change ends in a 409. */
export function EditAssetSheet({
  asset: opened,
  onClose,
  onSaved,
  onRemoved,
}: {
  asset: Asset;
  onClose: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [asset] = useState(opened);
  const [name, setName] = useState(asset.name);
  const [kind, setKind] = useState<Kind>(asset.kind);
  const [category, setCategory] = useState<Category>(
    asset.category === "loan" ? "other" : asset.category,
  );
  const [ownerId, setOwnerId] = useState(asset.owner_member_id ?? "");
  const [excluded, setExcluded] = useState(asset.inclusion_status === "excluded");
  const [note, setNote] = useState(asset.note ?? "");
  const params = {
    path: { asset_id: asset.id },
    header: { "If-Match": `"${asset.version}"` },
  };
  const onError = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });

  const saveMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/assets/{asset_id}", {
          params,
          body: {
            name: name.trim(),
            kind,
            category: kind === "liability" ? "loan" : category,
            ownership_kind: ownerId ? "individual" : "joint",
            owner_member_id: ownerId || null,
            inclusion_status: excluded ? "excluded" : "included",
            note: note.trim() || null,
            closure_ack: false,
          },
        }),
      ),
    onSuccess: () => {
      toast("저장했어요.");
      onSaved();
    },
    onError,
  });
  const deleteMutation = useWriteMutation({
    mutationFn: () => apiCall(() => apiClient.DELETE("/api/v1/assets/{asset_id}", { params })),
    onSuccess: () => {
      toast("항목을 삭제했어요.");
      onRemoved();
    },
    onError,
  });
  const archiveMutation = useWriteMutation({
    mutationFn: (endedOn: string) =>
      apiCall(() =>
        apiClient.POST("/api/v1/assets/{asset_id}/archive", {
          params,
          body: { ended_on: endedOn, closure_ack: false },
        }),
      ),
    onSuccess: (_ended, endedOn) => {
      toast(endedNotice("보유를 종료했어요", endedOn));
      onRemoved();
    },
    onError,
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={asset.kind === "liability" ? "대출 수정" : "자산 수정"}
      footer={
        <SheetFooter
          formId="asset-edit"
          submitLabel="저장"
          pending={saveMutation.isPending}
          disabled={saveMutation.disabled}
        />
      }
    >
      <form
        id="asset-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
      >
        <KindAndCategory
          kind={kind}
          onKind={setKind}
          category={category}
          onCategory={setCategory}
        />
        <Field label="이름" htmlFor="east-name">
          <input
            id="east-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </Field>
        <Field label="명의" htmlFor="east-owner">
          <OwnerSelect id="east-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </Field>
        <Field label="메모" htmlFor="east-note" optional>
          <input
            id="east-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
        <ExcludeCheck checked={excluded} onChange={setExcluded} />
      </form>
      <div className="mt-3 -ml-2.5 flex flex-wrap border-t border-[var(--border)] pt-2">
        {!asset.ended_on && (
          <ConfirmButton
            label="보유 종료"
            confirmLabel="오늘 날짜로 종료"
            pending={archiveMutation.isPending}
            disabled={archiveMutation.disabled}
            tone="neutral"
            onConfirm={() => archiveMutation.mutate(todaySeoul())}
          />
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
    </BottomSheet>
  );
}

function KindAndCategory({
  kind,
  onKind,
  category,
  onCategory,
}: {
  kind: Kind;
  onKind: (next: Kind) => void;
  category: Category;
  onCategory: (next: Category) => void;
}) {
  return (
    <>
      <Choice label="자산인지 대출인지" options={KINDS} value={kind} onChange={onKind} />
      {kind === "asset" && (
        <Choice label="분류" options={CATEGORIES} value={category} onChange={onCategory} />
      )}
    </>
  );
}
