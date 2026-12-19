import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./queryClient";
import { AppShell } from "./AppShell";
import { RouteErrorBoundary } from "./RouteErrorBoundary";
import { ThemeProvider } from "../shared/ThemeProvider";
import { ToastProvider } from "../shared/ToastProvider";
import { MonthProvider } from "../shared/MonthContext";
import { AuthProvider, useAuth } from "../features/auth/AuthProvider";
import { HomePage } from "../features/dashboard/HomePage";
import { ErrorBanner, PageSkeleton } from "../shared/Skeleton";
import { errorMessageKo } from "../platform/api";
import { observeAppResume } from "../platform/appLifecycle";
import { isNativeAuth, nativeAuth } from "../platform/nativeAuth";
import {
  canGoBackWithinApp,
  consumeModalBackHandler,
  registerAndroidBackHandler,
} from "../platform/navigation";

// Route-level code splitting for secondary screens
const LoginPage = lazy(() =>
  import("../features/auth/AuthPages").then((module) => ({ default: module.LoginPage })),
);
const OnboardingPage = lazy(() =>
  import("../features/auth/AuthPages").then((module) => ({ default: module.OnboardingPage })),
);
const LockedScreen = lazy(() =>
  import("../features/auth/AuthPages").then((module) => ({ default: module.LockedScreen })),
);
const AssetsPage = lazy(() =>
  import("../features/assets/AssetsPage").then((m) => ({ default: m.AssetsPage })),
);
const MoneyFlowPage = lazy(() =>
  import("../features/living/MoneyFlowPage").then((m) => ({ default: m.MoneyFlowPage })),
);
const InsurancePage = lazy(() =>
  import("../features/insurance/InsurancePage").then((m) => ({ default: m.InsurancePage })),
);
const CaseWorkspacePage = lazy(() =>
  import("../features/insurance/CaseWorkspacePage").then((m) => ({
    default: m.CaseWorkspacePage,
  })),
);
const HomecarePage = lazy(() =>
  import("../features/homecare/HomecarePage").then((m) => ({ default: m.HomecarePage })),
);
const AnnualReportPage = lazy(() =>
  import("../features/reports/AnnualReportPage").then((m) => ({ default: m.AnnualReportPage })),
);
const DataReviewPage = lazy(() =>
  import("../features/household/DataReviewPage").then((m) => ({ default: m.DataReviewPage })),
);
const MorePage = lazy(() =>
  import("../features/household/MoreAndSettingsPages").then((m) => ({ default: m.MorePage })),
);
const SettingsPage = lazy(() =>
  import("../features/household/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);
const ActivityPage = lazy(() =>
  import("../features/household/MoreAndSettingsPages").then((m) => ({ default: m.ActivityPage })),
);

function AccountsRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/assets${search}`} replace />;
}

function AppRoutes() {
  const { state, appLock, reloadSession } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(
    () =>
      registerAndroidBackHandler(() => {
        if (consumeModalBackHandler()) return true;
        if (canGoBackWithinApp(window.history.state)) {
          void navigate(-1);
          return true;
        }
        return false;
      }),
    [navigate],
  );

  useEffect(() => {
    if (state.status !== "authenticated") return;
    return observeAppResume(() => {
      if (navigator.onLine && !appLock?.locked) {
        void queryClient.refetchQueries({ type: "active" });
      }
    });
  }, [state.status, appLock?.locked]);

  useEffect(() => {
    if (!isNativeAuth() || state.status !== "authenticated") return;
    let disposed = false;
    let handle: { remove: () => Promise<void> } | undefined;
    void nativeAuth
      .onDeepLink(({ route }) => {
        if (!disposed && route && route.startsWith("/") && !route.startsWith("//")) {
          void navigate(route);
        }
      })
      .then((h) => {
        if (disposed) void h.remove();
        else handle = h;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      void handle?.remove();
    };
  }, [state.status, navigate]);

  if (state.status === "loading") {
    return (
      <div className="mx-auto max-w-2xl px-4 py-12">
        <PageSkeleton />
      </div>
    );
  }

  if (state.status === "locked") {
    return <LockedScreen />;
  }

  if (state.status === "native-unavailable") {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <ErrorBanner message="Android 앱 인증 모듈을 불러오지 못했어요. 앱을 다시 열어 주세요." />
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="mx-auto max-w-md px-4 py-16 space-y-4">
        <ErrorBanner message={errorMessageKo(state.error)} onRetry={() => void reloadSession()} />
      </div>
    );
  }

  if (state.status === "signed-out") {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/onboarding" element={<OnboardingPage />} />
        <Route path="/onboarding/connect" element={<OnboardingPage connect />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <AppShell>
      <RouteErrorBoundary
        resetKey={location.pathname}
        onGoHome={() => {
          void navigate("/");
        }}
      >
        <Suspense fallback={<PageSkeleton />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/assets" element={<AssetsPage />} />
            <Route path="/assets/compare" element={<Navigate to="/assets?tab=compare" replace />} />
            <Route
              path="/assets/months/:month"
              element={<Navigate to="/assets?tab=monthly" replace />}
            />
            <Route path="/accounts" element={<AccountsRedirect />} />
            <Route path="/accounts/*" element={<AccountsRedirect />} />

            <Route path="/living" element={<MoneyFlowPage />} />
            <Route path="/living/monthly" element={<Navigate to="/living?tab=flow" replace />} />
            <Route path="/expense-plans" element={<Navigate to="/living?tab=plans" replace />} />
            <Route
              path="/fixed-payments"
              element={<Navigate to="/living?tab=calendar" replace />}
            />
            <Route
              path="/fixed-payments/*"
              element={<Navigate to="/living?tab=calendar" replace />}
            />
            <Route path="/income" element={<Navigate to="/living?tab=income" replace />} />
            <Route path="/income/*" element={<Navigate to="/living?tab=income" replace />} />
            <Route path="/cards" element={<Navigate to="/living?tab=cards" replace />} />
            <Route path="/cards/*" element={<Navigate to="/living?tab=cards" replace />} />

            <Route path="/insurance" element={<InsurancePage />} />
            <Route
              path="/insurance/policies"
              element={<Navigate to="/insurance?tab=policies" replace />}
            />
            <Route
              path="/insurance/policies/*"
              element={<Navigate to="/insurance?tab=policies" replace />}
            />
            <Route path="/insurance/cases" element={<Navigate to="/insurance" replace />} />
            <Route path="/insurance/cases/:id" element={<CaseWorkspacePage />} />
            <Route path="/insurance/cases/:id/*" element={<CaseWorkspacePage />} />
            <Route
              path="/insurance/payouts"
              element={<Navigate to="/insurance?tab=payouts" replace />}
            />

            <Route path="/homecare" element={<HomecarePage />} />
            <Route
              path="/appliances"
              element={<Navigate to="/homecare?tab=appliances" replace />}
            />
            <Route
              path="/appliances/*"
              element={<Navigate to="/homecare?tab=appliances" replace />}
            />
            <Route path="/consumables" element={<Navigate to="/homecare?tab=stock" replace />} />
            <Route path="/consumables/*" element={<Navigate to="/homecare?tab=stock" replace />} />
            <Route path="/purchase-plan" element={<Navigate to="/homecare?tab=orders" replace />} />
            <Route
              path="/consumable-orders"
              element={<Navigate to="/homecare?tab=orders" replace />}
            />
            <Route
              path="/consumable-orders/*"
              element={<Navigate to="/homecare?tab=orders" replace />}
            />

            <Route path="/reports/annual" element={<AnnualReportPage />} />
            <Route path="/more/review" element={<DataReviewPage />} />
            <Route path="/more" element={<MorePage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/settings/*" element={<SettingsPage />} />
            <Route path="/exports" element={<Navigate to="/settings" replace />} />
            <Route path="/activity" element={<ActivityPage />} />

            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path="/onboarding/*" element={<Navigate to="/" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </RouteErrorBoundary>
    </AppShell>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <MonthProvider>
              <Suspense fallback={<PageSkeleton />}>
                <AppRoutes />
              </Suspense>
            </MonthProvider>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
