import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { Camera, FileText, Image as ImageIcon, Plus, Trash2 } from "lucide-react";
import {
  apiCall,
  apiClient,
  downloadAuthenticatedFile,
  errorMessageKo,
  newIdempotencyKey,
  uploadDocumentContent,
} from "../platform/api";
import { isNativeAuth, nativeAuth } from "../platform/nativeAuth";
import { useOnlineStatus } from "../platform/offlineCache";
import { documentType, HEAD_BYTES } from "./documentType";
import { formatBytes, formatDateKo } from "./format";
import { allPages } from "./pages";
import { ErrorBanner } from "./Skeleton";
import { useToast } from "./ToastProvider";
import { ConfirmButton, Row, Rows, Section, Status } from "./ui";
import { useWriteMutation } from "./useWriteMutation";

type Document = components["schemas"]["DocumentResponse"];
export type DocumentTargetKind = components["schemas"]["DocumentTarget"]["kind"];

const PDF_BYTES = 50 * 1024 * 1024;
const IMAGE_BYTES = 15 * 1024 * 1024;

/** What is worth keeping for each kind of record. */
const EXAMPLES: Partial<Record<DocumentTargetKind, string>> = {
  appliance: "영수증이나 설명서를",
  policy: "보험 증권이나 약관을",
  case: "영수증이나 진단서를",
};

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new Error("보안 연결(HTTPS)에서만 파일 해시를 계산할 수 있어요.");
  }
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Reads a picked file, or says why it cannot be kept. */
async function readUpload(file: File) {
  const mime = documentType(new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer()));
  if (!mime) throw new Error("PDF나 사진 파일만 올릴 수 있어요. (JPG, PNG, WebP, HEIC)");
  const pdf = mime === "application/pdf";
  if (file.size > (pdf ? PDF_BYTES : IMAGE_BYTES)) {
    throw new Error(pdf ? "PDF는 50MB까지 올릴 수 있어요." : "사진은 15MB까지 올릴 수 있어요.");
  }
  return { mime, buf: await file.arrayBuffer() };
}

/** The camera app gives a photo a name nobody can read. */
function photoName(): string {
  const now = new Date().toLocaleString("sv-SE", { timeZone: "Asia/Seoul" });
  return `촬영 ${now.slice(0, 16).replace(":", "")}.jpg`;
}

