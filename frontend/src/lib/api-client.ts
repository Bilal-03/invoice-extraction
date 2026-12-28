import axios, { AxiosError } from "axios";
import type { AxiosAdapter, InternalAxiosRequestConfig } from "axios";
import { demoAdapter, hasSandboxMutations, resetDemoState } from "./demo-api";

export const FORCED_DEMO_MODE =
  import.meta.env.VITE_DEMO_MODE === "true" || import.meta.env.MODE === "demo";

export const API_BASE_URL = (
  import.meta.env.VITE_API_URL || "http://localhost:8000"
).replace(/\/$/, "");

const FAST_PROBE_TIMEOUT_MS = 4000;
const WAKE_PROBE_TIMEOUT_MS = 75000;
const WAKE_RETRY_DELAYS_MS = [3000, 5000, 8000, 10000];

export type DataMode = "live" | "sandbox";
export type FallbackReason = "forced" | "waking" | "unreachable" | "manual" | null;
export type DataModeState = { mode: DataMode; reason: FallbackReason; liveReady: boolean };

let currentMode: DataMode = FORCED_DEMO_MODE ? "sandbox" : "live";
let fallbackReason: FallbackReason = FORCED_DEMO_MODE ? "forced" : null;
let liveReady = false;
let switchWhenAwake = false;
let healthChecked = FORCED_DEMO_MODE;
let healthCheckPromise: Promise<DataMode> | null = null;
let wakePromise: Promise<DataMode> | null = null;
const modeListeners = new Set<
  (mode: DataMode, reason: FallbackReason, liveReady: boolean) => void
>();

function notifyMode() {
  modeListeners.forEach((listener) => listener(currentMode, fallbackReason, liveReady));
}

export function getDataMode(): DataModeState {
  return { mode: currentMode, reason: fallbackReason, liveReady };
}

export function subscribeDataMode(
  listener: (mode: DataMode, reason: FallbackReason, liveReady: boolean) => void,
): () => void {
  modeListeners.add(listener);
  return () => {
    modeListeners.delete(listener);
  };
}

export function setDataMode(mode: DataMode, reason: FallbackReason = "manual") {
  currentMode = mode;
  fallbackReason = mode === "sandbox" ? reason : null;
  if (mode === "live") {
    liveReady = true;
    switchWhenAwake = false;
  } else if (reason === "manual" || reason === "forced") {
    switchWhenAwake = false;
  }
  notifyMode();
}

export function resetSandboxData() {
  resetDemoState();
  notifyMode();
}

const defaultAdapter = axios.getAdapter(axios.defaults.adapter);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function pingBackend(timeoutMs: number): Promise<boolean> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Use /ready rather than /health: uBlock Origin's ||onrender.com/health rule
    // blocks browser requests to /health on *.onrender.com, and /ready also
    // confirms database connectivity before switching into live mode.
    const response = await fetch(`${API_BASE_URL}/ready`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export function wakeLiveApi(): Promise<DataMode> {
  if (FORCED_DEMO_MODE) {
    setDataMode("sandbox", "forced");
    return Promise.resolve("sandbox");
  }
  if (wakePromise) return wakePromise;

  wakePromise = (async () => {
    const deadline = Date.now() + WAKE_PROBE_TIMEOUT_MS;
    let attempt = 0;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const attemptStart = Date.now();
      const ok = await pingBackend(remaining);
      if (ok) {
        liveReady = true;
        healthChecked = true;
        const shouldAutoSwitch =
          switchWhenAwake ||
          (currentMode === "sandbox" &&
            fallbackReason === "waking" &&
            !hasSandboxMutations());
        switchWhenAwake = false;
        if (shouldAutoSwitch) {
          setDataMode("live", null);
          return "live" as DataMode;
        }
        notifyMode();
        return currentMode;
      }
      const elapsed = Date.now() - attemptStart;
      const delay = WAKE_RETRY_DELAYS_MS[Math.min(attempt, WAKE_RETRY_DELAYS_MS.length - 1)];
      attempt += 1;
      const waitMs = Math.min(delay, Math.max(0, deadline - Date.now()));
      if (waitMs > 0 && elapsed < remaining) {
        await sleep(waitMs);
      }
    }
    liveReady = false;
    healthChecked = true;
    switchWhenAwake = false;
    if (currentMode === "sandbox" && fallbackReason === "waking") {
      setDataMode("sandbox", "unreachable");
    } else {
      notifyMode();
    }
    return "sandbox" as DataMode;
  })().finally(() => {
    wakePromise = null;
  });

  return wakePromise;
}

