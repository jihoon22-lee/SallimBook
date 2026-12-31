import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface RouteErrorBoundaryProps {
  resetKey: string;
  onGoHome: () => void;
  children: ReactNode;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
}

/** Isolates unexpected render or lazy-chunk failures to the current route. */
export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  override state: RouteErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): RouteErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidUpdate(prevProps: RouteErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error UI is shown to the user; avoid logging potentially sensitive component state.
  }

  private readonly handleRetry = () => {
    this.setState({ hasError: false });
  };

  override render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div role="alert" className="mx-auto max-w-md px-6 py-20 text-center">
        <h2 className="text-lg font-bold">화면을 불러오는 중 문제가 생겼어요</h2>
        <p className="mt-1 text-[var(--text-muted)]">
          잠시 후 다시 시도하거나 홈으로 이동해 주세요.
        </p>
        <div className="mt-5 flex justify-center gap-2">
          <button type="button" onClick={this.handleRetry} className="sb-btn-primary">
            다시 시도
          </button>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onGoHome();
            }}
            className="sb-btn-secondary"
          >
            홈으로 이동
          </button>
        </div>
      </div>
    );
  }
}
