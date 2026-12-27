import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CircleDollarSign,
  FileDown,
  ReceiptIndianRupee,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  apiClient,
  downloadFile,
  formatINR,
  getApiErrorMessage,
  type APAnalytics,
  type DashboardSummary,
  type Vendor,
} from "../lib/api-client";
import { AgingBars, ErrorState, LoadingRow, MetricCard, PageHeader } from "../components/ap";

export default function AnalyticsPage() {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [analytics, setAnalytics] = useState<APAnalytics | null>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [analyticsRes, vendorRes] = await Promise.all([
        apiClient.get<APAnalytics>("/analytics/ap"),
        apiClient.get<Vendor[]>("/vendors"),
      ]);
      setAnalytics(analyticsRes.data);
      setSummary(analyticsRes.data.summary);
      setVendors(vendorRes.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load analytics."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <section className="panel">
        <LoadingRow />
      </section>
    );
  }

  if (error || !summary) {
    return (
      <section className="panel">
        <ErrorState message={error || "No analytics available."} onRetry={() => void load()} />
      </section>
    );
  }

  const vendorChart = vendors
    .filter((v) => v.total_spend > 0)
    .sort((a, b) => b.total_spend - a.total_spend)
    .slice(0, 7)
    .map((v) => ({
      name: v.name.length > 18 ? `${v.name.slice(0, 17)}…` : v.name,
      spend: Number(v.total_spend),
    }));

  const confTrend = (analytics?.trends || []).map((t) => ({
    label: t.date.slice(0, 7),
    confidence: Math.round(t.average_confidence * 100),
    latency: Math.round(t.average_processing_time_ms || 0),
  }));

  return (
    <>
      <PageHeader
        eyebrow="Operating reporting"
        title="Analytics"
        description="Payable exposure, STP automation rate, aging concentration, and pipeline confidence trends."
        action={
          <button
            type="button"
            className="secondary-button"
            onClick={() => void downloadFile("/invoices/export?format=csv", "invoices.csv")}
          >
            <FileDown size={15} /> Export CSV
          </button>
        }
      />

      <div className="metric-grid">
        <MetricCard
          label="STP Auto-Approved"
          value={`${Math.round((summary.stp_rate || 0) * 100)}%`}
          detail={`${summary.auto_approved_count || 0} of ${summary.total_invoices} invoices`}
          icon={Sparkles}
          tone="green"
        />
        <MetricCard
          label="Total payable"
          value={formatINR(summary.outstanding_total)}
          detail="Open invoice exposure"
          icon={CircleDollarSign}
          tone="blue"
        />
        <MetricCard
          label="Overdue"
          value={formatINR(summary.overdue_total)}
          detail={`${summary.high_risk_count} high-risk flags`}
          icon={AlertTriangle}
          tone="red"
        />
        <MetricCard
          label="Tax captured"
          value={formatINR(summary.total_tax)}
          detail="Extracted GST total"
          icon={ReceiptIndianRupee}
          tone="violet"
        />
      </div>

      <div className="chart-grid-2">
        <section className="panel chart-card">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Exposure</span>
              <h2>AP aging</h2>
            </div>
          </div>
          <AgingBars buckets={summary.aging} />
        </section>

        <section className="panel chart-card">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Concentration</span>
              <h2>Vendor spend</h2>
            </div>
          </div>
          {vendorChart.length ? (
            <div className="recharts-box">
              <ResponsiveContainer width="100%" height={230}>
                <BarChart data={vendorChart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 10, fill: "#62685f" }} />
                  <YAxis
                    tick={{ fontSize: 10, fill: "#62685f" }}
                    tickFormatter={(v) => `₹${Math.round(Number(v) / 1000)}k`}
                    width={48}
                  />
                  <Tooltip formatter={(value) => formatINR(Number(value))} />
                  <Bar dataKey="spend" fill="#24705D" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="inline-empty">Vendor spend concentration will appear once invoices are projected.</p>
          )}
        </section>

        <section className="panel chart-card" style={{ gridColumn: "1 / -1" }}>
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Quality signal</span>
              <h2>Extraction confidence trend (%)</h2>
            </div>
            <span className="confidence-score">
              <ShieldAlert size={13} style={{ display: "inline", marginRight: 4 }} />
              Avg <strong>{Math.round(summary.average_confidence * 100)}%</strong>
            </span>
          </div>
          {confTrend.length ? (
            <div className="recharts-box">
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={confTrend}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#62685f" }} />
                  <YAxis domain={[50, 100]} tick={{ fontSize: 11, fill: "#62685f" }} width={36} />
                  <Tooltip />
                  <Area
                    type="monotone"
                    dataKey="confidence"
                    name="Confidence %"
                    stroke="#24705D"
                    fill="#d7ebe3"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <p className="inline-empty">Confidence trends will populate as invoices are extracted over time.</p>
          )}
        </section>
      </div>
    </>
  );
}
