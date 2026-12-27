import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, CheckCircle2, ChevronRight, CircleSlash, Clock } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import {
  apiClient,
  formatDate,
  formatINR,
  getApiErrorMessage,
  type VendorDetail,
  type VendorOnboardingStatus,
} from "../lib/api-client";
import {
  ErrorState,
  LoadingRow,
  OnboardingBadge,
  PageHeader,
  StatusPill,
} from "../components/ap";

export default function VendorDetailPage() {
  const { vendorId } = useParams();
  const [vendor, setVendor] = useState<VendorDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<VendorOnboardingStatus>("pending_verification");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!vendorId) return;
    setLoading(true);
    setError("");
    try {
      const res = await apiClient.get<VendorDetail>(`/vendors/${vendorId}`);
      setVendor(res.data);
      setStatus(res.data.onboarding_status);
      setNotes(res.data.verification_notes || "");
    } catch (err) {
      setError(getApiErrorMessage(err, "Vendor not found."));
    } finally {
      setLoading(false);
    }
  }, [vendorId]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveOnboarding = async (event: FormEvent) => {
    event.preventDefault();
    if (!vendorId) return;
    setSaving(true);
    setNotice("");
    try {
      await apiClient.patch(`/vendors/${vendorId}/onboarding`, {
        onboarding_status: status,
        verification_notes: notes || null,
      });
      setNotice(`Vendor onboarding updated to ${status.replaceAll("_", " ")}.`);
      void load();
    } catch (err) {
      setError(getApiErrorMessage(err, "Could not update onboarding status."));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingRow />;
  if (error || !vendor) {
    return (
      <div className="panel">
        <ErrorState message={error || "Vendor not found."} onRetry={() => void load()} />
      </div>
    );
  }

  const checklist = [
    { label: "GSTIN captured", ok: Boolean(vendor.gstin), value: vendor.gstin || "Missing" },
    { label: "PAN captured", ok: Boolean(vendor.pan), value: vendor.pan || "Missing" },
    {
      label: "Bank & IFSC on file",
      ok: Boolean(vendor.bank_name && vendor.ifsc),
      value: vendor.bank_name ? `${vendor.bank_name} · ${vendor.ifsc || "no IFSC"}` : "Missing",
    },
    {
      label: "Payment terms agreed",
      ok: Boolean(vendor.payment_terms),
      value: vendor.payment_terms || "Missing",
    },
  ];

  return (
    <>
      <div className="detail-breadcrumb">
        <Link to="/vendors">
          <ArrowLeft size={14} /> Vendors
        </Link>
        <span>/</span>
        <span>{vendor.name}</span>
      </div>
      <PageHeader
        eyebrow="Vendor onboarding profile"
        title={vendor.name}
        description={vendor.address || "Supplier master record"}
        action={<OnboardingBadge status={vendor.onboarding_status} />}
      />

      {notice && <div className="notice success">{notice}</div>}

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Standardization checklist</span>
              <h2>KYC &amp; bank readiness</h2>
            </div>
          </div>
          <div className="validation-list">
            {checklist.map((item) => (
              <div className={`validation-row ${item.ok ? "passed" : "failed"}`} key={item.label}>
                <span>
                  {item.ok ? <CheckCircle2 size={14} /> : <Clock size={14} />}
                </span>
                <div>
                  <strong>{item.label}</strong>
                  <small>{item.value}</small>
                </div>
                <em>{item.ok ? "ready" : "gap"}</em>
              </div>
            ))}
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Governance control</span>
              <h2>Update onboarding status</h2>
            </div>
          </div>
          <form className="stacked-form" onSubmit={(e) => void saveOnboarding(e)}>
            <label>
              Onboarding state
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as VendorOnboardingStatus)}
              >
                <option value="pending_verification">Pending KYC verification</option>
                <option value="verified">Verified (STP eligible)</option>
                <option value="blocked">Blocked (hold payments)</option>
              </select>
            </label>
            <label>
              Verification notes
              <textarea
                rows={3}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Verified GST portal status and cancelled cheque."
              />
            </label>
            <button type="submit" className="primary-button" disabled={saving}>
              {status === "blocked" ? <CircleSlash size={14} /> : <CheckCircle2 size={14} />} Save
              status
            </button>
            {vendor.verified_by && (
              <small className="muted-text">
                Last verified by {vendor.verified_by} · {formatDate(vendor.verified_at)}
              </small>
            )}
          </form>
        </section>
      </div>

      <section className="panel table-panel" style={{ marginTop: 20 }}>
        <div className="panel-heading">
          <div>
            <span className="eyebrow">Ledger history</span>
            <h2>Invoices from this vendor</h2>
          </div>
          <span className="money-total">{formatINR(vendor.total_spend)}</span>
        </div>
        {vendor.invoices.length ? (
          <table className="invoice-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Date</th>
                <th>Total</th>
                <th>Outstanding</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {vendor.invoices.map((inv) => (
                <tr key={inv.id}>
                  <td>
                    <Link className="invoice-link" to={`/invoices/${inv.id}`}>
                      {inv.invoice_number || "Unnumbered"}
                    </Link>
                  </td>
                  <td>{formatDate(inv.invoice_date)}</td>
                  <td className="money-cell">{formatINR(inv.grand_total)}</td>
                  <td className="money-cell">{formatINR(inv.outstanding_amount)}</td>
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
        ) : (
          <p className="inline-empty">No invoices linked to this vendor yet.</p>
        )}
      </section>
    </>
  );
}
