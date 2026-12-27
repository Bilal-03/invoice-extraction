# Benchmarking & Evaluation Methodology

This document explains how every number displayed in the **Case Study & Metrics** view of Invoice Intelligence is generated, what it measures, and — critically — what it does **not** claim.

## Reproduce the Benchmark

From `backend/`:

```bash
# 1. Generate 40 deterministic multi-layout synthetic Indian GST invoices
#    (10 vendors, valid checksum GSTINs/PANs, 6 layouts, 1–4 line items,
#     CGST+SGST vs. IGST, 3 duplicates, 2 arithmetic mismatches, 10 distorted scans)
python -m eval.generate_synthetic --output-dir eval/datasets/synthetic-v2 --count 40 --distorted

# 2a. Rules + validation evaluation (works anywhere without Tesseract binary)
python -m eval.run_benchmark eval/datasets/synthetic-v2/manifest.json \
  --text-layer-only \
  --output-dir eval/results \
  --sync-frontend ../frontend/public/demo-assets/benchmark-report.json

# 2b. Full raster OCR evaluation (Linux/Docker/CI with tesseract-ocr installed)
python -m eval.run_benchmark eval/datasets/synthetic-v2/manifest.json \
  --output-dir eval/results \
  --sync-frontend ../frontend/public/demo-assets/benchmark-report.json
```

You can also evaluate an external public dataset (such as a local SROIE or CORD subset) without committing copyrighted files by pointing `run_benchmark` at your own manifest inside the gitignored `backend/eval/datasets/` directory.

## Real Before-vs-After Finding (Synthetic GST v2, Text-Layer Rules)

Running the upgraded 40-invoice benchmark against the original deterministic extractor surfaced **three real-world defects** immediately:

| Metric (40 synthetic GST invoices, text-layer rules) | Before Extractor Fixes | After Extractor Fixes |
| --- | ---: | ---: |
| Macro header field F1 (11 fields) | 72.73% | **100.00%** |
| `subtotal` / `tax_total` / `grand_total` F1 | 0.000 / 0.000 / 0.000 | **1.000 / 1.000 / 1.000** |
| Line-item row F1 | 100.00% | **100.00%** |
| Line-item cell accuracy | 55.31% | **100.00%** |
| Strict document exact match | 0.00% | **100.00%** |
| Duplicate detection recall | 3/3 (100%) | **3/3 (100%)** |
| Arithmetic mismatch catch recall | 2/2 (100%) | **2/2 (100%)** |
| Rules + validation latency (p50 / p95) | 9 / 25 ms | **5 / 8 ms** |

Root causes fixed in `backend/app/services/field_extractor.py`:
1. **`INR` / `Rs.` currency prefixes + colon labels:** `_extract_taxes` and `_extract_grand_total` only matched symbols (`₹`, `$`, `€`, `£`), causing `Subtotal: INR 93,000.00` and `CGST 9%: INR 8,370.00` to miss.
2. **Label bleed in `_extract_amount`:** Searching `+200` chars forward caused `Subtotal` to swallow `Grand Total`. Adding a same-line labeled match first fixed this cleanly.
3. **HSN & model-number interference in line-item quantity:** Picking the first integer in a line grabbed `24` from `"24-Port"` or HSN `9983` instead of the quantity column. Matching `<description> <hsn> <qty>` first fixed row cell accuracy from `55.31%` to `100.00%`.

## Important Caveats & Honest Limitations

- **Text-layer vs. raster OCR:** The bundled report (`--text-layer-only`) evaluates `SpatialLayoutExtractor` + `ValidationService` over clean `manifest` OCR text — it does **not** include Tesseract/PP-StructureV3 raster OCR noise. Do not cite `100.0%` as scanned-document production accuracy. Run step `2b` inside Docker/CI (`tesseract-ocr` installed) or on real SROIE scans to measure raster OCR CER/WER and end-to-end accuracy.
- **Modeled time savings:** The confidence-threshold sweep models:
  - Baseline manual inspection: `180s` per invoice
  - STP spot-audit: `20s` per invoice
  - Assisted human review queue: `95s` per exception invoice
  These are transparent **product modeling assumptions**, not production ERP telemetry.
- **Severity vs. STP escape:** In the sweep table, `arithmetic` mismatch flags caught `2/2` mismatches (`100%` recall), yet appeared in `error_escape_count` if configured below `error` severity in rule-only mode (before AP DB risk-scoring blocks them). This highlights why production STP requires **both** confidence thresholds **and** blocking validation/risk gates (as implemented in `ap_service.project_document`).
