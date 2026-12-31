import { useMemo } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { ActivityRows } from "../../shared/ActivityRows";
import { formatDayKo, todaySeoul } from "../../shared/format";
import { useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { EmptyState, ErrorBanner, ListSkeleton } from "../../shared/Skeleton";
import { PageHeader, Row, Rows, Section } from "../../shared/ui";

const PLACES = [
  { to: "/homecare", title: "가전·소모품", sub: "교체할 때, 재고, 구매, 보증 기간" },
  { to: "/reports/annual", title: "연간 리포트", sub: "한 해 순자산과 수입, 의료비" },
  { to: "/activity", title: "최근 활동", sub: "둘이 등록하고 고친 기록" },
  { to: "/more/review", title: "데이터 점검", sub: "오래된 금액, 겹친 등록, 끊긴 결제수단" },
  { to: "/settings", title: "설정", sub: "가족, 화면 색, 잠금과 알림, 로그인 기기, 자료 내려받기" },
];

export function MorePage() {
  return (
    <>
      <PageHeader title="더보기" />
      <div className="sb-card mt-1 px-4.5 py-1">
        <Rows>
          {PLACES.map((place) => (
            <Row key={place.to} to={place.to} title={place.title} sub={place.sub} chevron />
          ))}
        </Rows>
      </div>
    </>
  );
}

const seoulDay = (iso: string) => todaySeoul(new Date(iso));

export function ActivityPage() {
  const { data: people } = useHouseholdPeople();
  const query = useInfiniteQuery({
    queryKey: ["activity", "pages"],
    queryFn: ({ pageParam }) =>
      apiCall(() =>
        apiClient.GET("/api/v1/activity-events", {
          params: { query: { cursor: pageParam, limit: 40 } },
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor,
  });

  const pages = query.data?.pages;
  const days = useMemo(() => {
    const byDay = new Map<string, components["schemas"]["ActivityEventResponse"][]>();
    for (const event of pages?.flatMap((page) => page.items) ?? []) {
      const day = seoulDay(event.occurred_at);
      const events = byDay.get(day);
      if (events) events.push(event);
      else byDay.set(day, [event]);
    }
    return [...byDay];
  }, [pages]);
  const today = todaySeoul();

  return (
    <>
      <PageHeader title="최근 활동" back="/more" />
      <div className="space-y-3.5 pt-1">
        {query.isError && (
          <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
        )}
        {!pages ? (
          !query.isError && <ListSkeleton />
        ) : days.length === 0 ? (
          <EmptyState title="아직 기록된 활동이 없어요" />
        ) : (
          days.map(([day, events]) => (
            <Section key={day} title={day === today ? "오늘" : formatDayKo(day, today)}>
              <ActivityRows events={events} people={people} clock />
            </Section>
          ))
        )}
        {query.hasNextPage && (
          <button
            type="button"
            className="sb-btn-secondary w-full"
            disabled={query.isFetching}
            onClick={() => void query.fetchNextPage()}
          >
            {query.isFetchingNextPage ? "불러오는 중..." : "이전 활동 더 보기"}
          </button>
        )}
      </div>
    </>
  );
}
