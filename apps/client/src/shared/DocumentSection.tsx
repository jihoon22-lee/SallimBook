import { allPages } from "./pages";
import { useRef, useState } from "react";
import { useWriteMutation } from "./useWriteMutation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { Camera, FileText, Upload, Download, Trash2, Image as ImageIcon } from "lucide-react";
import {
  apiCall,
  apiClient,
  downloadAuthenticatedFile,
  errorMessageKo,
  newIdempotencyKey,
  uploadDocumentContent,
} from "../platform/api";
import { isNativeAuth, nativeAuth } from "../platform/nativeAuth";
import { formatBytes, formatDateKo } from "./format";
import { useToast } from "./ToastProvider";

export type DocumentTargetKind = components["schemas"]["DocumentTarget"]["kind"];

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error("보안 연결(HTTPS)에서만 파일 해시를 계산할 수 있어요.");
  }
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function DocumentSection({
  targetKind,
  targetId,
  title = "첨부 서류",
  compact = false,
}: {
  targetKind: DocumentTargetKind;
  targetId: string;
  title?: string;
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const queryKey = ["documents", targetKind, targetId] as const;

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/documents", {
            params: { query: { cursor, target_kind: targetKind, target_id: targetId, limit: 50 } },
          }),
        ),
      ),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: async (doc: components["schemas"]["DocumentResponse"]) =>
      apiCall(() =>
        apiClient.POST("/api/v1/documents/{document_id}/delete", {
          params: {
            path: { document_id: doc.id },
            header: { "If-Match": `"${doc.version}"`, "Idempotency-Key": newIdempotencyKey() },
          },
          body: { reason: "사용자 삭제" },
        }),
      ),
    onSuccess: () => {
      setConfirmDeleteId(null);
      void qc.invalidateQueries({ queryKey });
      void qc.invalidateQueries({ queryKey: ["activity"] });
      toast("첨부 파일을 삭제했어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    const allowedTypes = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
    const lowerName = file.name.toLowerCase();
    const mime =
      file.type ||
      (lowerName.endsWith(".pdf")
        ? "application/pdf"
        : lowerName.endsWith(".png")
          ? "image/png"
          : lowerName.endsWith(".webp")
            ? "image/webp"
            : lowerName.endsWith(".jpg") || lowerName.endsWith(".jpeg")
              ? "image/jpeg"
              : "");
    if (!allowedTypes.includes(mime)) {
      toast({
        message: "PDF, JPG, PNG, WebP 파일만 올릴 수 있어요.",
        tone: "error",
      });
      return;
    }
    const maxBytes = mime === "application/pdf" ? 50 * 1024 * 1024 : 15 * 1024 * 1024;
    if (file.size > maxBytes) {
      toast({
        message:
          mime === "application/pdf"
            ? "PDF는 50MB 이하로 올려 주세요."
            : "이미지는 15MB 이하로 올려 주세요.",
        tone: "error",
      });
      return;
    }

    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const checksum = await sha256Hex(buf);
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/documents", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            original_name: file.name,
            mime_type: mime as "application/pdf" | "image/jpeg" | "image/png" | "image/webp",
            size_bytes: buf.byteLength,
            checksum_sha256: checksum,
            contains_no_card_data: true,
            target: { kind: targetKind, id: targetId },
          },
        }),
      );
      await uploadDocumentContent(created.id, created.version, buf);
      await qc.invalidateQueries({ queryKey });
      void qc.invalidateQueries({ queryKey: ["activity"] });
      toast("서류를 안전하게 첨부했어요.");
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
      if (cameraRef.current) cameraRef.current.value = "";
    }
  };

  const handleDownload = async (doc: components["schemas"]["DocumentResponse"]) => {
    try {
      const saved = await downloadAuthenticatedFile(`/api/v1/documents/${doc.id}/download`, {
        method: "GET",
        filename: doc.original_name,
        mimeType: doc.mime_type,
      });
      if (saved.native && saved.uri) {
        const uri = saved.uri;
        toast({
          message: `Downloads/SallimBook/${saved.filename}에 저장했어요.`,
          actionLabel: "열기",
          onAction: () => {
            void nativeAuth.openDownloadedFile(uri, saved.mimeType).catch(() => {
              void nativeAuth.shareDownloadedFile(uri, saved.mimeType).catch(() => {});
            });
          },
        });
      }
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    }
  };

  const docs = (data?.items ?? []).filter((d) => d.state === "ready" || d.state === "pending");

  return (
    <div className={compact ? "space-y-2.5" : "sb-card p-4 space-y-3"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-[var(--accent)]" />
          <h4 className="text-sm font-bold text-[var(--text)]">
            {title} {docs.length > 0 ? `(${docs.length})` : ""}
          </h4>
        </div>
        <div className="flex items-center gap-1.5">
          {isNativeAuth() && (
            <>
              <button
                type="button"
                disabled={uploading}
                onClick={() => cameraRef.current?.click()}
                className="sb-btn-secondary !min-h-8 !px-2.5 !py-1 text-xs"
              >
                <Camera className="h-3.5 w-3.5" />
                촬영
              </button>
              <input
                ref={cameraRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                className="hidden"
                onChange={(e) => void handleFileChange(e.target.files?.[0])}
              />
            </>
          )}
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
            className="sb-btn-secondary !min-h-8 !px-3 !py-1 text-xs"
          >
            <Upload className="h-3.5 w-3.5" />
            {uploading ? "올리는 중..." : "파일 첨부"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".pdf,image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={(e) => void handleFileChange(e.target.files?.[0])}
          />
        </div>
      </div>

      {isLoading ? (
        <div className="sb-skeleton h-10 w-full" />
      ) : docs.length === 0 ? (
        <p className="text-xs text-[var(--text-muted)]">
          영수증·약관·진단서를 올려 두세요. (PDF 최대 50MB, 이미지 15MB)
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border)]/70">
          {docs.map((doc) => (
            <li key={doc.id} className="flex items-center justify-between gap-2 py-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {doc.mime_type === "application/pdf" ? (
                  <FileText className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                ) : (
                  <ImageIcon className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-[var(--text)]">
                    {doc.original_name}
                  </p>
                  <p className="text-xs text-[var(--text-muted)] tabular-nums">
                    {formatBytes(doc.size_bytes)} · {formatDateKo(doc.created_at)}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {doc.state === "ready" && (
                  <button
                    type="button"
                    aria-label={`${doc.original_name} 내려받기`}
                    onClick={() => void handleDownload(doc)}
                    className="rounded-lg p-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                  >
                    <Download className="h-4 w-4" />
                  </button>
                )}
                {confirmDeleteId === doc.id ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={deleteMutation.disabled}
                      onClick={() => deleteMutation.mutate(doc)}
                      className="rounded-lg bg-[var(--danger)] px-2 py-1 text-xs font-semibold text-white"
                    >
                      삭제
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-lg border border-[var(--border)] px-2 py-1 text-xs text-[var(--text-secondary)]"
                    >
                      취소
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label={`${doc.original_name} 삭제`}
                    disabled={deleteMutation.disabled}
                    onClick={() => setConfirmDeleteId(doc.id)}
                    className="rounded-lg p-2 text-[var(--danger)] hover:bg-[var(--danger-soft)]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
