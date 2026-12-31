"""Exercise the real image normalizer and the PostgreSQL accounting triggers together."""

import hashlib
from io import BytesIO
from urllib.parse import quote
from uuid import UUID, uuid4

import pytest
from alembic import command
from PIL import Image
from pypdf import PdfWriter
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from test_accounts import key_file as key_file
from test_accounts import make_actor
from test_document_validation import HEIC_PHOTO
from test_documents import asset, detail, pending, upload
from test_household_integrity import headers
from test_recurring import alembic_config
from test_v2_features import client as client

from sallimbook.documents.models import DocumentStorageReservation
from sallimbook.documents.validation import validate_document

pytestmark = pytest.mark.database


def synthetic_image(fmt):
    data = BytesIO()
    image = Image.new("RGB", (18, 12), color=(19, 128, 93))
    exif = Image.Exif()
    exif[270] = "SYNTHETIC" * 40
    image.save(data, format=fmt, exif=exif, quality=80)
    return data.getvalue()


def pending_image(client, actor, data, mime, *, name=None):
    result = client.post(
        "/api/v1/documents",
        headers=headers(actor),
        json={
            "original_name": name or "합성 영수증." + mime.split("/")[1],
            "mime_type": mime,
            "size_bytes": len(data),
            "checksum_sha256": hashlib.sha256(data).hexdigest(),
            "contains_no_card_data": True,
            "target": {"kind": "asset", "id": asset(client, actor)["id"]},
        },
    )
    assert result.status_code == 201
    return result.json()


@pytest.mark.parametrize("fmt", ["PNG", "JPEG", "WEBP"])
def test_reencoded_upload_reserves_and_serves_the_cleaned_size_once(client, db_engine, fmt):
    a = make_actor(db_engine)
    partner = make_actor(db_engine, a.household_id)
    foreign = make_actor(db_engine)
    raw = synthetic_image(fmt)
    mime = "image/" + fmt.lower()
    clean = validate_document(raw, mime).cleaned_bytes
    assert len(clean) != len(raw)
    row = pending_image(client, a, raw, mime)
    assert upload(client, a, row, content=clean).status_code == 422
    result = upload(client, a, row, content=raw, key="test-upload")
    assert result.status_code == 200
    replay = upload(client, a, row, content=raw, key="test-upload")
    assert replay.status_code == 200 and replay.json() == result.json()
    metadata = detail(client, partner, row)
    assert metadata["size_bytes"] == len(clean)
    assert metadata["checksum_sha256"] == hashlib.sha256(clean).hexdigest()
    url = "/api/v1/documents/" + row["id"] + "/download"
    assert client.get(url, headers=foreign.headers).status_code == 404
    download = client.get(url, headers=partner.headers)
    assert download.status_code == 200 and download.content == clean
    assert Image.open(BytesIO(download.content)).getexif().get(270) is None
    with Session(db_engine) as db:
        reservations = db.scalars(select(DocumentStorageReservation)).all()
        assert len(reservations) == 1
        charge = reservations[0]
        assert charge.document_id == UUID(row["id"]) and charge.released_at is None
        assert charge.size_bytes == len(clean) + 16


@pytest.mark.parametrize(
    ("name", "mime", "data", "kept", "kept_mime"),
    [
        ("IMG_0001.HEIC", "image/heic", HEIC_PHOTO, "IMG_0001.jpg", "image/jpeg"),
        ("화면 캡처.jpg", "image/jpeg", synthetic_image("PNG"), "화면 캡처.jpg", "image/jpeg"),
        ("화면 캡처.jpg", "image/png", synthetic_image("PNG"), "화면 캡처.png", "image/png"),
    ],
    ids=["heic", "png declared by its name", "png declared by its content"],
)
def test_phone_photo_is_kept_in_the_type_its_name_ends_with(
    client, db_engine, name, mime, data, kept, kept_mime
):
    actor = make_actor(db_engine)
    row = pending_image(client, actor, data, mime, name=name)
    assert upload(client, actor, row, content=data).status_code == 200
    metadata = detail(client, actor, row)
    assert (metadata["original_name"], metadata["mime_type"]) == (kept, kept_mime)
    download = client.get(f"/api/v1/documents/{row['id']}/download", headers=actor.headers)
    assert download.headers["content-type"] == kept_mime
    assert quote(kept) in download.headers["content-disposition"]
    assert "image/" + Image.open(BytesIO(download.content)).format.lower() == kept_mime
    assert len(download.content) == metadata["size_bytes"]


