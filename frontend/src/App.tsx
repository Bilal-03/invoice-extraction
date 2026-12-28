import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  ClipboardCheck,
  History,
  LayoutDashboard,
  PackageCheck,
  PanelLeft,
  Plus,
  ReceiptIndianRupee,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Store,
  UploadCloud,
  WalletCards,
  X,
} from "lucide-react";
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import {
  apiClient,
  getDataMode,
  probeLiveApi,
  resetSandboxData,
  setDataMode,
  subscribeDataMode,
  type DataMode,
  type DataModeState,
  type ProviderStatus,
} from "./lib/api-client";
import { Input } from "./components/ui/input";
import {
  AnalyticsPage,
  AuditLogPage,
  CaseStudyPage,
  DashboardPage,
  InvoiceDetailsPage,
  InvoicesPage,
  PaymentsPage,
  PoliciesPage,
  PurchaseOrdersPage,
  ReviewQueuePage,
  UploadPage,
  VendorDetailPage,
  VendorsPage,
} from "./pages";

const navGroups = [
  {
    label: "Operations",
    items: [
      { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { to: "/upload", label: "Upload invoices", icon: UploadCloud },
      { to: "/invoices", label: "Invoices", icon: ReceiptIndianRupee },
      { to: "/review", label: "Review queue", icon: ClipboardCheck, showBadge: true },
    ],
  },
  {
    label: "Controls",
    items: [
      { to: "/vendors", label: "Vendors", icon: Store },
      { to: "/purchase-orders", label: "Purchase orders", icon: PackageCheck },
      { to: "/payments", label: "Payments", icon: WalletCards },
      { to: "/policies", label: "Automation policies", icon: SlidersHorizontal },
      { to: "/audit-log", label: "Audit log", icon: History },
    ],
  },
  {
    label: "Insights",
    items: [
      { to: "/analytics", label: "Analytics", icon: BarChart3 },
      { to: "/case-study", label: "Case study & metrics", icon: BookOpenCheck },
    ],
  },
];

export default function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<Navigate to="/dashboard" replace />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/upload" element={<UploadPage />} />
        <Route path="/invoices" element={<InvoicesPage />} />
        <Route path="/invoices/:invoiceId" element={<InvoiceDetailsPage />} />
        <Route path="/review" element={<ReviewQueuePage />} />
        <Route path="/vendors" element={<VendorsPage />} />
        <Route path="/vendors/:vendorId" element={<VendorDetailPage />} />
        <Route path="/purchase-orders" element={<PurchaseOrdersPage />} />
        <Route path="/payments" element={<PaymentsPage />} />
        <Route path="/policies" element={<PoliciesPage />} />
        <Route path="/audit-log" element={<AuditLogPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/case-study" element={<CaseStudyPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [provider, setProvider] = useState<ProviderStatus | null>(null);
  const [reviewCount, setReviewCount] = useState<number>(0);
  const [modeState, setModeState] = useState<DataModeState>(getDataMode());
  const [probing, setProbing] = useState(false);
  const [resetVersion, setResetVersion] = useState(0);
  const lastFetchedModeRef = useRef<DataMode | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

  const refreshBadge = useCallback(() => {
    void apiClient
      .get<{ count: number }>("/review-count")
      .then((res) => setReviewCount(res.data.count))
      .catch(() => undefined);
  }, []);

  // Scroll to top on every sidebar/route navigation so sticky topbar never clips <h1>
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [location.pathname]);

  // Single boot probe + mode subscription (no double-fetch per mount)
  useEffect(() => {
    let active = true;
    const loadShellMeta = (mode: DataMode) => {
      if (!active || lastFetchedModeRef.current === mode) return;
      lastFetchedModeRef.current = mode;
      void apiClient
        .get<ProviderStatus>("/provider/status")
        .then((res) => {
          if (active) setProvider(res.data);
        })
        .catch(() => undefined);
      refreshBadge();
    };

    const unsubscribe = subscribeDataMode((mode, reason, liveReady) => {
      setModeState({ mode, reason, liveReady });
      loadShellMeta(mode);
    });

    void probeLiveApi().then((mode) => {
      loadShellMeta(mode);
    });

    const onDataChanged = () => refreshBadge();
    window.addEventListener("ap-data-changed", onDataChanged);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("ap-data-changed", onDataChanged);
    };
  }, [refreshBadge]);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen]);

  const retryLive = async () => {
    if (modeState.liveReady) {
      setDataMode("live", null);
      return;
    }
    setProbing(true);
    try {
      await probeLiveApi(true);
    } finally {
      setProbing(false);
    }
  };

  const handleResetSandbox = () => {
    resetSandboxData();
    setResetVersion((v) => v + 1);
    refreshBadge();
  };

  const isWaking = modeState.mode === "sandbox" && modeState.reason === "waking" && !modeState.liveReady;
  const isLiveReady = modeState.mode === "sandbox" && modeState.liveReady;

  return (
    <div className="app-shell">
      {sidebarOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close navigation menu"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="brand-lockup">
          <img
            className="brand-mark"
            src="/brand/invoice-intelligence-mark.svg"
            alt=""
            aria-hidden="true"
          />
          <div>
            <strong>Invoice Intelligence</strong>
            <span>AP automation prototype</span>
          </div>
          <button
            type="button"
            className="icon-button mobile-drawer-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>
        <nav className="nav-list">
          {navGroups.map((group) => (
            <div key={group.label} className="nav-group">
              <div className="sidebar-label">{group.label}</div>
              {group.items.map(({ to, label, icon: Icon, showBadge }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setSidebarOpen(false)}
                  className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
                >
                  <Icon size={17} strokeWidth={1.8} />
                  <span>{label}</span>
                  {showBadge && reviewCount > 0 && (
                    <span className="nav-count" aria-label={`${reviewCount} items needing review`}>
                      {reviewCount}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <button
            type="button"
            className={`environment-tag mode-pill mobile-mode-toggle ${modeState.mode}`}
            onClick={() => {
              setSidebarOpen(false);
              if (modeState.mode === "live") setDataMode("sandbox", "manual");
              else void retryLive();
            }}
          >
            <i />{" "}
            {modeState.mode === "live"
              ? "Live API · Switch to Sandbox"
              : isLiveReady
                ? "Sandbox · Switch to Live API"
                : isWaking
                  ? "Sandbox · Waking Live API…"
                  : "Sandbox · Retry Live API"}
          </button>
          <div className="provider-card">
            <span className={`live-dot ${provider?.available ? "available" : ""}`} />
            <div>
              <strong>{provider?.active_provider || "Deterministic OCR + rules"}</strong>
              <small>{provider?.message || "Free-tier AI optional · synthetic data"}</small>
            </div>
          </div>
          <div className="workspace-user">
            <span className="avatar">BC</span>
            <div>
              <strong>AP Workspace</strong>
              <small>Portfolio project · v2</small>
            </div>
          </div>
        </div>
      </aside>
      <main className="main-area">
        <header className="topbar">
          <button
            type="button"
            className="icon-button mobile-menu"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label="Toggle navigation"
          >
            <PanelLeft size={19} />
          </button>
          <div className="topbar-search">
            <Search size={16} />
            <Input
              className="topbar-input"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && search.trim()) {
                  navigate(`/invoices?search=${encodeURIComponent(search.trim())}`);
                }
              }}
              placeholder="Search invoices, vendors, GSTINs…"
            />
            <kbd>⌘ K</kbd>
          </div>
          <div className="topbar-actions">
            <button
              type="button"
              className={`environment-tag mode-pill ${modeState.mode}`}
              onClick={() =>
                modeState.mode === "live" ? setDataMode("sandbox", "manual") : void retryLive()
              }
              title="Switch between Live API and Interactive Sandbox"
            >
              <i />{" "}
              {modeState.mode === "live"
                ? "Live API"
                : isLiveReady
                  ? "Live ready · Switch"
                  : isWaking
                    ? "Sandbox · Waking"
                    : "Interactive Sandbox"}
            </button>
            <Link
              className="primary-button compact"
              to="/upload"
              aria-label="Upload new invoice"
            >
              <Plus size={15} /> <span>New invoice</span>
            </Link>
          </div>
        </header>

        {modeState.mode === "sandbox" && (
          <div className={`mode-banner ${isLiveReady ? "live-ready" : ""}`} role="status">
            <span>
              <strong>{isLiveReady ? "Live backend is ready" : "Interactive Sandbox"}</strong> ·{" "}
              {isLiveReady
                ? "Your current sandbox view is intact — switch over to live data whenever you're ready."
                : modeState.reason === "waking"
                  ? "Waking live backend (free-tier cold start takes ~35–60s) — showing synthetic data meanwhile."
                  : modeState.reason === "unreachable"
                    ? "Live backend could not be reached — switched cleanly to synthetic data persisted in your browser."
                    : "Running on synthetic Indian GST invoices persisted in your browser."}
            </span>
            <div className="mode-banner-actions">
              {modeState.reason !== "forced" && (
                <button
                  type="button"
                  className="secondary-button tiny"
                  onClick={() => void retryLive()}
                  disabled={probing || isWaking}
                >
                  <RefreshCw size={12} className={probing || isWaking ? "spin" : ""} />{" "}
                  {isLiveReady ? "Switch to live" : isWaking ? "Waking…" : "Retry live"}
                </button>
              )}
              <button
                type="button"
                className="secondary-button tiny"
                onClick={handleResetSandbox}
              >
                <RotateCcw size={12} /> Reset data
              </button>
            </div>
          </div>
        )}

        <div className="page-wrap">
          <Outlet key={`${modeState.mode}-${resetVersion}`} context={{ provider }} />
        </div>
      </main>
    </div>
  );
}

function NotFound() {
  return (
    <div className="empty-state page-empty">
      <AlertTriangle size={28} />
      <h3>Page not found</h3>
      <p>That AP workspace route does not exist.</p>
      <Link className="primary-button" to="/dashboard">
        Back to dashboard
      </Link>
    </div>
  );
}
