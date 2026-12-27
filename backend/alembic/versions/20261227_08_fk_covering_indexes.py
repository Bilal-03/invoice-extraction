"""Add covering indexes for unindexed foreign keys flagged by Supabase Advisor.

Chained from ``20261227_07``. Adds B-tree indexes for:
- ``ai_extractions(invoice_id)``
- ``document_jobs(document_id)``
- ``goods_receipt_items(purchase_order_item_id)``
- ``invoices(document_id)``
- ``invoices(vendor_id)``
- ``purchase_orders(vendor_id)``
"""

from alembic import op

revision = "20261227_08"
down_revision = "20261227_07"
branch_labels = None
depends_on = None

_INDEXES = [
    ("ix_ai_extractions_invoice_id", "ai_extractions", ["invoice_id"]),
    ("ix_document_jobs_document_id", "document_jobs", ["document_id"]),
    ("ix_goods_receipt_items_po_item_id", "goods_receipt_items", ["purchase_order_item_id"]),
    ("ix_invoices_document_id", "invoices", ["document_id"]),
    ("ix_invoices_vendor_id", "invoices", ["vendor_id"]),
    ("ix_purchase_orders_vendor_id", "purchase_orders", ["vendor_id"]),
]


def upgrade() -> None:
    for name, table, columns in _INDEXES:
        op.create_index(name, table, columns, unique=False, if_not_exists=True)


def downgrade() -> None:
    for name, table, _ in reversed(_INDEXES):
        op.drop_index(name, table_name=table, if_exists=True)
