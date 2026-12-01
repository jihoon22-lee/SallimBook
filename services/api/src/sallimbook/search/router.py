from typing import Annotated

from fastapi import APIRouter, Query

from sallimbook.identity.dependencies import PrincipalDependency, SessionDependency
from sallimbook.search import service
from sallimbook.search.schemas import GlobalSearchResponse

router = APIRouter(prefix="/api/v1", tags=["search"])


@router.get("/search", response_model=GlobalSearchResponse, operation_id="searchHousehold")
def search(
    principal: PrincipalDependency,
    session: SessionDependency,
    q: Annotated[str, Query(min_length=1, max_length=100)],
) -> GlobalSearchResponse:
    return service.search_household(session, principal, q)
