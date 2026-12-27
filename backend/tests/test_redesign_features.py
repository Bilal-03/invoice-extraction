"""Unit and integration tests for Phase 1–3 redesign features."""

from __future__ import annotations

import json
from decimal import Decimal
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from sqlalchemy import event, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.adapters.vlm.gemini_client import GeminiVLMClient
from app.adapters.vlm.groq_client import GroqClient
from app.api.v1.deps import build_vlm_client
from app.core.config import PipelineProfile, Settings, VLMProvider
from app.core.database import Base
from app.domain.entities import Document, Invoice, Vendor, WorkflowEvent
from app.domain.schemas import (
    FieldValue,
    InvoiceExtraction,
    InvoiceStatus,
    LineItem,
    PolicySimulationRequest,
    TaxDetails,
    TaxType,
    VendorDetails,
    VendorOnboardingStatus,
    WorkflowAction,
)
from app.services.ap_service import (
    OverrideReasonRequiredError,
    apply_field_correction,
    apply_workflow_action,
    get_invoice_bundles,
    get_or_create_policy,
    project_document,
    simulate_policy,
)
from eval.run_benchmark import score_records


def _clean_extraction(
    number: str = "INV-STP-1",
    vendor_name: str = "Verified Corp",
    gstin: str = "27AABCU9603R1ZM",
    confidence: float = 0.96,
    subtotal: Decimal = Decimal("10000"),
    tax: Decimal = Decimal("1800"),
) -> InvoiceExtraction:
    total = subtotal + tax
    return InvoiceExtraction(
        invoice_number=FieldValue(value=number, confidence=confidence),
        invoice_date="2026-08-01",
        due_date="2026-08-31",
        vendor=VendorDetails(
            name=FieldValue(value=vendor_name, confidence=confidence),
            gstin=FieldValue(value=gstin, confidence=confidence),
        ),
        line_items=[
            LineItem(
                description="Laptop Accessories",
                quantity=Decimal("1"),
                unit_price=subtotal,
                line_total=subtotal,
                confidence=confidence,
            )
        ],
        taxes=[TaxDetails(tax_type=TaxType.CGST_SGST, rate_percent=Decimal("18"), amount=tax)],
        subtotal=subtotal,
        tax_total=tax,
        grand_total=total,
        currency="INR",
        overall_confidence=confidence,
    )


async def _make_session():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    return engine, factory