@pytest.mark.parametrize("db_engine", ["0029_v2_overhaul"], indirect=True)
def test_upgrade_and_rollback_preserve_ready_pdf_and_pending_image(client, db_engine):
    actor = make_actor(db_engine)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    buffer = BytesIO()
    writer.write(buffer)
    pdf = buffer.getvalue()
    doc = pending(client, actor, content=pdf)
    assert upload(client, actor, doc, content=pdf).status_code == 200
    raw = synthetic_image("PNG")
    image = pending_image(client, actor, raw, "image/png")

    def check_files():
        for item, data in [(doc, pdf), (image, validate_document(raw, "image/png").cleaned_bytes)]:
            res = client.get("/api/v1/documents/" + item["id"] + "/download", headers=actor.headers)
            assert res.status_code == 200 and res.content == data
            metadata = detail(client, actor, item)
            assert metadata["checksum_sha256"] == hashlib.sha256(data).hexdigest()

    with db_engine.connect() as connection:
        command.upgrade(alembic_config(connection), "0030_document_reservation")
    assert detail(client, actor, image)["state"] == "pending"
    assert upload(client, actor, image, content=raw).status_code == 200
    check_files()
    with db_engine.connect() as connection:
        command.downgrade(alembic_config(connection), "0029_v2_overhaul")
    check_files()
    with db_engine.connect() as connection:
        command.upgrade(alembic_config(connection), "head")
    check_files()


def test_finalized_image_size_is_charged_even_when_normalization_expands_it(
    client, db_engine, monkeypatch
):
    actor = make_actor(db_engine)
    pixels = bytes((i * 47 + i // 11) % 256 for i in range(64 * 64))
    buf = BytesIO()
    Image.frombytes("L", (64, 64), pixels).save(buf, format="JPEG", quality=10)
    raw = buf.getvalue()
    cleaned_size = validate_document(raw, "image/jpeg").size_bytes
    assert cleaned_size > len(raw)
    row = pending_image(client, actor, raw, "image/jpeg")
    settings = client.app.state.settings
    monkeypatch.setattr(settings, "document_household_quota_bytes", cleaned_size + 15)
    refused = upload(client, actor, row, content=raw, key="capacity")
    assert refused.status_code == 413
    assert refused.json()["error"]["code"] == "DOCUMENT_STORAGE_QUOTA_EXCEEDED"
    assert detail(client, actor, row)["state"] == "pending"
    with Session(db_engine) as session:
        assert session.scalar(select(DocumentStorageReservation)) is None
    monkeypatch.setattr(settings, "document_household_quota_bytes", cleaned_size + 16)
    assert upload(client, actor, row, content=raw, key="capacity").status_code == 200


def test_reservations_and_finalization_check_format_size_and_live_links(client, db_engine):
    actor = make_actor(db_engine)
    row = pending_image(client, actor, synthetic_image("PNG"), "image/png")
    pdf = pending(client, actor)

    # The reservation is a separate commit from completion. The upload may neither
    # undercharge its final bytes nor borrow a reservation from another document.
    def reserve(item, size):
        with Session(db_engine) as db, db.begin():
            name = uuid4().hex + ".sbdoc"
            db.add(
                DocumentStorageReservation(
                    storage_key=name,
                    household_id=actor.household_id,
                    document_id=UUID(item["id"]),
                    size_bytes=size,
                )
            )
            return name

    for item, size in [(row, 15 * 1024 * 1024 + 17), (pdf, 32)]:
        with pytest.raises(DBAPIError) as refused:
            reserve(item, size)
        assert refused.value.orig.sqlstate == "23514"

    name = reserve(row, 120)
    other = reserve(pending_image(client, actor, synthetic_image("PNG"), "image/png"), 120)

    def finalize(item, mime, length, key):
        with Session(db_engine) as db, db.begin():
            db.execute(
                text("""
                UPDATE documents SET state='ready', mime_type=:mime, size_bytes=:n,
                storage_key=:key, stored_at=now(), encryption_key_version=1,
                nonce=:nonce, version=version+1 WHERE id=:id
            """),
                {
                    "mime": mime,
                    "n": length,
                    "key": key,
                    "nonce": uuid4().bytes[:12],
                    "id": UUID(item["id"]),
                },
            )

    for mime, length, key in [
        ("image/jpeg", 104, name),
        ("image/png", 105, name),
        ("image/png", 104, other),
        ("image/png", 104, uuid4().hex + ".sbdoc"),
    ]:
        with pytest.raises(DBAPIError) as refused:
            finalize(row, mime, length, key)
        assert refused.value.orig.sqlstate == "23514"

    with Session(db_engine) as db, db.begin():
        db.execute(
            text("""
            UPDATE document_links SET active=false, ended_at=now(), end_reason='합성 해제',
              version=version+1 WHERE document_id=:id
        """),
            {"id": UUID(row["id"])},
        )
    with pytest.raises(DBAPIError) as refused:
        finalize(row, "image/png", 104, name)
    assert refused.value.orig.sqlstate == "23514"
