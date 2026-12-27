import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Check, ClipboardCheck, Loader2, PackageCheck, Plus, Trash2, Upload } from "lucide-react";
import {
  apiClient,
  formatDate,
  formatINR,
  getApiErrorMessage,
  type ImportResult,
  type PurchaseOrder,
} from "../lib/api-client";
import { EmptyState, ErrorState, LoadingRow, PageHeader } from "../components/ap";

type DraftLine = { description: string; quantity: string; unit_price: string };

export default function PurchaseOrdersPage() {
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [showReceiptForm, setShowReceiptForm] = useState(false);
  const [showImport, setShowImport] = useState(false);

  const [number, setNumber] = useState("");
  const [vendorName, setVendorName] = useState("");
  const [taxTotal, setTaxTotal] = useState("0");
  const [lines, setLines] = useState<DraftLine[]>([{ description: "", quantity: "1", unit_price: "0" }]);

  const [receiptOrderId, setReceiptOrderId] = useState("");
  const [receiptItemId, setReceiptItemId] = useState("");
  const [receiptNumber, setReceiptNumber] = useState("");
  const [receiptQuantity, setReceiptQuantity] = useState("1");
  const [savingReceipt, setSavingReceipt] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await apiClient.get<PurchaseOrder[]>("/purchase-orders");
      setOrders(response.data);
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to load purchase orders."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const order = orders.find((item) => item.id === receiptOrderId) || orders[0];
    if (order && order.id !== receiptOrderId) setReceiptOrderId(order.id);
    if (order && !order.items.some((item) => item.id === receiptItemId)) {
      setReceiptItemId(order.items[0]?.id || "");
    }
  }, [orders, receiptItemId, receiptOrderId]);

  const selectedOrder = orders.find((item) => item.id === receiptOrderId);

  const submitPO = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await apiClient.post("/purchase-orders", {
        number,
        vendor_name: vendorName || null,
        tax_total: Number(taxTotal),
        items: lines
          .filter((l) => l.description.trim())
          .map((l) => ({
            description: l.description,
            quantity: Number(l.quantity),
            unit_price: Number(l.unit_price),
            line_total: Number(l.quantity) * Number(l.unit_price),
          })),
      });
      setNumber("");
      setVendorName("");
      setTaxTotal("0");
      setLines([{ description: "", quantity: "1", unit_price: "0" }]);
      setShowForm(false);
      setNotice("Purchase order created.");
      void load();
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to create purchase order."));
    }
  };

  const submitReceipt = async (event: FormEvent) => {
    event.preventDefault();
    if (!receiptOrderId || !receiptItemId) return;
    setSavingReceipt(true);
    try {
      await apiClient.post(`/purchase-orders/${receiptOrderId}/receipts`, {
        purchase_order_id: receiptOrderId,
        receipt_number: receiptNumber,
        receipt_date: new Date().toISOString().slice(0, 10),
        items: [
          { purchase_order_item_id: receiptItemId, quantity_received: Number(receiptQuantity) },
        ],
      });
      setReceiptNumber("");
      setReceiptQuantity("1");
      setShowReceiptForm(false);
      setNotice("Goods receipt recorded for three-way matching.");
      void load();
    } catch (err) {
      setError(getApiErrorMessage(err, "Unable to record receipt."));
    } finally {
      setSavingReceipt(false);
    }
  };

  const handleImport = async (file?: File | null) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    try {
      const res = await apiClient.post<ImportResult>("/purchase-orders/import", form, {
        headers: { "Content-Type": "multipart/form-data" },
      });
      setNotice(`Imported ${res.data.accepted} PO row(s) (${res.data.rejected} rejected).`);
      setShowImport(false);
      void load();
    } catch (err) {
      setNotice(getApiErrorMessage(err, "PO import failed."));
    }
  };

  return (
    <>
      <PageHeader
        eyebrow="Procurement controls"
        title="Purchase orders"
        description="Create multi-line POs, import PO CSV/JSON batches, and record goods receipts for two-way and three-way invoice matching."
        action={
          <>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setShowImport((v) => !v);
                setShowForm(false);
                setShowReceiptForm(false);
              }}
            >
              <Upload size={15} /> Import
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setShowReceiptForm((v) => !v);
                setShowForm(false);
                setShowImport(false);
              }}
            >
              <ClipboardCheck size={15} /> Record receipt
            </button>
            <button
              type="button"
              className="primary-button"
              onClick={() => {
                setShowForm((v) => !v);
                setShowReceiptForm(false);
                setShowImport(false);
              }}
            >
              <Plus size={15} /> New PO
            </button>
          </>
        }
      />

      {notice && <div className="notice success">{notice}</div>}

      {showImport && (
        <div className="inline-form panel">
          <label>
            Upload PO CSV or JSON
            <input
              type="file"
              accept=".csv,.json"
              onChange={(e) => void handleImport(e.target.files?.[0])}
            />
          </label>
          <button type="button" className="secondary-button" onClick={() => setShowImport(false)}>
            Cancel
          </button>
        </div>
      )}

      {showForm && (
        <form className="panel stacked-form" onSubmit={(e) => void submitPO(e)} style={{ marginBottom: 20 }}>
          <div className="form-grid-3">
            <label>
              PO number
              <input
                required
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                placeholder="PO-2050"
              />
            </label>
            <label>
              Vendor name
              <input
                value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="ABC Technologies Pvt Ltd"
              />
            </label>
            <label>
              Tax total (INR)
              <input
                type="number"
                min="0"
                step="0.01"
                value={taxTotal}
                onChange={(e) => setTaxTotal(e.target.value)}
              />
            </label>
          </div>
          <div className="po-lines">
            {lines.map((line, idx) => (
              <div className="po-line-row" key={idx}>
                <input
                  required
                  placeholder="Line description"
                  value={line.description}
                  onChange={(e) =>
                    setLines((curr) =>
                      curr.map((c, i) => (i === idx ? { ...c, description: e.target.value } : c)),
                    )
                  }
                />
                <input
                  type="number"
                  min="1"
                  placeholder="Qty"
                  value={line.quantity}
                  onChange={(e) =>
                    setLines((curr) =>
                      curr.map((c, i) => (i === idx ? { ...c, quantity: e.target.value } : c)),
                    )
                  }
                />
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Unit price"
                  value={line.unit_price}
                  onChange={(e) =>
                    setLines((curr) =>
                      curr.map((c, i) => (i === idx ? { ...c, unit_price: e.target.value } : c)),
                    )
                  }
                />
                {lines.length > 1 && (
                  <button
                    type="button"
                    className="icon-button tiny-icon"
                    aria-label="Remove line"
                    onClick={() => setLines((curr) => curr.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="inline-form-actions">
            <button
              type="button"
              className="secondary-button tiny"
              onClick={() => setLines((curr) => [...curr, { description: "", quantity: "1", unit_price: "0" }])}
            >
              <Plus size={13} /> Add line item
            </button>
            <button type="submit" className="primary-button">
              Create PO
            </button>
            <button type="button" className="secondary-button" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {showReceiptForm && (
        <form className="panel form-grid-2" onSubmit={(e) => void submitReceipt(e)} style={{ marginBottom: 20 }}>
          <label>
            Purchase order
            <select
              required
              value={receiptOrderId}
              onChange={(e) => {
                setReceiptOrderId(e.target.value);
                setReceiptItemId(
                  orders.find((o) => o.id === e.target.value)?.items[0]?.id || "",
                );
              }}
            >
              <option value="">Select PO</option>
              {orders.map((order) => (
                <option key={order.id} value={order.id}>
                  {order.number} · {order.vendor?.name || "Unlinked vendor"}
                </option>
              ))}
            </select>
          </label>
          <label>
            PO item
            <select
              required
              value={receiptItemId}
              onChange={(e) => setReceiptItemId(e.target.value)}
            >
              {selectedOrder?.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.description} · {item.quantity} units
                </option>
              ))}
            </select>
          </label>
          <label>
            Receipt number
            <input
              required
              value={receiptNumber}
              onChange={(e) => setReceiptNumber(e.target.value)}
              placeholder="GR-2050"
            />
          </label>
          <label>
            Received quantity
            <input
              type="number"
              min="0"
              step="0.01"
              value={receiptQuantity}
              onChange={(e) => setReceiptQuantity(e.target.value)}
            />
          </label>
          <div className="inline-form-actions" style={{ gridColumn: "1 / -1" }}>
            <button type="submit" className="primary-button" disabled={savingReceipt}>
              {savingReceipt ? <Loader2 size={15} className="spin" /> : <Check size={15} />} Save
              receipt
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setShowReceiptForm(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="panel table-panel">
        {loading ? (
          <LoadingRow />
        ) : error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : orders.length ? (
          <table className="invoice-table">
            <thead>
              <tr>
                <th>PO</th>
                <th>Vendor</th>
                <th>Items</th>
                <th>Receipts</th>
                <th>Total</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <td>
                    <strong>{order.number}</strong>
                    <small>{formatDate(order.order_date)}</small>
                  </td>
                  <td>{order.vendor?.name || "Unlinked vendor"}</td>
                  <td>{order.items.length}</td>
                  <td>{order.receipts?.length || 0}</td>
                  <td className="money-cell">{formatINR(order.total)}</td>
                  <td>
                    <span className="status-pill status-approved">
                      <i />
                      {order.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState
            icon={PackageCheck}
            title="No purchase orders"
            body="Create or import a PO to enable two-way and three-way matching."
          />
        )}
      </section>
    </>
  );
}
