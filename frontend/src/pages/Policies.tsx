import { useCallback, useEffect, useState } from "react";
import { Check, Gauge, ShieldCheck, Sparkles, Timer } from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  apiClient,
  formatINR,
  getApiErrorMessage,
  type PolicySimulationResponse,
  type WorkspacePolicy,
} from "../lib/api-client";
import { ErrorState, LoadingRow, MetricCard, PageHeader } from "../components/ap";

export default function PoliciesPage() {
  const [policy, setPolicy] = useState<WorkspacePolicy | null>(null);
  const [sim, setSim] = useState<PolicySimulationResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const simulate = useCallback(async (next: WorkspacePolicy) => {
    try {
      const res = await apiClient.post<PolicySimulationResponse>("/policies/simulate", {
        auto_approve_threshold: next.auto_approve_threshold,
        max_auto_approve_amount: next.max_auto_approve_amount,
        require_verified_vendor_for_stp: next.require_verified_vendor_for_stp,
        require_po_match_for_stp: next.require_po_match_for_stp,
      });
      setSim(res.data);
    } catch {
      /* keep prior chart */
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiClient.get<WorkspacePolicy>("/policies");
      setPolicy(res.data);
      await simulate(res.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load automation policy."));
    } finally {
      setLoading(false);
    }
  }, [simulate]);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDraft = (patch: Partial<WorkspacePolicy>) => {
    if (!policy) return;
    const next = { ...policy, ...patch };
    setPolicy(next);
    setNotice("");
    void simulate(next);
  };

  const savePolicy = async () => {
    if (!policy) return;
    setSaving(true);
    setNotice("");
    try {
      const res = await apiClient.patch<WorkspacePolicy>("/policies", {
        auto_approve_threshold: policy.auto_approve_threshold,
        vlm_trigger_threshold: policy.vlm_trigger_threshold,
        max_auto_approve_amount: policy.max_auto_approve_amount,
        require_verified_vendor_for_stp: policy.require_verified_vendor_for_stp,
        require_po_match_for_stp: policy.require_po_match_for_stp,
        require_override_reason: policy.require_override_reason,
      });
      setPolicy(res.data);
      setNotice("Automation policy saved. New uploads will route against these thresholds.");
    } catch (err) {
      setError(getApiErrorMessage(err, "Failed to save policy."));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <section className="panel"><LoadingRow /></section>;
  if (error || !policy) {
    return (
      <section className="panel">
        <ErrorState message={error || "Policy unavailable."} onRetry={() => void load()} />
      </section>
    );
  }

  const chartData = (sim?.curve || []).map((pt) => ({
    threshold: `${Math.round(pt.threshold * 100)}%`,
    stpPct: Math.round(pt.stp_rate * 100),
    reviewPct: Math.round(pt.review_rate * 100),
    leakage: pt.risk_leakage_count,
  }));

  return (
    <>
      <PageHeader
        eyebrow="Confidence-gated routing"
        title="Automation policies & STP simulator"
        description="Tune confidence thresholds and governance gates to balance straight-through automation against human-review load and risk escape."
        action={
          <button
            type="button"
            className="primary-button"
            disabled={saving}
            onClick={() => void savePolicy()}
          >
            <Check size={15} /> {saving ? "Saving…" : "Save policy"}
          </button>
        }
      />

      {notice && <div className="notice success">{notice}</div>}

      <div className="metric-grid">
        <MetricCard
          label="Simulated STP Rate"
          value={`${Math.round((sim?.active_stp_rate || 0) * 100)}%`}
          detail={`${sim?.active_stp_count || 0} of ${sim?.total_invoices || 0} auto-approved`}
          icon={Sparkles}
          tone="green"
        />
        <MetricCard
          label="Human Review Load"
          value={String(sim?.active_review_count || 0)}
          detail="Routed to exception queues"
          icon={Gauge}
          tone="amber"
        />
        <MetricCard
          label="Risk Leakage"
          value={String(sim?.active_risk_leakage_count || 0)}
          detail="Flagged items escaping STP"
          icon={ShieldCheck}
          tone={sim?.active_risk_leakage_count ? "red" : "green"}
        />
        <MetricCard
          label="Modeled Time Saved"
          value={`${sim?.estimated_time_saved_pct || 0}%`}
          detail="vs. 180s manual inspection baseline"
          icon={Timer}
          tone="blue"
        />
      </div>

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Policy controls</span>
              <h2>Routing gates</h2>
            </div>
          </div>
          <div className="slider-group">
            <label>
              <div className="slider-head">
                <span>STP auto-approval confidence</span>
                <strong>{Math.round(policy.auto_approve_threshold * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0.50"
                max="0.99"
                step="0.01"
                value={policy.auto_approve_threshold}
                onChange={(e) => updateDraft({ auto_approve_threshold: Number(e.target.value) })}
              />
            </label>

            <label>
              <div className="slider-head">
                <span>AI verifier trigger threshold</span>
                <strong>{Math.round(policy.vlm_trigger_threshold * 100)}%</strong>
              </div>
              <input
                type="range"
                min="0.30"
                max="0.95"
                step="0.01"
                value={policy.vlm_trigger_threshold}
                onChange={(e) => updateDraft({ vlm_trigger_threshold: Number(e.target.value) })}
              />
            </label>

            <label>
              <div className="slider-head">
                <span>Max STP amount cap</span>
                <strong>{formatINR(policy.max_auto_approve_amount)}</strong>
              </div>
              <input
                type="range"
                min="5000"
                max="200000"
                step="5000"
                value={policy.max_auto_approve_amount}
                onChange={(e) => updateDraft({ max_auto_approve_amount: Number(e.target.value) })}
              />
            </label>
          </div>

          <div className="checkbox-stack">
            <label className="check-row">
              <input
                type="checkbox"
                checked={policy.require_verified_vendor_for_stp}
                onChange={(e) => updateDraft({ require_verified_vendor_for_stp: e.target.checked })}
              />
              <span>Require verified vendor KYC for STP auto-approval</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={policy.require_po_match_for_stp}
                onChange={(e) => updateDraft({ require_po_match_for_stp: e.target.checked })}
              />
              <span>Require passing 2-way/3-way PO match for STP</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={policy.require_override_reason}
                onChange={(e) => updateDraft({ require_override_reason: e.target.checked })}
              />
              <span>Mandate written audit rationale for high-risk overrides</span>
            </label>
          </div>
        </section>

        <section className="panel span-two">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Threshold trade-off curve</span>
              <h2>STP rate vs. human review escalation</h2>
            </div>
          </div>
          <div className="recharts-box">
            <ResponsiveContainer width="100%" height={290}>
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e4e3dc" />
                <XAxis dataKey="threshold" tick={{ fontSize: 11, fill: "#62685f" }} />
                <YAxis unit="%" tick={{ fontSize: 11, fill: "#62685f" }} width={40} />
                <Tooltip />
                <Legend />
                <Line
                  type="monotone"
                  dataKey="stpPct"
                  name="STP Auto-Approved %"
                  stroke="#24705D"
                  strokeWidth={2.5}
                  dot={{ r: 4 }}
                />
                <Line
                  type="monotone"
                  dataKey="reviewPct"
                  name="Human Review %"
                  stroke="#B4792B"
                  strokeWidth={2.5}
                  dot={{ r: 4 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-caption">
            Estimates model 180s full manual inspection vs. 20s STP spot-audit and 95s assisted
            exception review. Numbers update live as you toggle KYC and PO gates.
          </p>
        </section>
      </div>
    </>
  );
}
