import { useAuth } from "../auth/AuthProvider";
import { Search, Wrench, BarChart3, Clock, Settings, ArrowRight } from "lucide-react";
import { Link } from "react-router";
import { useHouseholdPeople, personLabel } from "../../shared/OwnerFilterBar";
import { useQuery } from "@tanstack/react-query";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { PageSkeleton, ErrorBanner } from "../../shared/Skeleton";
import { formatActivityLabel, formatRelativeKo } from "../../shared/format";

export function MorePage() {
  const { member } = useAuth();
  const tiles = [
    {
      to: "/more/review",
      title: "가계 데이터 점검",
      desc: "금액 업데이트, 중복 등록·주문 가능성, 결제수단 확인",
      icon: Search,
    },
    {
      to: "/homecare",
      title: "가전·소모품",
      desc: "원탭 교체 기록, 재고, 구매 계획, 보증 만료 관리",
      icon: Wrench,
    },
    {
      to: "/reports/annual",
      title: "연간 가계 리포트",
      desc: "연간 순자산 증감, 수입·상여, 의료비 보험 회수율 요약",
      icon: BarChart3,
    },
    {
      to: "/activity",
      title: "우리 집 최근 활동",
      desc: "부부가 최근에 등록·수정한 살림 기록 한눈에 보기",
      icon: Clock,
    },
    {
      to: "/settings",
      title: "설정·가족·내보내기",
      desc: "가족 구성원, 테마, 앱 잠금, 패스키, 자료 내보내기",
      icon: Settings,
    },
  ];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">생활·설정</h1>
        <p className="text-xs text-[var(--text-muted)]">
          {member ? `${member.display_name}님` : "우리 집"} 생활 관리와 가계 설정을 모아 두었어요.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {tiles.map((t) => {
          const TileIcon = t.icon;
          return (
            <Link
              key={t.to}
              to={t.to}
              className="sb-card p-5 flex items-center justify-between gap-4 transition-all hover:border-[var(--accent)]/60"
            >
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
                  <TileIcon className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-bold text-[var(--text)]">{t.title}</h2>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">{t.desc}</p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
            </Link>
          );
        })}
      </div>
    </div>
  );
}

export function ActivityPage() {
  const { data: people } = useHouseholdPeople();
  const query = useQuery({
    queryKey: ["activity"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/activity-events", {
            params: { query: { cursor, limit: 60 } },
          }),
        ),
      ),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">
          우리 집 최근 활동
        </h1>
        <p className="text-xs text-[var(--text-muted)]">
          부부가 최근에 등록하거나 수정한 살림 기록을 시간순으로 보여드려요.
        </p>
      </div>

      <div className="sb-card divide-y divide-[var(--border)]/70">
        {items.length === 0 ? (
          <p className="p-8 text-center text-sm text-[var(--text-muted)]">
            아직 기록된 활동이 없어요.
          </p>
        ) : (
          items.map((ev) => (
            <div key={ev.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-semibold text-[var(--text)]">
                  {formatActivityLabel(ev.entity_type, ev.action, ev.target_name)}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {personLabel(people, ev.actor_member_id, "individual")}
                </p>
              </div>
              <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                {formatRelativeKo(ev.occurred_at)}
              </span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
