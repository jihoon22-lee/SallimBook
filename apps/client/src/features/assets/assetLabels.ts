/** Accounts whose return over the principal put in is worked out by the server. */
export const INVESTMENT_ACCOUNT_TYPES = new Set([
  "brokerage",
  "isa",
  "pension_savings",
  "irp",
  "dc_pension",
]);

export const ACCOUNT_TYPE_KO: Record<string, string> = {
  checking: "입출금",
  savings: "예·적금",
  term_deposit: "정기예금",
  brokerage: "증권 위탁",
  cma: "CMA",
  isa: "ISA",
  pension_savings: "개인연금",
  irp: "IRP",
  dc_pension: "퇴직연금(DC)",
  other: "기타 계좌",
};

export const ASSET_CATEGORY_KO: Record<string, string> = {
  financial: "금융·현금",
  real_estate: "부동산",
  deposit: "보증금·전세",
  loan: "대출",
  other: "기타",
};