export async function probeLiveApi(force = false): Promise<DataMode> {
  if (FORCED_DEMO_MODE) {
    setDataMode("sandbox", "forced");
    return "sandbox";
  }
  if (force) {
    switchWhenAwake = true;
    if (currentMode === "sandbox" && !liveReady) {
      setDataMode("sandbox", "waking");
    }
    return wakeLiveApi();
  }
  if (healthChecked) return currentMode;
  if (healthCheckPromise) return healthCheckPromise;

  healthCheckPromise = (async () => {
    const ok = await pingBackend(FAST_PROBE_TIMEOUT_MS);
    healthChecked = true;
    if (ok) {
      setDataMode("live", null);
      return "live" as DataMode;
    }
    liveReady = false;
    setDataMode("sandbox", "waking");
    void wakeLiveApi();
    return "sandbox" as DataMode;
  })().finally(() => {
    healthCheckPromise = null;
  });
  return healthCheckPromise;
}

const hybridAdapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  if (!healthChecked && !FORCED_DEMO_MODE) {
    await probeLiveApi();
  }
  if (currentMode === "sandbox") {
    return demoAdapter(config);
  }
  try {
    return await defaultAdapter(config);
  } catch (error) {
    const axiosErr = error as AxiosError;
    const isNetworkOrTimeout =
      !axiosErr.response || axiosErr.code === "ECONNABORTED" || axiosErr.code === "ERR_NETWORK";
    const isGatewayDown =
      axiosErr.response && [502, 503, 504].includes(axiosErr.response.status);
    if (isNetworkOrTimeout || isGatewayDown) {
      if (currentMode === "live") {
        liveReady = false;
        setDataMode("sandbox", "waking");
        void wakeLiveApi();
      }
      return demoAdapter(config);
    }
    throw error;
  }
};

export const apiClient = axios.create({
  baseURL: `${API_BASE_URL}/api/v1`,
  timeout: 15000,
  headers: { "Content-Type": "application/json" },
  adapter: hybridAdapter,
});

apiClient.interceptors.request.use((config) => {
  const token = window.localStorage.getItem("invoice_access_token");
  const apiKey = window.localStorage.getItem("invoice_api_key");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  if (apiKey) config.headers["X-API-Key"] = apiKey;
  return config;
});

export const DEMO_MODE = FORCED_DEMO_MODE;

export function getApiErrorMessage(error: unknown, fallback = "Something went wrong."): string {
  const err = error as { response?: { data?: { detail?: string } }; message?: string };
  if (typeof err?.response?.data?.detail === "string") return err.response.data.detail;
  if (typeof err?.message === "string" && err.message.trim()) return err.message;
  return fallback;
}

// ── Domain types ────────────────────────────────────────────────────

export type InvoiceStatus =
  | "review_required"
  | "approved"
  | "awaiting_payment"
  | "paid"
  | "rejected"
  | "duplicate"
  | "on_hold";
export type RiskLevel = "low" | "medium" | "high";
export type MatchStatus = "not_applicable" | "pending" | "matched" | "partial" | "mismatch";
export type VendorOnboardingStatus = "pending_verification" | "verified" | "blocked";