@pytest.mark.asyncio
async def test_stp_auto_approval_respects_vendor_kyc_and_threshold():
    engine, factory = await _make_session()
    try:
        async with factory() as session:
            # 1) New vendor starts pending_verification -> must route to review_required
            ext1 = _clean_extraction("INV-1", "Fresh Vendor", "27AABCU9603R1ZM")
            doc1 = Document(
                tenant_id="local",
                filename="pending.pdf",
                original_filename="pending.pdf",
                file_path="p.pdf",
                status="completed",
                extraction_result=ext1.model_dump(mode="json"),
            )
            session.add(doc1)
            await session.flush()
            inv1 = await project_document(session, doc1)
            assert inv1 is not None
            assert inv1.status == InvoiceStatus.REVIEW_REQUIRED.value
            assert inv1.auto_approved is False
            assert "pending verification" in (inv1.routing_reason or "").lower()

            # 2) Verify vendor and project a fresh clean invoice under cap -> auto-approved!
            vendor = await session.get(Vendor, inv1.vendor_id)
            assert vendor is not None
            vendor.onboarding_status = VendorOnboardingStatus.VERIFIED.value
            ext2 = _clean_extraction("INV-2", "Fresh Vendor", "27AABCU9603R1ZM")
            doc2 = Document(
                tenant_id="local",
                filename="verified.pdf",
                original_filename="verified.pdf",
                file_path="v.pdf",
                status="completed",
                extraction_result=ext2.model_dump(mode="json"),
            )
            session.add(doc2)
            await session.flush()
            inv2 = await project_document(session, doc2)
            assert inv2 is not None
            assert inv2.status == InvoiceStatus.APPROVED.value
            assert inv2.auto_approved is True
            assert "Auto-approved (STP)" in (inv2.routing_reason or "")
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_override_requires_reason_when_policy_enforced():
    engine, factory = await _make_session()
    try:
        async with factory() as session:
            ext_r = _clean_extraction("INV-R1", "Risky Co", "27INVALID0000Z1")
            doc = Document(
                tenant_id="local",
                filename="risk.pdf",
                original_filename="risk.pdf",
                file_path="r.pdf",
                status="completed",
                extraction_result=ext_r.model_dump(mode="json"),
            )
            session.add(doc)
            await session.flush()
            inv = await project_document(session, doc)
            assert inv is not None
            inv.risk_level = "high"
            inv.risk_score = 55
            await session.flush()

            with pytest.raises(OverrideReasonRequiredError):
                await apply_workflow_action(
                    session,
                    inv,
                    WorkflowAction.APPROVE,
                    actor="reviewer",
                    override=True,
                    comment="   ",
                )

            await apply_workflow_action(
                session,
                inv,
                WorkflowAction.APPROVE,
                actor="reviewer",
                override=True,
                comment="Verified directly with vendor finance lead",
            )
            assert inv.status == InvoiceStatus.APPROVED.value
            ev = await session.scalar(
                select(WorkflowEvent)
                .where(WorkflowEvent.invoice_id == inv.id)
                .order_by(WorkflowEvent.created_at.desc())
            )
            assert ev is not None
            assert ev.override_reason == "Verified directly with vendor finance lead"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_policy_simulation_and_bulk_bundles_query_count():
    engine, factory = await _make_session()
    try:
        async with factory() as session:
            for i in range(6):
                ext = _clean_extraction(
                    f"INV-B{i}",
                    f"Vendor {i}",
                    confidence=0.95 if i % 2 == 0 else 0.72,
                    subtotal=Decimal("10000"),
                    tax=Decimal("1800"),
                )
                doc = Document(
                    tenant_id="local",
                    filename=f"b{i}.pdf",
                    original_filename=f"b{i}.pdf",
                    file_path=f"b{i}.pdf",
                    status="completed",
                    extraction_result=ext.model_dump(mode="json"),
                )
                session.add(doc)
                await session.flush()
                inv = await project_document(session, doc)
                assert inv is not None
                if i % 2 == 0:
                    vendor = await session.get(Vendor, inv.vendor_id)
                    vendor.onboarding_status = VendorOnboardingStatus.VERIFIED.value
            await session.flush()

            policy = await get_or_create_policy(session, "local")
            assert policy.auto_approve_threshold == 0.90
            sim = await simulate_policy(
                session,
                "local",
                PolicySimulationRequest(
                    auto_approve_threshold=0.90,
                    max_auto_approve_amount=Decimal("50000"),
                    require_verified_vendor_for_stp=True,
                    require_po_match_for_stp=False,
                ),
            )
            assert sim.total_invoices == 6
            assert len(sim.curve) == 9
            assert 0 <= sim.active_stp_rate <= 1

            # Verify shared correction helper updates extraction and records audit entry
            sample_doc = await session.scalar(select(Document).limit(1))
            assert sample_doc is not None
            await apply_field_correction(
                session,
                sample_doc,
                field_path="payment_terms",
                new_value="Net 45",
                actor="tester",
                tenant_id="local",
            )
            assert sample_doc.extraction_result["payment_terms"] == "Net 45"

            # Verify bulk bundle loader uses bounded queries regardless of invoice count
            invoices = list(await session.scalars(select(Invoice)))
            query_count = 0

            def _count(_conn, _cursor, _stmt, _params, _ctx, _many):
                nonlocal query_count
                query_count += 1

            event.listen(engine.sync_engine, "before_cursor_execute", _count)
            try:
                bundles = await get_invoice_bundles(session, invoices, "local")
            finally:
                event.remove(engine.sync_engine, "before_cursor_execute", _count)
            assert len(bundles) == 6
            assert query_count <= 12
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_gemini_and_groq_clients_and_auto_resolution():
    # Auto resolution prefers Gemini > Groq > Ollama
    s_gem = Settings(
        pipeline_profile=PipelineProfile.DEMO_LITE,
        vlm_enabled=True,
        vlm_provider=VLMProvider.AUTO,
        gemini_api_key="test-gem-key",
        groq_api_key="test-groq-key",
    )
    assert isinstance(build_vlm_client(s_gem), GeminiVLMClient)

    s_groq = Settings(
        pipeline_profile=PipelineProfile.DEMO_LITE,
        vlm_enabled=True,
        vlm_provider=VLMProvider.AUTO,
        gemini_api_key=None,
        groq_api_key="test-groq-key",
    )
    assert isinstance(build_vlm_client(s_groq), GroqClient)

    # Mock Gemini Q&A response
    fake_gem_resp = MagicMock()
    fake_gem_resp.raise_for_status = MagicMock()
    fake_gem_resp.json.return_value = {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {
                            "text": json.dumps(
                                {"answer": "Due 2026-08-31", "evidence": ["invoice.due_date"]}
                            )
                        }
                    ]
                }
            }
        ]
    }
    mock_client = AsyncMock()
    mock_client.post.return_value = fake_gem_resp
    mock_cm = AsyncMock()
    mock_cm.__aenter__.return_value = mock_client
    with patch("app.adapters.vlm.gemini_client.httpx.AsyncClient", return_value=mock_cm):
        gem = GeminiVLMClient(api_key="k", model="gemini-2.5-flash")
        ans = await gem.answer_question("When is it due?", {"invoice": {}}, "Due 2026-08-31")
        assert ans.grounded is True
        assert ans.provider == "gemini/gemini-2.5-flash"
        assert "2026-08-31" in ans.answer

    # Mock Groq Q&A response
    fake_groq_resp = MagicMock()
    fake_groq_resp.raise_for_status = MagicMock()
    fake_groq_resp.json.return_value = {
        "choices": [
            {
                "message": {
                    "content": json.dumps({"answer": "Total INR 11,800", "evidence": ["totals"]})
                }
            }
        ]
    }
    mock_client2 = AsyncMock()
    mock_client2.post.return_value = fake_groq_resp
    mock_cm2 = AsyncMock()
    mock_cm2.__aenter__.return_value = mock_client2
    with patch("app.adapters.vlm.groq_client.httpx.AsyncClient", return_value=mock_cm2):
        groq = GroqClient(api_key="k", model="llama-3.3-70b-versatile")
        ans2 = await groq.answer_question("Total?", {}, "Total 11800")
        assert ans2.provider == "groq/llama-3.3-70b-versatile"
        assert "11,800" in ans2.answer


