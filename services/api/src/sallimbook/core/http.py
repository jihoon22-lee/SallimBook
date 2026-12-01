import logging
import traceback
from pathlib import Path
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.orm.exc import StaleDataError
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from sallimbook.core.errors import DomainError, ErrorDetail, ErrorResponse, FieldError

logger = logging.getLogger("sallimbook.requests")
_SRC_MARKER = "sallimbook"


def error_response(
    request: Request,
    status: int,
    code: str,
    message: str,
    current_version: int | None = None,
    fields: list[FieldError] | None = None,
) -> JSONResponse:
    body = ErrorResponse(
        error=ErrorDetail(
            code=code,
            message=message,
            request_id=request.state.request_id,
            current_version=current_version,
            fields=fields,
        )
    )
    return JSONResponse(status_code=status, content=body.model_dump(exclude_none=True))


def _safe_error_location(exc: BaseException) -> str:
    """Return only static app module:line without ever touching exception text or variables."""
    tb = traceback.extract_tb(exc.__traceback__)
    for frame in reversed(tb):
        if _SRC_MARKER in frame.filename:
            return f"{Path(frame.filename).name}:{frame.lineno}"
    if tb:
        last = tb[-1]
        return f"{Path(last.filename).name}:{last.lineno}"
    return "unknown"


def _declared_field_names(request: Request) -> set[str]:
    """Collect static schema-declared field names for the matched route so user keys never echo."""
    route = request.scope.get("route")
    dependant = getattr(route, "dependant", None)
    if dependant is None:
        return set()
    names: set[str] = set()
    for param in (*dependant.query_params, *dependant.path_params):
        names.add(param.alias or param.name)
    for param in dependant.body_params:
        ann = getattr(getattr(param, "field_info", None), "annotation", None) or getattr(
            param, "type_", None
        )
        if isinstance(ann, type) and issubclass(ann, BaseModel):
            for fname, finfo in ann.model_fields.items():
                names.add(finfo.alias or fname)
    return names


class RequestContextMiddleware:
    """Pure ASGI middleware for request_id, safe 500 handling, and Cache-Control: no-store."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        response_started = False

        async def send_with_headers(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                headers = [
                    (k, v)
                    for k, v in message.get("headers", [])
                    if k.lower() not in {b"x-request-id", b"cache-control"}
                ]
                headers.append((b"x-request-id", request_id.encode("ascii")))
                headers.append((b"cache-control", b"no-store"))
                message = {**message, "headers": headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_headers)
        except Exception as exc:
            route = scope.get("route")
            route_path = getattr(route, "path", "unmatched")
            # Never log exception text/traceback values: DB errors may embed user parameters.
            logger.error(
                "request_failed id=%s method=%s route=%s type=%s loc=%s",
                request_id,
                scope.get("method", "?"),
                route_path,
                type(exc).__name__,
                _safe_error_location(exc),
            )
            if not response_started:
                request = Request(scope, receive)
                resp = error_response(request, 500, "INTERNAL_ERROR", "요청을 처리하지 못했습니다.")
                await resp(scope, receive, send_with_headers)


def install_http_contract(app: FastAPI) -> None:
    app.add_middleware(RequestContextMiddleware)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if any(
            item["type"] == "missing" and item["loc"] == ("header", "If-Match")
            for item in exc.errors()
        ):
            return error_response(request, 400, "VERSION_REQUIRED", "수정할 버전을 지정해 주세요.")
        if any(
            item["type"] == "missing" and item["loc"] == ("header", "Idempotency-Key")
            for item in exc.errors()
        ):
            return error_response(
                request, 400, "INVALID_IDEMPOTENCY_KEY", "재시도 식별자를 확인해 주세요."
            )
        declared = _declared_field_names(request)
        fields = []
        for item in exc.errors():
            loc = item["loc"]
            source = (
                loc[0]
                if loc and loc[0] in {"body", "query", "path", "header", "cookie"}
                else "request"
            )
            # Only expose schema-declared top-level field names; never echo extra keys or dict keys.
            if (
                item["type"] != "extra_forbidden"
                and len(loc) == 2
                and isinstance(loc[1], str)
                and loc[1] in declared
            ):
                field_name = loc[1]
            else:
                field_name = source
            fields.append(FieldError(field=field_name, code=item["type"]))
        return error_response(
            request, 422, "VALIDATION_ERROR", "입력값을 확인해 주세요.", fields=fields
        )

    @app.exception_handler(DomainError)
    async def domain_error(request: Request, exc: DomainError):
        return error_response(request, exc.status, exc.code, exc.safe_message, exc.current_version)

    @app.exception_handler(StaleDataError)
    async def version_conflict(request: Request, exc: StaleDataError):
        return error_response(request, 409, "VERSION_CONFLICT", "다른 기기에서 수정했습니다.")

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        codes = {
            400: ("BAD_REQUEST", "잘못된 요청입니다."),
            401: ("UNAUTHENTICATED", "로그인이 필요합니다."),
            403: ("FORBIDDEN", "허용되지 않은 요청입니다."),
            404: ("NOT_FOUND", "요청한 항목을 찾을 수 없습니다."),
            405: ("METHOD_NOT_ALLOWED", "허용되지 않은 요청 방식입니다."),
            429: ("RATE_LIMITED", "잠시 후 다시 시도해 주세요."),
        }
        code, message = codes.get(
            exc.status_code, ("REQUEST_FAILED", "요청을 처리하지 못했습니다.")
        )
        response = error_response(request, exc.status_code, code, message)
        # Only protocol headers; never echo arbitrary exception detail/headers.
        for name, value in (exc.headers or {}).items():
            if name.lower() in {"allow", "retry-after", "www-authenticate"}:
                response.headers[name] = value
        return response