export interface BoundingBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  page: number;
}
export interface FieldValue {
  value: string | null;
  confidence: number;
  source: string;
  bounding_box?: BoundingBox | null;
}
export interface LineItem {
  description: string;
  hsn_sac?: string | null;
  quantity: number;
  unit_price: number;
  gst_rate?: number | null;
  tax_amount: number;
  discount: number;
  line_total: number;
  confidence: number;
}
export interface TaxDetails {
  tax_type: string;
  rate_percent?: number | null;
  amount: number;
}
export interface QRComparisonResult {
  status: "match" | "mismatch" | "not_comparable";
  ocr_value?: string | null;
  qr_value?: string | null;
  difference?: string | null;
  message: string;
}
export interface EInvoiceDetails {
  qr_detected: boolean;
  qr_payload?: string | null;
  irn?: string | null;
  ack_number?: string | null;
  qr_fields: Record<string, string>;
  comparison_status: "match" | "mismatch" | "not_comparable" | "not_checked";
  comparison_results: Record<string, QRComparisonResult>;
}
export interface ValidationFlag {
  rule: string;
  passed: boolean;
  message: string;
  severity: "info" | "warning" | "error";
  details?: Record<string, unknown>;
}
export interface OCRToken {
  id: string;
  document_id: string;
  page: number;
  text: string;
  confidence: number;
  x: number;
  y: number;
  width: number;
  height: number;
  page_width: number;
  page_height: number;
  bbox: [number, number, number, number];
}
export interface PreprocessingArtifact {
  id: string;
  document_id: string;
  page: number;
  original_width: number;
  original_height: number;
  processed_width: number;
  processed_height: number;
  steps_applied: string[];
  deskew_angle: number;
  orientation_correction: number;
  estimated_dpi?: number | null;
  processed_preview_url?: string | null;
}
export interface InvoiceExtraction {
  invoice_number: FieldValue;
  document_type?: string;
  invoice_date?: string | null;
  due_date?: string | null;
  po_reference?: FieldValue | null;
  payment_terms?: string | null;
  place_of_supply?: string | null;
  vendor: {
    name: FieldValue;
    address?: FieldValue | null;
    gstin?: FieldValue | null;
    pan?: FieldValue | null;
    bank_name?: FieldValue | null;
    bank_account?: FieldValue | null;
    ifsc?: FieldValue | null;
  };
  buyer?: {
    name?: FieldValue | null;
    billing_address?: FieldValue | null;
    shipping_address?: FieldValue | null;
    gstin?: FieldValue | null;
    pan?: FieldValue | null;
  } | null;
  line_items: LineItem[];
  taxes: TaxDetails[];
  subtotal?: number | null;
  discount_total: number;
  tax_total: number;
  shipping_amount: number;
  grand_total?: number | null;
  currency: string;
  einvoice?: EInvoiceDetails;
  overall_confidence: number;
  validation_flags: ValidationFlag[];
  extraction_source?: string;
  field_locations: Record<string, BoundingBox>;
}

