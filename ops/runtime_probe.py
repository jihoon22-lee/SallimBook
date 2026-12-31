"""Synthetic probe run only inside a disposable test API container."""

import hashlib
import io
import json
import os
import stat
import urllib.error
import urllib.request
from pathlib import Path
from uuid import uuid4


def main():
    from PIL import Image
    from pillow_heif import from_pillow
    from pypdf import PdfWriter
    from sallimbook.config import Settings
    from sallimbook.core.database import make_engine
    from sallimbook.identity import service
    from sallimbook.identity.schemas import InvitationAcceptance
    from sqlalchemy import text
    from sqlalchemy.engine import make_url
    from sqlalchemy.exc import DBAPIError
    from sqlalchemy.orm import Session

    from ops import health
    from ops.database import verify_runtime

    settings = Settings(_env_file=None)
    url = settings.database_url.get_secret_value()
    parsed = make_url(url)
    if (
        settings.environment != "test"
        or os.environ.get("SALLIMBOOK_OPS_SYNTHETIC") != "1"
        or parsed.host != "db"
        or not parsed.database.startswith("sallimbook_ops_")
        or not parsed.database.endswith("_test")
        or os.geteuid() != 10001
    ):
        raise RuntimeError("Synthetic isolated runtime required")
    directory = settings.document_storage_directory
    assert (
        directory.stat().st_uid == 10001
        and stat.S_IMODE(directory.stat().st_mode) == 0o700
    )
    assert Path("/run/secrets/field-keyring.json").stat().st_uid == 10001
    assert Path("/proc/mounts").read_text().find(" /tmp tmpfs ") >= 0
    health.check("api")
    engine = make_engine(url)
    assert verify_runtime()["status"] == "runtime-role-verified"
    with engine.connect() as connection:
        for statement in (
            "CREATE TABLE public.ops_forbidden(id integer)",
            "ALTER TABLE documents DISABLE TRIGGER ALL",
            "TRUNCATE users CASCADE",
            "UPDATE audit_events SET action=action WHERE false",
            "DELETE FROM audit_events WHERE false",
        ):
            transaction = connection.begin_nested()
            try:
                connection.execute(text(statement))
            except DBAPIError as error:
                assert getattr(error.orig, "sqlstate", None) == "42501"
            else:
                raise RuntimeError("Runtime role unexpectedly changed protected schema")
            finally:
                transaction.rollback()
        connection.rollback()
    password = "Synthetic runtime password only 2026!"
    with Session(engine) as session:
        invitation = service.create_bootstrap_invitation(
            session, "Synthetic runtime household", "runtime_test"
        )
        session.commit()
        service.accept_invitation(
            session,
            InvitationAcceptance(
                token=invitation.token,
                password=password,
                display_name="Synthetic runtime owner",
            ),
            "synthetic-runtime",
        )
    engine.dispose()
    token = None

    def request(
        method, path, value=None, *, raw=None, version=None, authenticated=True
    ):
        headers = {"X-SallimBook-Native": "1", "Content-Type": "application/json"}
        if authenticated and token:
            headers["Authorization"] = "Bearer " + token
        if method in {"POST", "PUT"}:
            headers["Idempotency-Key"] = "synthetic-" + uuid4().hex
        if version is not None:
            headers["If-Match"] = '"' + str(version) + '"'
        data = json.dumps(value).encode() if value is not None else None
        if raw is not None:
            data = raw
            headers["Content-Type"] = "application/octet-stream"
        req = urllib.request.Request(
            "http://127.0.0.1:8000/api/v1" + path,
            data=data,
            headers=headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as response:
                content = response.read()
                return response.status, content, response.headers
        except urllib.error.HTTPError as error:
            return error.code, error.read(), error.headers

    assert request("GET", "/ready", authenticated=False)[0] == 200
    code, body, _ = request(
        "POST",
        "/auth/native/login",
        {
            "login_name": "runtime_test",
            "password": password,
            "device_label": "Synthetic runtime native",
        },
        authenticated=False,
    )
    assert code == 200
    token = json.loads(body)["access_token"]
    code, body, _ = request(
        "POST",
        "/assets",
        {
            "name": "Synthetic runtime asset",
            "kind": "asset",
            "category": "financial",
            "ownership_kind": "joint",
            "household_share": "1",
            "amount_basis": "owned",
            "started_on": "2025-01-01",
        },
    )
    assert code == 201
    asset_id = json.loads(body)["id"]

    def attachment(name, mime, content, stored_mime=None):
        documents = set(directory.glob("*.sbdoc"))
        code, body, _ = request(
            "POST",
            "/documents",
            {
                "original_name": name,
                "mime_type": mime,
                "size_bytes": len(content),
                "checksum_sha256": hashlib.sha256(content).hexdigest(),
                "contains_no_card_data": True,
                "target": {"kind": "asset", "id": asset_id},
            },
        )
        assert code == 201
        document = json.loads(body)
        path = "/documents/" + document["id"]
        code, body, _ = request(
            "PUT", path + "/content", raw=content, version=document["version"]
        )
        if code != 200:
            raise RuntimeError(
                "Synthetic upload failed: " + json.loads(body)["error"]["code"]
            )
        code, returned, headers = request("GET", path + "/download")
        assert code == 200 and headers["Cache-Control"] == "no-store"
        assert headers.get_content_type() == (stored_mime or mime)
        assert request("GET", path + "/download", authenticated=False)[0] == 401
        code, body, _ = request("GET", path)
        assert code == 200
        stored = json.loads(body)
        assert stored["size_bytes"] == len(returned)
        assert stored["checksum_sha256"] == hashlib.sha256(returned).hexdigest()
        (obj,) = set(directory.glob("*.sbdoc")) - documents
        assert obj.stat().st_uid == 10001 and stat.S_IMODE(obj.stat().st_mode) == 0o600
        assert obj.stat().st_size == len(returned) + 16
        assert returned not in obj.read_bytes()
        return returned

    # A re-encoded PNG changes size. Verify its pixels and removal of the
    # synthetic EXIF field independently of the production normalization code.
    image = Image.new("RGB", (600, 400), "white")
    metadata = Image.Exif()
    metadata[270] = "SYNTHETIC-METADATA" * 20
    output = io.BytesIO()
    image.save(output, format="PNG", exif=metadata)
    content = output.getvalue()
    returned = attachment("synthetic.png", "image/png", content)
    assert len(returned) != len(content) and b"SYNTHETIC-METADATA" not in returned
    with Image.open(io.BytesIO(returned)) as clean:
        assert clean.format == "PNG" and not clean.getexif()
        assert clean.size == image.size and clean.convert("RGB").tobytes() == image.tobytes()
    # A phone photo is decoded in a limited process of its own and kept as JPEG.
    output = io.BytesIO()
    from_pillow(image).save(output, quality=90)
    returned = attachment("synthetic.heic", "image/heic", output.getvalue(), "image/jpeg")
    with Image.open(io.BytesIO(returned)) as photo:
        assert photo.format == "JPEG" and photo.size == image.size
    pdf = PdfWriter()
    pdf.add_blank_page(width=72, height=72)
    output = io.BytesIO()
    pdf.write(output)
    assert attachment("synthetic.pdf", "application/pdf", output.getvalue()) == output.getvalue()
    assert len(list(directory.glob("*.sbdoc"))) == 3
    code, body, _ = request("GET", "/audit-events")
    assert code == 200 and any(
        row["entity_id"] == asset_id for row in json.loads(body)["items"]
    )
    print(
        "PASS: API UID10001, DDL/trigger-disable/TRUNCATE/audit-UPDATE-DELETE denied, "
        "tmpfs, native login, normalized PNG, HEIC as JPEG, original PDF, AEAD storage/download, "
        "anonymous denial, "
        "audit INSERT/SELECT"
    )


if __name__ == "__main__":
    main()
