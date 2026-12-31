import { isRouteErrorResponse, useRouteError } from "react-router";

export function RouteError() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : "화면을 불러오는 중 예상치 못한 문제가 생겼어요.";

  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-[var(--bg)] px-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-bold">화면을 열지 못했어요</h1>
        <p className="mt-1 text-[var(--text-muted)]">{detail}</p>
        <button
          type="button"
          onClick={() => window.location.assign("/")}
          className="sb-btn-primary mt-5"
        >
          홈으로 돌아가기
        </button>
      </div>
    </div>
  );
}
