"""Create a repeatable fictional AP workspace for demos and production showcase.

Run with: ``python -m app.seed`` (or ``--reset``) from the backend directory.
Uses 100% synthetic Indian GST invoices, checksum-valid fictional GSTINs, and
two purchase orders with goods receipts demonstrating STP, three-way matching,
duplicate fingerprint blocking, bank-change risk flags, QR/OCR mismatches, and
human-in-the-loop corrections.
"""

from __future__ import annotations

import argparse
import asyncio
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import async_session_factory, init_db
from app.domain.entities import (
    AIRun,
    AuditEntryModel,
    Document,
    DocumentEvent,
    DocumentJob,
    GoodsReceipt,
    GoodsReceiptItem,
    Invoice,
    InvoiceItem,
    InvoiceRiskFlag,
    InvoiceTax,
    InvoiceValidation,
    Payment,
    PurchaseOrder,
    PurchaseOrderItem,
    Vendor,
    WorkflowEvent,
)
from app.domain.schemas import (
    BuyerDetails,
    EInvoiceDetails,
    ExtractionSource,
    FieldValue,
    InvoiceExtraction,
    InvoiceStatus,
    LineItem,
    QRComparisonResult,
    TaxDetails,
    TaxType,
    VendorDetails,
    VendorOnboardingStatus,
)
from app.services.ap_service import normalize_text, project_document, recalculate_outstanding

SEED_GSTINS = [
    "27AAACA1234B1ZI",
    "29AABCZ5678C1ZY",
    "27AABCN7890F1Z6",
    "33AABCK3456E1ZW",
    "07AABCR9012D1ZQ",
    "23AABFV2345G1ZI",
    "24AABCS6789H1ZZ",
]
SEED_PO_NUMBERS = ["PO-1024", "PO-2040"]


def _field(value: str | None, confidence: float = 0.96) -> FieldValue:
    return FieldValue(value=value, confidence=confidence, source=ExtractionSource.OCR_REGEX)


def _ts(hours_ago: int) -> datetime:
    return datetime.now(UTC) - timedelta(hours=hours_ago)


def _qr_evidence(
    invoice_number: str,
    total: Decimal,
    gstin: str,
    qr_total_override: Decimal | None = None,
) -> EInvoiceDetails:
    qr_total = qr_total_override if qr_total_override is not None else total
    matched = abs(qr_total - total) <= Decimal("0.01")
    return EInvoiceDetails(
        qr_detected=True,
        qr_payload=f"einvoice://irn/{invoice_number}",
        irn=f"IRN-{invoice_number}-7F8A21",
        ack_number=f"ACK-{invoice_number[-4:]}91",
        qr_fields={"invoice_number": invoice_number, "total": str(qr_total), "gstin": gstin},
        comparison_status="match" if matched else "mismatch",
        comparison_results={
            "invoice_number": QRComparisonResult(
                status="match",
                ocr_value=invoice_number,
                qr_value=invoice_number,
                message="Invoice number matches QR payload",
            ),
            "total": QRComparisonResult(
                status="match" if matched else "mismatch",
                ocr_value=str(total),
                qr_value=str(qr_total),
                difference=None if matched else str(abs(qr_total - total)),
                message=(
                    "Grand total matches QR payload"
                    if matched
                    else "OCR total differs from signed e-invoice QR total"
                ),
            ),
            "gstin": QRComparisonResult(
                status="match",
                ocr_value=gstin,
                qr_value=gstin,
                message="Supplier GSTIN matches QR payload",
            ),
        },
    )


