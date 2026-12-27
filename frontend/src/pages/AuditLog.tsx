import { useCallback, useEffect, useState } from "react";
import { FileDown, History, ShieldAlert } from "lucide-react";
import { Link } from "react-router-dom";
import {
  apiClient,
  downloadFile,
  formatDate,
  getApiErrorMessage,
  type AuditLogFeedResponse,
} from "../lib/api-client";
import { EmptyState, ErrorState, LoadingRow, MetricCard, PageHeader } from "../components/ap";

export default function AuditLogPage() {
  const [feed, setFeed] = useState<AuditLogFeedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [kind, setKind] = useState("");
  const [overrideOnly, setOverrideOnly] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiClient.get<AuditLogFeedResponse>("/audit-logs", {
        params: { kind: kind || undefined, override_only: overrideOnly || undefined },
      });
      setFeed(res.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load audit logs."));
    } finally {
      setLoading(false);
    }
  }, [kind, overrideOnly]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <>
      <PageHeader
        eyebrow="Governance & controls"
        title="Immutable audit log"
        description="Every workflow transition, policy-override rationale, and predicted → corrected human edit preserved in one exportable feed."
        action={
          <button
            type="button"
            className="secondary-button"
            onClick={() => void downloadFile("/audit-logs/export?format=csv", "audit-logs.csv")}
          >
            <FileDown size={15} /> Export CSV
          </button>
        }
      />

      <div className="metric-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
        <MetricCard
          label="Total events"
          value={String(feed?.total || 0)}
          detail="Workflow + correction records"
          icon={History}
          tone="blue"
        />
        <MetricCard
          label="Override approvals"
          value={String(feed?.override_count || 0)}
          detail="With mandatory written rationale"
          icon={ShieldAlert}
          tone="amber"
        />
        <MetricCard
          label="Human corrections"
          value={String(feed?.correction_count || 0)}
          detail="Predicted → corrected training pairs"
          icon={History}
          tone="green"
        />
      </div>

      <div className="filter-bar">
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">All event types</option>
          <option value="workflow">Workflow transitions</option>
          <option value="field_correction">Field corrections</option>
        </select>
        <button
          type="button"
          className={`secondary-button tiny ${overrideOnly ? "selected" : ""}`}
          onClick={() => setOverrideOnly((v) => !v)}
        >
          Overrides only
        </button>
      </div>

      <section className="panel table-panel">
        {loading ? (
          <LoadingRow />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : feed && feed.items.length ? (
          <div className="invoice-table-wrap">
            <table className="invoice-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Type</th>
                  <th>Invoice</th>
                  <th>Action / Field</th>
                  <th>Change / Rationale</th>
                  <th>Actor</th>
                </tr>
              </thead>
              <tbody>
                {feed.items.map((item) => (
                  <tr key={item.id}>
                    <td className="mono-cell">{formatDate(item.created_at)}</td>
                    <td>
                      <span
                        className={`status-pill ${item.kind === "field_correction" ? "status-approved" : item.override_reason ? "status-rejected" : "status-on_hold"}`}
                      >
                        <i />
                        {item.kind === "field_correction"
                          ? "Correction"
                          : item.override_reason
                            ? "Override"
                            : "Workflow"}
                      </span>
                    </td>
                    <td>
                      {item.invoice_id ? (
                        <Link className="invoice-link" to={`/invoices/${item.invoice_id}`}>
                          {item.invoice_number || "Invoice"}
                        </Link>
                      ) : (
                        "—"
                      )}
                      <small>{item.vendor_name || ""}</small>
                    </td>
                    <td>
                      <strong>
                        {(item.field_path || item.action).replaceAll(".value", "").replaceAll("_", " ")}
                      </strong>
                    </td>
                    <td>
                      {item.kind === "field_correction" ? (
                        <span className="mono-cell">
                          {item.old_value ?? "missing"} → {item.new_value}
                        </span>
                      ) : item.override_reason ? (
                        <span className="override-note">{item.override_reason}</span>
                      ) : (
                        <span>
                          {item.from_status ? `${item.from_status} → ` : ""}
                          {item.to_status}
                          {item.comment ? ` · ${item.comment}` : ""}
                        </span>
                      )}
                    </td>
                    <td className="mono-cell">{item.actor}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={History}
            title="No audit events match"
            body="Edit a field, approve an invoice, or adjust filters to inspect governance history."
          />
        )}
      </section>
    </>
  );
}
