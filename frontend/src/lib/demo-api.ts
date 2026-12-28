import { AxiosError } from "axios";
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from "axios";
import type {
  AuditLogFeedItem,
  AuditLogFeedResponse,
  DocumentResponse,
  FieldValue,
  GoodsReceipt,
  Invoice,
  InvoiceList,
  PreprocessingArtifact,
  PurchaseOrder,
  Vendor,
  VendorDetail,
  VendorOnboardingStatus,
} from "./api-client";
import {
  buildDemoOcrTokens,
  createDemoState,
  demoAnalytics,
  demoPayments,
  demoQuestion,
  demoSimulatePolicy,
  demoSummary,
  isoDateOffset,
  syncDerivedState,
} from "./demo-fixtures";
import type { DemoDocument, DemoState } from "./demo-fixtures";

const STORAGE_KEY = "invoice_intelligence_sandbox_v2";

function loadDemoState(): DemoState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as DemoState;
  } catch {
    /* ignore corrupt storage */
  }
  return createDemoState();
}

let demoState: DemoState = typeof window !== "undefined" ? loadDemoState() : createDemoState();
let sandboxMutated = false;

export function hasSandboxMutations(): boolean {
  return sandboxMutated;
}

function persist(markDirty = true): void {
  if (markDirty) sandboxMutated = true;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(demoState));
  } catch {
    /* ignore quota errors */
  }
}

export function resetDemoState(): void {
  demoState = createDemoState();
  sandboxMutated = false;
  persist(false);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function requestUrl(config: InternalAxiosRequestConfig): URL {
  return new URL(config.url || "/", config.baseURL || window.location.origin);
}

function requestPath(config: InternalAxiosRequestConfig): string {
  return requestUrl(config).pathname.replace(/^\/api\/v1/, "") || "/";
}

function requestQuery(config: InternalAxiosRequestConfig): URLSearchParams {
  const url = requestUrl(config);
  const params = config.params;
  if (params instanceof URLSearchParams) {
    params.forEach((value, key) => url.searchParams.set(key, value));
  } else if (params && typeof params === "object") {
    Object.entries(params as Record<string, unknown>).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    });
  }
  return url.searchParams;
}

