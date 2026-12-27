import { useCallback, useEffect, useState } from "react";
import { FileDown, Plus, ReceiptIndianRupee, RefreshCw, Search } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import {
  apiClient,
  downloadFile,
  getApiErrorMessage,
  type InvoiceList,
} from "../lib/api-client";
import { Input } from "../components/ui/input";
import { EmptyState, ErrorState, InvoiceTable, LoadingRow, PageHeader } from "../components/ap";

export default function InvoicesPage() {
  const [params, setParams] = useSearchParams();
  const [data, setData] = useState<InvoiceList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [exportMsg, setExportMsg] = useState("");

  const search = params.get("search") || "";
  const status = params.get("status") || "";
  const risk = params.get("risk") || "";
  const overdue = params.get("overdue") === "true";

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiClient.get<InvoiceList>("/invoices", {
        params: {
          search: search || undefined,
          status: status || undefined,
          risk: risk || undefined,
          overdue: overdue || undefined,
          page_size: 50,
        },
      });
      setData(response.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to fetch invoices."));
    } finally {
      setLoading(false);
    }
  }, [search, status, risk, overdue]);

  useEffect(() => {
    void load();
  }, [load]);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };

  const handleExport = async (format: "xlsx" | "csv") => {
    setExportMsg("");
    try {
      await downloadFile(`/invoices/export?format=${format}`, `invoices.${format}`);
      setExportMsg(`Exported invoices.${format}`);
    } catch (err) {
      setExportMsg(getApiErrorMessage(err, "Export failed."));
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Invoice ledger"
        title="All invoices"
        description="Search structured AP records, inspect evidence, and filter by status, risk level, or overdue exposure."
        action={
          <>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleExport("csv")}
            >
              <FileDown size={15} /> CSV
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleExport("xlsx")}
            >
              <FileDown size={15} /> XLSX
            </button>
            <Link className="primary-button" to="/upload">
              <Plus size={15} /> Add invoice
            </Link>
          </>
        }
      />

      {exportMsg && <div className="notice success">{exportMsg}</div>}

      <div className="filter-bar">
        <div className="filter-search">
          <Search size={16} />
          <Input
            className="filter-input"
            value={search}
            onChange={(event) => setFilter("search", event.target.value)}
            placeholder="Search invoice, vendor, GSTIN, PO…"
          />
        </div>
        <select value={status} onChange={(e) => setFilter("status", e.target.value)}>
          <option value="">All statuses</option>
          <option value="review_required">Review required</option>
          <option value="approved">Approved</option>
          <option value="awaiting_payment">Awaiting payment</option>
          <option value="paid">Paid</option>
          <option value="on_hold">On hold</option>
          <option value="duplicate">Duplicate</option>
          <option value="rejected">Rejected</option>
        </select>
        <select value={risk} onChange={(e) => setFilter("risk", e.target.value)}>
          <option value="">All risks</option>
          <option value="low">Low risk</option>
          <option value="medium">Medium risk</option>
          <option value="high">High risk</option>
        </select>
        <button
          type="button"
          className={`secondary-button tiny ${overdue ? "selected" : ""}`}
          onClick={() => setFilter("overdue", overdue ? "" : "true")}
        >
          Overdue
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={() => void load()}
          aria-label="Refresh invoices"
        >
          <RefreshCw size={16} />
        </button>
      </div>

      <section className="panel table-panel">
        {loading ? (
          <LoadingRow />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : data && data.invoices.length ? (
          <InvoiceTable invoices={data.invoices} />
        ) : (
          <EmptyState
            icon={ReceiptIndianRupee}
            title="No invoices match"
            body="Try clearing a filter or upload a new invoice."
            action={
              <Link className="primary-button" to="/upload">
                Upload invoice
              </Link>
            }
          />
        )}
      </section>
    </>
  );
}
