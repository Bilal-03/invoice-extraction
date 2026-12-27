"""Run the extraction pipeline against a labeled manifest and report honest quality metrics.

Supports:
- 11 header fields (exact match + numeric tolerance ±0.01 for monetary amounts)
- Description-similarity greedy matching for line-item row F1 & cell accuracy
- OCR CER/WER before vs. after preprocessing (when expected_ocr_text is provided)
- Validation / duplicate / arithmetic mismatch catch rates
- Confidence-threshold sweep (STP auto-approve rate vs. review-queue escalation
  vs. error-escape rate vs. modeled inspection-time reduction)

Manifest format:
[
  {"id": "syn-0001", "file": "invoice-0001.png", "expected": { ...InvoiceExtraction fields... }}
]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
from collections import defaultdict
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from app.api.v1.deps import build_ocr_engine, build_vlm_client
from app.core.config import get_settings
from app.services.extraction_service import ExtractionService

CORE_FIELDS = (
    "invoice_number",
    "invoice_date",
    "due_date",
    "po_number",
    "vendor_name",
    "vendor_gstin",
    "vendor_pan",
    "subtotal",
    "tax_total",
    "grand_total",
    "currency",
)
NUMERIC_FIELDS = {"subtotal", "tax_total", "grand_total"}

# Transparent baseline assumptions used ONLY for modeled time-saving projections.
# Clearly labeled in both JSON and Markdown reports as modeled estimates.
BASELINE_MANUAL_SECONDS = 180.0
STP_AUDIT_SECONDS = 20.0
REVIEW_QUEUE_SECONDS = 95.0


def normalize(value: Any) -> str:
    if isinstance(value, dict) and "value" in value:
        value = value["value"]
    return "" if value is None else " ".join(str(value).casefold().split())


def values_match(field: str, truth_raw: Any, guess_raw: Any) -> bool:
    truth = normalize(truth_raw)
    guess = normalize(guess_raw)
    if not truth and not guess:
        return True
    if field in NUMERIC_FIELDS and truth and guess:
        try:
            return abs(float(truth.replace(",", "")) - float(guess.replace(",", ""))) <= 0.01
        except ValueError:
            return truth == guess
    return truth == guess


def edit_distance(left: list[str] | str, right: list[str] | str) -> int:
    previous = list(range(len(right) + 1))
    for index, left_item in enumerate(left, 1):
        current = [index]
        for other_index, right_item in enumerate(right, 1):
            current.append(
                min(
                    current[-1] + 1,
                    previous[other_index] + 1,
                    previous[other_index - 1] + int(left_item != right_item),
                )
            )
        previous = current
    return previous[-1]


def field_value(record: dict[str, Any], field: str) -> Any:
    if field == "vendor_name":
        return ((record.get("vendor") or {}).get("name") or {}).get("value")
    if field == "vendor_gstin":
        return ((record.get("vendor") or {}).get("gstin") or {}).get("value")
    if field == "vendor_pan":
        return ((record.get("vendor") or {}).get("pan") or {}).get("value")
    if field == "po_number":
        return (record.get("po_reference") or {}).get("value")
    return record.get(field)


def _match_line_items(
    expected_items: list[dict[str, Any]],
    predicted_items: list[dict[str, Any]],
    min_similarity: float = 0.5,
) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """Greedy best description-similarity pairing (order-independent)."""
    pairs: list[tuple[float, int, int]] = []
    for ei, exp in enumerate(expected_items):
        exp_desc = normalize(exp.get("description"))
        for pi, pred in enumerate(predicted_items):
            pred_desc = normalize(pred.get("description"))
            score = (
                SequenceMatcher(None, exp_desc, pred_desc).ratio() if exp_desc or pred_desc else 1.0
            )
            if score >= min_similarity:
                pairs.append((score, ei, pi))
    pairs.sort(reverse=True)
    used_exp: set[int] = set()
    used_pred: set[int] = set()
    matched: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for _, ei, pi in pairs:
        if ei in used_exp or pi in used_pred:
            continue
        used_exp.add(ei)
        used_pred.add(pi)
        matched.append((expected_items[ei], predicted_items[pi]))
    return matched


def _numeric_equal(left: Any, right: Any) -> bool:
    try:
        return abs(float(left or 0) - float(right or 0)) <= 0.01
    except (TypeError, ValueError):
        return normalize(left) == normalize(right)


def _threshold_sweep(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    thresholds = [0.50, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90, 0.95]
    total = max(1, len(records))
    sweep: list[dict[str, Any]] = []
    for threshold in thresholds:
        stp_count = 0
        error_escapes = 0
        for rec in records:
            pred = rec["predicted"]
            conf = float(pred.get("overall_confidence") or 0.0)
            flags = pred.get("validation_flags") or []
            has_error_flag = any(
                (not f.get("passed", True)) and f.get("severity") == "error" for f in flags
            )
            eligible = conf >= threshold and not has_error_flag and not rec.get("is_duplicate")
            if eligible:
                stp_count += 1
                if not rec.get("_doc_exact_match", False) or rec.get("is_arithmetic_mismatch"):
                    error_escapes += 1
        stp_rate = stp_count / total
        review_rate = 1.0 - stp_rate
        assisted_seconds = stp_rate * STP_AUDIT_SECONDS + review_rate * REVIEW_QUEUE_SECONDS
        modeled_time_saved_pct = (
            (BASELINE_MANUAL_SECONDS - assisted_seconds) / BASELINE_MANUAL_SECONDS
        ) * 100
        sweep.append(
            {
                "threshold": threshold,
                "stp_count": stp_count,
                "review_count": len(records) - stp_count,
                "stp_rate": round(stp_rate, 4),
                "review_rate": round(review_rate, 4),
                "error_escape_count": error_escapes,
                "error_escape_rate": round(error_escapes / max(1, stp_count), 4),
                "modeled_seconds_per_invoice": round(assisted_seconds, 1),
                "modeled_time_saved_pct": round(modeled_time_saved_pct, 1),
            }
        )
    return sweep


def score_records(records: list[dict[str, Any]]) -> dict[str, Any]:
    field_counts: dict[str, dict[str, int]] = defaultdict(lambda: {"tp": 0, "fp": 0, "fn": 0})
    exact_documents = 0
    row_true_positive = row_predicted = row_expected = 0
    cell_matches = cell_total = 0
    latencies: list[float] = []
    sources: dict[str, int] = defaultdict(int)
    by_category: dict[str, dict[str, int]] = defaultdict(lambda: {"count": 0, "exact": 0})
    ocr_errors = {
        "before": {"characters": 0, "character_total": 0, "words": 0, "word_total": 0},
        "after": {"characters": 0, "character_total": 0, "words": 0, "word_total": 0},
    }

    dup_total = dup_caught = 0
    mismatch_total = mismatch_caught = 0
    seen_keys: set[tuple[str, str]] = set()

    enriched: list[dict[str, Any]] = []
    for record in records:
        expected = record["expected"]
        predicted = record["predicted"]
        category = str(record.get("category", "all"))
        by_category[category]["count"] += 1

        all_match = True
        for field in CORE_FIELDS:
            truth = normalize(field_value(expected, field))
            guess = normalize(field_value(predicted, field))
            if not truth:
                if guess:
                    field_counts[field]["fp"] += 1
                    all_match = False
                continue
            if values_match(field, field_value(expected, field), field_value(predicted, field)):
                field_counts[field]["tp"] += 1
            else:
                if guess:
                    field_counts[field]["fp"] += 1
                field_counts[field]["fn"] += 1
                all_match = False

        exact_documents += int(all_match)
        by_category[category]["exact"] += int(all_match)

        expected_items = expected.get("line_items") or []
        predicted_items = predicted.get("line_items") or []
        row_expected += len(expected_items)
        row_predicted += len(predicted_items)
        matched_pairs = _match_line_items(expected_items, predicted_items)
        row_true_positive += len(matched_pairs)
        for exp_item, pred_item in matched_pairs:
            for cell in ("description", "quantity", "unit_price", "discount", "line_total"):
                cell_total += 1
                if cell == "description":
                    cell_matches += int(
                        SequenceMatcher(
                            None, normalize(exp_item.get(cell)), normalize(pred_item.get(cell))
                        ).ratio()
                        >= 0.8
                    )
                else:
                    cell_matches += int(_numeric_equal(exp_item.get(cell), pred_item.get(cell)))

        # Duplicate detection check (based on predicted GSTIN + invoice_number)
        pred_key = (
            normalize(field_value(predicted, "vendor_gstin")),
            normalize(field_value(predicted, "invoice_number")),
        )
        if record.get("is_duplicate"):
            dup_total += 1
            if all(pred_key) and pred_key in seen_keys:
                dup_caught += 1
        elif all(pred_key):
            seen_keys.add(pred_key)

        # Arithmetic mismatch catch rate (via ValidationFlag rule="arithmetic")
        if record.get("is_arithmetic_mismatch"):
            mismatch_total += 1
            flags = predicted.get("validation_flags") or []
            if any(f.get("rule") == "arithmetic" and not f.get("passed", True) for f in flags):
                mismatch_caught += 1

        latency = predicted.get("processing_time_ms")
        if latency is not None:
            latencies.append(float(latency))
        sources[str(predicted.get("extraction_source", "unknown"))] += 1
        expected_ocr = record.get("expected_ocr_text")
        if expected_ocr is not None:
            expected_text = str(expected_ocr)
            expected_words = expected_text.split()
            for stage, record_key in (
                ("before", "predicted_ocr_text_before"),
                ("after", "predicted_ocr_text"),
            ):
                if record.get(record_key) is None:
                    continue
                predicted_text = str(record[record_key])
                ocr_errors[stage]["characters"] += edit_distance(expected_text, predicted_text)
                ocr_errors[stage]["character_total"] += len(expected_text)
                ocr_errors[stage]["words"] += edit_distance(expected_words, predicted_text.split())
                ocr_errors[stage]["word_total"] += len(expected_words)

        enriched.append({**record, "_doc_exact_match": all_match})

    def prf(counts: dict[str, int]) -> dict[str, float]:
        precision = counts["tp"] / max(1, counts["tp"] + counts["fp"])
        recall = counts["tp"] / max(1, counts["tp"] + counts["fn"])
        f1 = 2 * precision * recall / max(1e-12, precision + recall)
        return {"precision": round(precision, 4), "recall": round(recall, 4), "f1": round(f1, 4)}

    field_metrics = {field: prf(field_counts[field]) for field in CORE_FIELDS}
    macro_f1 = round(sum(m["f1"] for m in field_metrics.values()) / len(CORE_FIELDS), 4)
    row_precision = row_true_positive / max(1, row_predicted)
    row_recall = row_true_positive / max(1, row_expected)
    ordered_latencies = sorted(latencies)
    p95_index = max(0, min(len(ordered_latencies) - 1, int(len(ordered_latencies) * 0.95) - 1))
    total = len(records)

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "documents": total,
        "evaluation_mode": records[0].get("evaluation_mode", "ocr_pipeline") if records else "none",
        "exact_match_accuracy": round(exact_documents / max(1, total), 4),
        "macro_field_f1": macro_f1,
        "fields": field_metrics,
        "line_items": {
            "row_precision": round(row_precision, 4),
            "row_recall": round(row_recall, 4),
            "row_f1": round(
                2 * row_precision * row_recall / max(1e-12, row_precision + row_recall), 4
            ),
            "cell_accuracy": round(cell_matches / max(1, cell_total), 4),
        },
        "controls": {
            "duplicate_total": dup_total,
            "duplicate_caught": dup_caught,
            "duplicate_recall": round(dup_caught / max(1, dup_total), 4) if dup_total else None,
            "arithmetic_mismatch_total": mismatch_total,
            "arithmetic_mismatch_caught": mismatch_caught,
            "arithmetic_mismatch_recall": (
                round(mismatch_caught / max(1, mismatch_total), 4) if mismatch_total else None
            ),
        },
        "categories": {
            cat: {
                "count": vals["count"],
                "exact_match": round(vals["exact"] / max(1, vals["count"]), 4),
            }
            for cat, vals in sorted(by_category.items())
        },
        "latency_ms": {
            "p50": round(statistics.median(latencies), 2) if latencies else 0,
            "p95": round(ordered_latencies[p95_index], 2) if latencies else 0,
        },
        "sources": dict(sources),
        "vlm_fallback_rate": round(
            sum(sources.get(source, 0) for source in ("vlm_fallback", "local_vlm")) / max(1, total),
            4,
        ),
        "ocr": {
            stage: {
                "cer": round(values["characters"] / max(1, values["character_total"]), 4),
                "wer": round(values["words"] / max(1, values["word_total"]), 4),
            }
            for stage, values in ocr_errors.items()
        }
        | {
            "samples": sum(1 for record in records if record.get("expected_ocr_text") is not None),
        },
        "assumptions": {
            "baseline_manual_seconds": BASELINE_MANUAL_SECONDS,
            "stp_audit_seconds": STP_AUDIT_SECONDS,
            "review_queue_seconds": REVIEW_QUEUE_SECONDS,
            "note": (
                "Modeled inspection-time reduction assumes benchmark STP routing; "
                "not live production ERP telemetry."
            ),
        },
        "threshold_sweep": _threshold_sweep(enriched),
    }


async def run_pipeline(manifest_path: Path, manifest: list[dict[str, Any]]) -> list[dict[str, Any]]:
    from app.adapters.preprocessing.pipeline import load_image_from_bytes, load_pdf_pages

    settings = get_settings()
    service = ExtractionService(build_ocr_engine(settings), build_vlm_client(settings))
    records = []
    for sample in manifest:
        file_path = (manifest_path.parent / sample["file"]).resolve()
        data = file_path.read_bytes()
        images = (
            load_pdf_pages(data)
            if file_path.suffix.lower() == ".pdf"
            else [load_image_from_bytes(data)]
        )
        raw_results = []
        for page_index, image in enumerate(images):
            result = await service.ocr_engine.extract(image)
            for word in result.words:
                word.page = page_index
            raw_results.append(result)
        raw_ocr = service._combine_ocr_results(raw_results)
        prediction = await service.extract_from_images(images)
        records.append(
            {
                "id": sample.get("id", file_path.stem),
                "category": sample.get("category", "all"),
                "is_duplicate": bool(sample.get("is_duplicate", False)),
                "is_arithmetic_mismatch": bool(sample.get("is_arithmetic_mismatch", False)),
                "expected": sample["expected"],
                "predicted": prediction.model_dump(mode="json"),
                "expected_ocr_text": sample.get("ocr_text"),
                "predicted_ocr_text_before": raw_ocr.raw_text,
                "predicted_ocr_text": service.last_ocr_result.raw_text,
            }
        )
    return records


def markdown_report(metrics: dict[str, Any]) -> str:
    latency = metrics["latency_ms"]
    ocr = metrics["ocr"]
    controls = metrics["controls"]
    lines = [
        "# Invoice Extraction Benchmark Report",
        "",
        f"Generated: {metrics['generated_at']}",
        f"Documents evaluated: {metrics['documents']}",
        f"Macro header field F1 (11 fields): {metrics['macro_field_f1']:.2%}",
        f"Strict document exact-match: {metrics['exact_match_accuracy']:.2%}",
        f"Line-item row F1: {metrics['line_items']['row_f1']:.2%}",
        f"Line-item cell accuracy: {metrics['line_items']['cell_accuracy']:.2%}",
        f"Latency p50 / p95: {latency['p50']:.0f} / {latency['p95']:.0f} ms",
        (
            f"OCR CER before / after preprocessing: "
            f"{ocr['before']['cer']:.2%} / {ocr['after']['cer']:.2%}"
        ),
        (
            f"OCR WER before / after preprocessing: "
            f"{ocr['before']['wer']:.2%} / {ocr['after']['wer']:.2%}"
        ),
        "",
        "## Controls Recall",
        "",
        f"- Duplicate detection: {controls['duplicate_caught']}/{controls['duplicate_total']}",
        (
            f"- Arithmetic mismatch catch: {controls['arithmetic_mismatch_caught']}"
            f"/{controls['arithmetic_mismatch_total']}"
        ),
        "",
        "## Header Field Precision / Recall / F1",
        "",
        "| Field | Precision | Recall | F1 |",
        "|---|---:|---:|---:|",
    ]
    for field, values in metrics["fields"].items():
        lines.append(
            f"| {field} | {values['precision']:.3f} | {values['recall']:.3f} | {values['f1']:.3f} |"
        )
    lines.extend(
        [
            "",
            "## Confidence-Threshold Sweep (Modeled Time Savings)",
            "",
            "| Threshold | STP % | Review % | Error Escape % | Modeled s/inv | Time Saved % |",
            "|---:|---:|---:|---:|---:|---:|",
        ]
    )
    for row in metrics["threshold_sweep"]:
        lines.append(
            f"| {row['threshold']:.2f} | {row['stp_rate']:.1%} | {row['review_rate']:.1%} | "
            f"{row['error_escape_rate']:.1%} | {row['modeled_seconds_per_invoice']:.1f} | "
            f"{row['modeled_time_saved_pct']:.1f}% |"
        )
    lines.extend(["", f"> {metrics['assumptions']['note']}"])
    return "\n".join(lines) + "\n"


async def run_text_layer_pipeline(manifest: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Evaluate the real spatial rule extractor + validation engine over manifest OCR text.

    Useful on machines without local Tesseract/Paddle binaries to measure rules,
    validation, duplicate/mismatch catch rates, and threshold sweeps honestly.
    """
    import time

    from app.adapters.layout.spatial import SpatialLayoutExtractor
    from app.adapters.ocr.base import OCRResult, OCRWord
    from app.services.extraction_service import ExtractionService
    from app.services.validation_service import ValidationService

    extractor = SpatialLayoutExtractor()
    validator = ValidationService()
    records = []
    for sample in manifest:
        raw_text = str(sample.get("ocr_text") or "")
        words: list[OCRWord] = []
        for line_idx, line in enumerate(raw_text.splitlines()):
            x = 80
            y = 80 + line_idx * 34
            for token in line.split():
                w = max(14, len(token) * 11)
                words.append(
                    OCRWord(
                        text=token,
                        confidence=0.92 if sample.get("category") != "distorted" else 0.72,
                        x=x,
                        y=y,
                        width=w,
                        height=22,
                        page=0,
                    )
                )
                x += w + 10
        avg_conf = sum(w.confidence for w in words) / max(1, len(words))
        ocr_result = OCRResult(
            raw_text=raw_text,
            words=words,
            average_confidence=avg_conf,
            engine_name="manifest_text_layer",
            page_count=1,
            page_dimensions={0: (1240, 1754)},
        )
        t0 = time.perf_counter()
        extraction = extractor.extract(ocr_result)
        extraction.validation_flags = validator.validate(extraction)
        extraction.overall_confidence = ExtractionService._composite_confidence(
            extraction, avg_conf
        )
        extraction.processing_time_ms = max(1, int((time.perf_counter() - t0) * 1000))
        records.append(
            {
                "id": sample.get("id", "sample"),
                "category": sample.get("category", "all"),
                "evaluation_mode": "rules_on_manifest_text_layer",
                "is_duplicate": bool(sample.get("is_duplicate", False)),
                "is_arithmetic_mismatch": bool(sample.get("is_arithmetic_mismatch", False)),
                "expected": sample["expected"],
                "predicted": extraction.model_dump(mode="json"),
                "expected_ocr_text": raw_text,
                "predicted_ocr_text_before": raw_text,
                "predicted_ocr_text": raw_text,
            }
        )
    return records


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path, help="Labeled benchmark manifest JSON")
    parser.add_argument(
        "--predictions", type=Path, help="Precomputed records with expected/predicted keys"
    )
    parser.add_argument(
        "--text-layer-only",
        action="store_true",
        help="Run SpatialLayoutExtractor + ValidationService directly on manifest ocr_text",
    )
    parser.add_argument("--output-dir", type=Path, default=Path("eval/results"))
    parser.add_argument(
        "--sync-frontend",
        type=Path,
        default=None,
        help=(
            "Optional path to also write metrics.json "
            "(e.g. ../frontend/public/demo-assets/benchmark-report.json)"
        ),
    )
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    if args.predictions:
        records = json.loads(args.predictions.read_text(encoding="utf-8"))
    elif args.text_layer_only:
        records = await run_text_layer_pipeline(manifest)
    else:
        records = await run_pipeline(args.manifest, manifest)
    metrics = score_records(records)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    metrics_json = json.dumps(metrics, indent=2) + "\n"
    (args.output_dir / "metrics.json").write_text(metrics_json, encoding="utf-8")
    (args.output_dir / "report.md").write_text(markdown_report(metrics), encoding="utf-8")
    if args.sync_frontend is not None:
        args.sync_frontend.parent.mkdir(parents=True, exist_ok=True)
        args.sync_frontend.write_text(metrics_json, encoding="utf-8")
    print(markdown_report(metrics))


if __name__ == "__main__":
    asyncio.run(main())
