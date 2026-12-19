"""Charge the final normalized image size while preserving document history."""

from alembic import op

revision = "0030_document_reservation"
down_revision = "0029_v2_overhaul"
branch_labels = None
depends_on = None

# Reservations commit independently before the file is written. At this point
# that transaction can see only the original metadata on the pending document.
# For images the normalized length is allowed to differ within 15 MiB. The
# active reservation must exactly match the ciphertext at finalization.
_IMAGE_OR_PDF = """
    ((mime_type = 'application/pdf' AND NEW.size_bytes = size_bytes + 16)
     OR (mime_type IN ('image/jpeg', 'image/png', 'image/webp')
         AND size_bytes BETWEEN 1 AND 15728640
         AND NEW.size_bytes BETWEEN 17 AND 15728656))
"""
_ORIGINAL = "NEW.size_bytes = size_bytes + 16"


def _reservation_guard(length_check: str) -> None:
    # Only the pending-document length check changes. Retained keys and active
    # charges follow the same lifecycle as 0013_documents in either direction.
    op.execute(f"""
        CREATE OR REPLACE FUNCTION protect_document_reservation()
        RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF TG_OP = 'DELETE' THEN
            RAISE EXCEPTION 'storage reservation history cannot be deleted' USING ERRCODE='55000';
          END IF;
          IF TG_OP = 'INSERT' THEN
            IF NEW.released_at IS NOT NULL OR NOT EXISTS (
              SELECT 1 FROM documents
              WHERE id = NEW.document_id AND household_id = NEW.household_id
                AND state = 'pending' AND ({length_check})
            ) THEN
              RAISE EXCEPTION 'invalid storage reservation' USING ERRCODE='23514';
            END IF;
            RETURN NEW;
          END IF;
          IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
             OR (to_jsonb(NEW) - 'released_at') IS DISTINCT FROM (to_jsonb(OLD) - 'released_at')
             OR EXISTS (
               SELECT 1 FROM documents WHERE storage_key = NEW.storage_key AND state <> 'deleted'
             ) THEN
            RAISE EXCEPTION 'storage reservation identity is immutable' USING ERRCODE='55000';
          END IF;
          RETURN NEW;
        END $$;
    """)


def upgrade() -> None:
    op.execute("""
        CREATE FUNCTION verify_document_finalization() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.mime_type IS DISTINCT FROM OLD.mime_type OR
             (OLD.mime_type = 'application/pdf' AND
              (NEW.size_bytes, NEW.checksum_sha256) IS DISTINCT FROM
              (OLD.size_bytes, OLD.checksum_sha256)) THEN
            RAISE EXCEPTION 'invalid finalized document metadata' USING ERRCODE='23514';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM document_links
            WHERE household_id = NEW.household_id AND document_id = NEW.id AND active
          ) THEN
            RAISE EXCEPTION 'uploaded document requires active target' USING ERRCODE='23514';
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM document_storage_reservations
            WHERE storage_key = NEW.storage_key AND household_id = NEW.household_id
              AND document_id = NEW.id AND size_bytes = NEW.size_bytes + 16 AND released_at IS NULL
          ) THEN
            RAISE EXCEPTION 'document reservation size mismatch' USING ERRCODE='23514';
          END IF;
          RETURN NEW;
        END $$;
    """)
    op.execute("""
        CREATE TRIGGER verify_document_finalization BEFORE UPDATE ON documents
        FOR EACH ROW WHEN (OLD.state = 'pending' AND NEW.state = 'ready')
        EXECUTE FUNCTION verify_document_finalization()
    """)
    _reservation_guard(_IMAGE_OR_PDF)


def downgrade() -> None:
    _reservation_guard(_ORIGINAL)
    op.execute("DROP TRIGGER verify_document_finalization ON documents")
    op.execute("DROP FUNCTION verify_document_finalization()")
