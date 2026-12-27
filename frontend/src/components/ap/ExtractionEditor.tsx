import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { Invoice } from "../../lib/api-client";
import { apiClient } from "../../lib/api-client";
import { ConfidenceBadge } from "./ConfidenceBadge";

export function ExtractionEditor({
  label,
  path,
  value,
  confidence,
  invoiceId,
  onSaved,
  onFocusField,
}: {
  label: string;
  path: string;
  value: string;
  confidence?: number;
  invoiceId: string;
  onSaved: (invoice: Invoice) => void;
  onFocusField?: (path: string | null) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(value), [value]);
  const save = async () => {
    onFocusField?.(null);
    if (draft === value) return;
    setSaving(true);
    try {
      const response = await apiClient.patch<Invoice>(`/invoices/${invoiceId}/fields`, {
        field_path: path,
        old_value: value || null,
        new_value: draft,
      });
      onSaved(response.data);
    } finally {
      setSaving(false);
    }
  };
  return (
    <label className="editable-field">
      <span>{label}</span>
      <div>
        <input
          value={draft}
          onFocus={() => onFocusField?.(path)}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void save()}
        />
        {saving ? (
          <Loader2 size={13} className="spin" />
        ) : confidence === undefined ? (
          <small className={value ? "" : "confidence-missing"}>
            {value ? "evidence" : "missing"}
          </small>
        ) : (
          <ConfidenceBadge confidence={confidence} />
        )}
      </div>
    </label>
  );
}
