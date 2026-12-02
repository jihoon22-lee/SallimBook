"""SallimBook v2 overhaul: family FKs, plan paid checks, 50MiB docs, indexes, drop vault."""

import sqlalchemy as sa
from alembic import op

revision = "0029_v2_overhaul"
down_revision = "0028_dashboard_inputs"
branch_labels = None
depends_on = None

_VAULT_TABLES = (
    "vault_states",
    "vault_versions",
    "vault_memberships",
    "vault_nonce_reservations",
    "vault_key_checks",
    "vault_member_wrappings",
    "vault_recovery_wrappings",
    "card_secret_envelopes",
    "vault_share_offers",
    "vault_rotation_cards",
    "vault_rotation_members",
)

_PROTECT_DOCUMENT_V2 = r"""
CREATE OR REPLACE FUNCTION protect_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  RAISE EXCEPTION 'document history cannot be deleted' USING ERRCODE='55000';
 END IF;
 IF TG_OP = 'INSERT' THEN
  IF NEW.state <> 'pending' OR NEW.version <> 1 THEN
   RAISE EXCEPTION 'documents start pending' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 IF OLD.state = 'deleted' OR NEW.version <> OLD.version + 1 THEN
  RAISE EXCEPTION 'document metadata is immutable' USING ERRCODE='55000';
 END IF;
 IF OLD.state = 'pending' AND NEW.state = 'ready' THEN
  -- Allow clean image re-encoding to update stored size, checksum, and mime_type once on finalize.
  IF (to_jsonb(NEW) - ARRAY['state','orphaned_at','storage_key','encryption_key_version',
         'nonce','stored_at','deleted_at','deletion_reason','version','updated_at',
         'updated_by_member_id','size_bytes','checksum_sha256','mime_type']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['state','orphaned_at','storage_key','encryption_key_version',
         'nonce','stored_at','deleted_at','deletion_reason','version','updated_at',
         'updated_by_member_id','size_bytes','checksum_sha256','mime_type']) THEN
   RAISE EXCEPTION 'document metadata is immutable' USING ERRCODE='55000';
  END IF;
 ELSE
  IF (to_jsonb(NEW) - ARRAY['state','orphaned_at','storage_key','encryption_key_version',
         'nonce','stored_at','deleted_at','deletion_reason','version','updated_at',
         'updated_by_member_id']) IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['state','orphaned_at','storage_key','encryption_key_version',
         'nonce','stored_at','deleted_at','deletion_reason','version','updated_at',
         'updated_by_member_id']) THEN
   RAISE EXCEPTION 'document metadata is immutable' USING ERRCODE='55000';
  END IF;
 END IF;
 IF (OLD.state = 'ready' AND NEW.state NOT IN ('ready','deleted'))
    OR (OLD.state = 'pending' AND NEW.state NOT IN ('pending','ready','deleted')) THEN
  RAISE EXCEPTION 'invalid document transition' USING ERRCODE='23514';
 END IF;
 IF OLD.storage_key IS NOT NULL AND
   ROW(NEW.storage_key,NEW.encryption_key_version,NEW.nonce,NEW.stored_at) IS DISTINCT FROM
   ROW(OLD.storage_key,OLD.encryption_key_version,OLD.nonce,OLD.stored_at) THEN
  RAISE EXCEPTION 'document storage envelope is immutable' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END $$;
"""


