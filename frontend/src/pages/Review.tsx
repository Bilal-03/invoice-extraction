import { useCallback, useEffect, useMemo, useState } from "react";
import { BadgeCheck, ChevronRight, Files, ShieldAlert } from "lucide-react";
import { Link } from "react-router-dom";
import {
  apiClient,
  daysAgoLabel,
  formatINR,
  getApiErrorMessage,
  type Invoice,
  type InvoiceList,
} from "../lib/api-client";
import {
  ConfidenceBadge,
  EmptyState,
  ErrorState,
  LoadingRow,
  PageHeader,
  RiskBadge,
  StatusPill,
} from "../components/ap";

type QueueTab = "all" | "low_conf" | "duplicates" | "high_risk" | "on_hold";

export default function ReviewQueuePage() {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<QueueTab>("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiClient.get<InvoiceList>("/invoices?page_size=100");
      setInvoices(response.data.invoices);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load review queue."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const prioritized = useMemo(() => {
    const actionable = invoices.filter((inv) =>
      ["review_required", "duplicate", "on_hold"].includes(inv.status) || inv.risk_level === "high",
    );
    return actionable.sort((a, b) => {
      if (b.risk_score !== a.risk_score) return b.risk_score - a.risk_score;
      return a.overall_confidence - b.overall_confidence;
    });
  }, [invoices]);

  const filtered = useMemo(() => {
    if (tab === "low_conf") return prioritized.filter((i) => i.overall_confidence < 0.85);
    if (tab === "duplicates") return prioritized.filter((i) => i.status === "duplicate");
    if (tab === "high_risk")
      return prioritized.filter((i) => i.risk_level === "high" || i.risk_level === "medium");
    if (tab === "on_hold") return prioritized.filter((i) => i.status === "on_hold");
    return prioritized;
  }, [prioritized, tab]);

  const counts = {
    all: prioritized.length,
    low_conf: prioritized.filter((i) => i.overall_confidence < 0.85).length,
    duplicates: prioritized.filter((i) => i.status === "duplicate").length,
    high_risk: prioritized.filter((i) => i.risk_level === "high" || i.risk_level === "medium").length,
    on_hold: prioritized.filter((i) => i.status === "on_hold").length,
  };

  return (
    <>
      <PageHeader
        eyebrow="Human-in-the-loop"
        title="Prioritized review queue"
        description="Edge cases routed by confidence thresholds, validation rules, duplicates, and risk signals — sorted highest risk first."
        action={
          <Link className="secondary-button" to="/policies">
            <ShieldAlert size={15} /> Tune routing rules
          </Link>
        }
      />

      <div className="tab-strip">
        {(
          [
            ["all", `All exceptions (${counts.all})`],
            ["high_risk", `Risk queue (${counts.high_risk})`],
            ["low_conf", `Low confidence (${counts.low_conf})`],
            ["duplicates", `Duplicates (${counts.duplicates})`],
            ["on_hold", `On hold (${counts.on_hold})`],
          ] as [QueueTab, string][]
        ).map(([key, label]) => (
          <button
            type="button"
            key={key}
            className={`tab-pill ${tab === key ? "active" : ""}`}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>

      <section className="panel table-panel">
        {loading ? (
          <LoadingRow />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : filtered.length ? (
          <div className="invoice-table-wrap">
            <table className="invoice-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Vendor</th>
                  <th>Routing reason</th>
                  <th>Confidence</th>
                  <th>Risk</th>
                  <th>Age</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((inv) => (
                  <tr key={inv.id}>
                    <td>
                      <Link className="invoice-link" to={`/invoices/${inv.id}`}>
                        {inv.invoice_number || "Unnumbered"}
                      </Link>
                      <small>{inv.filename || "Uploaded doc"}</small>
                    </td>
                    <td>
                      <strong>{inv.vendor?.name || "Unknown"}</strong>
                      <small>{inv.vendor?.onboarding_status?.replaceAll("_", " ") || ""}</small>
                    </td>
                    <td>
                      <span className="routing-chip">
                        {inv.routing_reason || inv.review_reason || "Manual review checkpoint"}
                      </span>
                    </td>
                    <td>
                      <ConfidenceBadge confidence={inv.overall_confidence} />
                    </td>
                    <td>
                      <RiskBadge level={inv.risk_level} score={inv.risk_score} />
                    </td>
                    <td>
                      <small className="mono-cell">{daysAgoLabel(inv.created_at)}</small>
                    </td>
                    <td className="money-cell">{formatINR(inv.grand_total)}</td>
                    <td>
                      <StatusPill status={inv.status} />
                    </td>
                    <td>
                      <Link className="row-arrow" to={`/invoices/${inv.id}`}>
                        <ChevronRight size={16} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={BadgeCheck}
            title="Queue is clear"
            body="No invoices match this exception bucket."
            action={
              <Link className="secondary-button" to="/invoices">
                <Files size={14} /> Browse all invoices
              </Link>
            }
          />
        )}
      </section>
    </>
  );
}
