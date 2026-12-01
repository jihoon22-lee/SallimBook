import { createContext, useCallback, useContext, useState } from "react";
import type { ReactNode } from "react";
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

  const setMonth = useCallback((next: string) => {
    if (/^\d{4}-\d{2}$/.test(next)) setMonthState(next);
  }, []);

  const prevMonth = useCallback(() => setMonthState((m) => shiftMonth(m, -1)), []);
  const nextMonth = useCallback(() => setMonthState((m) => shiftMonth(m, 1)), []);
  const resetMonth = useCallback(() => setMonthState(currentMonthSeoul()), []);

  return (
    <MonthContext.Provider value={{ month, setMonth, prevMonth, nextMonth, resetMonth }}>
      {children}
    </MonthContext.Provider>
  );
}

export function useMonth(): MonthContextValue {
  const ctx = useContext(MonthContext);
  if (!ctx) throw new Error("MonthProvider is missing");
  return ctx;
}