function requestBody(config: InternalAxiosRequestConfig): Record<string, unknown> {
  if (!config.data) return {};
  if (typeof config.data === "string") {
    try {
      return JSON.parse(config.data) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (typeof FormData !== "undefined" && config.data instanceof FormData) {
    return { file: config.data.get("file") };
  }
  return config.data as Record<string, unknown>;
}

function response<T>(
  config: InternalAxiosRequestConfig,
  data: T,
  status = 200,
): AxiosResponse<T> {
  return {
    data: clone(data),
    status,
    statusText: status >= 400 ? "Sandbox error" : "OK",
    headers: {},
    config,
  };
}

function fail(config: InternalAxiosRequestConfig, status: number, detail: string): never {
  throw new AxiosError(detail, "ERR_BAD_REQUEST", config, undefined, response(config, { detail }, status));
}

function invoiceById(id: string): Invoice | undefined {
  return demoState.invoices.find((inv) => inv.id === id);
}

function statusForDocument(doc: DemoDocument): string {
  const elapsed = Date.now() - doc.readyAt;
  if (elapsed < 350) return "pending";
  if (elapsed < 700) return "preprocessing";
  if (elapsed < 1050) return "ocr";
  if (elapsed < 1400) return "extracting";
  if (elapsed < 1750) return "validating";
  return "completed";
}

function documentResponse(doc: DemoDocument): DocumentResponse {
  const status = statusForDocument(doc);
  doc.status = status;
  const inv = invoiceById(doc.invoiceId);
  return {
    id: doc.id,
    filename: doc.filename,
    status,
    page_count: doc.page_count,
    extraction: status === "completed" ? inv?.extraction : null,
    created_at: doc.created_at,
    preview_url: doc.preview_url,
  };
}

function invoiceList(config: InternalAxiosRequestConfig): InvoiceList {
  syncDerivedState(demoState);
  const query = requestQuery(config);
  const search = (query.get("search") || "").trim().toLowerCase();
  const status = query.get("status") || "";
  const risk = query.get("risk") || "";
  const overdue = query.get("overdue") === "true";
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);

  const filtered = demoState.invoices.filter((inv) => {
    const hay = [
      inv.invoice_number,
      inv.vendor?.name,
      inv.vendor?.gstin,
      inv.po_number,
      inv.grand_total,
      inv.invoice_date,
      inv.due_date,
      inv.status,
    ]
      .map((v) => String(v || "").toLowerCase())
      .join(" ");
    if (search && !hay.includes(search)) return false;
    if (status && inv.status !== status) return false;
    if (risk && inv.risk_level !== risk) return false;
    if (overdue && !(inv.outstanding_amount > 0 && inv.due_date && new Date(inv.due_date) < today)) {
      return false;
    }
    return true;
  });
  const pageSize = Number(query.get("page_size") || 50);
  return {
    invoices: filtered,
    total: filtered.length,
    page: 1,
    page_size: pageSize,
    total_pages: Math.max(1, Math.ceil(filtered.length / pageSize)),
  };
}

function buildAuditFeed(query: URLSearchParams): AuditLogFeedResponse {
  const kind = query.get("kind") || "";
  const overrideOnly = query.get("override_only") === "true";
  const actor = (query.get("actor") || "").toLowerCase();
  const items: AuditLogFeedItem[] = [];
  let overrideCount = 0;
  let correctionCount = 0;

  demoState.invoices.forEach((inv) => {
    inv.workflow.forEach((wf) => {
      if (wf.override_reason) overrideCount += 1;
      if (kind && kind !== "workflow") return;
      if (overrideOnly && !wf.override_reason) return;
      if (actor && !wf.actor.toLowerCase().includes(actor)) return;
      items.push({
        id: wf.id,
        invoice_id: inv.id,
        invoice_number: inv.invoice_number,
        vendor_name: inv.vendor?.name || null,
        kind: "workflow",
        action: wf.action,
        from_status: wf.from_status || null,
        to_status: wf.to_status,
        actor: wf.actor,
        comment: wf.comment || null,
        override_reason: wf.override_reason || null,
        created_at: wf.created_at || new Date().toISOString(),
      });
    });
    inv.corrections.forEach((c) => {
      correctionCount += 1;
      if (overrideOnly || (kind && kind !== "field_correction")) return;
      if (actor && !c.corrected_by.toLowerCase().includes(actor)) return;
      items.push({
        id: c.id,
        invoice_id: inv.id,
        invoice_number: inv.invoice_number,
        vendor_name: inv.vendor?.name || null,
        kind: "field_correction",
        action: "field_corrected",
        actor: c.corrected_by,
        field_path: c.field_path,
        old_value: c.old_value || null,
        new_value: c.new_value,
        created_at: c.timestamp,
      });
    });
  });
  items.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return { items, total: items.length, override_count: overrideCount, correction_count: correctionCount };
}

function csvBlob(header: string[], rows: unknown[][]): Blob {
  const esc = (v: unknown) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const lines = [header.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))];
  return new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
}

function exportBlob(path: string): Blob {
  syncDerivedState(demoState);
  if (path.startsWith("/invoices/") && path.endsWith("/export")) {
    const id = path.split("/")[2];
    return new Blob([JSON.stringify(invoiceById(id), null, 2)], { type: "application/json" });
  }
  if (path === "/audit-logs/export") {
    const feed = buildAuditFeed(new URLSearchParams());
    return csvBlob(
      ["timestamp", "kind", "invoice_number", "vendor", "action", "actor", "field_path", "old_value", "new_value", "override_reason"],
      feed.items.map((i) => [i.created_at, i.kind, i.invoice_number, i.vendor_name, i.action, i.actor, i.field_path, i.old_value, i.new_value, i.override_reason]),
    );
  }
  if (path === "/payments/export") {
    return csvBlob(
      ["invoice_number", "vendor", "due_date", "total", "outstanding", "status"],
      demoState.invoices.filter((i) => i.outstanding_amount > 0).map((i) => [i.invoice_number, i.vendor?.name, i.due_date, i.grand_total, i.outstanding_amount, i.status]),
    );
  }
  return csvBlob(
    ["invoice_number", "vendor", "due_date", "total", "outstanding", "status", "risk_score", "po_number"],
    demoState.invoices.map((i) => [i.invoice_number, i.vendor?.name, i.due_date, i.grand_total, i.outstanding_amount, i.status, i.risk_score, i.po_number]),
  );
}

