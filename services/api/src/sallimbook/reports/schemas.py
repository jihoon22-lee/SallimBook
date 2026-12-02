from uuid import UUID

from pydantic import BaseModel

from sallimbook.core.types import KrwString, SignedKrwString, YearMonth


class AnnualMonthPoint(BaseModel):
    month: YearMonth
    assets_krw: KrwString | None
    liabilities_krw: KrwString | None
    net_assets_krw: SignedKrwString | None
    actual_income_krw: SignedKrwString
    planned_spending_krw: KrwString
    planned_loan_krw: KrwString
    planned_transfer_krw: KrwString


class AnnualOwnerBreakdown(BaseModel):
    owner_member_id: UUID | None
    ownership_kind: str
    display_name: str
    assets_krw: KrwString
    liabilities_krw: KrwString
    net_assets_krw: SignedKrwString
    included_count: int


class AnnualMedicalSummary(BaseModel):
    medical_paid_krw: KrwString
    medical_refunded_krw: KrwString
    net_medical_krw: SignedKrwString
    insurance_received_krw: KrwString
    insurance_returned_krw: KrwString
    net_received_krw: SignedKrwString
    recovery_percent: str | None


class AnnualReportResponse(BaseModel):
    year: int
    as_of_month: YearMonth
    start_net_assets_krw: SignedKrwString | None
    end_net_assets_krw: SignedKrwString | None
    net_assets_change_krw: SignedKrwString | None
    total_actual_income_krw: SignedKrwString
    total_bonus_received_krw: KrwString
    annual_card_fees_krw: KrwString
    annual_planned_spending_krw: KrwString
    annual_planned_loan_krw: KrwString
    annual_planned_transfer_krw: KrwString
    medical: AnnualMedicalSummary
    owners: list[AnnualOwnerBreakdown]
    months: list[AnnualMonthPoint]
