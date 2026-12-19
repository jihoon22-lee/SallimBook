import { saveInitialBalance } from "./initialBalance";
import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople, OwnerSelect } from "../../shared/OwnerFilterBar";
import { useState, useEffect } from "react";
import { type components } from "@sallimbook/api-client";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { todaySeoul, sanitizeKrwInput, formatKrwInputDisplay } from "../../shared/format";
import { BottomSheet } from "../../shared/BottomSheet";
import { Trash2, Archive } from "lucide-react";

export function CreateAssetSheet({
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
  const [kind, setKind] = useState<"asset" | "liability">("asset");
  const [category, setCategory] =
    useState<components["schemas"]["AssetCreate"]["category"]>("real_estate");
  const [ownerId, setOwnerId] = useState("");
  const [initialBalance, setInitialBalance] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [note, setNote] = useState("");

  const selectedPerson = people?.find((p) => p.id === ownerId);
  useEffect(() => {
    if (selectedPerson) setExcluded(selectedPerson.relation === "parent");
    else setExcluded(false);
  }, [selectedPerson]);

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
      return saveInitialBalance(created.id, startedOn, initialBalance, "항목");
    },
    onSuccess: (notice) => {
      setName("");
      setInitialBalance("");
      setNote("");
      toast(notice);
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="부동산·대출·기타 자산 추가">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setKind("asset")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "asset"
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            자산
          </button>
          <button
            type="button"
            onClick={() => setKind("liability")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "liability"
                ? "bg-[var(--danger)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            부채·대출
          </button>
        </div>

        <div className="space-y-1">
          <label htmlFor="ast-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            이름 *
          </label>
          <input
            id="ast-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={kind === "liability" ? "예: 주택담보대출" : "예: 전세 보증금, 자가 아파트"}
            className="sb-input"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          {kind === "asset" ? (
            <div className="space-y-1">
              <label
                htmlFor="ast-cat"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                분류
              </label>
              <select
                id="ast-cat"
                value={category}
                onChange={(e) =>
                  setCategory(e.target.value as components["schemas"]["AssetCreate"]["category"])
                }
                className="sb-input"
              >
                <option value="real_estate">부동산</option>
                <option value="deposit">보증금·전세</option>
                <option value="financial">금융·현금</option>
                <option value="other">기타</option>
              </select>
            </div>
          ) : (
            <div className="space-y-1">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">분류</span>
              <div className="sb-input flex items-center text-[var(--text-muted)]">대출·부채</div>
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="ast-bal" className="text-xs font-semibold text-[var(--text-secondary)]">
              현재 금액 (원 · 선택) · {todaySeoul().slice(0, 7)}
            </label>
            <input
              id="ast-bal"
              inputMode="numeric"
              value={formatKrwInputDisplay(initialBalance)}
              onChange={(e) => setInitialBalance(sanitizeKrwInput(e.target.value))}
              placeholder={kind === "liability" ? "예: 200,000,000" : "예: 500,000,000"}
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="ast-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            소유자 (명의)
          </label>
          <OwnerSelect id="ast-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        <div className="space-y-1">
          <label htmlFor="ast-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="ast-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="만기일, 금리 등 참고 사항"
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

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function EditAssetSheet({
  asset,
  onClose,
  onSaved,
}: {
  asset: components["schemas"]["AssetResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"asset" | "liability">("asset");
  const [category, setCategory] =
    useState<components["schemas"]["AssetCreate"]["category"]>("real_estate");
  const [ownerId, setOwnerId] = useState("");
  const [excluded, setExcluded] = useState(false);
  const [note, setNote] = useState("");
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);

  useEffect(() => {
    if (!asset) return;
    setName(asset.name);
    setKind(asset.kind);
    setCategory(asset.category);
    setOwnerId(asset.owner_member_id ?? "");
    setExcluded(asset.inclusion_status === "excluded");
    setNote(asset.note ?? "");
    setConfirmAction(null);
  }, [asset]);

  const saveMutation = useWriteMutation({
    mutationFn: async () => {
      if (!asset) return;
      await apiCall(() =>
        apiClient.PATCH("/api/v1/assets/{asset_id}", {
          params: {
            path: { asset_id: asset.id },
            header: { "If-Match": `"${asset.version}"` },
          },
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
      );
    },
    onSuccess: () => {
      toast("자산 정보를 저장했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: async () => {
      if (!asset) return;
      await apiCall(() =>
        apiClient.DELETE("/api/v1/assets/{asset_id}", {
          params: {
            path: { asset_id: asset.id },
            header: { "If-Match": `"${asset.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("항목을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const archiveMutation = useWriteMutation({
    mutationFn: async () => {
      if (!asset) return;
      await apiCall(() =>
        apiClient.POST("/api/v1/assets/{asset_id}/archive", {
          params: {
            path: { asset_id: asset.id },
            header: { "If-Match": `"${asset.version}"` },
          },
          body: { ended_on: todaySeoul(), closure_ack: false },
        }),
      );
    },
    onSuccess: () => {
      toast("항목을 사용 종료(보관) 처리했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!asset) return null;

  return (
    <BottomSheet open={Boolean(asset)} onClose={onClose} title="자산·부채 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setKind("asset")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "asset"
                ? "bg-[var(--accent)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            자산
          </button>
          <button
            type="button"
            onClick={() => setKind("liability")}
            className={`rounded-xl py-2.5 text-sm font-semibold ${
              kind === "liability"
                ? "bg-[var(--danger)] text-white"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--text-secondary)]"
            }`}
          >
            부채·대출
          </button>
        </div>

        <div className="space-y-1">
          <label htmlFor="east-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            이름 *
          </label>
          <input
            id="east-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>

        {kind === "asset" && (
          <div className="space-y-1">
            <label
              htmlFor="east-cat"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              분류
            </label>
            <select
              id="east-cat"
              value={category}
              onChange={(e) =>
                setCategory(e.target.value as components["schemas"]["AssetCreate"]["category"])
              }
              className="sb-input"
            >
              <option value="real_estate">부동산</option>
              <option value="deposit">보증금·전세</option>
              <option value="financial">금융·현금</option>
              <option value="other">기타</option>
            </select>
          </div>
        )}

        <div className="space-y-1">
          <label
            htmlFor="east-owner"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            소유자 (명의)
          </label>
          <OwnerSelect id="east-owner" people={people} value={ownerId} onChange={setOwnerId} />
        </div>

        <div className="space-y-1">
          <label htmlFor="east-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="east-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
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
                disabled={archiveMutation.disabled}
                onClick={() => archiveMutation.mutate()}
                className="sb-btn-secondary !min-h-9 !px-3 text-xs text-[var(--warning)]"
              >
                {archiveMutation.isPending ? "처리 중..." : "사용 종료 확인"}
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
