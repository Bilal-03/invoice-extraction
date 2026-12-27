import type {
  DashboardSummary,
  EInvoiceDetails,
  FieldValue,
  Invoice,
  InvoiceExtraction,
  InvoiceItem,
  InvoiceQuestionResponse,
  OCRToken,
  Payment,
  PaymentDue,
  PolicySimulationResponse,
  PurchaseOrder,
  TaxDetails,
  ValidationResult,
  Vendor,
  WorkflowEvent,
  WorkspacePolicy,
} from "./api-client";

export const DEMO_ASSET_PATH = "/demo-assets/invoice-0001.png";
export const DEMO_PREVIEW_PATH = "/demo-assets/invoice-preview.svg";

export function isoDateOffset(days: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isoTimestampOffset(hours: number): string {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

export interface DemoDocument {
  id: string;
  filename: string;
  status: string;
  page_count: number;
  invoiceId: string;
  created_at: string;
  readyAt: number;
  preview_url: string;
  extraction?: InvoiceExtraction | null;
}

export interface DemoState {
  invoices: Invoice[];
  vendors: Vendor[];
  purchaseOrders: PurchaseOrder[];
  documents: DemoDocument[];
  policy: WorkspacePolicy;
  nextVendor: number;
  nextPurchaseOrder: number;
  nextReceipt: number;
  nextInvoice: number;
  nextWorkflow: number;
  nextCorrection: number;
  nextPayment: number;
}

function field(value: string | null, confidence = 0.96): FieldValue {
  return { value, confidence, source: "ocr_rules" };
}

function workflow(
  id: string,
  invoiceId: string,
  action: string,
  fromStatus: Invoice["status"] | null,
  toStatus: Invoice["status"],
  hoursAgo: number,
  actor = "stp_router",
  comment?: string,
  overrideReason?: string,
): WorkflowEvent {
  return {
    id,
    invoice_id: invoiceId,
    action,
    from_status: fromStatus,
    to_status: toStatus,
    actor,
    comment: comment || null,
    override_reason: overrideReason || null,
    created_at: isoTimestampOffset(-hoursAgo),
  };
}

function validation(
  id: string,
  rule: string,
  passed: boolean,
  severity: ValidationResult["severity"],
  message: string,
): ValidationResult {
  return { id, rule, passed, severity, message, details: {} };
}

function payment(
  id: string,
  invoiceId: string,
  amount: number,
  daysOffset: number,
  method: string,
): Payment {
  return {
    id,
    invoice_id: invoiceId,
    amount,
    payment_date: isoDateOffset(daysOffset),
    method,
    reference: `UTR-DEMO-${id.slice(-4).toUpperCase()}`,
    status: "confirmed",
    created_at: isoTimestampOffset(daysOffset * 24),
  };
}

function qrEvidence(
  invoiceNumber: string,
  total: number,
  gstin: string,
  qrTotalOverride?: number,
): EInvoiceDetails {
  const qrTotal = qrTotalOverride ?? total;
  const matched = Math.abs(qrTotal - total) <= 0.01;
  return {
    qr_detected: true,
    qr_payload: `einvoice://irn/${invoiceNumber}`,
    irn: `IRN-${invoiceNumber}-7F8A21`,
    ack_number: `ACK-${invoiceNumber.slice(-4)}91`,
    qr_fields: { invoice_number: invoiceNumber, total: String(qrTotal), gstin },
    comparison_status: matched ? "match" : "mismatch",
    comparison_results: {
      invoice_number: {
        status: "match",
        ocr_value: invoiceNumber,
        qr_value: invoiceNumber,
        message: "Invoice number matches QR payload",
      },
      total: {
        status: matched ? "match" : "mismatch",
        ocr_value: String(total),
        qr_value: String(qrTotal),
        difference: matched ? null : String(Math.abs(qrTotal - total)),
        message: matched
          ? "Grand total matches QR payload"
          : "OCR total differs from signed e-invoice QR total",
      },
      gstin: {
        status: "match",
        ocr_value: gstin,
        qr_value: gstin,
        message: "Supplier GSTIN matches QR payload",
      },
    },
  };
}

function noQrEvidence(): EInvoiceDetails {
  return {
    qr_detected: false,
    qr_payload: null,
    irn: null,
    ack_number: null,
    qr_fields: {},
    comparison_status: "not_checked",
    comparison_results: {},
  };
}

function invoiceItem(
  id: string,
  description: string,
  hsn: string,
  quantity: number,
  unitPrice: number,
  taxRate: number,
  confidence: number,
): InvoiceItem {
  const lineTotal = quantity * unitPrice;
  const tax = Math.round((lineTotal * taxRate) / 100);
  return {
    id,
    description,
    hsn_sac: hsn,
    quantity,
    unit_price: unitPrice,
    rate: unitPrice,
    discount: 0,
    taxable_value: lineTotal,
    gst_rate: taxRate,
    tax_amount: tax,
    tax,
    line_total: lineTotal,
    confidence,
  };
}

function makeInvoice(opts: {
  id: string;
  filename: string;
  invoiceNumber: string;
  vendor: Vendor;
  invoiceDateOffset: number;
  dueDateOffset: number;
  createdHoursAgo: number;
  status: Invoice["status"];
  autoApproved?: boolean;
  routingReason?: string;
  subtotal: number;
  taxTotal: number;
  taxType?: string;
  confidence: number;
  items: InvoiceItem[];
  poNumber?: string | null;
  paidAmount?: number;
  riskScore: number;
  riskLevel: Invoice["risk_level"];
  riskFlags: Invoice["risk_flags"];
  validations: ValidationResult[];
  einvoice?: EInvoiceDetails;
  matchStatus?: Invoice["match_status"];
  matchDetails?: Record<string, unknown>;
  duplicateFingerprint?: string | null;
  workflowEvents?: WorkflowEvent[];
}): Invoice {
  const total = opts.subtotal + opts.taxTotal;
  const paidAmount = opts.paidAmount || 0;
  const invoiceDate = isoDateOffset(opts.invoiceDateOffset);
  const dueDate = isoDateOffset(opts.dueDateOffset);
  const taxType = opts.taxType || "CGST_SGST";
  const extraction: InvoiceExtraction = {
    invoice_number: field(opts.invoiceNumber, opts.confidence),
    document_type: "tax_invoice",
    invoice_date: invoiceDate,
    due_date: dueDate,
    po_reference: opts.poNumber ? field(opts.poNumber, opts.confidence) : null,
    payment_terms: opts.vendor.payment_terms || "Net 30 days",
    place_of_supply: "Maharashtra",
    vendor: {
      name: field(opts.vendor.name, opts.confidence),
      address: field(opts.vendor.address || "Synthetic supplier address", opts.confidence),
      gstin: field(opts.vendor.gstin || null, opts.confidence),
      pan: field(opts.vendor.pan || null, opts.confidence),
      bank_name: field(opts.vendor.bank_name || null, opts.confidence),
      ifsc: field(opts.vendor.ifsc || null, opts.confidence),
    },
    buyer: {
      name: field("Northstar Retail Pvt Ltd", 0.98),
      billing_address: field("18 Linking Road, Mumbai, Maharashtra", 0.96),
      shipping_address: field("18 Linking Road, Mumbai, Maharashtra", 0.96),
      gstin: field("27AAACN4321P1Z5", 0.95),
      pan: field("AAACN4321P", 0.94),
    },
    line_items: opts.items.map((item) => ({
      description: item.description,
      hsn_sac: item.hsn_sac,
      quantity: item.quantity,
      unit_price: item.unit_price,
      gst_rate: item.gst_rate,
      tax_amount: item.tax_amount,
      discount: item.discount,
      line_total: item.line_total,
      confidence: item.confidence,
    })),
    taxes: [{ tax_type: taxType, rate_percent: 18, amount: opts.taxTotal } as TaxDetails],
    subtotal: opts.subtotal,
    discount_total: 0,
    tax_total: opts.taxTotal,
    shipping_amount: 0,
    grand_total: total,
    currency: "INR",
    einvoice: opts.einvoice || noQrEvidence(),
    overall_confidence: opts.confidence,
    validation_flags: [],
    extraction_source: opts.confidence < 0.75 ? "ocr_rule+local_vlm" : "ocr_regex",
    field_locations: {
      invoice_number: { x0: 0.68, y0: 0.08, x1: 0.94, y1: 0.115, page: 0 },
      invoice_date: { x0: 0.68, y0: 0.125, x1: 0.9, y1: 0.155, page: 0 },
      vendor_name: { x0: 0.07, y0: 0.06, x1: 0.45, y1: 0.10, page: 0 },
      vendor_gstin: { x0: 0.07, y0: 0.115, x1: 0.4, y1: 0.145, page: 0 },
      grand_total: { x0: 0.69, y0: 0.56, x1: 0.94, y1: 0.60, page: 0 },
    },
  };

  return {
    id: opts.id,
    document_id: `doc-${opts.id}`,
    filename: opts.filename,
    preview_url: `/documents/doc-${opts.id}/preview`,
    page_count: 1,
    processing_status: "completed",
    status: opts.status,
    auto_approved: Boolean(opts.autoApproved),
    routing_reason: opts.routingReason || null,
    review_reason: opts.status === "review_required" ? opts.routingReason || "Human review checkpoint" : null,
    invoice_number: opts.invoiceNumber,
    duplicate_fingerprint: opts.duplicateFingerprint || `fp-${opts.id}`,
    invoice_date: invoiceDate,
    due_date: dueDate,
    po_number: opts.poNumber || null,
    currency: "INR",
    subtotal: opts.subtotal,
    discount_total: 0,
    taxable_amount: opts.subtotal,
    tax_total: opts.taxTotal,
    cgst: taxType === "IGST" ? 0 : Math.round(opts.taxTotal / 2),
    sgst: taxType === "IGST" ? 0 : opts.taxTotal - Math.round(opts.taxTotal / 2),
    igst: taxType === "IGST" ? opts.taxTotal : 0,
    grand_total: total,
    outstanding_amount: Math.max(0, total - paidAmount),
    overall_confidence: opts.confidence,
    confidence_score: opts.confidence,
    ocr_text: `${opts.vendor.name}\nGSTIN: ${opts.vendor.gstin}\nInvoice No: ${opts.invoiceNumber}\nInvoice Date: ${invoiceDate}\nDue Date: ${dueDate}\nGrand total: INR ${total.toLocaleString("en-IN")}\nTerms: ${opts.vendor.payment_terms || "Net 30"}`,
    risk_score: opts.riskScore,
    risk_level: opts.riskLevel,
    match_status: opts.matchStatus || "not_applicable",
    match_details: opts.matchDetails || {},
    vendor: opts.vendor,
    extraction,
    items: opts.items,
    taxes: [{ id: `${opts.id}-tax`, tax_type: taxType, rate_percent: 18, amount: opts.taxTotal }],
    validations: opts.validations,
    risk_flags: opts.riskFlags,
    payments: paidAmount
      ? [payment(`${opts.id}-pay`, opts.id, paidAmount, Math.min(-1, opts.invoiceDateOffset + 2), "bank_transfer")]
      : [],
    workflow:
      opts.workflowEvents || [
        workflow(`${opts.id}-wf1`, opts.id, opts.autoApproved ? "auto_approved" : "projection_completed", null, opts.status, opts.createdHoursAgo, opts.autoApproved ? "stp_router" : "system", opts.routingReason),
      ],
    corrections: [],
    created_at: isoTimestampOffset(-opts.createdHoursAgo),
    updated_at: isoTimestampOffset(-Math.max(1, opts.createdHoursAgo - 2)),
  };
}

export function buildDemoOcrTokens(invoice: Invoice): OCRToken[] {
  const words: Array<{ text: string; box: [number, number, number, number]; conf: number }> = [
    { text: invoice.vendor?.name || "Vendor", box: [84, 96, 520, 148], conf: invoice.overall_confidence },
    { text: `GSTIN: ${invoice.vendor?.gstin || "N/A"}`, box: [84, 178, 460, 218], conf: invoice.overall_confidence },
    { text: invoice.invoice_number || "INV", box: [820, 128, 1110, 176], conf: invoice.overall_confidence },
    { text: invoice.invoice_date || "", box: [820, 198, 1060, 236], conf: invoice.overall_confidence },
    { text: `Grand Total ₹${(invoice.grand_total || 0).toLocaleString("en-IN")}`, box: [825, 895, 1120, 948], conf: invoice.overall_confidence },
  ];
  return words.map((w, i) => ({
    id: `${invoice.document_id}-tok-${i}`,
    document_id: invoice.document_id,
    page: 0,
    text: w.text,
    confidence: w.conf,
    x: w.box[0],
    y: w.box[1],
    width: w.box[2] - w.box[0],
    height: w.box[3] - w.box[1],
    page_width: 1200,
    page_height: 1600,
    bbox: w.box,
  }));
}

function makeVendor(
  id: string,
  name: string,
  gstin: string,
  pan: string,
  state: string,
  address: string,
  terms: string,
  onboarding: Vendor["onboarding_status"],
  bank: string,
  ifsc: string,
  notes: string,
): Vendor {
  return {
    id,
    name,
    gstin,
    pan,
    state,
    address,
    payment_terms: terms,
    bank_name: bank,
    bank_account: onboarding === "verified" ? `XXXX-${gstin.slice(-4)}91` : null,
    ifsc,
    onboarding_status: onboarding,
    verification_notes: notes,
    verified_at: onboarding === "verified" ? isoTimestampOffset(-240) : null,
    verified_by: onboarding === "verified" ? "ap_lead" : null,
    invoice_count: 0,
    total_spend: 0,
    outstanding: 0,
    created_at: isoTimestampOffset(-720),
  };
}

function makeValidations(prefix: string, opts?: { dateFail?: boolean; gstWarn?: boolean; dup?: boolean; qrMismatch?: boolean; arithmetic?: boolean }): ValidationResult[] {
  return [
    validation(`${prefix}-id`, "required_fields", true, "info", "Invoice number, date, vendor, and grand total are present."),
    validation(
      `${prefix}-arith`,
      "arithmetic",
      !opts?.arithmetic,
      opts?.arithmetic ? "error" : "info",
      opts?.arithmetic ? "Subtotal + tax does not equal printed grand total (₹1,250 diff)." : "Subtotal − discount + tax reconciles to grand total.",
    ),
    validation(
      `${prefix}-gst`,
      "gstin",
      !opts?.gstWarn,
      opts?.gstWarn ? "warning" : "info",
      opts?.gstWarn ? "GSTIN state code check flagged for manual confirmation." : "Supplier GSTIN format & checksum passed (automated check).",
    ),
    validation(
      `${prefix}-date`,
      "date_order",
      !opts?.dateFail,
      opts?.dateFail ? "error" : "info",
      opts?.dateFail ? "Due date falls before net supplier payment terms." : "Invoice date and due date are consistent.",
    ),
    validation(
      `${prefix}-dup`,
      "duplicate_invoice",
      !opts?.dup,
      opts?.dup ? "error" : "info",
      opts?.dup ? "Exact SHA-256 fingerprint collision with INV-2026-1024." : "No duplicate fingerprint detected.",
    ),
    ...(opts?.qrMismatch
      ? [validation(`${prefix}-qr`, "qr_ocr_mismatch", false, "warning", "QR total differs from OCR-extracted grand total.")]
      : []),
  ];
}

export function createDemoState(): DemoState {
  const abc = makeVendor("v-abc", "ABC Technologies Pvt Ltd", "27AAACA1234B1Z5", "AAACA1234B", "Maharashtra", "14 Maker Chambers, Mumbai", "Net 30 days", "verified", "HDFC Bank", "HDFC0001234", "GSTIN, PAN, and cancelled cheque verified.");
  const zenix = makeVendor("v-zenix", "Zenix Office Systems", "29AABCZ5678C1Z2", "AABCZ5678C", "Karnataka", "22 Residency Road, Bengaluru", "Net 15 days", "verified", "ICICI Bank", "ICIC0000412", "Approved IT hardware supplier.");
  const nimbus = makeVendor("v-nimbus", "Nimbus Cloud Services", "27AABCN7890F1Z4", "AABCN7890F", "Maharashtra", "BKC Tower 2, Mumbai", "Net 30 days", "verified", "Kotak Bank", "KKBK0000958", "Verified recurring SaaS vendor.");
  const kaveri = makeVendor("v-kaveri", "Kaveri Industrial Corp", "33AABCK3456E1Z8", "AABCK3456E", "Tamil Nadu", "Guindy Estate, Chennai", "Net 45 days", "verified", "SBI", "SBIN0004521", "Bank change request requires callback verification.");
  const ravi = makeVendor("v-ravi", "Ravi Enterprises", "07AABCR9012D1Z1", "AABCR9012D", "Delhi", "8 Nehru Place, New Delhi", "Net 45 days", "pending_verification", "Axis Bank", "UTIB0000891", "Awaiting cancelled cheque & MSME declaration.");
  const vindhya = makeVendor("v-vindhya", "Vindhya Logistics LLP", "23AABFV2345G1Z7", "AABFV2345G", "Madhya Pradesh", "AB Road, Indore", "Net 30 days", "pending_verification", "HDFC Bank", "HDFC0002190", "Auto-created from incoming freight invoice.");
  const sahyadri = makeVendor("v-sahyadri", "Sahyadri Packaging Co", "24AABCS6789H1Z3", "AABCS6789H", "Gujarat", "SG Highway, Ahmedabad", "Net 30 days", "blocked", "Bank of Baroda", "BARB0AHMEDA", "Temporarily blocked pending GSTIN mismatch review.");

  const po1: PurchaseOrder = {
    id: "po-1024",
    number: "PO-1024",
    vendor: abc,
    vendor_id: abc.id,
    status: "open",
    order_date: isoDateOffset(-18),
    expected_delivery: isoDateOffset(-4),
    currency: "INR",
    subtotal: 39000,
    tax_total: 7020,
    total: 46020,
    notes: "Q4 accessories replenishment",
    items: [
      { id: "po-1024-i1", description: "USB-C Docking Station", hsn_sac: "8504", quantity: 5, unit_price: 5400, tax_rate: 18, line_total: 27000 },
      { id: "po-1024-i2", description: "Wireless Ergonomic Mouse", hsn_sac: "8471", quantity: 10, unit_price: 1200, tax_rate: 18, line_total: 12000 },
    ],
    receipts: [{ id: "gr-1024", purchase_order_id: "po-1024", receipt_number: "GR-1024", receipt_date: isoDateOffset(-9), status: "accepted", notes: "All 15 units inspected", created_at: isoTimestampOffset(-216) }],
    created_at: isoTimestampOffset(-432),
  };

  const po2: PurchaseOrder = {
    id: "po-2040",
    number: "PO-2040",
    vendor: sahyadri,
    vendor_id: sahyadri.id,
    status: "open",
    order_date: isoDateOffset(-12),
    expected_delivery: isoDateOffset(5),
    currency: "INR",
    subtotal: 45000,
    tax_total: 8100,
    total: 53100,
    notes: "Corrugated carton batch",
    items: [{ id: "po-2040-i1", description: "Corrugated Shipping Boxes", hsn_sac: "4819", quantity: 100, unit_price: 450, tax_rate: 18, line_total: 45000 }],
    receipts: [{ id: "gr-2040", purchase_order_id: "po-2040", receipt_number: "GR-2040", receipt_date: isoDateOffset(-5), status: "partial", notes: "80/100 cartons received", created_at: isoTimestampOffset(-120) }],
    created_at: isoTimestampOffset(-288),
  };

  const invoices: Invoice[] = [
    makeInvoice({
      id: "inv-1024",
      filename: "INV-2026-1024.pdf",
      invoiceNumber: "INV-2026-1024",
      vendor: abc,
      invoiceDateOffset: -8,
      dueDateOffset: 22,
      createdHoursAgo: 96,
      status: "approved",
      autoApproved: true,
      routingReason: "Auto-approved (STP): confidence 97% ≥ 90%, low risk, verified vendor, 3-way PO matched",
      subtotal: 39000,
      taxTotal: 7020,
      confidence: 0.97,
      poNumber: "PO-1024",
      duplicateFingerprint: "sha256-9a3f1024c8b1e2",
      items: [
        invoiceItem("i-1024-1", "USB-C Docking Station", "8504", 5, 5400, 18, 0.98),
        invoiceItem("i-1024-2", "Wireless Ergonomic Mouse", "8471", 10, 1200, 18, 0.96),
      ],
      riskScore: 0,
      riskLevel: "low",
      riskFlags: [],
      validations: makeValidations("v1024"),
      einvoice: qrEvidence("INV-2026-1024", 46020, abc.gstin || ""),
      matchStatus: "matched",
      matchDetails: { match_type: "three_way", match_message: "Three-way match passed (PO-1024 + GR-1024)", po_total: 46020, invoice_total: 46020, tax_difference: 0 },
    }),
    makeInvoice({
      id: "inv-zen-8841",
      filename: "ZEN-8841.pdf",
      invoiceNumber: "ZEN-8841",
      vendor: zenix,
      invoiceDateOffset: -24,
      dueDateOffset: -9,
      createdHoursAgo: 210,
      status: "awaiting_payment",
      autoApproved: false,
      routingReason: "Amount ₹59,000 exceeds ₹50,000 STP cap",
      subtotal: 50000,
      taxTotal: 9000,
      taxType: "IGST",
      paidAmount: 19000,
      confidence: 0.94,
      items: [invoiceItem("i-zen-1", "Laser Multifunction Printer", "8443", 2, 25000, 18, 0.94)],
      riskScore: 0,
      riskLevel: "low",
      riskFlags: [],
      validations: makeValidations("vzen"),
      workflowEvents: [
        workflow("wf-z1", "inv-zen-8841", "projection_completed", null, "review_required", 210, "system", "Amount exceeds STP cap"),
        workflow("wf-z2", "inv-zen-8841", "approve", "review_required", "approved", 180, "ap_manager", "Hardware receipt confirmed"),
        workflow("wf-z3", "inv-zen-8841", "queue_payment", "approved", "awaiting_payment", 160, "ap_manager", "Partial wire sent"),
      ],
    }),
    makeInvoice({
      id: "inv-nim-409",
      filename: "NIM-409.pdf",
      invoiceNumber: "NIM-409",
      vendor: nimbus,
      invoiceDateOffset: -30,
      dueDateOffset: 0,
      createdHoursAgo: 320,
      status: "paid",
      autoApproved: true,
      routingReason: "Auto-approved (STP): recurring verified SaaS invoice under cap",
      subtotal: 18000,
      taxTotal: 3240,
      paidAmount: 21240,
      confidence: 0.98,
      items: [invoiceItem("i-nim-1", "Managed Cloud Hosting (Mo)", "9983", 1, 18000, 18, 0.98)],
      riskScore: 0,
      riskLevel: "low",
      riskFlags: [],
      validations: makeValidations("vnim"),
    }),
    makeInvoice({
      id: "inv-ravi-221",
      filename: "RAVI-221-scan.jpg",
      invoiceNumber: "RAVI-221",
      vendor: ravi,
      invoiceDateOffset: -5,
      dueDateOffset: 2,
      createdHoursAgo: 52,
      status: "review_required",
      routingReason: "Confidence 71% below STP threshold 90% & vendor pending verification",
      subtotal: 14000,
      taxTotal: 2520,
      taxType: "IGST",
      confidence: 0.71,
      items: [invoiceItem("i-ravi-1", "Network Switch 24-Port", "8517", 1, 14000, 18, 0.68)],
      riskScore: 25,
      riskLevel: "medium",
      riskFlags: [
        { id: "rf-ravi-1", code: "unknown_vendor", points: 15, level: "medium", message: "Vendor onboarding is still pending verification", resolved: false, details: { vendor: ravi.name } },
        { id: "rf-ravi-2", code: "low_confidence", points: 10, level: "low", message: "Skewed scan lowered OCR confidence to 71%", resolved: false, details: { line_item_conf: 0.68 } },
      ],
      validations: makeValidations("vravi", { dateFail: true }),
    }),
    makeInvoice({
      id: "inv-dup-1024",
      filename: "INV-2026-1024-rescan.pdf",
      invoiceNumber: "INV-2026-1024",
      vendor: abc,
      invoiceDateOffset: -8,
      dueDateOffset: 22,
      createdHoursAgo: 28,
      status: "duplicate",
      routingReason: "Blocked: exact SHA-256 fingerprint match with INV-2026-1024",
      subtotal: 39000,
      taxTotal: 7020,
      confidence: 0.91,
      poNumber: "PO-1024",
      duplicateFingerprint: "sha256-9a3f1024c8b1e2",
      items: [invoiceItem("i-dup-1", "USB-C Docking Station", "8504", 5, 5400, 18, 0.91)],
      riskScore: 40,
      riskLevel: "medium",
      riskFlags: [
        { id: "rf-dup-1", code: "duplicate_invoice", points: 40, level: "high", message: "Exact SHA-256 fingerprint collision with INV-2026-1024", resolved: false, details: { duplicate_of: "inv-1024", match_type: "sha256_fingerprint" } },
      ],
      validations: makeValidations("vdup", { dup: true }),
      matchStatus: "matched",
      matchDetails: { match_type: "two_way", match_message: "PO matched; duplicate control blocked payment", po_total: 46020, invoice_total: 46020, tax_difference: 0 },
    }),
    makeInvoice({
      id: "inv-kav-771",
      filename: "KAV-771.pdf",
      invoiceNumber: "KAV-771",
      vendor: kaveri,
      invoiceDateOffset: -6,
      dueDateOffset: 3,
      createdHoursAgo: 44,
      status: "review_required",
      routingReason: "High risk (score 55): bank details changed vs. vendor master",
      subtotal: 88000,
      taxTotal: 15840,
      taxType: "IGST",
      confidence: 0.92,
      items: [invoiceItem("i-kav-1", "Annual Security Audit", "9983", 2, 44000, 18, 0.92)],
      riskScore: 55,
      riskLevel: "high",
      riskFlags: [
        { id: "rf-kav-1", code: "bank_details_changed", points: 25, level: "high", message: "Invoice IFSC/account differs from verified vendor master", resolved: false, details: { master: "SBIN0004521", invoice: "YESB0000912" } },
        { id: "rf-kav-2", code: "amount_anomaly", points: 20, level: "medium", message: "Invoice total is 3.4× Kaveri's historical average", resolved: false, details: { historical_average: 30500 } },
        { id: "rf-kav-3", code: "arithmetic", points: 10, level: "low", message: "Printed total includes unexplained ₹1,250 surcharge", resolved: false, details: { diff: 1250 } },
      ],
      validations: makeValidations("vkav", { arithmetic: true }),
    }),
    makeInvoice({
      id: "inv-vin-312",
      filename: "VIN-312.pdf",
      invoiceNumber: "VIN-312",
      vendor: vindhya,
      invoiceDateOffset: -4,
      dueDateOffset: 26,
      createdHoursAgo: 18,
      status: "review_required",
      routingReason: "QR/OCR total mismatch (₹1,500 discrepancy) & unverified vendor",
      subtotal: 24800,
      taxTotal: 4464,
      taxType: "IGST",
      confidence: 0.86,
      items: [invoiceItem("i-vin-1", "Freight & Cold-Chain Haul", "9965", 2, 12400, 18, 0.86)],
      riskScore: 30,
      riskLevel: "medium",
      riskFlags: [
        { id: "rf-vin-1", code: "qr_ocr_mismatch", points: 15, level: "medium", message: "Signed e-invoice QR total (₹30,764) differs from OCR (₹29,264)", resolved: false, details: { difference: 1500 } },
        { id: "rf-vin-2", code: "unknown_vendor", points: 15, level: "medium", message: "Vendor awaiting onboarding verification", resolved: false, details: { vendor: vindhya.name } },
      ],
      validations: makeValidations("vvin", { qrMismatch: true }),
      einvoice: qrEvidence("VIN-312", 29264, vindhya.gstin || "", 30764),
    }),
    makeInvoice({
      id: "inv-sah-518",
      filename: "SAH-518.pdf",
      invoiceNumber: "SAH-518",
      vendor: sahyadri,
      invoiceDateOffset: -10,
      dueDateOffset: -2,
      createdHoursAgo: 140,
      status: "on_hold",
      routingReason: "Three-way mismatch: billed 100 cartons, GR-2040 received only 80",
      subtotal: 45000,
      taxTotal: 8100,
      taxType: "IGST",
      confidence: 0.93,
      poNumber: "PO-2040",
      items: [invoiceItem("i-sah-1", "Corrugated Shipping Boxes", "4819", 100, 450, 18, 0.93)],
      riskScore: 35,
      riskLevel: "medium",
      riskFlags: [
        { id: "rf-sah-1", code: "po_mismatch", points: 15, level: "medium", message: "Three-way quantity mismatch against GR-2040", resolved: false, details: { billed: 100, received: 80 } },
        { id: "rf-sah-2", code: "gstin_mismatch", points: 20, level: "medium", message: "Vendor currently blocked pending GST compliance check", resolved: false, details: { status: "blocked" } },
      ],
      validations: makeValidations("vsah", { gstWarn: true }),
      matchStatus: "mismatch",
      matchDetails: {
        match_type: "three_way",
        match_message: "Three-way mismatch · 20 units short",
        po_total: 53100,
        invoice_total: 53100,
        tax_difference: 0,
        receipt_mismatches: [{ description: "Corrugated Shipping Boxes", po: 100, received: 80, invoice: 100 }],
      },
      workflowEvents: [
        workflow("wf-s1", "inv-sah-518", "projection_completed", null, "review_required", 140, "system", "Three-way receipt shortage detected"),
        workflow("wf-s2", "inv-sah-518", "hold", "review_required", "on_hold", 100, "ap_lead", "Waiting on warehouse confirmation for final 20 cartons"),
      ],
    }),
  ];

  // Add one human correction example for the Audit Log learning loop
  invoices[3].corrections = [
    {
      id: "corr-seed-1",
      document_id: invoices[3].document_id,
      field_path: "po_reference.value",
      old_value: null,
      new_value: "PO-3011",
      predicted: null,
      correct: "PO-3011",
      corrected_by: "ap_lead",
      timestamp: isoTimestampOffset(-20),
    },
  ];

  const state: DemoState = {
    invoices,
    vendors: [abc, zenix, nimbus, kaveri, ravi, vindhya, sahyadri],
    purchaseOrders: [po1, po2],
    documents: [],
    policy: {
      tenant_id: "sandbox",
      auto_approve_threshold: 0.90,
      vlm_trigger_threshold: 0.65,
      max_auto_approve_amount: 50000,
      require_verified_vendor_for_stp: true,
      require_po_match_for_stp: false,
      require_override_reason: true,
      updated_at: isoTimestampOffset(-48),
      updated_by: "ap_lead",
    },
    nextVendor: 1,
    nextPurchaseOrder: 1,
    nextReceipt: 1,
    nextInvoice: 1,
    nextWorkflow: 10,
    nextCorrection: 10,
    nextPayment: 10,
  };
  syncDerivedState(state);
  return state;
}

export function syncDerivedState(state: DemoState): void {
  state.vendors.forEach((vendor) => {
    vendor.invoice_count = 0;
    vendor.total_spend = 0;
    vendor.outstanding = 0;
  });
  state.invoices.forEach((invoice) => {
    const vendor = state.vendors.find(
      (c) => c.id === invoice.vendor?.id || (invoice.vendor?.gstin && c.gstin === invoice.vendor.gstin),
    );
    if (!vendor) return;
    invoice.vendor = vendor;
    vendor.invoice_count += 1;
    vendor.total_spend += invoice.grand_total || 0;
    vendor.outstanding += invoice.outstanding_amount;
  });
  state.purchaseOrders.forEach((order) => {
    if (order.vendor_id) {
      order.vendor = state.vendors.find((v) => v.id === order.vendor_id) || order.vendor;
    }
  });
}

export function demoSummary(state: DemoState): DashboardSummary {
  const invoices = state.invoices;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const weekEnd = new Date(today.getTime() + 7 * 86400000);
  const openInvoices = invoices.filter(
    (inv) => !["paid", "rejected", "duplicate"].includes(inv.status),
  );
  const outstanding = openInvoices.reduce((t, inv) => t + inv.outstanding_amount, 0);
  const overdue = openInvoices.filter(
    (inv) => inv.outstanding_amount > 0 && inv.due_date && new Date(inv.due_date) < today,
  );
  const dueThisWeek = openInvoices.filter(
    (inv) =>
      inv.outstanding_amount > 0 &&
      inv.due_date &&
      new Date(inv.due_date) >= today &&
      new Date(inv.due_date) <= weekEnd,
  );
  const aging = [
    { label: "Current", amount: 0, count: 0 },
    { label: "1–30 days", amount: 0, count: 0 },
    { label: "31–60 days", amount: 0, count: 0 },
    { label: "61–90 days", amount: 0, count: 0 },
    { label: "90+ days", amount: 0, count: 0 },
  ];
  openInvoices.forEach((inv) => {
    if (!inv.outstanding_amount) return;
    const due = inv.due_date ? new Date(inv.due_date) : today;
    const days = Math.max(0, Math.floor((today.getTime() - due.getTime()) / 86400000));
    const idx = days === 0 ? 0 : days <= 30 ? 1 : days <= 60 ? 2 : days <= 90 ? 3 : 4;
    aging[idx].amount += inv.outstanding_amount;
    aging[idx].count += 1;
  });
  const autoApprovedCount = invoices.filter((inv) => inv.auto_approved).length;
  return {
    total_invoices: invoices.length,
    processing_invoices: state.documents.filter((d) => d.status !== "completed").length,
    review_invoices: invoices.filter((inv) => inv.status === "review_required").length,
    approved_invoices: invoices.filter((inv) => inv.status === "approved").length,
    awaiting_payment_invoices: invoices.filter((inv) => inv.status === "awaiting_payment").length,
    paid_invoices: invoices.filter((inv) => inv.status === "paid").length,
    rejected_invoices: invoices.filter((inv) => inv.status === "rejected").length,
    duplicate_invoices: invoices.filter((inv) => inv.status === "duplicate").length,
    on_hold_invoices: invoices.filter((inv) => inv.status === "on_hold").length,
    auto_approved_count: autoApprovedCount,
    stp_rate: invoices.length ? Number((autoApprovedCount / invoices.length).toFixed(3)) : 0,
    avg_review_seconds: 88.4,
    outstanding_total: outstanding,
    due_this_week: dueThisWeek.reduce((t, inv) => t + inv.outstanding_amount, 0),
    overdue_total: overdue.reduce((t, inv) => t + inv.outstanding_amount, 0),
    high_risk_count: invoices.filter((inv) => inv.risk_level === "high").length,
    average_confidence: invoices.length
      ? Number((invoices.reduce((t, inv) => t + inv.overall_confidence, 0) / invoices.length).toFixed(3))
      : 0,
    total_tax: invoices.reduce((t, inv) => t + inv.tax_total, 0),
    aging,
  };
}

export function demoAnalytics(state: DemoState) {
  const summary = demoSummary(state);
  const vendors = state.vendors
    .filter((v) => v.invoice_count > 0)
    .map((vendor) => ({
      vendor_name: vendor.name,
      document_count: vendor.invoice_count,
      total_spend: vendor.total_spend,
      average_confidence: state.invoices
        .filter((inv) => inv.vendor?.id === vendor.id)
        .reduce((t, inv, _, arr) => t + inv.overall_confidence / Math.max(1, arr.length), 0),
      currency: "INR",
    }))
    .sort((a, b) => b.total_spend - a.total_spend);
  const now = new Date();
  const months = [-3, -2, -1, 0].map((offset) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
    return d.toISOString().slice(0, 10);
  });
  const trends = months.map((date, idx) => ({
    date,
    document_count: [2, 3, 5, Math.max(1, state.invoices.length)][idx],
    average_confidence: [0.87, 0.89, 0.91, summary.average_confidence || 0.9][idx],
    average_processing_time_ms: [1120, 860, 640, 520][idx],
  }));
  return { summary, vendors, trends };
}

export function demoPayments(state: DemoState, overdueOnly: boolean): PaymentDue[] {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  return state.invoices
    .filter(
      (inv) =>
        inv.outstanding_amount > 0 && ["approved", "awaiting_payment"].includes(inv.status),
    )
    .map((inv) => ({
      invoice_id: inv.id,
      invoice_number: inv.invoice_number,
      vendor: inv.vendor?.name,
      due_date: inv.due_date,
      grand_total: inv.grand_total,
      outstanding_amount: inv.outstanding_amount,
      status: inv.status,
      overdue: Boolean(inv.due_date && new Date(inv.due_date) < today),
    }))
    .filter((row) => !overdueOnly || row.overdue);
}

export function demoSimulatePolicy(
  state: DemoState,
  req: {
    auto_approve_threshold: number;
    max_auto_approve_amount: number;
    require_verified_vendor_for_stp: boolean;
    require_po_match_for_stp: boolean;
  },
): PolicySimulationResponse {
  const total = state.invoices.length;
  const evalOne = (inv: Invoice, threshold: number) => {
    if (["duplicate", "rejected"].includes(inv.status)) return { eligible: false, leaked: false };
    const hasErr = inv.validations.some((v) => !v.passed && v.severity === "error");
    const isRisky = inv.risk_level !== "low" || hasErr;
    const vendorOk =
      !req.require_verified_vendor_for_stp || inv.vendor?.onboarding_status === "verified";
    const poOk = !req.require_po_match_for_stp || inv.match_status === "matched";
    const amountOk = (inv.grand_total || 0) <= req.max_auto_approve_amount;
    const eligible =
      inv.overall_confidence >= threshold &&
      vendorOk &&
      poOk &&
      amountOk &&
      !hasErr &&
      inv.risk_level !== "high";
    return { eligible, leaked: eligible && isRisky };
  };
  const thresholds = [0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];
  const curve = thresholds.map((threshold) => {
    let stp = 0;
    let leaked = 0;
    let blockedRisk = 0;
    state.invoices.forEach((inv) => {
      const hasErr = inv.validations.some((v) => !v.passed && v.severity === "error");
      const r = evalOne(inv, threshold);
      if (r.eligible) {
        stp += 1;
        if (r.leaked) leaked += 1;
      } else if (inv.risk_level !== "low" || hasErr) {
        blockedRisk += 1;
      }
    });
    const review = Math.max(0, total - stp);
    return {
      threshold,
      stp_count: stp,
      review_count: review,
      stp_rate: total ? Number((stp / total).toFixed(3)) : 0,
      review_rate: total ? Number((review / total).toFixed(3)) : 0,
      blocked_risk_count: blockedRisk,
      risk_leakage_count: leaked,
    };
  });
  let activeStp = 0;
  let activeLeak = 0;
  state.invoices.forEach((inv) => {
    const r = evalOne(inv, req.auto_approve_threshold);
    if (r.eligible) activeStp += 1;
    if (r.leaked) activeLeak += 1;
  });
  const activeRate = total ? activeStp / total : 0;
  const saved = total
    ? Number((((180 - (activeRate * 20 + (1 - activeRate) * 95)) / 180) * 100).toFixed(1))
    : 0;
  return {
    total_invoices: total,
    active_stp_count: activeStp,
    active_review_count: Math.max(0, total - activeStp),
    active_stp_rate: Number(activeRate.toFixed(3)),
    active_risk_leakage_count: activeLeak,
    estimated_time_saved_pct: saved,
    curve,
  };
}

export function demoQuestion(invoice: Invoice, question: string): InvoiceQuestionResponse {
  const q = question.toLowerCase();
  if (q.includes("due") || q.includes("date")) {
    return {
      question,
      answer: `Payment is due on ${invoice.due_date || "not extracted"} (${invoice.extraction?.payment_terms || "terms not specified"}).`,
      evidence: ["invoice.due_date", "payment.terms"],
      provider: "sandbox/deterministic",
      grounded: true,
    };
  }
  if (q.includes("gst") || q.includes("tax")) {
    return {
      question,
      answer: `Total tax is ₹${(invoice.tax_total || 0).toLocaleString("en-IN")} (CGST: ₹${invoice.cgst}, SGST: ₹${invoice.sgst}, IGST: ₹${invoice.igst}).`,
      evidence: ["invoice.taxes", "invoice.tax_total"],
      provider: "sandbox/deterministic",
      grounded: true,
    };
  }
  if (q.includes("risk") || q.includes("wrong") || q.includes("suspicious") || q.includes("flag")) {
    const summary = invoice.risk_flags.length
      ? invoice.risk_flags.map((f) => `${f.message} (+${f.points})`).join("; ")
      : "No deterministic risk or anomaly flags triggered.";
    return {
      question,
      answer: `Risk score ${invoice.risk_score}/100 (${invoice.risk_level}): ${summary}`,
      evidence: ["invoice.risk_flags", "invoice.validations"],
      provider: "sandbox/deterministic",
      grounded: true,
    };
  }
  if (q.includes("vendor") || q.includes("supplier") || q.includes("gstin")) {
    return {
      question,
      answer: `${invoice.vendor?.name || "Unknown"} · GSTIN ${invoice.vendor?.gstin || "not found"} · Onboarding: ${invoice.vendor?.onboarding_status.replaceAll("_", " ")}.`,
      evidence: ["seller.name", "seller.gstin"],
      provider: "sandbox/deterministic",
      grounded: true,
    };
  }
  if (q.includes("po") || q.includes("match") || q.includes("receipt")) {
    return {
      question,
      answer: invoice.po_number
        ? `Linked to ${invoice.po_number} (${invoice.match_status.replaceAll("_", " ")}).`
        : "No purchase order is referenced on this invoice.",
      evidence: ["invoice.po_number", "invoice.match_status"],
      provider: "sandbox/deterministic",
      grounded: true,
    };
  }
  return {
    question,
    answer: `Grand total is ₹${(invoice.grand_total || 0).toLocaleString("en-IN")} with ₹${invoice.outstanding_amount.toLocaleString("en-IN")} outstanding (status: ${invoice.status.replaceAll("_", " ")}).`,
    evidence: ["totals.grand_total", "invoice.status"],
    provider: "sandbox/deterministic",
    grounded: true,
  };
}
