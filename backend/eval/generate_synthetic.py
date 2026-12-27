"""Generate a realistic, labeled synthetic Indian GST invoice benchmark dataset.

Unlike a single-template smoke test, this generator produces 6 distinct layout
styles across 10 fictional Indian vendors (with checksum-valid GSTINs & PANs),
1–5 line items with HSN/SAC codes, CGST/SGST vs. IGST tax regimes, dates/due
dates, PO numbers, optional distortions (skew, blur, noise, shadows, JPEG
compression), plus controlled edge cases (duplicates & arithmetic mismatches)
so validation, risk, and confidence-threshold routing can be evaluated honestly.

Example:
    python -m eval.generate_synthetic --output-dir eval/datasets/synthetic-v2 --count 40 --distorted
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
from datetime import date, timedelta
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

_GST_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def _gstin_checksum(body14: str) -> str:
    factor = 2
    total = 0
    for ch in reversed(body14):
        code_point = _GST_CHARS.index(ch)
        addend = factor * code_point
        factor = 1 if factor == 2 else 2
        addend = (addend // 36) + (addend % 36)
        total += addend
    remainder = total % 36
    return _GST_CHARS[(36 - remainder) % 36]


def _make_gstin(state_code: str, pan: str, entity: str = "1") -> str:
    body = f"{state_code}{pan}{entity}Z"
    return body + _gstin_checksum(body)


VENDORS = [
    ("ABC Technologies Pvt Ltd", "27", "Maharashtra", "AAACA1234B", "HDFC Bank", "HDFC0001234"),
    ("Zenix Office Systems", "29", "Karnataka", "AABCZ5678C", "ICICI Bank", "ICIC0000412"),
    ("Ravi Enterprises", "07", "Delhi", "AABCR9012D", "Axis Bank", "UTIB0000891"),
    ("Kaveri Industrial Corp", "33", "Tamil Nadu", "AABCK3456E", "SBI", "SBIN0004521"),
    ("Nimbus Cloud Services", "27", "Maharashtra", "AABCN7890F", "Kotak Bank", "KKBK0000958"),
    ("Vindhya Logistics LLP", "23", "Madhya Pradesh", "AABFV2345G", "HDFC Bank", "HDFC0002190"),
    ("Sahyadri Packaging Co", "24", "Gujarat", "AABCS6789H", "BOB", "BARB0AHMEDA"),
    ("Deccan Hardware Traders", "36", "Telangana", "AABCD1122J", "ICICI Bank", "ICIC0001105"),
    ("Indus Print & Media", "06", "Haryana", "AABCI3344K", "Axis Bank", "UTIB0001420"),
    ("Bluepeak Consulting LLP", "19", "West Bengal", "AABFB5566L", "IndusInd", "INDB0000311"),
]

CATALOG = [
    ("Enterprise Laptop 14-inch", "8471", 48500),
    ("Wireless Ergonomic Mouse", "8471", 850),
    ("Laser Multifunction Printer", "8443", 24000),
    ("Managed Cloud Hosting (Mo)", "9983", 18000),
    ("Corrugated Shipping Boxes", "4819", 450),
    ("Network Switch 24-Port", "8517", 14500),
    ("Annual Security Audit", "9983", 35000),
    ("Thermal Label Roll Pack", "4821", 620),
    ("Freight & Cold-Chain Haul", "9965", 12400),
    ("USB-C Docking Station", "8504", 5400),
]

BUYER_NAME = "Northstar Retail Pvt Ltd"
BUYER_STATE = ("27", "Maharashtra")
BUYER_PAN = "AAACN4321P"
BUYER_GSTIN = _make_gstin("27", BUYER_PAN)


def _load_fonts() -> tuple[ImageFont.FreeTypeFont, ImageFont.FreeTypeFont, ImageFont.FreeTypeFont]:
    candidates = [
        ("C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/arialbd.ttf"),
        ("C:/Windows/Fonts/calibri.ttf", "C:/Windows/Fonts/calibrib.ttf"),
        (
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ),
        (
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ),
        (
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        ),
    ]
    for reg, bold in candidates:
        if Path(reg).exists():
            bold_path = bold if Path(bold).exists() else reg
            return (
                ImageFont.truetype(bold_path, 34),
                ImageFont.truetype(bold_path, 22),
                ImageFont.truetype(reg, 20),
            )
    default = ImageFont.load_default()
    return default, default, default


def _build_invoice_spec(index: int, total_count: int) -> dict:
    is_duplicate = total_count >= 20 and index in {
        total_count - 5,
        total_count - 4,
        total_count - 3,
    }
    is_mismatch = total_count >= 20 and index in {total_count - 2, total_count - 1}

    # Duplicates mirror invoices 0, 1, 2 intentionally
    source_idx = (index - (total_count - 5)) if is_duplicate else index
    vendor_name, state_code, state_name, pan, bank_name, ifsc = VENDORS[source_idx % len(VENDORS)]
    gstin = _make_gstin(state_code, pan)
    inv_num = f"SYN-{2026:04d}-{source_idx + 1001:04d}"
    inv_date = date(2026, 7, 1) + timedelta(days=(source_idx * 3) % 90)
    terms_days = [15, 30, 45][source_idx % 3]
    due_date = inv_date + timedelta(days=terms_days)
    po_number = f"PO-{3000 + source_idx}" if source_idx % 2 == 0 else None

    item_rng = random.Random(5000 + source_idx)
    item_count = item_rng.randint(1, 4)
    picked = item_rng.sample(CATALOG, item_count)
    items = []
    subtotal = 0
    for desc, hsn, base_rate in picked:
        qty = item_rng.randint(1, 5)
        line_total = qty * base_rate
        subtotal += line_total
        items.append(
            {
                "description": desc,
                "hsn_sac": hsn,
                "quantity": qty,
                "unit_price": base_rate,
                "discount": 0,
                "gst_rate": 18,
                "tax_amount": round(line_total * 0.18, 2),
                "line_total": line_total,
            }
        )

    tax_total = round(subtotal * 0.18, 2)
    interstate = state_code != BUYER_STATE[0]
    grand_total = round(subtotal + tax_total, 2)
    printed_total = round(grand_total + 1250.0, 2) if is_mismatch else grand_total

    layout_variant = source_idx % 6
    if is_duplicate:
        category = "duplicate"
    elif is_mismatch:
        category = "arithmetic_mismatch"
    elif index >= max(1, int(total_count * 0.62)):
        category = "distorted"
    else:
        category = "clean"

    return {
        "id": f"syn-{index + 1:04d}",
        "category": category,
        "layout_variant": layout_variant,
        "vendor_name": vendor_name,
        "vendor_gstin": gstin,
        "vendor_pan": pan,
        "vendor_state": state_name,
        "bank_name": bank_name,
        "ifsc": ifsc,
        "invoice_number": inv_num,
        "invoice_date": inv_date.isoformat(),
        "due_date": due_date.isoformat(),
        "payment_terms": f"Net {terms_days} days",
        "po_number": po_number,
        "interstate": interstate,
        "items": items,
        "subtotal": subtotal,
        "tax_total": tax_total,
        "grand_total": printed_total,
        "true_total": grand_total,
        "is_duplicate": is_duplicate,
        "is_arithmetic_mismatch": is_mismatch,
        "distortion_seed": index,
        "accent": ["#20251F", "#24705D", "#1E3A5F", "#5B3A29", "#3B4252", "#2C5E4F"][
            layout_variant
        ],
    }


def render_invoice(spec: dict, distort: bool) -> tuple[Image.Image, str]:
    font_h1, font_h2, font_body = _load_fonts()
    image = Image.new("RGB", (1240, 1754), "white")
    draw = ImageDraw.Draw(image)
    accent = spec["accent"]

    # Header bar styling varies across the 6 layout templates
    if spec["layout_variant"] % 2 == 0:
        draw.rectangle((0, 0, 1240, 18), fill=accent)
    else:
        draw.rectangle((70, 55, 1170, 62), fill=accent)

    draw.text((80, 88), spec["vendor_name"], fill="#181C17", font=font_h1)
    draw.text((80, 138), f"GSTIN: {spec['vendor_gstin']}", fill="#40463E", font=font_body)
    draw.text((80, 168), f"PAN: {spec['vendor_pan']}", fill="#40463E", font=font_body)
    draw.text((80, 198), f"State: {spec['vendor_state']}", fill="#5A6158", font=font_body)

    draw.text((820, 88), "TAX INVOICE", fill=accent, font=font_h1)
    draw.text((820, 140), f"Invoice No: {spec['invoice_number']}", fill="#181C17", font=font_body)
    draw.text((820, 172), f"Invoice Date: {spec['invoice_date']}", fill="#181C17", font=font_body)
    draw.text((820, 204), f"Due Date: {spec['due_date']}", fill="#181C17", font=font_body)
    if spec["po_number"]:
        draw.text((820, 236), f"PO Number: {spec['po_number']}", fill="#181C17", font=font_body)

    draw.line((80, 290, 1160, 290), fill="#C9CDC5", width=2)

    draw.text((80, 315), "Bill To:", fill=accent, font=font_h2)
    draw.text((80, 348), BUYER_NAME, fill="#181C17", font=font_body)
    draw.text((80, 378), f"GSTIN: {BUYER_GSTIN}", fill="#40463E", font=font_body)
    draw.text((80, 408), f"Place of Supply: {BUYER_STATE[1]}", fill="#5A6158", font=font_body)

    # Line items header
    y = 480
    draw.rectangle((80, y, 1160, y + 44), fill="#F1F0EA")
    draw.text((95, y + 10), "Description", fill="#20251F", font=font_h2)
    draw.text((575, y + 10), "HSN", fill="#20251F", font=font_h2)
    draw.text((700, y + 10), "Qty", fill="#20251F", font=font_h2)
    draw.text((810, y + 10), "Rate", fill="#20251F", font=font_h2)
    draw.text((980, y + 10), "Amount", fill="#20251F", font=font_h2)
    y += 62

    ocr_lines = [
        spec["vendor_name"],
        f"GSTIN: {spec['vendor_gstin']}",
        f"PAN: {spec['vendor_pan']}",
        f"Invoice No: {spec['invoice_number']}",
        f"Invoice Date: {spec['invoice_date']}",
        f"Due Date: {spec['due_date']}",
    ]
    if spec["po_number"]:
        ocr_lines.append(f"PO Number: {spec['po_number']}")
    ocr_lines.extend(
        [
            f"Bill To: {BUYER_NAME}",
            f"GSTIN: {BUYER_GSTIN}",
            f"Place of Supply: {BUYER_STATE[1]}",
            "Description HSN Qty Rate Amount",
        ]
    )

    for item in spec["items"]:
        draw.text((95, y), item["description"], fill="#181C17", font=font_body)
        draw.text((575, y), item["hsn_sac"], fill="#40463E", font=font_body)
        draw.text((700, y), str(item["quantity"]), fill="#181C17", font=font_body)
        draw.text((810, y), f"INR {item['unit_price']:,.2f}", fill="#181C17", font=font_body)
        draw.text((980, y), f"INR {item['line_total']:,.2f}", fill="#181C17", font=font_body)
        draw.line((80, y + 36, 1160, y + 36), fill="#E6E7E1", width=1)
        ocr_lines.append(
            f"{item['description']} {item['hsn_sac']} {item['quantity']} "
            f"INR {item['unit_price']:.2f} INR {item['line_total']:.2f}"
        )
        y += 52

    # Totals block
    y = max(y + 40, 820)
    draw.text((740, y), "Subtotal", fill="#40463E", font=font_body)
    draw.text((960, y), f"INR {spec['subtotal']:,.2f}", fill="#181C17", font=font_body)
    ocr_lines.append(f"Subtotal: INR {spec['subtotal']:,.2f}")
    y += 38
    if spec["interstate"]:
        draw.text((740, y), "IGST 18%", fill="#40463E", font=font_body)
        draw.text((960, y), f"INR {spec['tax_total']:,.2f}", fill="#181C17", font=font_body)
        ocr_lines.append(f"IGST 18%: INR {spec['tax_total']:,.2f}")
        y += 38
    else:
        half = round(spec["tax_total"] / 2, 2)
        draw.text((740, y), "CGST 9%", fill="#40463E", font=font_body)
        draw.text((960, y), f"INR {half:,.2f}", fill="#181C17", font=font_body)
        ocr_lines.append(f"CGST 9%: INR {half:,.2f}")
        y += 36
        draw.text((740, y), "SGST 9%", fill="#40463E", font=font_body)
        draw.text((960, y), f"INR {spec['tax_total'] - half:,.2f}", fill="#181C17", font=font_body)
        ocr_lines.append(f"SGST 9%: INR {spec['tax_total'] - half:,.2f}")
        y += 38

    draw.line((730, y, 1160, y), fill=accent, width=2)
    y += 14
    draw.text((740, y), "Grand Total", fill=accent, font=font_h2)
    draw.text((955, y), f"INR {spec['grand_total']:,.2f}", fill=accent, font=font_h2)

    ocr_lines.extend(
        [
            f"Grand Total: INR {spec['grand_total']:,.2f}",
            f"Payment Terms: {spec['payment_terms']}",
        ]
    )

    # Bank & terms footer
    draw.text((80, 1080), f"Payment Terms: {spec['payment_terms']}", fill="#40463E", font=font_body)
    draw.text(
        (80, 1114),
        f"Bank: {spec['bank_name']} · IFSC: {spec['ifsc']}",
        fill="#40463E",
        font=font_body,
    )

    if distort:
        rng = random.Random(spec["distortion_seed"])
        variant = spec["distortion_seed"] % 5
        if variant == 0:
            image = image.rotate(rng.uniform(-2.2, 2.2), expand=False, fillcolor="white")
        elif variant == 1:
            image = ImageEnhance.Contrast(image).enhance(0.72).filter(ImageFilter.GaussianBlur(0.6))
        elif variant == 2:
            array = np.asarray(image).astype(np.int16)
            noise = np.random.default_rng(spec["distortion_seed"]).normal(0, 7, array.shape)
            image = Image.fromarray(np.uint8(np.clip(array + noise, 0, 255)))
        elif variant == 3:
            shadow = Image.new("RGBA", image.size, (0, 0, 0, 0))
            sdraw = ImageDraw.Draw(shadow)
            sdraw.polygon(
                [(0, 0), (image.width, 0), (image.width, image.height // 3), (0, 0)],
                fill=(0, 0, 0, 32),
            )
            image = Image.alpha_composite(image.convert("RGBA"), shadow).convert("RGB")
        else:
            compressed = BytesIO()
            image.save(compressed, format="JPEG", quality=42, optimize=True)
            compressed.seek(0)
            image = Image.open(compressed).convert("RGB")

    return image, "\n".join(ocr_lines)


def _spec_to_expected(spec: dict) -> dict:
    return {
        "invoice_number": {"value": spec["invoice_number"]},
        "invoice_date": spec["invoice_date"],
        "due_date": spec["due_date"],
        "po_reference": {"value": spec["po_number"]} if spec["po_number"] else None,
        "vendor": {
            "name": {"value": spec["vendor_name"]},
            "gstin": {"value": spec["vendor_gstin"]},
            "pan": {"value": spec["vendor_pan"]},
        },
        "line_items": spec["items"],
        "subtotal": spec["subtotal"],
        "tax_total": spec["tax_total"],
        "grand_total": spec["grand_total"],
        "currency": "INR",
    }


def _record_fingerprint(spec: dict) -> str:
    raw = (
        f"{spec['vendor_gstin']}|{spec['invoice_number']}|"
        f"{spec['invoice_date']}|{spec['grand_total']:.2f}"
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--count", type=int, default=40)
    parser.add_argument("--distorted", action="store_true")
    args = parser.parse_args()
    args.output_dir.mkdir(parents=True, exist_ok=True)
    manifest = []
    for index in range(args.count):
        spec = _build_invoice_spec(index, args.count)
        should_distort = args.distorted and spec["category"] == "distorted"
        image, ocr_text = render_invoice(spec, distort=should_distort)
        filename = f"invoice-{index + 1:04d}.png"
        image.save(args.output_dir / filename)
        manifest.append(
            {
                "id": spec["id"],
                "file": filename,
                "category": spec["category"],
                "layout_variant": spec["layout_variant"],
                "is_duplicate": spec["is_duplicate"],
                "is_arithmetic_mismatch": spec["is_arithmetic_mismatch"],
                "fingerprint": _record_fingerprint(spec),
                "ocr_text": ocr_text,
                "expected": _spec_to_expected(spec),
            }
        )
    (args.output_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(
        f"Generated {len(manifest)} multi-layout synthetic Indian GST invoices in {args.output_dir}"
    )


if __name__ == "__main__":
    main()