function previewBlob(invoice: Invoice | undefined, processed = false): Blob {
  const bg = processed ? "#fafafa" : "#ffffff";
  const ink = processed ? "#000000" : "#1d211c";
  const sub = processed ? "#111111" : "#62685f";
  const badge = processed
    ? "OPENCV PREPROCESSED · GRAYSCALE + CLAHE + DESKEW"
    : "ORIGINAL SOURCE DOCUMENT (SYNTHETIC)";
  const esc = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const vendor = esc(invoice?.vendor?.name || "ABC Technologies Pvt Ltd");
  const gstin = esc(invoice?.vendor?.gstin || "27AAACA1234B1Z5");
  const invNum = esc(invoice?.invoice_number || "INV-2026-1024");
  const invDate = esc(invoice?.invoice_date || isoDateOffset(-8));
  const dueDate = esc(invoice?.due_date || isoDateOffset(22));
  const total = (invoice?.grand_total || 0).toLocaleString("en-IN");
  const items = invoice?.items || [];
  const itemRows = items
    .slice(0, 6)
    .map(
      (it, i) => `
      <text x="96" y="${445 + i * 62}" font-family="Arial" font-size="22" fill="${ink}">${esc(it.description)}${it.hsn_sac ? ` (HSN ${esc(it.hsn_sac)})` : ""}</text>
      <text x="730" y="${445 + i * 62}" font-family="Arial" font-size="22" fill="${ink}">${it.quantity}</text>
      <text x="940" y="${445 + i * 62}" font-family="monospace" font-size="22" fill="${ink}">₹${it.line_total.toLocaleString("en-IN")}</text>`,
    )
    .join("");
  const terms = esc(invoice?.extraction?.payment_terms || "Net 30 days");
  const bank = esc(invoice?.vendor?.bank_name || "On file");
  const ifsc = esc(invoice?.vendor?.ifsc || "—");

  return new Blob(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" viewBox="0 0 1200 1600">
        <rect width="1200" height="1600" fill="${bg}" />
        <rect x="60" y="34" width="580" height="34" rx="6" fill="${processed ? "#e5e5e5" : "#eef4f1"}" />
        <text x="76" y="57" font-family="monospace" font-size="16" fill="${processed ? "#111" : "#24705d"}">${badge}</text>
        <text x="84" y="132" font-family="Arial" font-weight="700" font-size="36" fill="${ink}">${vendor}</text>
        <text x="84" y="198" font-family="Arial" font-size="23" fill="${sub}">GSTIN: ${gstin}</text>
        <text x="820" y="132" font-family="Arial" font-weight="700" font-size="34" fill="${ink}">TAX INVOICE</text>
        <text x="820" y="170" font-family="monospace" font-size="24" fill="${sub}">${invNum}</text>
        <text x="820" y="216" font-family="monospace" font-size="21" fill="${sub}">Date: ${invDate}</text>
        <text x="820" y="248" font-family="monospace" font-size="21" fill="${sub}">Due: ${dueDate}</text>
        <line x1="80" y1="290" x2="1120" y2="290" stroke="${processed ? "#000" : "#c8ccc4"}" stroke-width="2" />
        <rect x="80" y="330" width="1040" height="52" fill="${processed ? "#ececec" : "#f1f0ea"}" />
        <text x="96" y="364" font-family="Arial" font-weight="600" font-size="22" fill="${ink}">Description</text>
        <text x="720" y="364" font-family="Arial" font-weight="600" font-size="22" fill="${ink}">Qty</text>
        <text x="940" y="364" font-family="Arial" font-weight="600" font-size="22" fill="${ink}">Amount</text>
        ${itemRows}
        <line x1="720" y1="840" x2="1120" y2="840" stroke="${processed ? "#000" : "#24705d"}" stroke-width="3" />
        <text x="825" y="932" font-family="Arial" font-weight="700" font-size="30" fill="${ink}">Total ₹${total}</text>
        <text x="84" y="1060" font-family="Arial" font-size="22" fill="${sub}">Terms: ${terms} · Bank: ${bank} (${ifsc})</text>
      </svg>`,
    ],
    { type: "image/svg+xml" },
  );
}

function makeUploadedInvoice(filename: string): Invoice {
  const lowered = filename.toLowerCase();
  const isNoisy = lowered.includes("noisy") || lowered.includes("scan");
  const isDup = lowered.includes("dup");
  const base = clone(demoState.invoices[isDup ? 0 : 0]);
  const id = `inv-up-${demoState.nextInvoice++}`;
  const docId = `doc-up-${demoState.nextInvoice}`;
  const num = isDup ? "INV-2026-1024" : `SYN-2026-${String(demoState.nextInvoice + 100).padStart(4, "0")}`;
  base.id = id;
  base.document_id = docId;
  base.filename = filename;
  base.preview_url = `/documents/${docId}/preview`;
  base.invoice_number = num;
  base.invoice_date = isoDateOffset(0);
  base.due_date = isoDateOffset(30);
  base.po_number = isDup ? "PO-1024" : null;
  base.overall_confidence = isNoisy ? 0.69 : 0.96;
  base.confidence_score = base.overall_confidence;
  base.subtotal = isDup ? 39000 : 12000;
  base.taxable_amount = base.subtotal;
  base.tax_total = isDup ? 7020 : 2160;
  base.cgst = Math.round(base.tax_total / 2);
  base.sgst = base.tax_total - base.cgst;
  base.grand_total = base.subtotal + base.tax_total;
  base.outstanding_amount = base.grand_total;
  base.payments = [];
  base.corrections = [];

  const passesStp =
    !isDup &&
    !isNoisy &&
    base.overall_confidence >= demoState.policy.auto_approve_threshold &&
    base.grand_total <= demoState.policy.max_auto_approve_amount;

  base.status = isDup ? "duplicate" : passesStp ? "approved" : "review_required";
  base.auto_approved = passesStp;
  base.risk_score = isDup ? 40 : isNoisy ? 15 : 0;
  base.risk_level = isDup ? "medium" : "low";
  base.routing_reason = isDup
    ? "Blocked: exact SHA-256 fingerprint match with INV-2026-1024"
    : passesStp
      ? `Auto-approved (STP): confidence ${Math.round(base.overall_confidence * 100)}% ≥ ${Math.round(demoState.policy.auto_approve_threshold * 100)}%`
      : `Routed to review queue: confidence ${Math.round(base.overall_confidence * 100)}% below STP threshold`;
  base.risk_flags = isDup
    ? [{ id: `rf-${id}`, code: "duplicate_invoice", points: 40, level: "high", message: "Exact SHA-256 match with INV-2026-1024", resolved: false, details: { duplicate_of: "inv-1024" } }]
    : [];
  base.workflow = [
    {
      id: `wf-${demoState.nextWorkflow++}`,
      invoice_id: id,
      action: passesStp ? "auto_approved" : "projection_completed",
      from_status: null,
      to_status: base.status,
      actor: passesStp ? "stp_router" : "system",
      comment: base.routing_reason,
      created_at: new Date().toISOString(),
    },
  ];
  return base;
}

function addWorkflow(
  invoice: Invoice,
  action: string,
  toStatus: Invoice["status"],
  comment?: string,
  overrideReason?: string,
): void {
  const from = invoice.status;
  invoice.status = toStatus;
  if (["approved", "rejected", "duplicate"].includes(toStatus)) {
    invoice.reviewed_at = new Date().toISOString();
  }
  invoice.review_reason = toStatus === "review_required" ? "Human review checkpoint" : null;
  invoice.workflow.push({
    id: `wf-${demoState.nextWorkflow++}`,
    invoice_id: invoice.id,
    action,
    from_status: from,
    to_status: toStatus,
    actor: "sandbox_reviewer",
    comment: comment || null,
    override_reason: overrideReason || null,
    created_at: new Date().toISOString(),
  });
  invoice.updated_at = new Date().toISOString();
}

function updateField(invoice: Invoice, fieldPath: string, newValue: string): void {
  const extraction = invoice.extraction;
  if (!extraction) return;
  let oldValue = "";
  const fv = (existing: FieldValue | null | undefined, val: string): FieldValue => ({
    value: val,
    confidence: 1.0,
    source: "human_corrected",
    bounding_box: existing?.bounding_box || null,
  });
  if (fieldPath === "invoice_number.value") {
    oldValue = invoice.invoice_number || "";
    invoice.invoice_number = newValue;
    extraction.invoice_number = fv(extraction.invoice_number, newValue);
  } else if (fieldPath === "invoice_date") {
    oldValue = invoice.invoice_date || "";
    invoice.invoice_date = newValue;
    extraction.invoice_date = newValue;
  } else if (fieldPath === "due_date") {
    oldValue = invoice.due_date || "";
    invoice.due_date = newValue;
    extraction.due_date = newValue;
  } else if (fieldPath === "po_reference.value") {
    oldValue = invoice.po_number || "";
    invoice.po_number = newValue;
    extraction.po_reference = fv(extraction.po_reference, newValue);
  } else if (fieldPath === "vendor.name.value") {
    oldValue = invoice.vendor?.name || "";
    if (invoice.vendor) invoice.vendor.name = newValue;
    extraction.vendor.name = fv(extraction.vendor.name, newValue);
  } else if (fieldPath === "vendor.gstin.value") {
    oldValue = invoice.vendor?.gstin || "";
    if (invoice.vendor) invoice.vendor.gstin = newValue;
    extraction.vendor.gstin = fv(extraction.vendor.gstin, newValue);
  } else if (fieldPath === "vendor.pan.value") {
    oldValue = invoice.vendor?.pan || "";
    if (invoice.vendor) invoice.vendor.pan = newValue;
    extraction.vendor.pan = fv(extraction.vendor.pan, newValue);
  } else if (fieldPath === "buyer.pan.value") {
    oldValue = extraction.buyer?.pan?.value || "";
    if (extraction.buyer) extraction.buyer.pan = fv(extraction.buyer.pan, newValue);
  } else if (fieldPath === "payment_terms") {
    oldValue = extraction.payment_terms || "";
    extraction.payment_terms = newValue;
  }
  if (oldValue !== newValue) {
    invoice.corrections.push({
      id: `corr-${demoState.nextCorrection++}`,
      document_id: invoice.document_id,
      field_path: fieldPath,
      old_value: oldValue || null,
      new_value: newValue,
      predicted: oldValue || null,
      correct: newValue,
      corrected_by: "sandbox_reviewer",
      timestamp: new Date().toISOString(),
    });
  }
}

async function getRequest(config: InternalAxiosRequestConfig): Promise<AxiosResponse<unknown>> {
  const path = requestPath(config);
  const query = requestQuery(config);
  syncDerivedState(demoState);

  if (path === "/provider/status") {
    return response(config, {
      profile: "interactive-sandbox",
      ocr_engine: "tesseract + opencv",
      layout_engine: "spatial-rules",
      document_parser: "pymupdf",
      configured_provider: "auto",
      active_provider: "Interactive Sandbox (Synthetic Data)",
      available: false,
      deterministic_fallback: true,
      zero_cost_default: true,
      message: "Browser-local sandbox persisted in localStorage · no backend wait",
    });
  }
  if (path === "/dashboard/summary") return response(config, demoSummary(demoState));
  if (path === "/analytics/ap") return response(config, demoAnalytics(demoState));
  if (path === "/analytics/ap/gst") {
    const byType = demoState.invoices.reduce<Record<string, number>>((acc, inv) => {
      inv.taxes.forEach((t) => {
        acc[t.tax_type] = (acc[t.tax_type] || 0) + t.amount;
      });
      return acc;
    }, {});
    return response(config, {
      total_tax: demoSummary(demoState).total_tax,
      invoice_count: demoState.invoices.length,
      by_type: byType,
    });
  }
  if (path === "/review-count") {
    const count = demoState.invoices.filter(
      (i) =>
        ["review_required", "duplicate", "on_hold"].includes(i.status) || i.risk_level === "high",
    ).length;
    return response(config, { count });
  }
  if (path === "/risk-queue") {
    const items = demoState.invoices.filter((inv) => ["medium", "high"].includes(inv.risk_level));
    return response(config, { invoices: items, total: items.length, page: 1, page_size: items.length || 1, total_pages: 1 });
  }
  if (path === "/invoices/export" || path === "/payments/export" || path === "/audit-logs/export") {
    return response(config, exportBlob(path));
  }
  if (path === "/invoices") return response(config, invoiceList(config));
  if (path === "/payments") return response(config, demoPayments(demoState, query.get("overdue") === "true"));
  if (path === "/policies") return response(config, demoState.policy);
  if (path === "/audit-logs") return response(config, buildAuditFeed(query));

  if (path === "/vendors") {
    const status = query.get("onboarding_status") || "";
    const list = status
      ? demoState.vendors.filter((v) => v.onboarding_status === status)
      : demoState.vendors;
    return response(config, list);
  }
  const vendorMatch = path.match(/^\/vendors\/([^/]+)$/);
  if (vendorMatch) {
    const vendor = demoState.vendors.find((v) => v.id === vendorMatch[1]);
    if (!vendor) fail(config, 404, "Vendor not found");
    const detail: VendorDetail = {
      ...vendor,
      invoices: demoState.invoices
        .filter((i) => i.vendor?.id === vendor.id)
        .map((i) => ({
          id: i.id,
          invoice_number: i.invoice_number,
          invoice_date: i.invoice_date,
          grand_total: i.grand_total,
          outstanding_amount: i.outstanding_amount,
          status: i.status,
        })),
    };
    return response(config, detail);
  }
  if (path === "/purchase-orders") return response(config, demoState.purchaseOrders);

  const docInvMatch = path.match(/^\/documents\/([^/]+)\/invoice$/);
  if (docInvMatch) {
    const doc = demoState.documents.find((d) => d.id === docInvMatch[1]);
    if (!doc || statusForDocument(doc) !== "completed") fail(config, 404, "Invoice still processing.");
    const inv = invoiceById(doc.invoiceId);
    if (!inv) fail(config, 404, "Invoice not found");
    return response(config, inv);
  }
  const docPreMatch = path.match(/^\/documents\/([^/]+)\/preprocessing$/);
  if (docPreMatch) {
    const artifact: PreprocessingArtifact = {
      id: `prep-${docPreMatch[1]}`,
      document_id: docPreMatch[1],
      page: 0,
      original_width: 1200,
      original_height: 1600,
      processed_width: 1200,
      processed_height: 1600,
      steps_applied: ["resize", "grayscale", "denoise", "clahe_contrast", "deskew"],
      deskew_angle: -1.4,
      orientation_correction: 0,
      estimated_dpi: 160,
      processed_preview_url: `/documents/${docPreMatch[1]}/preview?page=1&processed=true`,
    };
    return response(config, [artifact]);
  }
  const docTokMatch = path.match(/^\/documents\/([^/]+)\/ocr-tokens$/);
  if (docTokMatch) {
    const inv = demoState.invoices.find((i) => i.document_id === docTokMatch[1]);
    return response(config, inv ? buildDemoOcrTokens(inv) : []);
  }
  const docPrevMatch = path.match(/^\/documents\/([^/]+)\/preview$/);
  if (docPrevMatch) {
    const inv = demoState.invoices.find((i) => i.document_id === docPrevMatch[1]);
    return response(config, previewBlob(inv, query.get("processed") === "true"));
  }
  const docMatch = path.match(/^\/documents\/([^/]+)$/);
  if (docMatch) {
    const doc = demoState.documents.find((d) => d.id === docMatch[1]);
    if (!doc) fail(config, 404, "Document not found");
    return response(config, documentResponse(doc));
  }
  const invExpMatch = path.match(/^\/invoices\/([^/]+)\/export$/);
  if (invExpMatch) return response(config, exportBlob(path));
  const invMatch = path.match(/^\/invoices\/([^/]+)$/);
  if (invMatch) {
    const inv = invoiceById(invMatch[1]);
    if (!inv) fail(config, 404, "Invoice not found");
    return response(config, inv);
  }
  fail(config, 404, `Sandbox GET route not implemented: ${path}`);
}

async function postRequest(config: InternalAxiosRequestConfig): Promise<AxiosResponse<unknown>> {
  const path = requestPath(config);
  const body = requestBody(config);

  if (path === "/documents") {
    const file = body.file as File | null;
    const filename = file?.name || "clean-sample-invoice.png";
    const inv = makeUploadedInvoice(filename);
    demoState.invoices.unshift(inv);
    const doc: DemoDocument = {
      id: inv.document_id,
      filename,
      status: "pending",
      page_count: 1,
      invoiceId: inv.id,
      created_at: new Date().toISOString(),
      readyAt: Date.now(),
      preview_url: inv.preview_url || `/documents/${inv.document_id}/preview`,
      extraction: inv.extraction,
    };
    demoState.documents.push(doc);
    syncDerivedState(demoState);
    persist();
    if (file && config.onUploadProgress) {
      config.onUploadProgress({ loaded: file.size, total: file.size, progress: 1, bytes: file.size } as never);
    }
    return response(config, { document_id: doc.id, status: "pending", message: "Queued in sandbox pipeline." }, 202);
  }
  if (path === "/policies/simulate") {
    return response(
      config,
      demoSimulatePolicy(demoState, {
        auto_approve_threshold: Number(body.auto_approve_threshold ?? demoState.policy.auto_approve_threshold),
        max_auto_approve_amount: Number(body.max_auto_approve_amount ?? demoState.policy.max_auto_approve_amount),
        require_verified_vendor_for_stp: Boolean(body.require_verified_vendor_for_stp ?? true),
        require_po_match_for_stp: Boolean(body.require_po_match_for_stp ?? false),
      }),
    );
  }
  const reprocessMatch = path.match(/^\/documents\/([^/]+)\/reprocess$/);
  if (reprocessMatch) {
    const doc = demoState.documents.find((d) => d.id === reprocessMatch[1]);
    if (doc) {
      doc.readyAt = Date.now();
      doc.status = "pending";
    }
    persist();
    return response(config, { document_id: reprocessMatch[1], status: "pending" }, 202);
  }
  const reviewStartMatch = path.match(/^\/invoices\/([^/]+)\/review-start$/);
  if (reviewStartMatch) {
    const inv = invoiceById(reviewStartMatch[1]);
    if (!inv) fail(config, 404, "Invoice not found");
    if (!inv.review_started_at && inv.status === "review_required") {
      inv.review_started_at = new Date().toISOString();
      persist();
    }
    return response(config, inv);
  }
  const qaMatch = path.match(/^\/invoices\/([^/]+)\/qa$/);
  if (qaMatch) {
    const inv = invoiceById(qaMatch[1]);
    if (!inv) fail(config, 404, "Invoice not found");
    return response(config, demoQuestion(inv, String(body.question || "Due date?")));
  }
  const actionMatch = path.match(/^\/invoices\/([^/]+)\/actions$/);
  if (actionMatch) {
    const inv = invoiceById(actionMatch[1]);
    if (!inv) fail(config, 404, "Invoice not found");
    const action = String(body.action || "");
    const comment = typeof body.comment === "string" ? body.comment.trim() : "";
    const hasBlockers =
      inv.risk_level === "high" ||
      inv.match_status === "mismatch" ||
      inv.validations.some((v) => !v.passed && v.severity === "error");
    if (action === "hold") addWorkflow(inv, "hold", "on_hold", comment || undefined);
    else if (action === "release") addWorkflow(inv, "release", "review_required", comment || undefined);
    else if (action === "reject") addWorkflow(inv, "reject", "rejected", comment || undefined);
    else if (action === "approve") {
      if (hasBlockers && !body.override) {
        fail(config, 409, "Approval requires an override because blocking risk or validation flags remain.");
      }
      if (hasBlockers && body.override && demoState.policy.require_override_reason && !comment) {
        fail(config, 422, "An override reason is required when approving a flagged invoice.");
      }
      addWorkflow(inv, "approve", "approved", comment || undefined, hasBlockers ? comment : undefined);
    } else if (action === "queue_payment") {
      addWorkflow(inv, "queue_payment", "awaiting_payment", comment || undefined);
    } else {
      fail(config, 400, `Unsupported action: ${action}`);
    }
    syncDerivedState(demoState);
    persist();
    return response(config, inv);
  }
  const paymentMatch = path.match(/^\/invoices\/([^/]+)\/payments$/);
  if (paymentMatch) {
    const inv = invoiceById(paymentMatch[1]);
    if (!inv) fail(config, 404, "Invoice not found");
    const amount = Number(body.amount || 0);
    if (amount <= 0 || amount > inv.outstanding_amount) {
      fail(config, 400, "Payment amount must be positive and ≤ outstanding balance.");
    }
    inv.payments.push({
      id: `pay-${demoState.nextPayment++}`,
      invoice_id: inv.id,
      amount,
      payment_date: String(body.payment_date || isoDateOffset(0)),
      method: String(body.method || "bank_transfer"),
      reference: `SANDBOX-UTR-${demoState.nextPayment}`,
      status: "confirmed",
      created_at: new Date().toISOString(),
    });
    inv.outstanding_amount = Math.max(0, inv.outstanding_amount - amount);
    addWorkflow(inv, "payment_recorded", inv.outstanding_amount === 0 ? "paid" : "awaiting_payment", `Recorded ₹${amount.toLocaleString("en-IN")}`);
    syncDerivedState(demoState);
    persist();
    return response(config, inv);
  }
  if (path === "/vendors") {
    const vendor: Vendor = {
      id: `v-new-${demoState.nextVendor++}`,
      name: String(body.name || "New Vendor"),
      gstin: body.gstin ? String(body.gstin) : null,
      pan: body.pan ? String(body.pan) : null,
      address: body.address ? String(body.address) : "Synthetic address",
      payment_terms: body.payment_terms ? String(body.payment_terms) : "Net 30 days",
      bank_name: body.bank_name ? String(body.bank_name) : null,
      ifsc: body.ifsc ? String(body.ifsc) : null,
      onboarding_status: "pending_verification",
      verification_notes: "Newly onboarded; awaiting KYC/bank verification.",
      invoice_count: 0,
      total_spend: 0,
      outstanding: 0,
      created_at: new Date().toISOString(),
    };
    demoState.vendors.push(vendor);
    syncDerivedState(demoState);
    persist();
    return response(config, vendor, 201);
  }
  if (path === "/vendors/import") {
    return response(config, { accepted: 2, rejected: 0, errors: [] });
  }
  if (path === "/purchase-orders") {
    const rawItems = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
    const items = rawItems.map((it, idx) => {
      const qty = Number(it.quantity || 1);
      const price = Number(it.unit_price || 0);
      return {
        id: `po-i-${demoState.nextPurchaseOrder}-${idx}`,
        description: String(it.description || "Item"),
        hsn_sac: it.hsn_sac ? String(it.hsn_sac) : "8471",
        quantity: qty,
        unit_price: price,
        tax_rate: 18,
        line_total: qty * price,
      };
    });
    const subtotal = items.reduce((s, it) => s + it.line_total, 0);
    const taxTotal = Number(body.tax_total || 0);
    const vendorName = body.vendor_name ? String(body.vendor_name) : null;
    const vendor = demoState.vendors.find((v) => v.name.toLowerCase() === vendorName?.toLowerCase()) || null;
    const order: PurchaseOrder = {
      id: `po-new-${demoState.nextPurchaseOrder++}`,
      number: String(body.number || `PO-NEW-${demoState.nextPurchaseOrder}`),
      vendor,
      vendor_id: vendor?.id || null,
      status: "open",
      order_date: isoDateOffset(0),
      expected_delivery: isoDateOffset(14),
      currency: "INR",
      subtotal,
      tax_total: taxTotal,
      total: subtotal + taxTotal,
      notes: "Created in sandbox",
      items,
      receipts: [],
      created_at: new Date().toISOString(),
    };
    demoState.purchaseOrders.unshift(order);
    persist();
    return response(config, order, 201);
  }
  if (path === "/purchase-orders/import") {
    return response(config, { accepted: 1, rejected: 0, errors: [] });
  }
  const receiptMatch = path.match(/^\/purchase-orders\/([^/]+)\/receipts$/);
  if (receiptMatch) {
    const order = demoState.purchaseOrders.find((p) => p.id === receiptMatch[1]);
    if (!order) fail(config, 404, "PO not found");
    const receipt: GoodsReceipt = {
      id: `gr-new-${demoState.nextReceipt++}`,
      purchase_order_id: order.id,
      receipt_number: String(body.receipt_number || `GR-${demoState.nextReceipt}`),
      receipt_date: String(body.receipt_date || isoDateOffset(0)),
      status: "received",
      notes: "Recorded in sandbox",
      created_at: new Date().toISOString(),
    };
    order.receipts = [...(order.receipts || []), receipt];
    persist();
    return response(config, receipt, 201);
  }
  fail(config, 404, `Sandbox POST route not implemented: ${path}`);
}

async function patchRequest(config: InternalAxiosRequestConfig): Promise<AxiosResponse<unknown>> {
  const path = requestPath(config);
  const body = requestBody(config);
  if (path === "/policies") {
    demoState.policy = {
      ...demoState.policy,
      ...body,
      updated_at: new Date().toISOString(),
      updated_by: "sandbox_reviewer",
    } as typeof demoState.policy;
    persist();
    return response(config, demoState.policy);
  }
  const vendorOnbMatch = path.match(/^\/vendors\/([^/]+)\/onboarding$/);
  if (vendorOnbMatch) {
    const vendor = demoState.vendors.find((v) => v.id === vendorOnbMatch[1]);
    if (!vendor) fail(config, 404, "Vendor not found");
    const status = String(body.onboarding_status || "pending_verification") as VendorOnboardingStatus;
    vendor.onboarding_status = status;
    vendor.verification_notes = body.verification_notes ? String(body.verification_notes) : vendor.verification_notes;
    vendor.verified_at = status === "verified" ? new Date().toISOString() : null;
    vendor.verified_by = status === "verified" ? "sandbox_reviewer" : null;
    syncDerivedState(demoState);
    persist();
    return response(config, vendor);
  }
  const fieldMatch = path.match(/^\/invoices\/([^/]+)\/fields$/);
  if (fieldMatch) {
    const inv = invoiceById(fieldMatch[1]);
    if (!inv) fail(config, 404, "Invoice not found");
    updateField(inv, String(body.field_path || ""), String(body.new_value || ""));
    syncDerivedState(demoState);
    persist();
    return response(config, inv);
  }
  fail(config, 404, `Sandbox PATCH route not implemented: ${path}`);
}

async function deleteRequest(config: InternalAxiosRequestConfig): Promise<AxiosResponse<unknown>> {
  const path = requestPath(config);
  const docMatch = path.match(/^\/documents\/([^/]+)$/);
  if (!docMatch) fail(config, 404, `Sandbox DELETE route not implemented: ${path}`);
  demoState.documents = demoState.documents.filter((d) => d.id !== docMatch[1]);
  demoState.invoices = demoState.invoices.filter((i) => i.document_id !== docMatch[1]);
  syncDerivedState(demoState);
  persist();
  return response(config, null, 204);
}

export const demoAdapter: AxiosAdapter = async (config) => {
  await wait(requestPath(config).startsWith("/documents") ? 40 : 60);
  const method = (config.method || "get").toLowerCase();
  if (config.responseType === "blob") {
    const path = requestPath(config);
    if (path.endsWith("/preview")) {
      const m = path.match(/^\/documents\/([^/]+)\/preview$/);
      const inv = m ? demoState.invoices.find((i) => i.document_id === m[1]) : undefined;
      return response(config, previewBlob(inv, requestQuery(config).get("processed") === "true"));
    }
    if (path.endsWith("/export")) return response(config, exportBlob(path));
  }
  if (method === "get") return getRequest(config);
  if (method === "post") return postRequest(config);
  if (method === "patch") return patchRequest(config);
  if (method === "delete") return deleteRequest(config);
  fail(config, 405, `Sandbox method not implemented: ${method}`);
};