export interface Vendor {
  id: string;
  name: string;
  gstin?: string | null;
  pan?: string | null;
  address?: string | null;
  state?: string | null;
  email?: string | null;
  phone?: string | null;
  bank_name?: string | null;
  bank_account?: string | null;
  ifsc?: string | null;
  payment_terms?: string | null;
  onboarding_status: VendorOnboardingStatus;
  verification_notes?: string | null;
  verified_at?: string | null;
  verified_by?: string | null;
  invoice_count: number;
  total_spend: number;
  outstanding: number;
  created_at?: string | null;
}
export interface VendorInvoiceSummary {
  id: string;
  invoice_number?: string | null;
  invoice_date?: string | null;
  grand_total?: number | null;
  outstanding_amount: number;
  status: InvoiceStatus;
}
export interface VendorDetail extends Vendor {
  invoices: VendorInvoiceSummary[];
}
export interface InvoiceItem {
  id: string;
  description: string;
  hsn_sac?: string | null;
  quantity: number;
  unit_price: number;
  rate?: number;
  discount: number;
  taxable_value: number;
  gst_rate?: number | null;
  tax_amount: number;
  tax?: number;
  line_total: number;
  confidence: number;
}
export interface InvoiceTax {
  id: string;
  tax_type: string;
  rate_percent?: number | null;
  amount: number;
}
export interface ValidationResult {
  id: string;
  rule: string;
  passed: boolean;
  severity: "info" | "warning" | "error";
  message: string;
  details: Record<string, unknown>;
  created_at?: string | null;
}
export interface RiskFlag {
  id: string;
  code: string;
  points: number;
  level: RiskLevel;
  message: string;
  resolved: boolean;
  details: Record<string, unknown>;
  created_at?: string | null;
}
export interface Payment {
  id: string;
  invoice_id: string;
  amount: number;
  payment_date: string;
  method: string;
  reference?: string | null;
  status: "confirmed" | "void";
  notes?: string | null;
  created_at?: string | null;
}
export interface WorkflowEvent {
  id: string;
  invoice_id: string;
  action: string;
  from_status?: InvoiceStatus | null;
  to_status: InvoiceStatus;
  actor: string;
  comment?: string | null;
  override_reason?: string | null;
  metadata_json?: Record<string, unknown>;
  created_at?: string | null;
}
export interface AuditEntry {
  id: string;
  document_id: string;
  field_path: string;
  old_value?: string | null;
  new_value: string;
  corrected_by: string;
  timestamp: string;
  predicted?: string | null;
  correct?: string | null;
}
export interface Invoice {
  id: string;
  document_id: string;
  filename?: string | null;
  preview_url?: string | null;
  page_count: number;
  processing_status?: string | null;
  status: InvoiceStatus;
  review_reason?: string | null;
  routing_reason?: string | null;
  auto_approved?: boolean;
  assigned_to?: string | null;
  review_started_at?: string | null;
  reviewed_at?: string | null;
  invoice_number?: string | null;
  duplicate_fingerprint?: string | null;
  invoice_date?: string | null;
  due_date?: string | null;
  po_number?: string | null;
  currency: string;
  subtotal?: number | null;
  discount_total: number;
  taxable_amount?: number | null;
  tax_total: number;
  cgst: number;
  sgst: number;
  igst: number;
  grand_total?: number | null;
  outstanding_amount: number;
  overall_confidence: number;
  confidence_score: number;
  ocr_text?: string | null;
  risk_score: number;
  risk_level: RiskLevel;
  match_status: MatchStatus;
  match_details: Record<string, unknown>;
  vendor?: Vendor | null;
  extraction?: InvoiceExtraction | null;
  items: InvoiceItem[];
  taxes: InvoiceTax[];
  validations: ValidationResult[];
  risk_flags: RiskFlag[];
  payments: Payment[];
  workflow: WorkflowEvent[];
  corrections: AuditEntry[];
  created_at?: string | null;
  updated_at?: string | null;
}
export interface InvoiceList {
  invoices: Invoice[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}
export interface DashboardSummary {
  total_invoices: number;
  processing_invoices: number;
  review_invoices: number;
  approved_invoices: number;
  awaiting_payment_invoices: number;
  paid_invoices: number;
  rejected_invoices: number;
  duplicate_invoices: number;
  on_hold_invoices: number;
  auto_approved_count?: number;
  stp_rate?: number;
  avg_review_seconds?: number;
  outstanding_total: number;
  due_this_week: number;
  overdue_total: number;
  high_risk_count: number;
  average_confidence: number;
  total_tax: number;
  aging: { label: string; amount: number; count: number }[];
}
export interface VendorAnalytics {
  vendor_name: string;
  document_count: number;
  total_spend: number;
  average_confidence: number;
  currency: string;
}
export interface VolumePoint {
  date: string;
  document_count: number;
  average_confidence: number;
  average_processing_time_ms: number;
}
export interface APAnalytics {
  summary: DashboardSummary;
  vendors: VendorAnalytics[];
  trends: VolumePoint[];
}
export interface GSTSummary {
  total_tax: number;
  invoice_count: number;
  by_type: Record<string, number>;
}
export interface GoodsReceipt {
  id: string;
  purchase_order_id: string;
  receipt_number: string;
  receipt_date: string;
  status: string;
  notes?: string | null;
  created_at?: string | null;
}
export interface PurchaseOrder {
  id: string;
  number: string;
  vendor?: Vendor | null;
  vendor_id?: string | null;
  status: string;
  order_date?: string | null;
  expected_delivery?: string | null;
  currency: string;
  subtotal: number;
  tax_total: number;
  total: number;
  notes?: string | null;
  items: {
    id: string;
    description: string;
    hsn_sac?: string | null;
    quantity: number;
    unit_price: number;
    tax_rate?: number | null;
    line_total: number;
  }[];
  receipts?: GoodsReceipt[];
  created_at?: string | null;
}
export interface PaymentDue {
  invoice_id: string;
  invoice_number?: string | null;
  vendor?: string | null;
  due_date?: string | null;
  grand_total?: number | null;
  outstanding_amount: number;
  status: InvoiceStatus;
  overdue: boolean;
}
export interface InvoiceQuestionResponse {
  question: string;
  answer: string;
  evidence: string[];
  provider: string;
  grounded: boolean;
}
export interface DocumentResponse {
  id: string;
  filename: string;
  status: string;
  page_count: number;
  extraction?: InvoiceExtraction | null;
  error_message?: string | null;
  created_at: string;
  preview_url?: string | null;
}
export interface ProviderStatus {
  profile: string;
  ocr_engine: string;
  layout_engine?: string;
  document_parser?: string;
  configured_provider: string;
  active_provider: string;
  available: boolean;
  deterministic_fallback: boolean;
  zero_cost_default: boolean;
  message: string;
}
export interface DocumentUploadResponse {
  document_id: string;
  status: string;
  message?: string;
  duplicate_of?: string | null;
}
export interface WorkspacePolicy {
  tenant_id: string;
  auto_approve_threshold: number;
  vlm_trigger_threshold: number;
  max_auto_approve_amount: number;
  require_verified_vendor_for_stp: boolean;
  require_po_match_for_stp: boolean;
  require_override_reason: boolean;
  updated_at?: string | null;
  updated_by: string;
}
export interface PolicySimulationPoint {
  threshold: number;
  stp_count: number;
  review_count: number;
  stp_rate: number;
  review_rate: number;
  blocked_risk_count: number;
  risk_leakage_count: number;
}
export interface PolicySimulationResponse {
  total_invoices: number;
  active_stp_count: number;
  active_review_count: number;
  active_stp_rate: number;
  active_risk_leakage_count: number;
  estimated_time_saved_pct: number;
  curve: PolicySimulationPoint[];
}
export interface AuditLogFeedItem {
  id: string;
  invoice_id?: string | null;
  invoice_number?: string | null;
  vendor_name?: string | null;
  kind: "workflow" | "field_correction";
  action: string;
  from_status?: string | null;
  to_status?: string | null;
  actor: string;
  comment?: string | null;
  override_reason?: string | null;
  field_path?: string | null;
  old_value?: string | null;
  new_value?: string | null;
  created_at: string;
}
export interface AuditLogFeedResponse {
  items: AuditLogFeedItem[];
  total: number;
  override_count: number;
  correction_count: number;
}
export interface ImportResult {
  accepted: number;
  rejected: number;
  errors: string[];
}
export interface BenchmarkReport {
  generated_at: string;
  documents: number;
  exact_match_accuracy: number;
  macro_field_f1: number;
  fields: Record<string, { precision: number; recall: number; f1: number }>;
  line_items: {
    row_precision: number;
    row_recall: number;
    row_f1: number;
    cell_accuracy: number;
  };
  controls: {
    duplicate_total: number;
    duplicate_caught: number;
    duplicate_recall: number | null;
    arithmetic_mismatch_total: number;
    arithmetic_mismatch_caught: number;
    arithmetic_mismatch_recall: number | null;
  };
  categories?: Record<string, { count: number; exact_match: number }>;
  latency_ms: { p50: number; p95: number };
  ocr: {
    before: { cer: number; wer: number };
    after: { cer: number; wer: number };
    samples: number;
  };
  assumptions: {
    baseline_manual_seconds: number;
    stp_audit_seconds: number;
    review_queue_seconds: number;
    note: string;
  };
  threshold_sweep: {
    threshold: number;
    stp_count: number;
    review_count: number;
    stp_rate: number;
    review_rate: number;
    error_escape_count: number;
    error_escape_rate: number;
    modeled_seconds_per_invoice: number;
    modeled_time_saved_pct: number;
  }[];
  source?: "live_api" | "static_artifact";
}

export function resolveFileUrl(fileUrl?: string | null): string {
  if (!fileUrl) return "";
  return /^https?:\/\//.test(fileUrl)
    ? fileUrl
    : `${API_BASE_URL}${fileUrl.startsWith("/") ? "" : "/"}${fileUrl}`;
}

export async function uploadDocument(
  file: File,
  onProgress?: (percent: number) => void,
): Promise<DocumentUploadResponse> {
  const form = new FormData();
  form.append("file", file);
  const response = await apiClient.post<DocumentUploadResponse>("/documents", form, {
    timeout: 45000,
    headers: { "Content-Type": "multipart/form-data" },
    onUploadProgress: (event) => {
      const total = event.total || file.size;
      if (total > 0) onProgress?.(Math.min(100, Math.round((event.loaded / total) * 100)));
    },
  });
  return response.data;
}

export async function fetchFileBlob(fileUrl: string): Promise<string> {
  const response = await apiClient.get<Blob>(fileUrl.replace(`${API_BASE_URL}/api/v1`, ""), {
    responseType: "blob",
  });
  return URL.createObjectURL(response.data);
}

export async function downloadFile(fileUrl: string, filename: string): Promise<void> {
  const response = await apiClient.get<Blob>(fileUrl.replace(`${API_BASE_URL}/api/v1`, ""), {
    responseType: "blob",
  });
  const objectUrl = URL.createObjectURL(response.data);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(objectUrl);
}

export async function fetchBenchmarkReport(): Promise<BenchmarkReport | null> {
  if (currentMode === "live") {
    try {
      const response = await apiClient.get<BenchmarkReport>("/benchmarks/latest");
      return { ...response.data, source: "live_api" };
    } catch {
      /* fall through to bundled reproducible artifact */
    }
  }
  try {
    const res = await fetch("/demo-assets/benchmark-report.json");
    if (!res.ok) return null;
    const data = (await res.json()) as BenchmarkReport;
    return { ...data, source: "static_artifact" };
  } catch {
    return null;
  }
}

export function formatINR(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  return `₹${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

export function daysAgoLabel(value?: string | null): string {
  if (!value) return "—";
  const ms = Date.now() - new Date(value).getTime();
  const days = Math.max(0, Math.floor(ms / 86400000));
  if (days === 0) return "today";
  if (days === 1) return "1d ago";
  return `${days}d ago`;
}
