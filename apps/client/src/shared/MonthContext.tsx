import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { observeAppResume } from "../platform/appLifecycle";
import { currentMonthSeoul, shiftMonth } from "./format";

interface MonthContextValue {
  month: string;
  setMonth: (month: string) => void;
  prevMonth: () => void;
  nextMonth: () => void;
  resetMonth: () => void;
}

const MonthContext = createContext<MonthContextValue | null>(null);

export function MonthProvider({ children }: { children: ReactNode }) {
  const [month, setMonthState] = useState<string>(() => currentMonthSeoul());
  const lastCurrent = useRef(month);

  // An app left open overnight follows the new month, unless another month was chosen.
  useEffect(
    () =>
      observeAppResume(() => {
        const current = currentMonthSeoul();
        const previous = lastCurrent.current;
        lastCurrent.current = current;
        if (current !== previous) setMonthState((m) => (m === previous ? current : m));
      }),
    [],
  );

  const setMonth = useCallback((next: string) => {
    if (/^\d{4}-\d{2}$/.test(next)) setMonthState(next);
  }, []);

  const prevMonth = useCallback(() => setMonthState((m) => shiftMonth(m, -1)), []);
  const nextMonth = useCallback(() => setMonthState((m) => shiftMonth(m, 1)), []);
  const resetMonth = useCallback(() => setMonthState(currentMonthSeoul()), []);

  const value = useMemo(
    () => ({ month, setMonth, prevMonth, nextMonth, resetMonth }),
    [month, setMonth, prevMonth, nextMonth, resetMonth],
  );

  return <MonthContext.Provider value={value}>{children}</MonthContext.Provider>;
}

export function useMonth(): MonthContextValue {
  const ctx = useContext(MonthContext);
  if (!ctx) throw new Error("MonthProvider is missing");
  return ctx;
}
