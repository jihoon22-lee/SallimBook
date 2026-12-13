import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Search, ArrowRight, X } from "lucide-react";
import { apiCall, apiClient } from "../platform/api";
import {
  isTopModalBackHandler,
  lockBodyScroll,
  registerModalBackHandler,
} from "../platform/navigation";
import { Badge } from "./Skeleton";

const DOMAIN_META: Record<string, { label: string; route: (id: string) => string }> = {
  asset: { label: "자산", route: (id) => `/assets?focus=${id}` },
  account: { label: "계좌", route: (id) => `/assets?focus=${id}` },
  card: { label: "카드", route: (id) => `/living?tab=cards&focus=${id}` },
  expense_plan: { label: "지출 계획", route: (id) => `/living?tab=plans&focus=${id}` },
  insurance_policy: { label: "보험 계약", route: (id) => `/insurance?tab=policies&focus=${id}` },
  insurance_case: { label: "보험 사건", route: (id) => `/insurance/cases/${id}` },
  appliance: { label: "가전", route: (id) => `/homecare?tab=appliances&focus=${id}` },
  consumable: { label: "소모품", route: (id) => `/homecare?tab=stock&focus=${id}` },
};

export function GlobalSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query.trim()), 180);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setDebounced("");
    const prevActive = document.activeElement as HTMLElement | null;
    const closeTop = () => onCloseRef.current();
    const unlockScroll = lockBodyScroll();
    const unregisterBack = registerModalBackHandler(closeTop);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 30);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isTopModalBackHandler(closeTop)) {
          e.preventDefault();
          closeTop();
        }
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unregisterBack();
      window.clearTimeout(focusTimer);
      unlockScroll();
      window.removeEventListener("keydown", onKeyDown);
      prevActive?.focus?.();
    };
  }, [open]);

  const { data, isFetching } = useQuery({
    queryKey: ["global-search", debounced],
    enabled: open && debounced.length >= 1,
    staleTime: 15_000,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/search", {
          params: { query: { q: debounced } },
        }),
      ),
  });

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/45 px-4 pt-safe backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="전체 검색"
    >
      <button
        type="button"
        aria-label="검색 닫기"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0"
      />
      <div
        ref={panelRef}
        className="relative z-10 mt-14 w-full max-w-xl overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sheet)] sm:mt-20"
      >
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3.5">
          <Search className="h-5 w-5 shrink-0 text-[var(--accent)]" />
          <input
            ref={inputRef}
            type="search"
            aria-label="전체 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="계좌, 카드, 지출, 보험, 가전·소모품 검색..."
            className="w-full bg-transparent text-base text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="rounded-full p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[60dvh] overflow-y-auto p-2">
          {!debounced && (
            <div className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
              찾고 싶은 항목 이름을 입력해 보세요. (예: 관리비, 실손, 정수기 필터, 주거래)
            </div>
          )}

          {debounced && isFetching && !data && (
            <div className="space-y-2 p-2">
              <div className="sb-skeleton h-12 w-full" />
              <div className="sb-skeleton h-12 w-full" />
            </div>
          )}

          {debounced && data && data.items.length === 0 && (
            <div className="px-4 py-8 text-center text-sm text-[var(--text-muted)]">
              &ldquo;{debounced}&rdquo;에 맞는 항목을 찾지 못했어요.
            </div>
          )}

          {data && data.items.length > 0 && (
            <ul className="divide-y divide-[var(--border)]/60">
              {data.items.map((item) => {
                const meta = DOMAIN_META[item.kind] ?? {
                  label: item.kind,
                  route: () => item.route || "/",
                };
                const rawRoute = item.route || meta.route(item.id);
                const targetRoute =
                  rawRoute.startsWith("/") && !rawRoute.startsWith("//") ? rawRoute : "/";
                return (
                  <li key={`${item.kind}-${item.id}`}>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        navigate(targetRoute);
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-3 text-left transition-colors hover:bg-[var(--surface-subtle)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Badge tone="accent">{meta.label}</Badge>
                          <span className="truncate text-sm font-semibold text-[var(--text)]">
                            {item.title}
                          </span>
                        </div>
                        {item.subtitle && (
                          <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                            {item.subtitle}
                          </p>
                        )}
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
