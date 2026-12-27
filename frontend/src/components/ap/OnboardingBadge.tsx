import type { VendorOnboardingStatus } from "../../lib/api-client";

const LABELS: Record<VendorOnboardingStatus, string> = {
  verified: "Verified",
  pending_verification: "Pending KYC",
  blocked: "Blocked",
};

export function OnboardingBadge({ status }: { status?: VendorOnboardingStatus }) {
  const safe: VendorOnboardingStatus = status || "pending_verification";
  const tone =
    safe === "verified" ? "status-approved" : safe === "blocked" ? "status-rejected" : "status-on_hold";
  return (
    <span className={`status-pill ${tone}`}>
      <i />
      {LABELS[safe]}
    </span>
  );
}