def test_benchmark_scoring_v2_covers_11_fields_duplicates_and_sweep():
    base_expected = {
        "invoice_number": {"value": "SYN-2026-1001"},
        "invoice_date": "2026-07-01",
        "due_date": "2026-07-31",
        "po_reference": {"value": "PO-3000"},
        "vendor": {
            "name": {"value": "ABC Technologies Pvt Ltd"},
            "gstin": {"value": "27AAACA1234B1Z5"},
            "pan": {"value": "AAACA1234B"},
        },
        "line_items": [
            {
                "description": "USB-C Dock",
                "quantity": 2,
                "unit_price": 5000,
                "discount": 0,
                "line_total": 10000,
            },
            {
                "description": "Wireless Mouse",
                "quantity": 1,
                "unit_price": 800,
                "discount": 0,
                "line_total": 800,
            },
        ],
        "subtotal": 10800,
        "tax_total": 1944,
        "grand_total": 12744,
        "currency": "INR",
    }
    # Reversed line items still match via description similarity!
    pred_clean = {
        **base_expected,
        "line_items": list(reversed(base_expected["line_items"])),
        "overall_confidence": 0.96,
        "validation_flags": [{"rule": "arithmetic", "passed": True, "severity": "info"}],
        "processing_time_ms": 410,
        "extraction_source": "ocr_regex",
    }
    pred_mismatch = {
        **pred_clean,
        "grand_total": 13994,
        "overall_confidence": 0.78,
        "validation_flags": [{"rule": "arithmetic", "passed": False, "severity": "error"}],
    }
    metrics = score_records(
        [
            {"id": "1", "category": "clean", "expected": base_expected, "predicted": pred_clean},
            {
                "id": "2",
                "category": "duplicate",
                "is_duplicate": True,
                "expected": base_expected,
                "predicted": pred_clean,
            },
            {
                "id": "3",
                "category": "arithmetic_mismatch",
                "is_arithmetic_mismatch": True,
                "expected": {**base_expected, "grand_total": 13994},
                "predicted": pred_mismatch,
            },
        ]
    )
    assert metrics["documents"] == 3
    assert metrics["line_items"]["row_f1"] == 1.0
    assert metrics["controls"]["duplicate_caught"] == 1
    assert metrics["controls"]["arithmetic_mismatch_caught"] == 1
    assert len(metrics["threshold_sweep"]) == 9


