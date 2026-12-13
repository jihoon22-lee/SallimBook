import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { AlertCircle, Home, RefreshCw } from "lucide-react";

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
      <div role="alert" className="sb-card mx-auto my-8 max-w-md space-y-4 p-6 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--danger-soft)] text-[var(--danger)]">
          <AlertCircle className="h-6 w-6" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-[var(--text)]">
            화면을 불러오는 중 문제가 생겼어요
          </h2>
          <p className="text-xs text-[var(--text-muted)]">
            잠시 후 다시 시도하거나 홈으로 이동해 주세요.
          </p>
        </div>
        <div className="flex items-center justify-center gap-2">
          <button type="button" onClick={this.handleRetry} className="sb-btn-secondary text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            다시 시도
          </button>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onGoHome();
            }}
            className="sb-btn-primary text-xs"
          >
            <Home className="h-3.5 w-3.5" />
            홈으로 이동
          </button>
        </div>
      </div>
    );
  }
}
