import { useCallback, useEffect, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { ArrowRight, Check, FileUp, Files, Loader2, Sparkles, X } from "lucide-react";
import { Link, useOutletContext } from "react-router-dom";
import {
  API_BASE_URL,
  apiClient,
  getApiErrorMessage,
  getDataMode,
  uploadDocument,
  type DocumentResponse,
  type DocumentUploadResponse,
  type Invoice,
  type ProviderStatus,
} from "../lib/api-client";
import { EmptyState, InvoiceUploader, PageHeader } from "../components/ap";

type PendingUpload = {
  id: string;
  file: File;
  previewUrl: string;
  progress: number;
  status: "ready" | "uploading" | "uploaded" | "error";
  error?: string;
};

type QueueItem = {
  id: string;
  name: string;
  status: string;
  invoiceId?: string;
};

const PIPELINE_STEPS = ["pending", "preprocessing", "ocr", "extracting", "validating", "completed"];

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function UploadPage() {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [pendingFiles, setPendingFiles] = useState<PendingUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const outletCtx = useOutletContext<{ provider: ProviderStatus | null } | null>();
  const provider = outletCtx?.provider || null;
  const providerLabel = provider?.available
    ? `${provider.active_provider} ready`
    : provider?.profile === "interactive-sandbox"
      ? "Interactive sandbox active"
      : "AI verifier optional";
  const streamsRef = useRef<Map<string, EventSource>>(new Map());
  const isSandbox = getDataMode().mode === "sandbox";

  const onDrop = useCallback((files: File[]) => {
    if (!files.length) return;
    setMessage("");
    setErrorMsg("");
    setPendingFiles((current) => {
      const remaining = Math.max(0, 25 - current.length);
      return [
        ...current,
        ...files.slice(0, remaining).map((file) => ({
          id: `${file.name}-${file.lastModified}-${Math.random().toString(36).slice(2)}`,
          file,
          previewUrl: URL.createObjectURL(file),
          progress: 0,
          status: "ready" as const,
        })),
      ];
    });
  }, []);

  const loadSample = async (assetPath: string, filename: string) => {
    try {
      const res = await fetch(assetPath);
      const blob = res.ok ? await res.blob() : new Blob(["sample"], { type: "image/png" });
      onDrop([new File([blob], filename, { type: blob.type || "image/png" })]);
    } catch {
      onDrop([new File([new Blob(["sample"], { type: "image/png" })], filename, { type: "image/png" })]);
    }
  };

  const dropzone = useDropzone({
    onDrop,
    onDropRejected: (rejections) =>
      setErrorMsg(
        `${rejections.length} file${rejections.length === 1 ? " was" : "s were"} rejected. Check type (PDF/JPG/PNG/TIFF), 20 MB limit, or 25-file batch cap.`,
      ),
    multiple: true,
    maxFiles: 25,
    maxSize: 20 * 1024 * 1024,
    disabled: uploading,
    accept: {
      "application/pdf": [".pdf"],
      "image/jpeg": [".jpg", ".jpeg"],
      "image/png": [".png"],
      "image/tiff": [".tif", ".tiff"],
    },
  });

  const removePending = (id: string) => {
    setPendingFiles((current) => {
      const item = current.find((c) => c.id === id);
      if (item) URL.revokeObjectURL(item.previewUrl);
      return current.filter((c) => c.id !== id);
    });
  };

  const attachInvoiceLink = useCallback(async (docId: string) => {
    try {
      const invoice = await apiClient.get<Invoice>(`/documents/${docId}/invoice`);
      setQueue((prev) =>
        prev.map((q) => (q.id === docId ? { ...q, status: "completed", invoiceId: invoice.data.id } : q)),
      );
      window.dispatchEvent(new Event("ap-data-changed"));
    } catch {
      /* projection may still be committing */
    }
  }, []);

  // Subscribe to Server-Sent Events in live mode (instant stage transitions)
  useEffect(() => {
    if (getDataMode().mode !== "live") return;
    queue.forEach((item) => {
      if (
        ["completed", "failed"].includes(item.status) ||
        streamsRef.current.has(item.id)
      ) {
        return;
      }
      const es = new EventSource(`${API_BASE_URL}/api/v1/documents/${item.id}/events`);
      streamsRef.current.set(item.id, es);
      es.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data) as { status: string };
          setQueue((prev) =>
            prev.map((q) => (q.id === item.id ? { ...q, status: payload.status } : q)),
          );
          if (payload.status === "completed") {
            es.close();
            streamsRef.current.delete(item.id);
            void attachInvoiceLink(item.id);
          } else if (payload.status === "failed") {
            es.close();
            streamsRef.current.delete(item.id);
          }
        } catch {
          /* ignore malformed event */
        }
      };
      es.onerror = () => {
        es.close();
        streamsRef.current.delete(item.id);
      };
    });
  }, [queue, attachInvoiceLink]);

  useEffect(() => {
    const map = streamsRef.current;
    return () => {
      map.forEach((es) => es.close());
      map.clear();
    };
  }, []);

  // Fallback polling (always drives Sandbox stage transitions & live reconnects)
  useEffect(() => {
    if (
      !queue.some(
        (item) =>
          ["pending", "preprocessing", "ocr", "extracting", "validating"].includes(item.status) ||
          (item.status === "completed" && !item.invoiceId),
      )
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void Promise.all(
        queue.map(async (item) => {
          if (item.status === "failed" || (item.status === "completed" && item.invoiceId)) return item;
          try {
            const response = await apiClient.get<DocumentResponse>(`/documents/${item.id}`);
            let invoiceId = item.invoiceId;
            if (response.data.status === "completed" && !invoiceId) {
              try {
                const invoice = await apiClient.get<Invoice>(`/documents/${item.id}/invoice`);
                invoiceId = invoice.data.id;
              } catch {
                /* projection committing */
              }
            }
            return { ...item, status: response.data.status, invoiceId };
          } catch {
            return item;
          }
        }),
      ).then(setQueue);
    }, isSandbox ? 500 : 2000);
    return () => window.clearInterval(timer);
  }, [queue, isSandbox]);

  const uploadSelectedFiles = async () => {
    const candidates = pendingFiles.filter((i) => i.status === "ready" || i.status === "error");
    if (!candidates.length) return;
    setUploading(true);
    setMessage("");
    setErrorMsg("");
    const uploaded: { candidate: PendingUpload; document: DocumentUploadResponse }[] = [];
    await Promise.all(
      candidates.map(async (candidate) => {
        setPendingFiles((curr) =>
          curr.map((i) => (i.id === candidate.id ? { ...i, status: "uploading", progress: 5 } : i)),
        );
        try {
          const document = await uploadDocument(candidate.file, (progress) => {
            setPendingFiles((curr) =>
              curr.map((i) => (i.id === candidate.id ? { ...i, progress } : i)),
            );
          });
          uploaded.push({ candidate, document });
        } catch (err) {
          const detail = getApiErrorMessage(err, "Upload failed");
          setPendingFiles((curr) =>
            curr.map((i) => (i.id === candidate.id ? { ...i, status: "error", error: detail } : i)),
          );
        }
      }),
    );
    uploaded.forEach(({ candidate }) => URL.revokeObjectURL(candidate.previewUrl));
    setPendingFiles((curr) => curr.filter((i) => !uploaded.some((u) => u.candidate.id === i.id)));
    setQueue((curr) => [
      ...uploaded.map(({ candidate, document }) => ({
        id: document.document_id,
        name: candidate.file.name,
        status: document.status,
      })),
      ...curr,
    ]);
    if (uploaded.length) {
      window.dispatchEvent(new Event("ap-data-changed"));
      setMessage(
        `${uploaded.length} invoice${uploaded.length === 1 ? "" : "s"} queued into the extraction pipeline.`,
      );
    }
    setUploading(false);
  };

  return (
    <>
      <PageHeader
        eyebrow="Ingestion"
        title="Upload invoices into the ledger"
        description="Drop PDFs or images here. The pipeline preserves original source bytes, OpenCV preprocessing artifacts, OCR evidence, and audit state."
      />
      <InvoiceUploader dropzone={dropzone} uploading={uploading} providerLabel={providerLabel} />

      <div className="demo-upload-callout">
        <span>
          <strong>
            <Sparkles size={13} style={{ display: "inline", marginRight: 5 }} />
            Try synthetic test scenarios
          </strong>{" "}
          · Test STP auto-approval, low-confidence routing, or duplicate detection instantly.
        </span>
        <div className="sample-btn-row">
          <button
            type="button"
            className="secondary-button tiny"
            onClick={() => void loadSample("/demo-assets/sample-clean.png", "clean-invoice-sample.png")}
            disabled={uploading}
          >
            Clean (STP)
          </button>
          <button
            type="button"
            className="secondary-button tiny"
            onClick={() => void loadSample("/demo-assets/sample-noisy.jpg", "noisy-scan-invoice.jpg")}
            disabled={uploading}
          >
            Noisy scan (Review)
          </button>
          <button
            type="button"
            className="secondary-button tiny"
            onClick={() => void loadSample("/demo-assets/sample-duplicate.png", "dup-INV-2026-1024.png")}
            disabled={uploading}
          >
            Duplicate (Blocked)
          </button>
        </div>
      </div>

      {pendingFiles.length > 0 && (
        <section className="panel selected-upload-panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">Before processing</span>
              <h2>Selected invoices</h2>
            </div>
            <span className="muted-text">{pendingFiles.length}/25 files</span>
          </div>
          <div className="selected-files">
            {pendingFiles.map((item) => (
              <div className="selected-file" key={item.id}>
                <div className="selected-thumb">
                  {item.file.type.startsWith("image/") ? (
                    <img src={item.previewUrl} alt="Invoice preview" />
                  ) : (
                    <Files size={22} />
                  )}
                </div>
                <div className="selected-file-main">
                  <strong>{item.file.name}</strong>
                  <small>
                    {formatFileSize(item.file.size)} ·{" "}
                    {item.status === "error"
                      ? item.error
                      : item.status === "uploading"
                        ? `Uploading ${item.progress}%`
                        : "Ready to upload"}
                  </small>
                  {item.status === "uploading" && (
                    <div className="upload-progress">
                      <i style={{ width: `${item.progress}%` }} />
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="icon-button tiny-icon"
                  aria-label={`Remove ${item.file.name}`}
                  disabled={item.status === "uploading"}
                  onClick={() => removePending(item.id)}
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <div className="selected-upload-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() => pendingFiles.forEach((i) => removePending(i.id))}
              disabled={uploading}
            >
              Remove all
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => void uploadSelectedFiles()}
              disabled={uploading}
            >
              <FileUp size={15} /> Upload {pendingFiles.length} file
              {pendingFiles.length === 1 ? "" : "s"}
            </button>
          </div>
        </section>
      )}

      {errorMsg && <div className="notice error">{errorMsg}</div>}
      {message && (
        <div className="notice success">
          <Check size={16} />
          {message}
        </div>
      )}

      <section className="panel upload-queue">
        <div className="panel-heading">
          <div>
            <span className="eyebrow">{isSandbox ? "Simulated queue" : "Live SSE queue"}</span>
            <h2>Processing activity</h2>
          </div>
          <span className="muted-text">{queue.length} documents</span>
        </div>
        {queue.length === 0 ? (
          <EmptyState
            icon={Files}
            title="Nothing waiting"
            body="Uploaded files display their stage progression and direct review link here."
          />
        ) : (
          <div className="queue-list">
            {queue.map((item) => {
              const stepIdx = PIPELINE_STEPS.indexOf(item.status);
              return (
                <div className="queue-item-wrap" key={item.id}>
                  <div className="queue-item">
                    <span className="file-icon">
                      <Files size={17} />
                    </span>
                    <div>
                      <strong>{item.name}</strong>
                      <small>
                        {item.id.slice(0, 10)} · {item.status}
                      </small>
                    </div>
                    <span className={`queue-status ${item.status}`}>
                      {["pending", "preprocessing", "ocr", "extracting", "validating"].includes(
                        item.status,
                      ) && <Loader2 size={13} className="spin" />}
                      {item.status === "completed"
                        ? "Ready"
                        : item.status === "failed"
                          ? "Failed"
                          : item.status}
                    </span>
                    {item.invoiceId ? (
                      <Link className="secondary-button tiny" to={`/invoices/${item.invoiceId}`}>
                        Review <ArrowRight size={13} />
                      </Link>
                    ) : (
                      <span className="muted-text">Waiting</span>
                    )}
                  </div>
                  <div className="stage-stepper">
                    {PIPELINE_STEPS.map((stage, idx) => (
                      <span
                        key={stage}
                        className={`stage-pill ${idx <= stepIdx ? "done" : ""} ${item.status === stage ? "current" : ""}`}
                      >
                        {stage}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
