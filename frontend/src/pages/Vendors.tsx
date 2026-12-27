import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Plus, Store, Upload } from "lucide-react";
import {
  apiClient,
  getApiErrorMessage,
  type ImportResult,
  type Vendor,
  type VendorOnboardingStatus,
} from "../lib/api-client";
import { EmptyState, ErrorState, LoadingRow, PageHeader, VendorCard } from "../components/ap";

export default function VendorsPage() {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<"" | VendorOnboardingStatus>("");
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [name, setName] = useState("");
  const [gstin, setGstin] = useState("");
  const [bankName, setBankName] = useState("");
  const [ifsc, setIfsc] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiClient.get<Vendor[]>("/vendors", {
        params: { onboarding_status: filter || undefined },
      });
      setVendors(response.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load vendors."));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await apiClient.post("/vendors", {
        name,
        gstin: gstin || null,
        bank_name: bankName || null,
        ifsc: ifsc || null,
      });
      setName("");
      setGstin("");
      setBankName("");
      setIfsc("");
      setShowForm(false);
      setNotice("Vendor created in pending KYC state.");
      void load();
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to create vendor."));
    }
  };

  const handleImport = async (file?: File | null) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await apiClient.post<ImportResult>("/vendors/import", form, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setNotice(`Imported ${res.data.accepted} vendor row(s) (${res.data.rejected} rejected).`);
      setShowImport(false);
      void load();
    } catch (err) {
      setNotice(getApiErrorMessage(err, "Vendor CSV import failed."));
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Vendor master & onboarding"
        title="Vendors"
        description="Manage supplier KYC status, GSTIN/bank details, spend exposure, and STP eligibility gates."
        action={
          <>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setShowImport((v) => !v);
                setShowForm(false);
              }}
            >
              <Upload size={15} /> Import CSV
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setShowForm((v) => !v);
                setShowImport(false);
              }}
            >
              <Plus size={15} /> New vendor
            </button>
          </>
        }
      />

      {notice && <div className="notice success">{notice}</div>}

      <div className="tab-strip">
        {(
          [
            ["", "All vendors"],
            ["verified", "Verified"],
            ["pending_verification", "Pending KYC"],
            ["blocked", "Blocked"],
          ] as ["", string][]
        ).map(([val, label]) => (
          <button
            type="button"
            key={val || "all"}
            className={`tab-pill ${filter === val ? "active" : ""}`}
            onClick={() => setFilter(val as "" | VendorOnboardingStatus)}
          >
            {label}
          </button>
        ))}
      </div>

      {showForm && (
        <form className="inline-form panel" onSubmit={(e) => void submit(e)}>
          <label>
            Vendor name
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="ABC Technologies Pvt Ltd"
            />
          </label>
          <label>
            GSTIN
            <input
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              placeholder="27AAACA1234B1Z5"
            />
          </label>
          <label>
            Bank name
            <input
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="HDFC Bank"
            />
          </label>
          <label>
            IFSC
            <input
              value={ifsc}
              onChange={(e) => setIfsc(e.target.value)}
              placeholder="HDFC0001234"
            />
          </label>
          <div className="inline-form-actions">
            <button type="submit" className="primary-button">
              Create vendor
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setShowForm(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {showImport && (
        <div className="inline-form panel">
          <label>
            Upload UTF-8 CSV (columns: name, gstin, pan, bank_name, ifsc, payment_terms)
            <input
              type="file"
              accept=".csv"
              onChange={(e) => void handleImport(e.target.files?.[0])}
            />
          </label>
          <button type="button" className="secondary-button" onClick={() => setShowImport(false)}>
            Cancel
          </button>
        </div>
      )}

      <section className="panel table-panel">
        {loading ? (
          <LoadingRow />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : vendors.length ? (
          <div className="vendor-card-grid">
            {vendors.map((vendor) => (
              <VendorCard key={vendor.id} vendor={vendor} />
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Store}
            title="No vendors match"
            body="New suppliers extracted from invoices are placed in Pending KYC until verified."
            action={
              <button
                type="button"
                className="primary-button"
                onClick={() => {
                  setShowForm(true);
                  setShowImport(false);
                }}
              >
                <Plus size={15} /> New vendor
              </button>
            }
          />
        )}
      </section>
    </>
  );
}