async def _reset_seed_workspace(session: AsyncSession) -> None:
    documents = list(
        await session.scalars(
            select(Document).where(
                Document.tenant_id == "local", Document.document_hash.like("seed-ap-workspace%")
            )
        )
    )
    document_ids = [document.id for document in documents]
    invoices = (
        list(await session.scalars(select(Invoice).where(Invoice.document_id.in_(document_ids))))
        if document_ids
        else []
    )
    invoice_ids = [invoice.id for invoice in invoices]
    if invoice_ids:
        for model in (
            Payment,
            WorkflowEvent,
            InvoiceRiskFlag,
            InvoiceValidation,
            InvoiceTax,
            InvoiceItem,
        ):
            await session.execute(delete(model).where(model.invoice_id.in_(invoice_ids)))
        await session.execute(delete(AIRun).where(AIRun.invoice_id.in_(invoice_ids)))
        await session.execute(delete(Invoice).where(Invoice.id.in_(invoice_ids)))
    if document_ids:
        await session.execute(delete(AIRun).where(AIRun.document_id.in_(document_ids)))
        await session.execute(
            delete(AuditEntryModel).where(AuditEntryModel.document_id.in_(document_ids))
        )
        await session.execute(
            delete(DocumentEvent).where(DocumentEvent.document_id.in_(document_ids))
        )
        await session.execute(delete(DocumentJob).where(DocumentJob.document_id.in_(document_ids)))
        await session.execute(delete(Document).where(Document.id.in_(document_ids)))

    orders = list(
        await session.scalars(
            select(PurchaseOrder).where(
                PurchaseOrder.tenant_id == "local", PurchaseOrder.number.in_(SEED_PO_NUMBERS)
            )
        )
    )
    order_ids = [order.id for order in orders]
    if order_ids:
        receipt_ids = list(
            await session.scalars(
                select(GoodsReceipt.id).where(GoodsReceipt.purchase_order_id.in_(order_ids))
            )
        )
        if receipt_ids:
            await session.execute(
                delete(GoodsReceiptItem).where(GoodsReceiptItem.goods_receipt_id.in_(receipt_ids))
            )
            await session.execute(delete(GoodsReceipt).where(GoodsReceipt.id.in_(receipt_ids)))
        await session.execute(
            delete(PurchaseOrderItem).where(PurchaseOrderItem.purchase_order_id.in_(order_ids))
        )
        await session.execute(delete(PurchaseOrder).where(PurchaseOrder.id.in_(order_ids)))

    for vendor in list(
        await session.scalars(
            select(Vendor).where(
                Vendor.tenant_id == "local",
                Vendor.gstin.in_(SEED_GSTINS),
            )
        )
    ):
        remaining = await session.scalar(select(Invoice.id).where(Invoice.vendor_id == vendor.id))
        if remaining is None:
            await session.delete(vendor)


