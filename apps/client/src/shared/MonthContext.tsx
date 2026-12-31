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
  /** Holds the month on screen until the returned function is called. */
  keepMonth: () => () => void;
}

const MonthContext = createContext<MonthContextValue | null>(null);

export function MonthProvider({ children }: { children: ReactNode }) {
  const [month, setMonthState] = useState<string>(() => currentMonthSeoul());
  const lastCurrent = useRef(month);
  const writers = useRef(0);

  // An app left open overnight follows the new month, unless another month was chosen or something
  // is being written: then it follows the next time the app comes back with nothing open.
  useEffect(
    () =>
      observeAppResume(() => {
        if (writers.current > 0) return;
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
  const keepMonth = useCallback(() => {
    writers.current++;
    return () => {
      writers.current--;
    };
  }, []);

  const value = useMemo(
    () => ({ month, setMonth, prevMonth, nextMonth, resetMonth, keepMonth }),
    [month, setMonth, prevMonth, nextMonth, resetMonth, keepMonth],
  );

  return <MonthContext.Provider value={value}>{children}</MonthContext.Provider>;
}

export function useMonth(): MonthContextValue {
  const ctx = useContext(MonthContext);
  if (!ctx) throw new Error("MonthProvider is missing");
  return ctx;
}

/** While something is being written, midnight at a month's end must not swap the month under it. */
export function useKeepMonth(writing: boolean): void {
  const keepMonth = useContext(MonthContext)?.keepMonth;
  useEffect(() => (writing ? keepMonth?.() : undefined), [writing, keepMonth]);
}