def upgrade() -> None:
    # 1. Safety guard: never drop legacy E2EE vault tables if active unpurged secrets still exist.
    op.execute(sa.text("LOCK TABLE card_secret_envelopes IN ACCESS EXCLUSIVE MODE"))
    if op.get_bind().scalar(
        sa.text(
            "SELECT EXISTS (SELECT 1 FROM card_secret_envelopes "
            "WHERE is_current AND purged_at IS NULL)"
        )
    ):
        raise RuntimeError(
            "Active legacy E2EE vault card secrets exist; "
            "migrate them to card_stored_details first."
        )

    for table in (*_VAULT_TABLES, "cards"):
        op.execute(f"DROP TRIGGER IF EXISTS {table}_vault_consistency ON {table}")
        op.execute(f"DROP TRIGGER IF EXISTS {table}_vault_guard ON {table}")
    op.execute("DROP FUNCTION IF EXISTS verify_vault_consistency()")
    op.execute(
        "DROP FUNCTION IF EXISTS check_vault_rotation(uuid,bigint,bigint,integer,integer,boolean)"
    )
    op.execute("DROP FUNCTION IF EXISTS protect_vault_mutation()")

    op.drop_table("vault_rotation_cards")
    op.drop_table("vault_share_offers")
    op.drop_table("card_secret_envelopes")
    op.drop_table("vault_rotation_members")
    op.drop_table("vault_recovery_wrappings")
    op.drop_table("vault_member_wrappings")
    op.drop_table("vault_key_checks")
    op.drop_table("vault_states")
    op.drop_table("vault_nonce_reservations")
    op.drop_table("vault_memberships")
    op.drop_table("vault_versions")

    # 2. Ensure every household member has a matching household_people row,
    # then switch ownership FKs.
    op.execute(
        sa.text(
            "INSERT INTO household_people "
            "(id, household_id, member_id, display_name, relation, archived_at, "
            "created_by_member_id, updated_by_member_id) "
            "SELECT id, household_id, id, NULL, 'member', NULL, id, id FROM household_members "
            "ON CONFLICT DO NOTHING"
        )
    )

    for table, constraint, column in (
        ("assets", "fk_assets_household_owner_member", "owner_member_id"),
        ("asset_values", "fk_asset_values_owner", "owner_member_id"),
        ("cards", "fk_cards_household_owner", "owner_member_id"),
        (
            "insurance_policies",
            "fk_insurance_policies_policyholder_member_id",
            "policyholder_member_id",
        ),
        (
            "recurring_rule_versions",
            "fk_recurring_rule_versions_subject_member_id",
            "subject_member_id",
        ),
    ):
        op.drop_constraint(constraint, table, type_="foreignkey")
        op.create_foreign_key(
            constraint,
            table,
            "household_people",
            ["household_id", column],
            ["household_id", "id"],
            ondelete="RESTRICT",
        )

    # 3. Expense plan due_day and lightweight 1-tap monthly paid checks.
    op.add_column(
        "recurring_rule_versions",
        sa.Column("due_day", sa.SmallInteger(), nullable=True),
    )
    op.create_check_constraint(
        op.f("ck_recurring_rule_versions_due_day"),
        "recurring_rule_versions",
        "due_day IS NULL OR due_day BETWEEN 1 AND 31",
    )

    op.create_table(
        "expense_plan_checks",
        sa.Column("household_id", sa.Uuid(), nullable=False),
        sa.Column("rule_id", sa.Uuid(), nullable=False),
        sa.Column("period_month", sa.Date(), nullable=False),
        sa.Column("paid_on", sa.Date(), nullable=False),
        sa.Column("checked_by_member_id", sa.Uuid(), nullable=False),
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("version", sa.BigInteger(), server_default=sa.text("1"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_expense_plan_checks")),
        sa.UniqueConstraint("household_id", "id", name=op.f("uq_expense_plan_checks_household_id")),
        sa.UniqueConstraint(
            "household_id",
            "rule_id",
            "period_month",
            name="uq_expense_plan_checks_household_rule_month",
        ),
        sa.ForeignKeyConstraint(
            ["household_id", "rule_id"],
            ["recurring_rules.household_id", "recurring_rules.id"],
            name="fk_expense_plan_checks_rule_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["household_id", "checked_by_member_id"],
            ["household_members.household_id", "household_members.id"],
            name="fk_expense_plan_checks_checked_by_member_id",
            ondelete="RESTRICT",
        ),
        sa.CheckConstraint(
            "extract(day from period_month) = 1",
            name=op.f("ck_expense_plan_checks_first_of_month"),
        ),
        sa.CheckConstraint("version > 0", name=op.f("ck_expense_plan_checks_positive_version")),
    )
    op.create_index(
        "ix_expense_plan_checks_household_month",
        "expense_plan_checks",
        ["household_id", "period_month"],
        unique=False,
    )

    # 4. Expand documents (50MiB, WebP, expense/cash targets, re-encoding-safe trigger).
    op.drop_constraint(op.f("ck_documents_size"), "documents", type_="check")
    op.create_check_constraint(
        op.f("ck_documents_size"),
        "documents",
        "size_bytes BETWEEN 1 AND 52428800",
    )
    op.drop_constraint(op.f("ck_documents_mime"), "documents", type_="check")
    op.create_check_constraint(
        op.f("ck_documents_mime"),
        "documents",
        "mime_type IN ('application/pdf','image/jpeg','image/png','image/webp')",
    )
    op.execute(
        """
        DO $$
        DECLARE r record;
        BEGIN
            FOR r IN
                SELECT conname FROM pg_constraint
                WHERE conrelid = 'document_storage_reservations'::regclass
                  AND contype = 'c'
                  AND pg_get_constraintdef(oid) LIKE '%size_bytes%'
            LOOP
                EXECUTE format(
                    'ALTER TABLE document_storage_reservations DROP CONSTRAINT %I', r.conname
                );
            END LOOP;
        END $$;
        """
    )
    op.create_check_constraint(
        op.f("ck_document_storage_reservations_size"),
        "document_storage_reservations",
        "size_bytes BETWEEN 17 AND 52428816",
    )
    op.execute(_PROTECT_DOCUMENT_V2)

    op.add_column("document_links", sa.Column("recurring_rule_id", sa.Uuid(), nullable=True))
    op.add_column("document_links", sa.Column("cash_record_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_document_links_recurring_rule_id",
        "document_links",
        "recurring_rules",
        ["household_id", "recurring_rule_id"],
        ["household_id", "id"],
        ondelete="RESTRICT",
    )
    op.create_foreign_key(
        "fk_document_links_cash_record_id",
        "document_links",
        "cash_records",
        ["household_id", "cash_record_id"],
        ["household_id", "id"],
        ondelete="RESTRICT",
    )
    op.drop_constraint(op.f("ck_document_links_one_typed_target"), "document_links", type_="check")
    op.create_check_constraint(
        op.f("ck_document_links_one_typed_target"),
        "document_links",
        "num_nonnulls(policy_id, case_id, medical_node_id, expense_id, claim_id, "
        "appliance_id, asset_id, recurring_rule_id, cash_record_id) = 1",
    )
    op.create_index(
        "uq_document_links_active_recurring_rule",
        "document_links",
        ["household_id", "document_id", "recurring_rule_id"],
        unique=True,
        postgresql_where=sa.text("active AND recurring_rule_id IS NOT NULL"),
    )
    op.create_index(
        "uq_document_links_active_cash_record",
        "document_links",
        ["household_id", "document_id", "cash_record_id"],
        unique=True,
        postgresql_where=sa.text("active AND cash_record_id IS NOT NULL"),
    )

    # 5. Performance & keyset indexes.
    op.create_index(
        "ix_assets_household_created_id", "assets", ["household_id", "created_at", "id"]
    )
    op.create_index("ix_cards_household_created_id", "cards", ["household_id", "created_at", "id"])
    op.create_index(
        "ix_recurring_rules_household_created_id",
        "recurring_rules",
        ["household_id", "created_at", "id"],
    )
    op.create_index(
        "ix_documents_household_created_id", "documents", ["household_id", "created_at", "id"]
    )
    op.create_index(
        "ix_insurance_claims_household_created_id",
        "insurance_claims",
        ["household_id", "created_at", "id"],
    )
    op.create_index(
        "ix_fixed_settlements_household_obligation",
        "fixed_settlements",
        ["household_id", "obligation_id"],
    )
    op.create_index(
        "ix_obligations_household_rule_version",
        "scheduled_obligations",
        ["household_id", "rule_version_id"],
    )
    op.create_index(
        "ix_obligation_generations_household_rule_end",
        "obligation_generations",
        ["household_id", "rule_id", "end_date"],
    )
    op.create_index(
        "ix_auth_sessions_household_user_device",
        "auth_sessions",
        ["household_id", "user_id", "device_id"],
    )
    op.create_index(
        "ix_refresh_tokens_household_session",
        "refresh_tokens",
        ["household_id", "session_id"],
    )
    op.create_index(
        "ix_claim_expenses_household_expense",
        "claim_expenses",
        ["household_id", "expense_id"],
    )
    op.create_index(
        "ix_payout_allocations_household_policy",
        "payout_allocations",
        ["household_id", "policy_id"],
    )
    op.create_index(
        "ix_payout_allocations_household_claim",
        "payout_allocations",
        ["household_id", "claim_id"],
    )
    op.create_index(
        "ix_insurance_returns_household_orig_alloc",
        "insurance_returns",
        ["household_id", "original_allocation_id"],
    )


def downgrade() -> None:
    raise RuntimeError("0029_v2_overhaul is a one-way v2 schema upgrade; restore from backup.")
