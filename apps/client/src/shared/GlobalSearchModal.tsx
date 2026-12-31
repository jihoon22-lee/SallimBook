import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../platform/api";
import {
  isTopModalBackHandler,
  lockBodyScroll,
  registerModalBackHandler,
} from "../platform/navigation";
import { useOnlineStatus } from "../platform/offlineCache";
import { formatDateKo } from "./format";
import { ErrorBanner } from "./Skeleton";
import { Row, Rows } from "./ui";

type Hit = components["schemas"]["SearchHit"];

const KIND_LABEL: Record<Hit["kind"], string> = {
  asset: "자산",
  account: "계좌",
  card: "카드",
  expense_plan: "지출 계획",
  insurance_policy: "보험 계약",
  insurance_case: "보험 사건",
  appliance: "가전",
  consumable: "소모품",
};

/** What kind of record it is, and enough to tell it from one with a similar name. */
function hitFacts({ kind, subtitle }: Hit) {
  // The server already names an asset "자산" or "부채".
  if (kind === "asset" && subtitle) return [subtitle];
  const when = kind === "insurance_case" && subtitle;
  return [KIND_LABEL[kind], when ? formatDateKo(when) : subtitle];
}

export function GlobalSearchModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <SearchDialog onClose={onClose} /> : null;
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const online = useOnlineStatus();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const [query, setQuery] = useState("");
  /** What is really looked up, a moment after the typing stops. */
  const [term, setTerm] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query.trim()), 180);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const close = () => onCloseRef.current();
    const unregisterBack = registerModalBackHandler(close);
    const unlockScroll = lockBodyScroll();
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 30);
    const onKeyDown = (e: KeyboardEvent) => {
      // Keys that finish a Hangul syllable belong to the input.
      if (e.isComposing || !isTopModalBackHandler(close)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      const stops = Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>("input, button:not([disabled])") ?? [],
      );
      const current = document.activeElement as HTMLElement;
      if (e.key === "Tab") {
        // Focus goes around inside the dialog.
        const [first, last] = [stops[0], stops[stops.length - 1]];
        if (stops.includes(current) && current !== (e.shiftKey ? first : last)) return;
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const list = stops.filter((el) => el.matches("input, .sb-row-open"));
        const next = list[list.indexOf(current) + (e.key === "ArrowDown" ? 1 : -1)];
        if (!next) return;
        e.preventDefault();
        next.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unregisterBack();
      unlockScroll();
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
      before?.focus?.();
    };
  }, []);

  const results = useQuery({
    queryKey: ["global-search", term],
    enabled: term.length >= 1,
    staleTime: 15_000,
    // The list stays while the next letters are looked up.
    placeholderData: keepPreviousData,
    queryFn: () =>
      apiCall(() => apiClient.GET("/api/v1/search", { params: { query: { q: term } } })),
  });
  const hits = term ? (results.data?.items ?? []) : [];

  const openHit = ({ route }: Hit) => {
    onClose();
    navigate(route.startsWith("/") && !route.startsWith("//") ? route : "/");
  };
  /** Enter opens the only result, or moves on to the list when there are several. */
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (query.trim() !== term || results.isPlaceholderData) {
      setTerm(query.trim());
      return;
    }
    const [only, another] = hits;
    if (only && !another) openHit(only);
    else panelRef.current?.querySelector<HTMLElement>(".sb-row-open")?.focus();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center sm:px-4 sm:pt-20"
      role="dialog"
      aria-modal="true"
      aria-label="전체 검색"
    >
      <button
        type="button"
        aria-label="검색 닫기"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 bg-black/45"
      />
      <div
        ref={panelRef}
        className="relative z-10 flex h-full w-full flex-col bg-[var(--surface)] pt-safe sm:h-auto sm:max-h-[70dvh] sm:max-w-xl sm:overflow-hidden sm:rounded-2xl sm:shadow-[var(--shadow-sheet)]"
      >
        <form
          role="search"
          onSubmit={submit}
          className="flex h-14 shrink-0 items-center border-b border-[var(--border)] pr-2 pl-4.5"
        >
          <Search aria-hidden className="mr-2.5 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            aria-label="전체 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="이름으로 찾기"
            className="h-full min-w-0 flex-1 bg-transparent text-base text-[var(--text)] outline-none placeholder:text-[var(--text-muted)] [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              className="sb-icon-btn"
              aria-label="검색어 지우기"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <X className="h-5 w-5" />
            </button>
          )}
          <button type="button" className="sb-btn-ghost shrink-0" onClick={onClose}>
            닫기
          </button>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4.5">
          {!term ? (
            <p className="py-4 text-[var(--text-muted)]">
              계좌, 카드, 지출, 보험, 가전과 소모품을 한 번에 찾아요.
            </p>
          ) : results.isError ? (
            <div className="py-3">
              <ErrorBanner
                message={errorMessageKo(results.error)}
                onRetry={() => void results.refetch()}
              />
            </div>
          ) : results.data ? (
            <>
              <p role="status" className={hits.length > 0 ? "sr-only" : "py-4"}>
                {hits.length > 0
                  ? `${hits.length}개를 찾았어요.`
                  : `“${results.data.query}”에 맞는 항목이 없어요.`}
              </p>
              <Rows label="검색 결과">
                {hits.map((hit) => (
                  <Row
                    key={`${hit.kind}-${hit.id}`}
                    title={hit.title}
                    sub={hitFacts(hit)}
                    onOpen={() => openHit(hit)}
                    chevron
                  />
                ))}
              </Rows>
            </>
          ) : online ? (
            <div aria-hidden className="space-y-3 py-4">
              <div className="sb-skeleton h-9" />
              <div className="sb-skeleton h-9" />
            </div>
          ) : (
            <p className="py-4 text-[var(--text-muted)]">인터넷에 연결하면 찾을 수 있어요.</p>
          )}
          <div className="pb-safe" />
        </div>
      </div>
    </div>
  );
}
