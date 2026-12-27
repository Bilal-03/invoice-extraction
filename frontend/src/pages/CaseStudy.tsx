import { useEffect, useState } from "react";
import { ArrowRight, CheckCircle2, FileCheck2, Gauge, Layers, ShieldCheck } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { fetchBenchmarkReport, type BenchmarkReport } from "../lib/api-client";
import { LoadingRow, MetricCard, PageHeader } from "../components/ap";

export default function CaseStudyPage() {
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void fetchBenchmarkReport()
      .then((data) => {
        if (active) setReport(data);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const fieldData = report
    ? Object.entries(report.fields).map(([field, stats]) => ({
        field: field.replaceAll("_", " "),
        f1: Math.round(stats.f1 * 100),
      }))
    : [];

  return (
    <>
      <PageHeader
        eyebrow="Product Case Study &amp; Methodology"
        title="Automating Accounts Payable Intake"
        description="A sanitized portfolio rebuild recreating the end-to-end AP workflow mapped during my AI & Automation Internship at Techpanion Solutions (Jun–Jul 2024), built exclusively on synthetic data."
      />

      <div className="readiness-banner ready" style={{ marginBottom: 22 }}>
        <span className="readiness-dot" />
        <strong>Truthful scope disclosure</strong>
        <small>
          All invoices, GSTINs, vendors, and POs shown in this live console are 100% synthetic. No
          proprietary Techpanion data or production ERP credentials are used.
        </small>
      </div>

      <section className="panel" style={{ marginBottom: 20 }}>
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Workflow mapping</span>
            <h2>As-Is manual AP vs. To-Be confidence-gated pipeline</h2>
          </div>
        </div>
        <div className="workflow-compare">
          <div className="wf-col">
            <span className="eyebrow">As-Is · Manual Inspection</span>
            <ol className="wf-steps">
              <li>Email PDFs &amp; phone scans land in shared inbox</li>
              <li>Analyst manually reads every header, HSN &amp; GST line</li>
              <li>Manual spreadsheet lookup for duplicates &amp; PO numbers</li>
              <li>Re-keying into ledger with late error discovery</li>
            </ol>
            <small className="muted-text">Bottleneck: 100% manual touch rate regardless of risk</small>
          </div>
          <div className="wf-arrow">
            <ArrowRight size={22} />
          </div>
          <div className="wf-col wf-col-good">
            <span className="eyebrow">To-Be · Automated + HITL Controls</span>
            <ol className="wf-steps">
              <li>Ingest &amp; OpenCV preprocess (deskew, CLAHE, QR scan)</li>
              <li>Embedded-text / OCR + spatial rules + confidence scoring</li>
              <li>AI verifier invoked <em>only</em> when rules are uncertain</li>
              <li>Policy router: STP auto-approve clean items, escalate edge cases</li>
            </ol>
            <small className="muted-text">Outcome: Human attention focused on high-risk exceptions</small>
          </div>
        </div>
      </section>

      <div className="tradeoff-grid" style={{ marginBottom: 20 }}>
        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Product trade-off #1</span>
              <h2>Why rules-first + gated AI?</h2>
            </div>
            <Layers size={18} />
          </div>
          <p className="case-copy">
            Sending every invoice PDF to a multimodal LLM adds unnecessary cost, latency, and
            non-determinism. This pipeline runs embedded PDF parsing, OCR, spatial rules, and
            checksum validations first — invoking Gemini/Ollama only when required fields are
            missing, validation fails, or confidence drops below the workspace threshold.
          </p>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Product trade-off #2</span>
              <h2>Why deterministic risk scoring?</h2>
            </div>
            <ShieldCheck size={18} />
          </div>
          <p className="case-copy">
            Finance teams reject black-box &ldquo;AI risk scores.&rdquo; Every risk score (0–100) is
            the capped sum of auditable rules: duplicate SHA-256 (+40), bank change (+25), GSTIN
            mismatch (+20), PO/receipt mismatch (+15), QR/OCR total delta (+15), and amount anomaly
            (+10–20). High-risk overrides require a mandatory written rationale.
          </p>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Product trade-off #3</span>
              <h2>Vendor KYC &amp; audit feedback loop</h2>
            </div>
            <CheckCircle2 size={18} />
          </div>
          <p className="case-copy">
            Unseen suppliers are auto-staged as <em>Pending KYC</em> instead of silently trusted for
            straight-through approval. Every field edit logs a server-derived{" "}
            <code>predicted → corrected</code> pair for future prompt/rule tuning and evaluation.
          </p>
        </section>
      </div>

      {loading ? (
        <section className="panel">
          <LoadingRow />
        </section>
      ) : report ? (
        <>
          <div className="metric-grid">
            <MetricCard
              label="Macro Header F1"
              value={`${(report.macro_field_f1 * 100).toFixed(1)}%`}
              detail={`11 fields across ${report.documents} synthetic GST invoices`}
              icon={FileCheck2}
              tone="green"
            />
            <MetricCard
              label="Line-Item Row F1"
              value={`${(report.line_items.row_f1 * 100).toFixed(1)}%`}
              detail={`${(report.line_items.cell_accuracy * 100).toFixed(1)}% cell accuracy`}
              icon={CheckCircle2}
              tone="blue"
            />
            <MetricCard
              label="Duplicate Catch"
              value={`${report.controls.duplicate_caught}/${report.controls.duplicate_total}`}
              detail={`Arithmetic catch: ${report.controls.arithmetic_mismatch_caught}/${report.controls.arithmetic_mismatch_total}`}
              icon={ShieldCheck}
              tone="amber"
            />
            <MetricCard
              label="Document Exact Match"
              value={`${(report.exact_match_accuracy * 100).toFixed(1)}%`}
              detail={`Latency p50: ${Math.round(report.latency_ms.p50)} ms`}
              icon={Gauge}
              tone="violet"
            />
          </div>

          <section className="panel" style={{ marginBottom: 20 }}>
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Measured evaluation artifact</span>
                <h2>Per-field F1 &amp; confidence-threshold sweep</h2>
              </div>
              <span className="muted-text">
                {report.source === "live_api" ? "Live /benchmarks/latest" : "Bundled benchmark JSON"}
              </span>
            </div>
            <div className="recharts-box">
              <ResponsiveContainer width="100%" height={305}>
                <BarChart data={fieldData} margin={{ top: 14, right: 16, left: 12, bottom: 56 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" vertical={false} />
                  <XAxis
                    dataKey="field"
                    interval={0}
                    angle={-30}
                    textAnchor="end"
                    height={74}
                    tick={{ fontSize: 10, fill: "#62685f" }}
                  />
                  <YAxis
                    domain={[0, 100]}
                    allowDataOverflow={false}
                    unit="%"
                    tick={{ fontSize: 11, fill: "#62685f" }}
                    width={46}
                  />
                  <Tooltip />
                  <Bar dataKey="f1" name="Field F1 %" fill="#24705D" radius={[5, 5, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="chart-caption">
              Reproducible via <code>python -m eval.generate_synthetic</code> and{" "}
              <code>python -m eval.run_benchmark</code>. {report.assumptions.note}
            </p>
          </section>

          <section className="panel table-panel">
            <div className="panel-heading">
              <div>
                <span className="eyebrow">Routing sensitivity</span>
                <h2>Confidence threshold sweep</h2>
              </div>
            </div>
            <div className="invoice-table-wrap">
              <table className="invoice-table">
                <thead>
                  <tr>
                    <th>Threshold</th>
                    <th>STP %</th>
                    <th>Review %</th>
                    <th>Error Escape %</th>
                    <th>Modeled s/inv</th>
                    <th>Time Saved %</th>
                  </tr>
                </thead>
                <tbody>
                  {report.threshold_sweep.map((row) => (
                    <tr key={row.threshold}>
                      <td className="mono-cell">{row.threshold.toFixed(2)}</td>
                      <td className="mono-cell">{(row.stp_rate * 100).toFixed(1)}%</td>
                      <td className="mono-cell">{(row.review_rate * 100).toFixed(1)}%</td>
                      <td className="mono-cell">{(row.error_escape_rate * 100).toFixed(1)}%</td>
                      <td className="mono-cell">{row.modeled_seconds_per_invoice.toFixed(1)}s</td>
                      <td>
                        <strong className="mono-cell">{row.modeled_time_saved_pct.toFixed(1)}%</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <section className="panel">
          <p className="inline-empty">
            Benchmark report artifact not loaded yet. Run{" "}
            <code>python -m eval.run_benchmark</code> to generate metrics.
          </p>
        </section>
      )}
    </>
  );
}
