import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useState, useEffect } from "react";
import { type components } from "@sallimbook/api-client";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { invalidateHomecare } from "../../shared/invalidations";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, Tv, FileText, Pencil, Trash2 } from "lucide-react";
import { formatDateKo } from "../../shared/format";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";

export function AppliancesTab({ focusId }: { focusId: string | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<components["schemas"]["ApplianceResponse"] | null>(
    null,
  );
  const [docApp, setDocApp] = useState<components["schemas"]["ApplianceResponse"] | null>(null);

  const [name, setName] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [location, setLocation] = useState("");
  const [warrantyUntil, setWarrantyUntil] = useState("");

  const query = useQuery({
    queryKey: ["homecare", "appliances"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/appliances", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });

  const createMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/appliances", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            name: name.trim(),
            manufacturer: manufacturer.trim() || null,
            location: location.trim() || null,
            warranty_until: warrantyUntil || null,
          },
        }),
      ),
    onSuccess: () => {
      setName("");
      setManufacturer("");
      setLocation("");
      setWarrantyUntil("");
      setCreateOpen(false);
      toast("가전을 등록했어요.");
      void invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          가전 추가
        </button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Tv className="h-6 w-6" />}
          title="등록된 가전이 없어요"
          description="냉장고, 건조기, 정수기, 에어컨 등을 등록하고 구매 영수증과 보증 기간을 보관해 보세요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((app) => (
            <article
              key={app.id}
              className={`sb-card p-4 flex items-start justify-between gap-3 ${
                focusId === app.id ? "ring-2 ring-[var(--accent)] border-[var(--accent)]" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  {app.location && <Badge tone="neutral">{app.location}</Badge>}
                  {app.warranty_status === "expired" && <Badge tone="neutral">보증 만료</Badge>}
                  {app.warranty_status === "active" && <Badge tone="positive">보증 유효</Badge>}
                </div>
                <h3 className="mt-1.5 truncate text-base font-bold text-[var(--text)]">
                  {app.name}
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  {[app.manufacturer, app.model].filter(Boolean).join(" · ") || "제조사 미입력"}
                  {app.warranty_until ? ` · 보증 ~${formatDateKo(app.warranty_until)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDocApp(app)}
                  className="sb-btn-secondary !min-h-8 !px-2.5 text-xs shrink-0"
                >
                  <FileText className="h-3.5 w-3.5" /> 서류
                </button>
                <button
                  type="button"
                  onClick={() => setEditingApp(app)}
                  aria-label={`${app.name} 수정`}
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <EditApplianceSheet
        item={editingApp}
        onClose={() => setEditingApp(null)}
        onSaved={() => {
          setEditingApp(null);
          void invalidateHomecare(qc);
        }}
      />

      <BottomSheet
        open={Boolean(docApp)}
        onClose={() => setDocApp(null)}
        title={docApp ? `${docApp.name} 영수증·설명서` : "가전 서류"}
      >
        {docApp && (
          <DocumentSection targetKind="appliance" targetId={docApp.id} title="첨부 서류" compact />
        )}
      </BottomSheet>

      <BottomSheet open={createOpen} onClose={() => setCreateOpen(false)} title="새 가전 추가">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label
              htmlFor="app-name"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              가전 이름 *
            </label>
            <input
              id="app-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 거실 공기청정기, 주방 정수기"
              className="sb-input"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="app-mfr"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                제조사
              </label>
              <input
                id="app-mfr"
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                placeholder="LG전자, 삼성"
                className="sb-input"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="app-loc"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                설치 위치
              </label>
              <input
                id="app-loc"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="거실, 주방"
                className="sb-input"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="app-war" className="text-xs font-semibold text-[var(--text-secondary)]">
              무상 보증 만료일 (선택)
            </label>
            <input
              id="app-war"
              type="date"
              value={warrantyUntil}
              onChange={(e) => setWarrantyUntil(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={createMutation.disabled} className="sb-btn-primary">
              저장
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}

function EditApplianceSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["ApplianceResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [location, setLocation] = useState("");
  const [warrantyUntil, setWarrantyUntil] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!item) return;
    setName(item.name);
    setManufacturer(item.manufacturer ?? "");
    setModel(item.model ?? "");
    setLocation(item.location ?? "");
    setWarrantyUntil(item.warranty_until ?? "");
    setConfirmDelete(false);
  }, [item]);

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing appliance");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/appliances/{appliance_id}", {
          params: {
            path: { appliance_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
          body: {
            name: name.trim(),
            manufacturer: manufacturer.trim() || null,
            model: model.trim() || null,
            location: location.trim() || null,
            warranty_until: warrantyUntil || null,
          },
        }),
      );
    },
    onSuccess: () => {
      toast("가전 정보를 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing appliance");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/appliances/{appliance_id}", {
          params: {
            path: { appliance_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("가전을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet open={Boolean(item)} onClose={onClose} title="가전 정보 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="eapp-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            가전 이름 *
          </label>
          <input
            id="eapp-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eapp-mfr"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              제조사
            </label>
            <input
              id="eapp-mfr"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eapp-mod"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              모델명
            </label>
            <input
              id="eapp-mod"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eapp-loc"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              설치 위치
            </label>
            <input
              id="eapp-loc"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eapp-war"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              보증 만료일
            </label>
            <input
              id="eapp-war"
              type="date"
              value={warrantyUntil}
              onChange={(e) => setWarrantyUntil(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.disabled}
              onClick={() => deleteMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              정말 삭제
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 삭제
            </button>
          )}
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
