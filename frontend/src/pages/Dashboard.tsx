import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  ChevronRight,
  CircleDollarSign,
  FileUp,
  Files,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  apiClient,
  formatINR,
  getApiErrorMessage,
  type APAnalytics,
  type DashboardSummary,
  type GSTSummary,
  type Invoice,
  type InvoiceList,
} from "../lib/api-client";
import {
  AgingBars,
  EmptyState,
  ErrorState,
  InvoiceTable,
  LoadingRow,
  MetricCard,
  PageHeader,
} from "../components/ap";

const STATUS_COLORS: Record<string, string> = {
  Paid: "#24705D",
  "Awaiting payment": "#3B7A8C",
  Approved: "#4A8F73",
  Review: "#B4792B",
  Processing: "#6E7E85",
  "Other controls": "#9A6B5C",
};

export default function DashboardPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [analytics, setAnalytics] = useState<APAnalytics | null>(null);
  const [gst, setGst] = useState<GSTSummary | null>(null);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [analyticsRes, invoiceRes, gstRes] = await Promise.all([
        apiClient.get<APAnalytics>("/analytics/ap"),
        apiClient.get<InvoiceList>("/invoices?page_size=8"),
        apiClient.get<GSTSummary>("/analytics/ap/gst"),
      ]);
      setAnalytics(analyticsRes.data);
      setSummary(analyticsRes.data.summary);
      setGst(gstRes.data);
      setInvoices(invoiceRes.data.invoices);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load dashboard summary."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const data: DashboardSummary = summary || {
    total_invoices: 0,
    processing_invoices: 0,
    review_invoices: 0,
    approved_invoices: 0,
    awaiting_payment_invoices: 0,
    paid_invoices: 0,
    rejected_invoices: 0,
    duplicate_invoices: 0,
    on_hold_invoices: 0,
    auto_approved_count: 0,
    stp_rate: 0,
    outstanding_total: 0,
    due_this_week: 0,
    overdue_total: 0,
    high_risk_count: 0,
    average_confidence: 0,
    total_tax: 0,
    aging: [],
  };

  const stpPct = Math.round((data.stp_rate || 0) * 100);
  const monthly = monthlyTrend(analytics?.trends || []);
  const vendorData = (analytics?.vendors || []).slice(0, 6).map((v) => ({
    name: v.vendor_name.length > 18 ? `${v.vendor_name.slice(0, 17)}…` : v.vendor_name,
    spend: Number(v.total_spend || 0),
  }));
  const taxData = Object.entries(gst?.by_type || {})
    .filter(([, amount]) => Number(amount) > 0)
    .map(([name, amount]) => ({ name: name.replaceAll("_", " "), amount: Number(amount) }));
  const statusData = [
    { name: "Paid", value: data.paid_invoices },
    { name: "Awaiting payment", value: data.awaiting_payment_invoices },
    { name: "Approved", value: data.approved_invoices },
    { name: "Review", value: data.review_invoices },
    { name: "Processing", value: data.processing_invoices },
    {
      name: "Other controls",
      value: data.on_hold_invoices + data.duplicate_invoices + data.rejected_invoices,
    },
  ].filter((item) => item.value > 0);

  return (
    <>
      <PageHeader
        eyebrow="Accounts payable"
        title="A clearer ledger for every invoice"
        description="Automated extraction, policy-gated STP routing, human-in-the-loop controls, and payment visibility."
        action={
          <>
            <button type="button" className="secondary-button" onClick={() => void load()}>
              <RefreshCw size={15} /> Refresh
            </button>
            <Link className="primary-button" to="/upload">
              <FileUp size={15} /> Upload invoices
            </Link>
          </>
        }
      />

      {error && (
        <div className="panel" style={{ marginBottom: 20 }}>
          <ErrorState message={error} onRetry={() => void load()} />
        </div>
      )}

      <div className="metric-grid metric-grid-5">
        <MetricCard
          label="Invoices"
          value={String(data.total_invoices)}
          detail={`${Math.round(data.average_confidence * 100)}% avg confidence`}
          icon={Files}
          tone="blue"
        />
        <MetricCard
          label="STP Auto-Approved"
          value={`${stpPct}%`}
          detail={`${data.auto_approved_count || 0} zero-touch approvals`}
          icon={Sparkles}
          tone="green"
        />
        <MetricCard
          label="Outstanding"
          value={formatINR(data.outstanding_total)}
          detail={`${data.awaiting_payment_invoices} awaiting payment`}
          icon={CircleDollarSign}
          tone="green"
        />
        <MetricCard
          label="Due this week"
          value={formatINR(data.due_this_week)}
          detail="Scheduled payable exposure"
          icon={CalendarClock}
          tone="amber"
        />
        <MetricCard
          label="Overdue / High Risk"
          value={formatINR(data.overdue_total)}
          detail={`${data.high_risk_count} high-risk records`}
          icon={AlertTriangle}
          tone="red"
        />
      </div>

      <div className="dashboard-grid">
        <section className="panel span-two">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Action queue</span>
              <h2>Recent invoices</h2>
            </div>
            <Link to="/invoices" className="text-link">
              View all <ArrowRight size={14} />
            </Link>
          </div>
          {loading ? (
            <LoadingRow />
          ) : invoices.length === 0 ? (
            <EmptyState
              icon={Files}
              title="Your ledger is empty"
              body="Upload an invoice or switch to Interactive Sandbox mode to inspect sample AP flows."
              action={
                <Link className="secondary-button" to="/upload">
                  Start with an upload
                </Link>
              }
            />
          ) : (
            <InvoiceTable invoices={invoices} compact />
          )}
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">AP aging</span>
              <h2>Outstanding by age</h2>
            </div>
          </div>
          <AgingBars buckets={data.aging} />
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Control center</span>
              <h2>Workflow status</h2>
            </div>
          </div>
          <div className="status-summary">
            <StatusCount label="Processing" value={data.processing_invoices} tone="processing" />
            <StatusCount
              label="Review required"
              value={data.review_invoices}
              tone="review_required"
            />
            <StatusCount label="Approved" value={data.approved_invoices} tone="approved" />
            <StatusCount label="Paid" value={data.paid_invoices} tone="paid" />
          </div>
          <div className="control-footnote">
            {data.on_hold_invoices} on hold · {data.duplicate_invoices} duplicate ·{" "}
            {data.rejected_invoices} rejected
          </div>
          <Link className="full-width-button" to="/review">
            Open review queue <ChevronRight size={15} />
          </Link>
        </section>
      </div>

      <div className="chart-grid-2">
        <section className="panel chart-card">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Volume trend</span>
              <h2>Monthly invoice volume</h2>
            </div>
            <span className="muted-text">{data.total_invoices} records</span>
          </div>
          {monthly.length ? (
            <div className="recharts-box">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={monthly}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#62685f" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#62685f" }} width={28} />
                  <Tooltip />
                  <Bar dataKey="count" name="Invoices" fill="#20251F" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="inline-empty">Monthly volume appears once invoices are processed.</p>
          )}
        </section>

        <section className="panel chart-card">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Cash position</span>
              <h2>Workflow distribution</h2>
            </div>
            <Link className="text-link small-link" to="/policies">
              Tune STP policy <ArrowRight size={12} />
            </Link>
          </div>
          {statusData.length ? (
            <div className="pie-wrap">
              <div className="recharts-box" style={{ height: 220 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={statusData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={52}
                      outerRadius={82}
                      paddingAngle={2}
                    >
                      {statusData.map((entry) => (
                        <Cell key={entry.name} fill={STATUS_COLORS[entry.name] || "#24705D"} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="chart-legend compact-legend">
                {statusData.map((item) => (
                  <span key={item.name}>
                    <i
                      className="legend-dot"
                      style={{ background: STATUS_COLORS[item.name] || "#24705D" }}
                    />
                    {item.name}
                    <strong>{item.value}</strong>
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <p className="inline-empty">No invoice workflow states recorded yet.</p>
          )}
        </section>

        <section className="panel chart-card">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Concentration</span>
              <h2>Top vendor spend</h2>
            </div>
          </div>
          {vendorData.length ? (
            <div className="recharts-box">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={vendorData} layout="vertical" margin={{ left: 10, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 10, fill: "#62685f" }}
                    tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={120}
                    tick={{ fontSize: 11, fill: "#20251F" }}
                  />
                  <Tooltip formatter={(value) => formatINR(Number(value))} />
                  <Bar dataKey="spend" name="Spend" fill="#24705D" radius={[0, 5, 5, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="inline-empty">Vendor spend will appear after invoices are projected.</p>
          )}
        </section>

        <section className="panel chart-card">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Tax ledger</span>
              <h2>GST breakdown</h2>
            </div>
            <span className="money-total">{formatINR(gst?.total_tax || data.total_tax)}</span>
          </div>
          {taxData.length ? (
            <div className="recharts-box">
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={taxData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#62685f" }} />
                  <YAxis
                    tick={{ fontSize: 10, fill: "#62685f" }}
                    tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`}
                    width={46}
                  />
                  <Tooltip formatter={(value) => formatINR(Number(value))} />
                  <Bar dataKey="amount" name="Tax" fill="#B4792B" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="inline-empty">Tax breakdown will appear after tax rows are extracted.</p>
          )}
        </section>
      </div>
    </>
  );
}

function StatusCount({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="status-count">
      <span className={`status-icon ${tone}`}>
        <i />
      </span>
      <div>
        <strong>{value}</strong>
        <small>{label}</small>
      </div>
    </div>
  );
}

function monthlyTrend(
  trends: APAnalytics["trends"],
): { label: string; count: number; confidence: number }[] {
  const grouped = new Map<string, { count: number; confidenceTotal: number; points: number }>();
  trends.forEach((point) => {
    const key = point.date.slice(0, 7);
    const current = grouped.get(key) || { count: 0, confidenceTotal: 0, points: 0 };
    current.count += point.document_count;
    current.confidenceTotal += point.average_confidence;
    current.points += 1;
    grouped.set(key, current);
  });
  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({
      label: new Date(`${key}-01T00:00:00`).toLocaleDateString("en-IN", {
        month: "short",
        year: "2-digit",
      }),
      count: value.count,
      confidence: value.points ? Math.round((value.confidenceTotal / value.points) * 100) : 0,
    }));
}
