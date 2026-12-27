import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  CalendarClock,
  Check,
  CircleDollarSign,
  CopyCheck,
  FileDown,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  apiClient,
  downloadFile,
  formatDate,
  formatINR,
  getApiErrorMessage,
  type Invoice,
  type InvoiceQuestionResponse,
} from "../lib/api-client";
import {
  ErrorState,
  ExtractionEditor,
  InvoiceViewer,
  LoadingRow,
  OnboardingBadge,
  PageHeader,
  RiskBadge,
  StatusPill,
  ValidationPanel,
} from "../components/ap";

export default function InvoiceDetailsPage() {
  const { invoiceId } = useParams();
  const navigate = useNavigate();
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [overrideModal, setOverrideModal] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [showPayment, setShowPayment] = useState(false);
  const [activeField, setActiveField] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!invoiceId) return;
    setLoading(true);
    setError("");
    try {
      const response = await apiClient.get<Invoice>(`/invoices/${invoiceId}`);
      setInvoice(response.data);
      if (response.data.status === "review_required" && !response.data.review_started_at) {
        void apiClient.post(`/invoices/${invoiceId}/review-start`).catch(() => undefined);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, "Invoice could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [invoiceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const action = async (name: string, override = false, comment?: string) => {
    if (!invoiceId) return;
    setActionError("");
    try {
      const response = await apiClient.post<Invoice>(`/invoices/${invoiceId}/actions`, {
        action: name,
        override,
        comment: comment || undefined,
      });
      setInvoice(response.data);
      setOverrideModal(false);
      setOverrideReason("");
      window.dispatchEvent(new Event("ap-data-changed"));
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      setActionError(getApiErrorMessage(err, "That workflow action could not be completed."));
      if (name === "approve" && (status === 409 || status === 422)) {
        setOverrideModal(true);
      }
    }
  };

  const handleReprocess = async () => {
    if (!invoice) return;
    try {
      await apiClient.post(`/documents/${invoice.document_id}/reprocess`);
      navigate("/upload");
    } catch (err) {
      setActionError(getApiErrorMessage(err, "Unable to queue reprocess."));
    }
  };

  const handleDelete = async () => {
    if (!invoice) return;
    if (!window.confirm(`Delete invoice ${invoice.invoice_number || invoice.id}?`)) return;
    try {
      await apiClient.delete(`/documents/${invoice.document_id}`);
      window.dispatchEvent(new Event("ap-data-changed"));
      navigate("/invoices");
    } catch (err) {
      setActionError(getApiErrorMessage(err, "Unable to delete invoice."));
    }
  };

  if (loading) return <LoadingRow />;
  if (error || !invoice) {
    return (
      <div className="panel">
        <ErrorState message={error || "Invoice not found."} onRetry={() => void load()} />
      </div>
    );
  }

  const extraction = invoice.extraction;
  const blocking = invoice.validations.some((i) => !i.passed && i.severity === "error");
  const readyForApproval =
    invoice.status === "review_required" &&
    invoice.overall_confidence >= 0.85 &&
    !blocking &&
    invoice.risk_level !== "high" &&
    invoice.match_status !== "mismatch";
  const dupFlag = invoice.risk_flags.find((f) => f.code === "duplicate_invoice");

  return (
    <>
      <div className="detail-breadcrumb">
        <Link to="/invoices">
          <ArrowLeft size={14} /> Invoices
        </Link>
        <span>/</span>
        <span>{invoice.invoice_number || "Unnumbered invoice"}</span>
      </div>

      <PageHeader
        eyebrow={`${invoice.filename || "Invoice document"} · ${invoice.document_id.slice(0, 10)}`}
        title={invoice.invoice_number || "Unnumbered invoice"}
        description={`${invoice.vendor?.name || "Unknown vendor"} · ${formatDate(invoice.invoice_date)}`}
        action={
          <div className="detail-actions">
            {invoice.auto_approved && (
              <span className="status-pill status-approved">
                <Sparkles size={11} /> STP Auto-Approved
              </span>
            )}
            <StatusPill status={invoice.status} />
            <RiskBadge level={invoice.risk_level} score={invoice.risk_score} />
          </div>
        }
      />

      {invoice.routing_reason && (
        <div className={`readiness-banner ${readyForApproval || invoice.auto_approved ? "ready" : "needs-review"}`}>
          <span className="readiness-dot" />
          <strong>{invoice.auto_approved ? "Straight-through routed" : "Routing decision"}</strong>
          <small>{invoice.routing_reason}</small>
        </div>
      )}

      {dupFlag && (
        <div className="notice warning">
          <CopyCheck size={16} />
          <span>
            <strong>Duplicate detected:</strong> {dupFlag.message}
            {typeof dupFlag.details?.duplicate_of === "string" && (
              <>
                {" "}
                ·{" "}
                <Link className="text-link inline-link" to={`/invoices/${dupFlag.details.duplicate_of}`}>
                  Inspect original
                </Link>
              </>
            )}
          </span>
        </div>
      )}

      {actionError && (
        <div className="notice warning">
          <ShieldAlert size={16} />
          <span>{actionError}</span>
          <button type="button" className="icon-button tiny-icon" onClick={() => setActionError("")}>
            <X size={14} />
          </button>
        </div>
      )}

      <div className="detail-actions-row">
        <button type="button" className="secondary-button" onClick={() => void action("hold")}>
          <CalendarClock size={15} /> Hold
        </button>
        {invoice.status === "on_hold" && (
          <button type="button" className="secondary-button" onClick={() => void action("release")}>
            <RefreshCw size={15} /> Release
          </button>
        )}
        {["review_required", "on_hold", "duplicate"].includes(invoice.status) && (
          <button type="button" className="primary-button" onClick={() => void action("approve")}>
            <Check size={15} /> Approve
          </button>
        )}
        {invoice.status === "approved" && (
          <button
            type="button"
            className="primary-button"
            onClick={() => void action("queue_payment")}
          >
            <CircleDollarSign size={15} /> Queue payment
          </button>
        )}
        {["approved", "awaiting_payment"].includes(invoice.status) && (
          <button
            type="button"
            className="secondary-button"
            onClick={() => setShowPayment(!showPayment)}
          >
            <CircleDollarSign size={15} /> Record payment
          </button>
        )}
        {!["paid", "rejected"].includes(invoice.status) && (
          <button type="button" className="secondary-button" onClick={() => void action("reject")}>
            <X size={15} /> Reject
          </button>
        )}
        <button
          type="button"
          className="secondary-button"
          onClick={() =>
            void downloadFile(
              `/invoices/${invoice.id}/export?format=json`,
              `${invoice.invoice_number || "invoice"}.json`,
            )
          }
        >
          <FileDown size={15} /> JSON
        </button>
        <button type="button" className="secondary-button" onClick={() => void handleReprocess()}>
          <RotateCcw size={15} /> Reprocess
        </button>
        <button
          type="button"
          className="secondary-button danger-outline"
          onClick={() => void handleDelete()}
        >
          <Trash2 size={15} /> Delete
        </button>
      </div>

      {overrideModal && (
        <form
          className="panel override-box"
          onSubmit={(e) => {
            e.preventDefault();
            if (!overrideReason.trim()) return;
            void action("approve", true, overrideReason.trim());
          }}
        >
          <div>
            <span className="eyebrow">Audit control</span>
            <h2>Override approval requires a rationale</h2>
            <p className="muted-text" style={{ margin: "4px 0 12px" }}>
              This invoice has blocking risk or validation flags. Your justification is written permanently to the audit log.
            </p>
          </div>
          <div className="form-row">
            <label style={{ flex: 1 }}>
              Override rationale
              <input
                required
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g. Verified bank change directly with vendor CFO via callback"
              />
            </label>
            <button type="submit" className="primary-button">
              Confirm override
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setOverrideModal(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {showPayment && (
        <PaymentForm
          invoice={invoice}
          onSaved={(next) => {
            setInvoice(next);
            setShowPayment(false);
            window.dispatchEvent(new Event("ap-data-changed"));
          }}
        />
      )}

      <div className="review-layout">
        <InvoiceViewer invoice={invoice} activeField={activeField} />
        <div className="review-column">
          <section className="panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Evidence-led extraction</span>
                <h2>Review fields</h2>
              </div>
              <div className="inline-meta">
                {invoice.vendor && <OnboardingBadge status={invoice.vendor.onboarding_status} />}
                <span className="confidence-score">
                  <strong>{Math.round(invoice.overall_confidence * 100)}%</strong> confidence
                </span>
              </div>
            </div>
            <div className="field-grid">
              <ExtractionEditor label="Invoice number" path="invoice_number.value" value={extraction?.invoice_number?.value || invoice.invoice_number || ""} confidence={extraction?.invoice_number?.confidence} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="Invoice date" path="invoice_date" value={extraction?.invoice_date || invoice.invoice_date || ""} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="Due date" path="due_date" value={extraction?.due_date || invoice.due_date || ""} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="PO reference" path="po_reference.value" value={extraction?.po_reference?.value || invoice.po_number || ""} confidence={extraction?.po_reference?.confidence} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="Vendor" path="vendor.name.value" value={extraction?.vendor?.name?.value || invoice.vendor?.name || ""} confidence={extraction?.vendor?.name?.confidence} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="GSTIN" path="vendor.gstin.value" value={extraction?.vendor?.gstin?.value || invoice.vendor?.gstin || ""} confidence={extraction?.vendor?.gstin?.confidence} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="Vendor PAN" path="vendor.pan.value" value={extraction?.vendor?.pan?.value || invoice.vendor?.pan || ""} confidence={extraction?.vendor?.pan?.confidence} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
              <ExtractionEditor label="Payment terms" path="payment_terms" value={extraction?.payment_terms || ""} invoiceId={invoice.id} onSaved={setInvoice} onFocusField={setActiveField} />
            </div>
          </section>

          <InvoiceFinancials invoice={invoice} />
          <POMatchPanel invoice={invoice} />
          <EInvoicePanel invoice={invoice} />
          <InvoiceQAPanel invoice={invoice} />
          <ValidationPanel invoice={invoice} />
          <RiskPanel invoice={invoice} />
          <WorkflowPanel invoice={invoice} />
          <CorrectionsPanel invoice={invoice} />
        </div>
      </div>
    </>
  );
}

function InvoiceFinancials({ invoice }: { invoice: Invoice }) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Financials</span>
          <h2>Totals and line items</h2>
        </div>
        <span className="money-total">{formatINR(invoice.grand_total)}</span>
      </div>
      <div className="financial-strip">
        <div>
          <span>Subtotal</span>
          <strong>{formatINR(invoice.subtotal)}</strong>
        </div>
        <div>
          <span>Tax</span>
          <strong>{formatINR(invoice.tax_total)}</strong>
        </div>
        <div>
          <span>Outstanding</span>
          <strong>{formatINR(invoice.outstanding_amount)}</strong>
        </div>
      </div>
      {invoice.items.length ? (
        <div className="line-items">
          <div className="line-head">
            <span>Description</span>
            <span>HSN</span>
            <span>Qty</span>
            <span>Rate</span>
            <span>GST</span>
            <span>Amount</span>
          </div>
          {invoice.items.map((item) => (
            <div className="line-row" key={item.id}>
              <span>{item.description}</span>
              <span>{item.hsn_sac || "—"}</span>
              <span>{item.quantity}</span>
              <span>{formatINR(item.unit_price)}</span>
              <span>{item.gst_rate ? `${item.gst_rate}%` : "—"}</span>
              <strong>{formatINR(item.line_total)}</strong>
            </div>
          ))}
        </div>
      ) : (
        <p className="inline-empty">No structured line items were extracted.</p>
      )}
    </section>
  );
}

function POMatchPanel({ invoice }: { invoice: Invoice }) {
  if (!invoice.po_number) return null;
  const details = invoice.match_details || {};
  const statusClass =
    invoice.match_status === "matched"
      ? "status-approved"
      : invoice.match_status === "mismatch"
        ? "status-rejected"
        : "status-on_hold";
  const message =
    typeof details.match_message === "string"
      ? details.match_message
      : invoice.match_status.replaceAll("_", " ");
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Procurement control</span>
          <h2>{details.match_type === "three_way" ? "Three-way match" : "PO match"}</h2>
        </div>
        <span className={`status-pill ${statusClass}`}>
          <i />
          {message}
        </span>
      </div>
      <div className="financial-strip">
        <div>
          <span>PO</span>
          <strong>{invoice.po_number}</strong>
        </div>
        <div>
          <span>PO total</span>
          <strong>{formatINR(Number(details.po_total || 0))}</strong>
        </div>
        <div>
          <span>Invoice total</span>
          <strong>{formatINR(Number(details.invoice_total || invoice.grand_total || 0))}</strong>
        </div>
      </div>
    </section>
  );
}

