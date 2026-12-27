import { Link } from "react-router-dom";
import type { Vendor } from "../../lib/api-client";
import { formatINR } from "../../lib/api-client";
import { OnboardingBadge } from "./OnboardingBadge";

export function VendorCard({ vendor }: { vendor: Vendor }) {
  return (
    <article className="vendor-card">
      <div className="vendor-card-head">
        <div>
          <strong>{vendor.name}</strong>
          <small>{vendor.gstin || "GSTIN not detected"}</small>
        </div>
        <OnboardingBadge status={vendor.onboarding_status} />
      </div>
      <div className="vendor-card-metrics">
        <span>
          <em>Invoices</em>
          <b>{vendor.invoice_count}</b>
        </span>
        <span>
          <em>Spend</em>
          <b>{formatINR(vendor.total_spend)}</b>
        </span>
        <span>
          <em>Outstanding</em>
          <b>{formatINR(vendor.outstanding)}</b>
        </span>
      </div>
      <div className="vendor-card-actions">
        <Link className="secondary-button tiny" to={`/vendors/${vendor.id}`}>
          Manage onboarding
        </Link>
        <Link
          className="text-link small-link"
          to={`/invoices?search=${encodeURIComponent(vendor.name)}`}
        >
          Invoices
        </Link>
      </div>
    </article>
  );
}
