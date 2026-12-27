import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Eye, Layers, ReceiptIndianRupee } from "lucide-react";
import type { Invoice, OCRToken, PreprocessingArtifact } from "../../lib/api-client";
import { apiClient, fetchFileBlob, resolveFileUrl } from "../../lib/api-client";

export function InvoiceViewer({
  invoice,
  activeField,
}: {
  invoice: Invoice;
  activeField?: string | null;
}) {
  const [src, setSrc] = useState("");
  const [page, setPage] = useState(1);
  const [showProcessed, setShowProcessed] = useState(false);
  const [showTokens, setShowTokens] = useState(false);
  const [hoveredToken, setHoveredToken] = useState<OCRToken | null>(null);
  const [tokens, setTokens] = useState<OCRToken[]>([]);
  const [artifacts, setArtifacts] = useState<PreprocessingArtifact[]>([]);

  useEffect(() => {
    setPage(1);
    setShowProcessed(false);
    void apiClient
      .get<PreprocessingArtifact[]>(`/documents/${invoice.document_id}/preprocessing`)
      .then((res) => setArtifacts(res.data))
      .catch(() => setArtifacts([]));
    void apiClient
      .get<OCRToken[]>(`/documents/${invoice.document_id}/ocr-tokens`, { params: { page: 0 } })
      .then((res) => setTokens(res.data))
      .catch(() => setTokens([]));
  }, [invoice.document_id]);

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    if (!invoice.preview_url) {
      setSrc("");
      return;
    }
    const separator = invoice.preview_url.includes("?") ? "&" : "?";
    const url = `${invoice.preview_url}${separator}page=${page}${showProcessed ? "&processed=true" : ""}`;
    void fetchFileBlob(resolveFileUrl(url))
      .then((blobUrl) => {
        objectUrl = blobUrl;
        if (active) setSrc(blobUrl);
      })
      .catch(() => {
        if (active && showProcessed) setShowProcessed(false);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [invoice.preview_url, page, showProcessed]);

  const currentArtifact = artifacts.find((a) => a.page === page - 1);
  const locations = Object.entries(invoice.extraction?.field_locations || {}).filter(
    ([, box]) => box.page === page - 1,
  );
  const normalizedKey = activeField?.replace(".value", "").replaceAll(".", "_") || "";

  return (
    <aside className="source-card panel">
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Source document</span>
          <h2>Evidence view</h2>
        </div>
        <span className="muted-text">{invoice.filename || "Preview unavailable"}</span>
      </div>

      <div className="viewer-toolbar">
        <div className="source-page-controls">
          <button
            type="button"
            className="icon-button tiny-icon"
            disabled={page <= 1}
            onClick={() => setPage((c) => Math.max(1, c - 1))}
            aria-label="Previous page"
          >
            <ArrowLeft size={14} />
          </button>
          <span>
            Page {page} of {Math.max(1, invoice.page_count)}
          </span>
          <button
            type="button"
            className="icon-button tiny-icon"
            disabled={page >= invoice.page_count}
            onClick={() => setPage((c) => Math.min(invoice.page_count, c + 1))}
            aria-label="Next page"
          >
            <ArrowRight size={14} />
          </button>
        </div>
        <div className="viewer-toggles">
          <button
            type="button"
            className={`chip-toggle ${showProcessed ? "active" : ""}`}
            onClick={() => setShowProcessed((v) => !v)}
            title="Compare raw upload vs OpenCV preprocessed image"
          >
            <Layers size={13} /> {showProcessed ? "Preprocessed" : "Original"}
          </button>
          <button
            type="button"
            className={`chip-toggle ${showTokens ? "active" : ""}`}
            onClick={() => setShowTokens((v) => !v)}
            disabled={tokens.length === 0}
            title="Toggle word-level OCR evidence boxes"
          >
            <Eye size={13} /> OCR tokens ({tokens.length})
          </button>
        </div>
      </div>

      {showProcessed && currentArtifact && (
        <div className="preprocess-meta">
          Steps: {currentArtifact.steps_applied.join(" → ")} · Deskew:{" "}
          {currentArtifact.deskew_angle.toFixed(1)}° · {currentArtifact.estimated_dpi || 160} DPI
        </div>
      )}

      <div
        className={`document-canvas ${src ? "has-image" : ""}`}
        style={src ? { backgroundImage: `url(${src})` } : undefined}
      >
        {!src && (
          <div className="document-placeholder">
            <ReceiptIndianRupee size={29} />
            <strong>Invoice source</strong>
            <span>Preview renders after document storage completes.</span>
          </div>
        )}
        {locations.slice(0, 12).map(([key, box]) => {
          const isActive = Boolean(normalizedKey) && key.includes(normalizedKey);
          return (
            <span
              className={`evidence-box ${isActive ? "highlighted" : ""}`}
              key={key}
              style={{
                left: `${box.x0 * 100}%`,
                top: `${box.y0 * 100}%`,
                width: `${(box.x1 - box.x0) * 100}%`,
                height: `${(box.y1 - box.y0) * 100}%`,
              }}
              title={key}
            />
          );
        })}
        {showTokens &&
          tokens.map((tok) => {
            const pw = tok.page_width || 1200;
            const ph = tok.page_height || 1600;
            return (
              <span
                key={tok.id}
                className="ocr-token-box"
                onMouseEnter={() => setHoveredToken(tok)}
                onMouseLeave={() => setHoveredToken(null)}
                style={{
                  left: `${(tok.x / pw) * 100}%`,
                  top: `${(tok.y / ph) * 100}%`,
                  width: `${(tok.width / pw) * 100}%`,
                  height: `${(tok.height / ph) * 100}%`,
                }}
                title={`${tok.text} (${Math.round(tok.confidence * 100)}%)`}
              />
            );
          })}
      </div>

      {hoveredToken ? (
        <div className="token-readout">
          <strong>“{hoveredToken.text}”</strong> · {Math.round(hoveredToken.confidence * 100)}% OCR
          confidence
        </div>
      ) : (
        <div className="source-legend">
          <span>
            <i className="green-dot" /> OCR / rules
          </span>
          <span>
            <i className="violet-dot" /> AI verifier
          </span>
          <span>
            <i className="amber-dot" /> Review signal
          </span>
        </div>
      )}
    </aside>
  );
}