async def seed_into_session(session: AsyncSession, *, reset: bool = False) -> dict[str, int]:
    """Populate a DB session with 8 synthetic Indian GST invoices and 7 vendors."""
    existing = await session.scalar(
        select(Document).where(
            Document.tenant_id == "local", Document.document_hash == "seed-ap-workspace"
        )
    )
    if existing:
        if not reset:
            return {"skipped": 1}
        await _reset_seed_workspace(session)
        await session.flush()

    today = date.today()
    vendors = [
        Vendor(
            tenant_id="local",
            name="ABC Technologies Pvt Ltd",
            normalized_name=normalize_text("ABC Technologies Pvt Ltd"),
            gstin="27AAACA1234B1ZI",
            pan="AAACA1234B",
            state="Maharashtra",
            address="14 Maker Chambers, Mumbai, Maharashtra",
            payment_terms="Net 30 days",
            bank_name="HDFC Bank",
            bank_account="XXXX-B1ZI91",
            ifsc="HDFC0001234",
            onboarding_status=VendorOnboardingStatus.VERIFIED.value,
            verified_at=_ts(360),
            verified_by="ap_lead",
            verification_notes="GSTIN, PAN, and cancelled cheque verified.",
            created_at=_ts(1600),
        ),
        Vendor(
            tenant_id="local",
            name="Zenix Office Systems",
            normalized_name=normalize_text("Zenix Office Systems"),
            gstin="29AABCZ5678C1ZY",
            pan="AABCZ5678C",
            state="Karnataka",
            address="22 Residency Road, Bengaluru, Karnataka",
            payment_terms="Net 15 days",
            bank_name="ICICI Bank",
            bank_account="XXXX-C1ZY91",
            ifsc="ICIC0000412",
            onboarding_status=VendorOnboardingStatus.VERIFIED.value,
            verified_at=_ts(480),
            verified_by="ap_lead",
            verification_notes="Approved corporate IT hardware supplier.",
            created_at=_ts(1800),
        ),
        Vendor(
            tenant_id="local",
            name="Nimbus Cloud Services",
            normalized_name=normalize_text("Nimbus Cloud Services"),
            gstin="27AABCN7890F1Z6",
            pan="AABCN7890F",
            state="Maharashtra",
            address="BKC Tower 2, Mumbai, Maharashtra",
            payment_terms="Net 30 days",
            bank_name="Kotak Bank",
            bank_account="XXXX-F1Z691",
            ifsc="KKBK0000958",
            onboarding_status=VendorOnboardingStatus.VERIFIED.value,
            verified_at=_ts(600),
            verified_by="ap_lead",
            verification_notes="Verified recurring SaaS vendor.",
            created_at=_ts(2100),
        ),
        Vendor(
            tenant_id="local",
            name="Kaveri Industrial Corp",
            normalized_name=normalize_text("Kaveri Industrial Corp"),
            gstin="33AABCK3456E1ZW",
            pan="AABCK3456E",
            state="Tamil Nadu",
            address="Guindy Estate, Chennai, Tamil Nadu",
            payment_terms="Net 45 days",
            bank_name="SBI",
            bank_account="XXXX-E1ZW91",
            ifsc="SBIN0004521",
            onboarding_status=VendorOnboardingStatus.VERIFIED.value,
            verified_at=_ts(720),
            verified_by="ap_lead",
            verification_notes="Bank change request requires callback verification.",
            created_at=_ts(1900),
        ),
        Vendor(
            tenant_id="local",
            name="Ravi Enterprises",
            normalized_name=normalize_text("Ravi Enterprises"),
            gstin="07AABCR9012D1ZQ",
            pan="AABCR9012D",
            state="Delhi",
            address="8 Nehru Place, New Delhi",
            payment_terms="Net 45 days",
            bank_name="Axis Bank",
            ifsc="UTIB0000891",
            onboarding_status=VendorOnboardingStatus.PENDING_VERIFICATION.value,
            verification_notes="Awaiting cancelled cheque and MSME declaration.",
            created_at=_ts(300),
        ),
        Vendor(
            tenant_id="local",
            name="Vindhya Logistics LLP",
            normalized_name=normalize_text("Vindhya Logistics LLP"),
            gstin="23AABFV2345G1ZI",
            pan="AABFV2345G",
            state="Madhya Pradesh",
            address="AB Road, Indore, Madhya Pradesh",
            payment_terms="Net 30 days",
            bank_name="HDFC Bank",
            ifsc="HDFC0002190",
            onboarding_status=VendorOnboardingStatus.PENDING_VERIFICATION.value,
            verification_notes="Auto-created from incoming freight invoice.",
            created_at=_ts(180),
        ),
        Vendor(
            tenant_id="local",
            name="Sahyadri Packaging Co",
            normalized_name=normalize_text("Sahyadri Packaging Co"),
            gstin="24AABCS6789H1ZZ",
            pan="AABCS6789H",
            state="Gujarat",
            address="SG Highway, Ahmedabad, Gujarat",
            payment_terms="Net 30 days",
            bank_name="Bank of Baroda",
            ifsc="BARB0AHMEDA",
            onboarding_status=VendorOnboardingStatus.BLOCKED.value,
            verification_notes="Temporarily blocked pending GSTIN mismatch review.",
            created_at=_ts(900),
        ),
    ]
    session.add_all(vendors)
    await session.flush()

    abc, zenix, nimbus, kaveri, ravi, vindhya, sahyadri = vendors

    po1 = PurchaseOrder(
        tenant_id="local",
        number="PO-1024",
        vendor_id=abc.id,
        status="open",
        order_date=today - timedelta(days=18),
        expected_delivery=today - timedelta(days=4),
        currency="INR",
        subtotal=Decimal("39000.00"),
        tax_total=Decimal("7020.00"),
        total=Decimal("46020.00"),
        notes="Q4 accessories replenishment for three-way matching",
        created_at=_ts(432),
    )
    po2 = PurchaseOrder(
        tenant_id="local",
        number="PO-2040",
        vendor_id=sahyadri.id,
        status="open",
        order_date=today - timedelta(days=12),
        expected_delivery=today + timedelta(days=5),
        currency="INR",
        subtotal=Decimal("45000.00"),
        tax_total=Decimal("8100.00"),
        total=Decimal("53100.00"),
        notes="Corrugated carton batch — partial delivery received",
        created_at=_ts(288),
    )
    session.add_all([po1, po2])
    await session.flush()

    po1_dock = PurchaseOrderItem(
        purchase_order_id=po1.id,
        description="USB-C Docking Station",
        hsn_sac="8504",
        quantity=Decimal("5"),
        unit_price=Decimal("5400.00"),
        tax_rate=Decimal("18"),
        line_total=Decimal("27000.00"),
    )
    po1_mouse = PurchaseOrderItem(
        purchase_order_id=po1.id,
        description="Wireless Ergonomic Mouse",
        hsn_sac="8471",
        quantity=Decimal("10"),
        unit_price=Decimal("1200.00"),
        tax_rate=Decimal("18"),
        line_total=Decimal("12000.00"),
    )
    po2_box = PurchaseOrderItem(
        purchase_order_id=po2.id,
        description="Corrugated Shipping Boxes",
        hsn_sac="4819",
        quantity=Decimal("100"),
        unit_price=Decimal("450.00"),
        tax_rate=Decimal("18"),
        line_total=Decimal("45000.00"),
    )
    session.add_all([po1_dock, po1_mouse, po2_box])
    await session.flush()

    gr1 = GoodsReceipt(
        tenant_id="local",
        purchase_order_id=po1.id,
        receipt_number="GR-1024",
        receipt_date=today - timedelta(days=9),
        status="accepted",
        notes="All 15 units inspected and accepted",
        created_at=_ts(216),
    )
    gr2 = GoodsReceipt(
        tenant_id="local",
        purchase_order_id=po2.id,
        receipt_number="GR-2040",
        receipt_date=today - timedelta(days=5),
        status="partial",
        notes="80 of 100 cartons received at warehouse",
        created_at=_ts(120),
    )
    session.add_all([gr1, gr2])
    await session.flush()

    session.add_all(
        [
            GoodsReceiptItem(
                goods_receipt_id=gr1.id,
                purchase_order_item_id=po1_dock.id,
                quantity_received=Decimal("5"),
            ),
            GoodsReceiptItem(
                goods_receipt_id=gr1.id,
                purchase_order_item_id=po1_mouse.id,
                quantity_received=Decimal("10"),
            ),
            GoodsReceiptItem(
                goods_receipt_id=gr2.id,
                purchase_order_item_id=po2_box.id,
                quantity_received=Decimal("80"),
            ),
        ]
    )

    # Fixed date on INV-2026-1024 so sample-duplicate.png always collides on SHA-256 fingerprint
    inv_1024_date = date(2026, 12, 19)

    specs = [
        {
            "hash": "seed-ap-workspace",
            "filename": "INV-2026-1024.pdf",
            "number": "INV-2026-1024",
            "vendor": abc,
            "inv_date": inv_1024_date,
            "due_date": inv_1024_date + timedelta(days=30),
            "po": "PO-1024",
            "subtotal": Decimal("39000.00"),
            "tax_total": Decimal("7020.00"),
            "tax_type": TaxType.CGST_SGST,
            "confidence": 0.97,
            "hours_ago": 96,
            "items": [
                LineItem(
                    description="USB-C Docking Station",
                    hsn_sac="8504",
                    quantity=Decimal("5"),
                    unit_price=Decimal("5400"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("4860"),
                    line_total=Decimal("27000"),
                    confidence=0.98,
                ),
                LineItem(
                    description="Wireless Ergonomic Mouse",
                    hsn_sac="8471",
                    quantity=Decimal("10"),
                    unit_price=Decimal("1200"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("2160"),
                    line_total=Decimal("12000"),
                    confidence=0.96,
                ),
            ],
            "einvoice": _qr_evidence("INV-2026-1024", Decimal("46020.00"), abc.gstin or ""),
            "desired_status": InvoiceStatus.APPROVED,
            "auto_approved": True,
            "routing_reason": (
                "Auto-approved (STP): confidence 97% ≥ 90%, low risk, "
                "verified vendor, 3-way PO matched"
            ),
            "paid": Decimal("0"),
            "source": ExtractionSource.OCR_REGEX,
        },
        {
            "hash": "seed-ap-workspace-2",
            "filename": "ZEN-8841.pdf",
            "number": "ZEN-8841",
            "vendor": zenix,
            "inv_date": today - timedelta(days=24),
            "due_date": today - timedelta(days=9),
            "po": None,
            "subtotal": Decimal("50000.00"),
            "tax_total": Decimal("9000.00"),
            "tax_type": TaxType.IGST,
            "confidence": 0.94,
            "hours_ago": 820,
            "items": [
                LineItem(
                    description="Laser Multifunction Printer",
                    hsn_sac="8443",
                    quantity=Decimal("2"),
                    unit_price=Decimal("25000"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("9000"),
                    line_total=Decimal("50000"),
                    confidence=0.94,
                )
            ],
            "einvoice": None,
            "desired_status": InvoiceStatus.AWAITING_PAYMENT,
            "auto_approved": False,
            "routing_reason": "Amount ₹59,000 exceeds ₹50,000 STP cap",
            "paid": Decimal("19000.00"),
            "source": ExtractionSource.OCR_REGEX,
        },
        {
            "hash": "seed-ap-workspace-3",
            "filename": "NIM-409.pdf",
            "number": "NIM-409",
            "vendor": nimbus,
            "inv_date": today - timedelta(days=62),
            "due_date": today - timedelta(days=32),
            "po": None,
            "subtotal": Decimal("18000.00"),
            "tax_total": Decimal("3240.00"),
            "tax_type": TaxType.CGST_SGST,
            "confidence": 0.98,
            "hours_ago": 1520,
            "items": [
                LineItem(
                    description="Managed Cloud Hosting (Mo)",
                    hsn_sac="9983",
                    quantity=Decimal("1"),
                    unit_price=Decimal("18000"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("3240"),
                    line_total=Decimal("18000"),
                    confidence=0.98,
                )
            ],
            "einvoice": None,
            "desired_status": InvoiceStatus.PAID,
            "auto_approved": True,
            "routing_reason": "Auto-approved (STP): recurring verified SaaS invoice under cap",
            "paid": Decimal("21240.00"),
            "source": ExtractionSource.OCR_REGEX,
        },
        {
            "hash": "seed-ap-workspace-4",
            "filename": "RAVI-221-scan.jpg",
            "number": "RAVI-221",
            "vendor": ravi,
            "inv_date": today - timedelta(days=5),
            "due_date": today + timedelta(days=2),
            "po": None,
            "subtotal": Decimal("14000.00"),
            "tax_total": Decimal("2520.00"),
            "tax_type": TaxType.IGST,
            "confidence": 0.71,
            "hours_ago": 52,
            "items": [
                LineItem(
                    description="Network Switch 24-Port",
                    hsn_sac="8517",
                    quantity=Decimal("1"),
                    unit_price=Decimal("14000"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("2520"),
                    line_total=Decimal("14000"),
                    confidence=0.68,
                )
            ],
            "einvoice": None,
            "desired_status": InvoiceStatus.REVIEW_REQUIRED,
            "auto_approved": False,
            "routing_reason": "Confidence 71% below STP threshold 90%; vendor pending KYC",
            "paid": Decimal("0"),
            "source": ExtractionSource.VLM_FALLBACK,
        },
        {
            "hash": "seed-ap-workspace-5",
            "filename": "INV-2026-1024-rescan.pdf",
            "number": "INV-2026-1024",
            "vendor": abc,
            "inv_date": inv_1024_date,
            "due_date": inv_1024_date + timedelta(days=30),
            "po": "PO-1024",
            "subtotal": Decimal("39000.00"),
            "tax_total": Decimal("7020.00"),
            "tax_type": TaxType.CGST_SGST,
            "confidence": 0.91,
            "hours_ago": 28,
            "items": [
                LineItem(
                    description="USB-C Docking Station",
                    hsn_sac="8504",
                    quantity=Decimal("5"),
                    unit_price=Decimal("5400"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("4860"),
                    line_total=Decimal("27000"),
                    confidence=0.91,
                ),
                LineItem(
                    description="Wireless Ergonomic Mouse",
                    hsn_sac="8471",
                    quantity=Decimal("10"),
                    unit_price=Decimal("1200"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("2160"),
                    line_total=Decimal("12000"),
                    confidence=0.91,
                ),
            ],
            "einvoice": None,
            "desired_status": InvoiceStatus.DUPLICATE,
            "auto_approved": False,
            "routing_reason": "Blocked: exact SHA-256 fingerprint match with INV-2026-1024",
            "paid": Decimal("0"),
            "source": ExtractionSource.OCR_REGEX,
        },
        {
            "hash": "seed-ap-workspace-6",
            "filename": "KAV-771.pdf",
            "number": "KAV-771",
            "vendor": kaveri,
            "inv_date": today - timedelta(days=6),
            "due_date": today + timedelta(days=3),
            "po": None,
            "subtotal": Decimal("88000.00"),
            "tax_total": Decimal("15840.00"),
            "tax_type": TaxType.IGST,
            "confidence": 0.92,
            "hours_ago": 44,
            "bank_ifsc_override": "YESB0000912",
            "items": [
                LineItem(
                    description="Annual Security Audit",
                    hsn_sac="9983",
                    quantity=Decimal("2"),
                    unit_price=Decimal("44000"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("15840"),
                    line_total=Decimal("88000"),
                    confidence=0.92,
                )
            ],
            "einvoice": None,
            "desired_status": InvoiceStatus.REVIEW_REQUIRED,
            "auto_approved": False,
            "routing_reason": "Elevated risk: bank IFSC changed vs. verified vendor master",
            "paid": Decimal("0"),
            "source": ExtractionSource.OCR_REGEX,
        },
        {
            "hash": "seed-ap-workspace-7",
            "filename": "VIN-312.pdf",
            "number": "VIN-312",
            "vendor": vindhya,
            "inv_date": today - timedelta(days=4),
            "due_date": today + timedelta(days=26),
            "po": None,
            "subtotal": Decimal("24800.00"),
            "tax_total": Decimal("4464.00"),
            "tax_type": TaxType.IGST,
            "confidence": 0.86,
            "hours_ago": 18,
            "items": [
                LineItem(
                    description="Freight & Cold-Chain Haul",
                    hsn_sac="9965",
                    quantity=Decimal("2"),
                    unit_price=Decimal("12400"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("4464"),
                    line_total=Decimal("24800"),
                    confidence=0.86,
                )
            ],
            "einvoice": _qr_evidence(
                "VIN-312", Decimal("29264.00"), vindhya.gstin or "", Decimal("30764.00")
            ),
            "desired_status": InvoiceStatus.REVIEW_REQUIRED,
            "auto_approved": False,
            "routing_reason": "QR/OCR total mismatch (₹1,500 delta); vendor pending KYC",
            "paid": Decimal("0"),
            "source": ExtractionSource.OCR_REGEX,
        },
        {
            "hash": "seed-ap-workspace-8",
            "filename": "SAH-518.pdf",
            "number": "SAH-518",
            "vendor": sahyadri,
            "inv_date": today - timedelta(days=10),
            "due_date": today - timedelta(days=2),
            "po": "PO-2040",
            "subtotal": Decimal("45000.00"),
            "tax_total": Decimal("8100.00"),
            "tax_type": TaxType.IGST,
            "confidence": 0.93,
            "hours_ago": 140,
            "items": [
                LineItem(
                    description="Corrugated Shipping Boxes",
                    hsn_sac="4819",
                    quantity=Decimal("100"),
                    unit_price=Decimal("450"),
                    gst_rate=Decimal("18"),
                    tax_amount=Decimal("8100"),
                    line_total=Decimal("45000"),
                    confidence=0.93,
                )
            ],
            "einvoice": None,
            "desired_status": InvoiceStatus.ON_HOLD,
            "auto_approved": False,
            "routing_reason": "Three-way mismatch: billed 100 cartons, GR-2040 received 80",
            "paid": Decimal("0"),
            "source": ExtractionSource.OCR_REGEX,
        },
    ]

    invoices_created: list[Invoice] = []
    for index, spec in enumerate(specs, start=1):
        vendor: Vendor = spec["vendor"]
        subtotal: Decimal = spec["subtotal"]
        tax_total: Decimal = spec["tax_total"]
        grand_total = subtotal + tax_total
        einvoice = spec["einvoice"] or EInvoiceDetails()
        ifsc_val = spec.get("bank_ifsc_override") or vendor.ifsc
        extraction = InvoiceExtraction(
            invoice_number=_field(spec["number"], spec["confidence"]),
            invoice_date=spec["inv_date"].isoformat(),
            due_date=spec["due_date"].isoformat(),
            po_reference=_field(spec["po"], spec["confidence"]) if spec["po"] else None,
            payment_terms=vendor.payment_terms,
            vendor=VendorDetails(
                name=_field(vendor.name, spec["confidence"]),
                gstin=_field(vendor.gstin, spec["confidence"]),
                pan=_field(vendor.pan, spec["confidence"]),
                address=_field(vendor.address, spec["confidence"]),
                bank_name=_field(vendor.bank_name, spec["confidence"])
                if vendor.bank_name
                else None,
                ifsc=_field(ifsc_val, spec["confidence"]) if ifsc_val else None,
            ),
            buyer=BuyerDetails(
                name=_field("Northstar Retail Pvt Ltd", 0.98),
                gstin=_field("27AAACN4321P1ZA", 0.96),
                pan=_field("AAACN4321P", 0.95),
            ),
            line_items=spec["items"],
            taxes=[
                TaxDetails(tax_type=spec["tax_type"], rate_percent=Decimal("18"), amount=tax_total)
            ],
            subtotal=subtotal,
            tax_total=tax_total,
            grand_total=grand_total,
            currency="INR",
            einvoice=einvoice,
            overall_confidence=spec["confidence"],
            extraction_source=spec["source"],
        )
        created_at = _ts(spec["hours_ago"])
        ocr_text = (
            f"{vendor.name}\nGSTIN: {vendor.gstin}\n"
            f"Invoice No: {spec['number']}\n"
            f"Invoice Date: {spec['inv_date'].isoformat()}\n"
            f"Due Date: {spec['due_date'].isoformat()}\n"
            f"Grand Total: INR {grand_total:,.2f}\n"
            f"Terms: {vendor.payment_terms}"
        )
        document = Document(
            tenant_id="local",
            filename=spec["filename"],
            original_filename=spec["filename"],
            file_path="",
            file_size_bytes=0,
            mime_type="application/pdf" if spec["filename"].endswith(".pdf") else "image/jpeg",
            page_count=1,
            status="completed",
            extraction_result=extraction.model_dump(mode="json"),
            ocr_text=ocr_text,
            overall_confidence=spec["confidence"],
            processing_time_ms=420 + index * 75,
            extraction_source=spec["source"].value,
            vendor_name=vendor.name,
            grand_total=float(grand_total),
            currency="INR",
            document_hash=spec["hash"],
            created_at=created_at,
            updated_at=created_at,
        )
        session.add(document)
        await session.flush()

        invoice = await project_document(session, document)
        if invoice is None:
            continue

        # Normalize timestamps and showcase routing / workflow telemetry
        invoice.created_at = created_at
        invoice.updated_at = created_at + timedelta(hours=1)
        invoice.status = spec["desired_status"].value
        invoice.auto_approved = spec["auto_approved"]
        invoice.routing_reason = spec["routing_reason"]
        invoice.ocr_text = ocr_text
        if spec["desired_status"] == InvoiceStatus.REVIEW_REQUIRED:
            invoice.review_reason = spec["routing_reason"]

        if spec["desired_status"] == InvoiceStatus.PAID:
            session.add(
                Payment(
                    invoice_id=invoice.id,
                    tenant_id="local",
                    amount=spec["paid"],
                    payment_date=today - timedelta(days=34),
                    method="bank_transfer",
                    reference="UTR-SEED-NIM409",
                    created_at=created_at + timedelta(days=28),
                )
            )
            session.add(
                WorkflowEvent(
                    invoice_id=invoice.id,
                    tenant_id="local",
                    action="payment_recorded",
                    from_status=InvoiceStatus.APPROVED.value,
                    to_status=InvoiceStatus.PAID.value,
                    actor="treasury_bot",
                    comment="Full recurring SaaS settlement confirmed",
                    created_at=created_at + timedelta(days=28),
                )
            )
        elif spec["desired_status"] == InvoiceStatus.AWAITING_PAYMENT:
            session.add(
                Payment(
                    invoice_id=invoice.id,
                    tenant_id="local",
                    amount=spec["paid"],
                    payment_date=today - timedelta(days=14),
                    method="bank_transfer",
                    reference="UTR-SEED-ZEN8841",
                    created_at=created_at + timedelta(days=10),
                )
            )
            session.add(
                WorkflowEvent(
                    invoice_id=invoice.id,
                    tenant_id="local",
                    action="approve",
                    from_status=InvoiceStatus.REVIEW_REQUIRED.value,
                    to_status=InvoiceStatus.APPROVED.value,
                    actor="ap_manager",
                    comment="Hardware delivery confirmed; exceeds STP cap",
                    override_reason="Approved above ₹50,000 cap after warehouse confirmation",
                    created_at=created_at + timedelta(days=3),
                )
            )
        elif spec["desired_status"] == InvoiceStatus.ON_HOLD:
            session.add(
                WorkflowEvent(
                    invoice_id=invoice.id,
                    tenant_id="local",
                    action="hold",
                    from_status=InvoiceStatus.REVIEW_REQUIRED.value,
                    to_status=InvoiceStatus.ON_HOLD.value,
                    actor="ap_lead",
                    comment="Holding payment until warehouse receives final 20 cartons",
                    created_at=created_at + timedelta(hours=36),
                )
            )
        elif (
            spec["desired_status"] == InvoiceStatus.REVIEW_REQUIRED and spec["number"] == "RAVI-221"
        ):
            session.add(
                AuditEntryModel(
                    document_id=document.id,
                    tenant_id="local",
                    field_path="po_reference.value",
                    old_value=None,
                    new_value="PO-3011",
                    corrected_by="ap_lead",
                    timestamp=_ts(20),
                )
            )

        await recalculate_outstanding(session, invoice)
        invoices_created.append(invoice)

    await session.flush()
    return {
        "vendors": len(vendors),
        "purchase_orders": 2,
        "invoices": len(invoices_created),
    }


async def seed(reset: bool = False) -> None:
    await init_db()
    async with async_session_factory() as session:
        counts = await seed_into_session(session, reset=reset)
        await session.commit()
        if counts.get("skipped"):
            print("Seed workspace already exists")
        else:
            print(
                f"Seeded {counts['invoices']} invoices, {counts['vendors']} vendors, "
                f"and {counts['purchase_orders']} POs"
            )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Seed or reset the fictional AP workspace")
    parser.add_argument("--reset", action="store_true", help="Remove existing seeded records first")
    asyncio.run(seed(reset=parser.parse_args().reset))
