"""Hardening cascades, vendor onboarding, workspace policies, STP telemetry, and RLS.

Chained from ``20260816_06``. Adds:
- ``ON DELETE CASCADE`` foreign keys across document/invoice child tables
- Vendor onboarding status and verification metadata
- Invoice STP routing and HITL review-duration timestamps
- Audit log override reason and metadata JSON
- ``workspace_policies`` table for configurable confidence thresholds
- Deny-all Row Level Security for Supabase PostgREST ``anon`` / ``authenticated``
  roles (backend connects using the privileged service/pooler role)
"""

import sqlalchemy as sa

from alembic import op

revision = "20261227_07"
down_revision = "20260816_06"
branch_labels = None
depends_on = None


def _replace_fk(
    table: str,
    column: str,
    ref_table: str,
    ref_column: str,
    *,
    ondelete: str,
) -> None:
    """Replace any existing FK on ``table(column)`` with an explicit rule."""
    if op.get_context().as_sql:
        return
    bind = op.get_bind()
    if bind.dialect.name != "postgresql":
        return
    rows = bind.execute(
        sa.text(
            """
            SELECT tc.constraint_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name
             AND tc.table_schema = kcu.table_schema
            WHERE tc.constraint_type = 'FOREIGN KEY'
              AND tc.table_schema = current_schema()
              AND tc.table_name = :table_name
              AND kcu.column_name = :column_name
            """
        ),
        {"table_name": table, "column_name": column},
    ).fetchall()
    for (constraint_name,) in rows:
        op.execute(sa.text(f'ALTER TABLE "{table}" DROP CONSTRAINT "{constraint_name}"'))
    fk_name = f"fk_{table}_{column}_{ref_table}"
    op.create_foreign_key(
        fk_name,
        table,
        ref_table,
        [column],
        [ref_column],
        ondelete=ondelete,
    )


def upgrade() -> None:
    # Vendor onboarding metadata
    op.add_column(
        "vendors",
        sa.Column(
            "onboarding_status",
            sa.String(30),
            nullable=False,
            server_default="pending_verification",
        ),
    )
    op.add_column("vendors", sa.Column("verification_notes", sa.Text(), nullable=True))
    op.add_column(
        "vendors",
        sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("vendors", sa.Column("verified_by", sa.String(100), nullable=True))

    # Invoice STP routing & human-review timing metadata
    op.add_column("invoices", sa.Column("routing_reason", sa.Text(), nullable=True))
    op.add_column(
        "invoices",
        sa.Column("auto_approved", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column("invoices", sa.Column("assigned_to", sa.String(100), nullable=True))
    op.add_column(
        "invoices",
        sa.Column("review_started_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "invoices",
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
    )

    # Immutable audit log enrichment
    op.add_column("audit_logs", sa.Column("override_reason", sa.Text(), nullable=True))
    op.add_column(
        "audit_logs",
        sa.Column("metadata_json", sa.JSON(), nullable=False, server_default="{}"),
    )

    # Configurable automation policies
    op.create_table(
        "workspace_policies",
        sa.Column("tenant_id", sa.String(36), primary_key=True),
        sa.Column("auto_approve_threshold", sa.Float(), nullable=False, server_default="0.9"),
        sa.Column("vlm_trigger_threshold", sa.Float(), nullable=False, server_default="0.65"),
        sa.Column(
            "max_auto_approve_amount",
            sa.Numeric(18, 2),
            nullable=False,
            server_default="50000.00",
        ),
        sa.Column(
            "require_verified_vendor_for_stp",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
        sa.Column(
            "require_po_match_for_stp",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
        sa.Column(
            "require_override_reason",
            sa.Boolean(),
            nullable=False,
            server_default=sa.true(),
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.now(),
        ),
        sa.Column("updated_by", sa.String(100), nullable=False, server_default="system"),
    )

    # Add / tighten cascading foreign keys on PostgreSQL
    cascade_refs = [
        ("human_corrections", "document_id", "documents", "id", "CASCADE"),
        ("document_jobs", "document_id", "documents", "id", "CASCADE"),
        ("document_events", "document_id", "documents", "id", "CASCADE"),
        ("ocr_tokens", "document_id", "documents", "id", "CASCADE"),
        ("document_preprocessing_artifacts", "document_id", "documents", "id", "CASCADE"),
        ("invoices", "document_id", "documents", "id", "CASCADE"),
        ("invoices", "vendor_id", "vendors", "id", "SET NULL"),
        ("invoice_items", "invoice_id", "invoices", "id", "CASCADE"),
        ("invoice_taxes", "invoice_id", "invoices", "id", "CASCADE"),
        ("invoice_validations", "invoice_id", "invoices", "id", "CASCADE"),
        ("invoice_flags", "invoice_id", "invoices", "id", "CASCADE"),
        ("audit_logs", "invoice_id", "invoices", "id", "CASCADE"),
        ("payments", "invoice_id", "invoices", "id", "CASCADE"),
        ("ai_extractions", "document_id", "documents", "id", "CASCADE"),
        ("ai_extractions", "invoice_id", "invoices", "id", "SET NULL"),
    ]
    for table, column, ref_table, ref_column, rule in cascade_refs:
        _replace_fk(table, column, ref_table, ref_column, ondelete=rule)

    # Enable Row Level Security across all application tables on PostgreSQL so
    # Supabase's public PostgREST anon/authenticated keys cannot expose AP rows.
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        rls_tables = [
            "documents",
            "document_jobs",
            "document_events",
            "ocr_tokens",
            "document_preprocessing_artifacts",
            "human_corrections",
            "users",
            "vendors",
            "invoices",
            "invoice_items",
            "invoice_taxes",
            "invoice_validations",
            "invoice_flags",
            "audit_logs",
            "ai_extractions",
            "purchase_orders",
            "purchase_order_items",
            "goods_receipts",
            "goods_receipt_items",
            "payments",
            "workspace_policies",
        ]
        for table in rls_tables:
            op.execute(sa.text(f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY'))


def downgrade() -> None:
    op.drop_table("workspace_policies")
    op.drop_column("audit_logs", "metadata_json")
    op.drop_column("audit_logs", "override_reason")
    op.drop_column("invoices", "reviewed_at")
    op.drop_column("invoices", "review_started_at")
    op.drop_column("invoices", "assigned_to")
    op.drop_column("invoices", "auto_approved")
    op.drop_column("invoices", "routing_reason")
    op.drop_column("vendors", "verified_by")
    op.drop_column("vendors", "verified_at")
    op.drop_column("vendors", "verification_notes")
    op.drop_column("vendors", "onboarding_status")
