import { useCallback, useEffect, useState } from "react";
import { CalendarClock, ChevronRight, FileDown, WalletCards } from "lucide-react";
import { Link } from "react-router-dom";
import {
  apiClient,
  downloadFile,
  formatDate,
  formatINR,
  getApiErrorMessage,
  type PaymentDue,
} from "../lib/api-client";
import { EmptyState, ErrorState, LoadingRow, PageHeader, StatusPill } from "../components/ap";

export default function PaymentsPage() {
  const [rows, setRows] = useState<PaymentDue[]>([]);
  const [overdue, setOverdue] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiClient.get<PaymentDue[]>("/payments", { params: { overdue } });
      setRows(response.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load payment queue."));
    } finally {
      setLoading(false);
    }
  }, [overdue]);

  useEffect(() => {
    void load();
  }, [load]);

  const totalOutstanding = rows.reduce((s, r) => s + Number(r.outstanding_amount || 0), 0);

  return (
    <>
      <PageHeader
        eyebrow="Cash operations"
        title="Payment queue"
        description={`Open payable balance shown: ${formatINR(totalOutstanding)} across ${rows.length} invoice${rows.length === 1 ? "" : "s"}.`}
        action={
          <>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void downloadFile("/payments/export?format=csv", "payments.csv")}
            >
              <FileDown size={15} /> CSV
            </button>
            <button
              type="button"
              className={`secondary-button ${overdue ? "selected" : ""}`}
              onClick={() => setOverdue((v) => !v)}
            >
              <CalendarClock size={15} /> {overdue ? "Showing overdue" : "Show overdue"}
            </button>
          </>
        }
      />
      <section className="panel table-panel">
        {loading ? (
          <LoadingRow />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : rows.length ? (
          <table className="invoice-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Vendor</th>
                <th>Due</th>
                <th>Outstanding</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.invoice_id}>
                  <td>
                    <Link className="invoice-link" to={`/invoices/${row.invoice_id}`}>
                      {row.invoice_number || "Unnumbered"}
                    </Link>
                  </td>
                  <td>{row.vendor || "Unknown"}</td>
                  <td className={row.overdue ? "overdue-text" : ""}>{formatDate(row.due_date)}</td>
                  <td className="money-cell">{formatINR(row.outstanding_amount)}</td>
                  <td>
                    <StatusPill status={row.status} />
                  </td>
                  <td>
                    <Link className="row-arrow" to={`/invoices/${row.invoice_id}`}>
                      <ChevronRight size={16} />
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState
            icon={WalletCards}
            title="No outstanding payments"
            body="Approved invoices appear here once queued for settlement."
          />
        )}
      </section>
    </>
  );
}
