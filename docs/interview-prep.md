# Techpanion Solutions — Interview Prep & Truthful Resume Alignment

This guide prepares you to defend **Invoice Intelligence** calmly, credibly, and convincingly in **AI Product / APM / Business Systems** interviews — without exaggerating what was built during your 2-month internship vs. rebuilt afterward as a portfolio prototype.

---

## 1. Your Honest 60-Second Story

> *"During my AI & Automation internship at Techpanion Solutions (Jun–Jul 2024), I wasn't a core backend SWE — my job was mapping accounts-payable workflows, identifying where manual invoice inspection stalled, and scoping automation rules around confidence thresholds, exception queues, duplicate checks, and vendor controls. Because I couldn't share proprietary company data or internal workflows, I later built **Invoice Intelligence** as a sanitized, working portfolio prototype on 100% synthetic Indian GST invoices. It lets you actually test the trade-offs I scoped: toggling STP confidence gates, seeing why rules-first + gated AI beats sending every PDF to an LLM, enforcing mandatory override rationales in an immutable audit log, and inspecting a reproducible 40-invoice benchmark."*

Why interviewers respect this framing:
- **Zero defensiveness or overclaiming** — clearly separates internship scope from the post-internship prototype.
- **Demonstrates real PM instincts** — workflow mapping, failure modes, auditability, cost/latency trade-offs, and measurable iteration.
- **Live & reliable** — even if Render free-tier sleeps, the Vercel site instantly serves the Interactive Sandbox with zero spinners.

---

## 2. Updated Truthful Resume Bullets

Replace unverified percentages on your resume with defensible wording backed directly by what you scoped and built (pick Option A for strict accuracy, or Option B after you run the raster OCR/SROIE benchmark inside Docker/CI):

### Option A — Strictly Defensible Today (Recommended)
**Techpanion Solutions | AI and Automation Intern** *(Remote · June 2024 – July 2024)*
- Mapped end-to-end accounts payable intake workflows and designed a **human-in-the-loop (HITL) exception-routing blueprint** separating clean straight-through invoices from low-confidence, duplicate, and mismatch cases to reduce manual inspection load.
- Defined **confidence-scoring gates, checksum/arithmetic validations, and SHA-256 duplicate heuristics**; validated the framework via a sanitized portfolio prototype achieving **100% control recall (3/3 duplicates, 2/2 arithmetic errors)** and improving deterministic 11-field macro F1 from **72.7% → 100%** on a 40-invoice synthetic GST test suite (rules layer).
- Scoped **vendor onboarding KYC gates (`Pending → Verified / Blocked`), two-/three-way PO matching, deterministic risk scoring, and immutable override audit controls** while documenting trade-offs between automation rate and risk leakage.

*(Tip: Once you run step `2b` in Docker/CI with Tesseract or on real SROIE scans, you can add the exact measured raster-OCR F1 and CER/WER numbers right alongside the rules-layer figures.)*

---

## 3. High-Probability Interview Questions & Sharp Answers

### Q1: "Did you actually build and deploy this during a 2-month internship?"
- **Answer:** Be direct. *"No — at Techpanion I mapped the AP workflow, bottlenecks, and control requirements. Afterward I built this sanitized working prototype on synthetic Indian GST invoices to make the product logic testable and inspectable in interviews."*

### Q2: "How did you arrive at your confidence threshold (90%) and time-savings model?"
- **Answer:** Point to the **Automation Policies & STP Simulator** (`/policies`) and **Case Study** (`/case-study`). *"Rather than guessing a single magic number, I built a threshold-sweep simulator from `0.50` to `0.95`. Raising the threshold cuts risk leakage to zero but pushes more invoices to reviewers. On top of confidence, we gate STP behind verified vendor KYC, an amount cap (default ₹50k), zero blocking validation errors, and optional PO matching. Our modeled time-saving formula is explicitly transparent (`180s` manual baseline vs. `20s` STP spot-audit and `95s` assisted exception review)."*

### Q3: "Why not just send every invoice PDF straight to GPT-4o / Gemini Vision?"
- **Answer:**
  1. **Cost & latency:** Most digital PDFs already have an embedded text layer; OCR/rules run in milliseconds at zero inference cost.
  2. **Auditability & determinism:** Finance teams need predictable arithmetic checks, GSTIN checksums, and explainable risk scores (`+40` duplicate, `+25` bank change, `+20` GSTIN mismatch), not non-deterministic LLM guesses.
  3. **Gated escalation:** We invoke Gemini Flash / Groq / Ollama **only** when required fields are missing, validations fail, or confidence falls below the trigger threshold (`65%`).

### Q4: "What failed when you actually tested your own system?"
- **Answer:** Share the exact real story from `docs/benchmarking.md`! *"When I upgraded the synthetic benchmark from a single-template smoke test to 40 multi-layout Indian GST invoices, the existing rule extractor dropped to **72.7% header F1** and **55.3% line-item cell accuracy** — `INR`-prefixed totals missed the regex, `Subtotal` bled into `Grand Total`, and HSN codes/model numbers (`24-Port`) polluted quantity extraction. That's why building realistic adversarial evals matters more than eyeballing 2 happy-path PDFs."*

### Q5: "Why keep Supabase PostgreSQL instead of MongoDB or SQLite?"
- **Answer:** *"AP data is deeply relational and transactional — vendors, POs, goods receipts, partial payments, and immutable audit logs require foreign keys, `ON DELETE CASCADE`, `Decimal` precision, and ACID consistency. We fixed N+1 queries with bulk `IN` loading (cutting list endpoints from ~200 round-trips to ≤9), added PgBouncer-safe pooling (`statement_cache_size=0`), and enabled Supabase RLS so public PostgREST keys cannot read AP tables."*

### Q6: "If you had one more month, what would you ship next?"
- **Answer:**
  1. Measure raster OCR accuracy on **real public datasets (SROIE / CORD)** and live human-timed baseline studies.
  2. Add **multi-document vendor onboarding ingestion** (PAN card, cancelled cheque, GST certificate PDF extraction) linked directly to `vendors.onboarding_status`.
  3. Add **ERP webhook connectors** (Zoho Books / Tally / NetSuite) and **real Supabase Auth with maker-checker RBAC** (reviewer ≠ approver above ₹1L).

---

## 4. 2-Minute Live Demo Flow for Interviews

1. **`/case-study`** — Lead with the *As-Is vs. To-Be* map, truthful scope disclosure, and the real benchmark before-vs-after story.
2. **`/policies`** — Drag the **STP confidence slider** from `65%` → `95%` and toggle *"Require verified vendor KYC"* to show the live trade-off curve.
3. **`/upload`** — Click **Noisy scan (Review)** or **Duplicate (Blocked)** and watch the 6-stage pipeline stepper route the document automatically.
4. **`/review` → `/invoices/inv-kav-771`** — Show the bank-detail change fraud signal (`+25`), toggle **Original vs. Preprocessed** + **OCR tokens**, click **Approve** to trigger the **mandatory override rationale modal**, then ask *"Any suspicious flags?"* in Ask Invoice AI.
5. **`/vendors/v-ravi`** — Show the KYC readiness checklist (`Pending KYC` blocking STP) and flip it to `Verified`.
6. **`/audit-log`** — Close on the immutable governance trail showing your exact override rationale and `predicted → corrected` edits, exportable as CSV.