@pytest.mark.asyncio
async def test_review_count_and_benchmark_fallback_endpoints():
    from app.api.v1.routers.ap import get_latest_benchmark, get_review_count

    engine, factory = await _make_session()
    try:
        async with factory() as session:
            # 1 verified clean STP invoice (approved, low risk -> NOT counted)
            ext1 = _clean_extraction("INV-OK", "Verified Corp", "27AABCU9603R1ZM")
            doc1 = Document(
                tenant_id="local",
                filename="ok.pdf",
                original_filename="ok.pdf",
                file_path="",
                status="completed",
                extraction_result=ext1.model_dump(mode="json"),
            )
            session.add(doc1)
            await session.flush()
            inv1 = await project_document(session, doc1)
            assert inv1 is not None
            inv1.status = InvoiceStatus.APPROVED.value

            # 1 review_required invoice -> counted
            ext2 = _clean_extraction("INV-REV", "Pending Corp", "29AABCZ5678C1Z2", confidence=0.7)
            doc2 = Document(
                tenant_id="local",
                filename="rev.pdf",
                original_filename="rev.pdf",
                file_path="",
                status="completed",
                extraction_result=ext2.model_dump(mode="json"),
            )
            session.add(doc2)
            await session.flush()
            inv2 = await project_document(session, doc2)
            assert inv2 is not None
            inv2.status = InvoiceStatus.REVIEW_REQUIRED.value

            # 1 approved BUT high risk -> counted
            ext3 = _clean_extraction("INV-HR", "Risk Corp", "33AABCK3456E1Z8")
            doc3 = Document(
                tenant_id="local",
                filename="hr.pdf",
                original_filename="hr.pdf",
                file_path="",
                status="completed",
                extraction_result=ext3.model_dump(mode="json"),
            )
            session.add(doc3)
            await session.flush()
            inv3 = await project_document(session, doc3)
            assert inv3 is not None
            inv3.status = InvoiceStatus.APPROVED.value
            inv3.risk_level = "high"

            await session.flush()
            res = await get_review_count(db=session, tenant_id="local")
            assert res == {"count": 2}
    finally:
        await engine.dispose()

    bench = await get_latest_benchmark()
    assert bench["documents"] >= 1
    assert "macro_field_f1" in bench
    assert "threshold_sweep" in bench


@pytest.mark.asyncio
async def test_supabase_storage_sets_matching_content_type():
    from app.adapters.storage.supabase_storage import SupabaseStorage

    seen_headers: list[dict] = []

    def _fake_post(_url, headers=None, content=None, timeout=None):
        seen_headers.append(headers or {})
        resp = MagicMock()
        resp.raise_for_status = MagicMock()
        return resp

    storage = SupabaseStorage("https://example.supabase.co", "fake-key", "documents")
    with patch("app.adapters.storage.supabase_storage.httpx.post", side_effect=_fake_post):
        await storage.upload(b"jpg", "abc.jpg")
        await storage.upload(b"png", "abc.png")
        await storage.upload(b"pdf", "abc.pdf")

    assert [h["Content-Type"] for h in seen_headers] == [
        "image/jpeg",
        "image/png",
        "application/pdf",
    ]