function EInvoicePanel({ invoice }: { invoice: Invoice }) {
  const einvoice = invoice.extraction?.einvoice;
  const comparisons = Object.entries(einvoice?.comparison_results || {});
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">E-invoice evidence</span>
          <h2>QR cross-check</h2>
        </div>
        <span
          className={`status-pill ${einvoice?.comparison_status === "match" ? "status-approved" : einvoice?.comparison_status === "mismatch" ? "status-rejected" : "status-on_hold"}`}
        >
          <i />
          {einvoice?.qr_detected ? einvoice.comparison_status.replaceAll("_", " ") : "No QR detected"}
        </span>
      </div>
      {comparisons.length > 0 && (
        <div className="validation-list">
          {comparisons.map(([field, res]) => (
            <div
              className={`validation-row ${res.status === "match" ? "passed" : res.status === "mismatch" ? "failed" : ""}`}
              key={field}
            >
              <span>
                {res.status === "match" ? <Check size={14} /> : <AlertTriangle size={14} />}
              </span>
              <div>
                <strong>{field.replaceAll("_", " ")}</strong>
                <small>
                  OCR: {res.ocr_value || "—"} · QR: {res.qr_value || "—"}
                  {res.difference ? ` · Diff: ₹${res.difference}` : ""}
                </small>
              </div>
              <em>{res.status}</em>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function InvoiceQAPanel({ invoice }: { invoice: Invoice }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<InvoiceQuestionResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const ask = async (q: string) => {
    if (!q.trim()) return;
    setError("");
    setLoading(true);
    try {
      const response = await apiClient.post<InvoiceQuestionResponse>(
        `/invoices/${invoice.id}/qa`,
        { question: q },
      );
      setAnswer(response.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to answer question."));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Ask Invoice AI</span>
          <h2>Question this invoice</h2>
        </div>
        <span className="muted-text">Grounded JSON + OCR</span>
      </div>
      <div className="quick-chips">
        {["What is the due date?", "Break down GST tax", "Any suspicious flags?"].map((q) => (
          <button
            type="button"
            key={q}
            className="chip-toggle"
            onClick={() => {
              setQuestion(q);
              void ask(q);
            }}
          >
            {q}
          </button>
        ))}
      </div>
      <form
        className="qa-form"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(question);
        }}
      >
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about due date, GST, PO match, or risk…"
        />
        <button type="submit" className="primary-button" disabled={loading}>
          {loading ? <Loader2 size={14} className="spin" /> : "Ask"}
        </button>
      </form>
      {error && <div className="qa-error">{error}</div>}
      {answer && (
        <div className="qa-answer">
          <div className="qa-answer-heading">
            <strong>{answer.answer}</strong>
            <span className="status-pill status-on_hold">
              <i />
              {answer.provider}
            </span>
          </div>
          <small>Evidence: {answer.evidence.join(" · ")}</small>
        </div>
      )}
    </section>
  );
}

function RiskPanel({ invoice }: { invoice: Invoice }) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Deterministic risk & anomalies</span>
          <h2>Explainable signals</h2>
        </div>
        <RiskBadge level={invoice.risk_level} score={invoice.risk_score} />
      </div>
      {invoice.risk_flags.length ? (
        <div className="risk-list">
          {invoice.risk_flags.map((flag) => (
            <div className="risk-row" key={flag.id}>
              <ShieldAlert size={15} />
              <div>
                <strong>{flag.message}</strong>
                <small>
                  {flag.code.replaceAll("_", " ")} · +{flag.points} pts
                </small>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="clear-state">
          <BadgeCheck size={17} /> No deterministic risk contributions detected.
        </div>
      )}
    </section>
  );
}

function WorkflowPanel({ invoice }: { invoice: Invoice }) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Audit trail</span>
          <h2>Workflow history</h2>
        </div>
      </div>
      {invoice.workflow.length ? (
        <div className="timeline">
          {invoice.workflow.map((event) => (
            <div className="timeline-row" key={event.id}>
              <span className="timeline-dot" />
              <div>
                <strong>{event.action.replaceAll("_", " ")}</strong>
                <small>
                  {event.from_status || "created"} → {event.to_status} · {event.actor} ·{" "}
                  {event.created_at ? formatDate(event.created_at) : "now"}
                </small>
                {event.override_reason && (
                  <p className="override-note">Override rationale: {event.override_reason}</p>
                )}
                {event.comment && !event.override_reason && <p>{event.comment}</p>}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="inline-empty">No workflow events yet.</p>
      )}
    </section>
  );
}

function CorrectionsPanel({ invoice }: { invoice: Invoice }) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Learning loop</span>
          <h2>Human corrections</h2>
        </div>
        <span className="muted-text">{invoice.corrections.length} saved</span>
      </div>
      {invoice.corrections.length ? (
        <div className="timeline">
          {invoice.corrections.map((entry) => (
            <div className="timeline-row" key={entry.id}>
              <span className="timeline-dot" />
              <div>
                <strong>{entry.field_path.replaceAll(".value", "").replaceAll("_", " ")}</strong>
                <small>
                  {entry.predicted ?? entry.old_value ?? "missing"} →{" "}
                  {entry.correct ?? entry.new_value} · {entry.corrected_by}
                </small>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="inline-empty">
          Field edits are logged here as predicted → corrected training pairs.
        </p>
      )}
    </section>
  );
}

function PaymentForm({
  invoice,
  onSaved,
}: {
  invoice: Invoice;
  onSaved: (invoice: Invoice) => void;
}) {
  const [amount, setAmount] = useState(String(invoice.outstanding_amount));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState("bank_transfer");
  const [saving, setSaving] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const response = await apiClient.post<Invoice>(`/invoices/${invoice.id}/payments`, {
        amount: Number(amount),
        payment_date: date,
        method,
      });
      onSaved(response.data);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="payment-form panel" onSubmit={(e) => void submit(e)}>
      <div>
        <span className="eyebrow">Payment entry</span>
        <h2>Record a payment</h2>
      </div>
      <div className="form-row">
        <label>
          Amount
          <input
            type="number"
            min="0.01"
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label>
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Method
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="bank_transfer">Bank transfer</option>
            <option value="upi">UPI</option>
            <option value="cheque">Cheque</option>
            <option value="cash">Cash</option>
          </select>
        </label>
        <button type="submit" className="primary-button" disabled={saving}>
          {saving ? <Loader2 size={15} className="spin" /> : <Check size={15} />} Save
        </button>
      </div>
    </form>
  );
}