/** Receipts, manuals and other papers kept with one record. */
export function DocumentSection({
  targetKind,
  targetId,
  title = "서류",
  compact = false,
}: {
  targetKind: DocumentTargetKind;
  targetId: string;
  title?: string;
  /** Inside a sheet, without a surface of its own. */
  compact?: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const online = useOnlineStatus();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const queryKey = ["documents", targetKind, targetId] as const;
  const query = useQuery({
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
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey }),
      qc.invalidateQueries({ queryKey: ["activity"] }),
    ]);

  const upload = useWriteMutation({
    mutationFn: async ({ file, name }: { file: File; name: string }) => {
      const { mime, buf } = await readUpload(file);
      const checksum = await sha256Hex(buf);
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/documents", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            original_name: name,
            mime_type: mime,
            size_bytes: buf.byteLength,
            checksum_sha256: checksum,
            contains_no_card_data: true,
            target: { kind: targetKind, id: targetId },
          },
        }),
      );
      await uploadDocumentContent(created.id, created.version, buf);
    },
    onSuccess: async () => {
      await refresh();
      toast("서류를 첨부했어요.");
    },
    onError: (err) => {
      toast({ message: errorMessageKo(err), tone: "error" });
      void refresh();
    },
  });

  const onPicked = (input: HTMLInputElement, name?: string) => {
    const file = input.files?.[0];
    // The same file can be picked again after an error.
    input.value = "";
    if (file) upload.mutate({ file, name: name ?? file.name });
  };

  const remove = useWriteMutation({
    mutationFn: (doc: Document) =>
      apiCall(() =>
        apiClient.POST("/api/v1/documents/{document_id}/delete", {
          params: {
            path: { document_id: doc.id },
            header: { "If-Match": `"${doc.version}"`, "Idempotency-Key": newIdempotencyKey() },
          },
          body: { reason: "사용자 삭제" },
        }),
      ),
    onSuccess: async () => {
      await refresh();
      toast("첨부 파일을 삭제했어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const download = async (doc: Document) => {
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

  const docs = (query.data?.items ?? []).filter(
    (d) => d.state === "ready" || d.state === "pending",
  );

  const actions = (
    <div className="-my-2 -mr-2.5 flex items-center">
      {isNativeAuth() && (
        <>
          <button
            type="button"
            disabled={upload.disabled}
            onClick={() => cameraRef.current?.click()}
            className="sb-btn-ghost text-[var(--accent-text)]"
          >
            <Camera className="h-5 w-5" />
            촬영
          </button>
          <input
            ref={cameraRef}
            type="file"
            // Capacitor opens the camera for exactly this type; any other list opens the file picker.
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => onPicked(e.currentTarget, photoName())}
          />
        </>
      )}
      <button
        type="button"
        disabled={upload.disabled}
        onClick={() => fileRef.current?.click()}
        className="sb-btn-ghost text-[var(--accent-text)]"
      >
        {!upload.isPending && <Plus className="h-5 w-5" />}
        {upload.isPending ? "올리는 중..." : "파일 첨부"}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        className="hidden"
        onChange={(e) => onPicked(e.currentTarget)}
      />
    </div>
  );

  const list =
    docs.length > 0 ? (
      <Rows label={title}>
        {docs.map((doc) => (
          <DocumentRow
            key={doc.id}
            doc={doc}
            onDownload={() => void download(doc)}
            onDelete={() => remove.mutate(doc)}
            deleting={remove.isPending && remove.variables.id === doc.id}
            disabled={remove.disabled}
          />
        ))}
      </Rows>
    ) : query.isError ? (
      <div className={compact ? "" : "pb-3"}>
        <ErrorBanner message="서류를 불러오지 못했어요." onRetry={() => void query.refetch()} />
      </div>
    ) : query.data ? (
      <p className="pb-1 text-xs text-[var(--text-muted)]">
        {EXAMPLES[targetKind] ?? "관련 서류를"} 사진이나 PDF로 첨부해 두세요.
      </p>
    ) : online ? (
      <div aria-hidden className="sb-skeleton mb-1 h-5 w-56" />
    ) : (
      <p className="pb-1 text-xs text-[var(--text-muted)]">연결하면 볼 수 있어요.</p>
    );

  if (!compact)
    return (
      <Section title={title} aside={actions}>
        {list}
      </Section>
    );
  return (
    <section>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <h3 className="font-semibold text-[var(--text)]">{title}</h3>
        {actions}
      </div>
      {list}
    </section>
  );
}

function DocumentRow({
  doc,
  onDownload,
  onDelete,
  deleting,
  disabled,
}: {
  doc: Document;
  onDownload: () => void;
  onDelete: () => void;
  deleting: boolean;
  disabled: boolean;
}) {
  const Icon = doc.mime_type === "application/pdf" ? FileText : ImageIcon;
  const ready = doc.state === "ready";
  return (
    <Row
      lead={<Icon aria-hidden className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />}
      title={doc.original_name}
      openLabel={`${doc.original_name} 내려받기`}
      onOpen={ready ? onDownload : undefined}
      sub={[
        ready ? formatDateKo(doc.created_at) : <Status tone="warning">올리다 멈췄어요</Status>,
        formatBytes(doc.size_bytes),
      ]}
      end={
        <div className="sb-above -mr-2.5 shrink-0 has-[.sb-btn-danger]:mr-0">
          <ConfirmButton
            label={
              <>
                <Trash2 aria-hidden className="mx-0.5 h-5 w-5 text-[var(--text-muted)]" />
                <span className="sr-only">{doc.original_name} 삭제</span>
              </>
            }
            confirmLabel="정말 삭제"
            pendingLabel="삭제 중..."
            pending={deleting}
            disabled={disabled}
            onConfirm={onDelete}
          />
        </div>
      }
    />
  );
}
