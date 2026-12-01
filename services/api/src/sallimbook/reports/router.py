from typing import Annotated

from fastapi import APIRouter, Query

from sallimbook.identity.dependencies import PrincipalDependency, SessionDependency
from sallimbook.reports import service
from sallimbook.reports.schemas import AnnualReportResponse

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])


@router.get("/annual", response_model=AnnualReportResponse, operation_id="getAnnualReport")
def annual_report(
    principal: PrincipalDependency,
    session: SessionDependency,
    year: Annotated[int, Query(ge=1900, le=9999)],
) -> AnnualReportResponse:
    return service.get_annual_report(session, principal, year)
