# Invoice Intelligence — Interview Prep & Project Framing

This guide prepares you to walk through **Invoice Intelligence** calmly, credibly, and convincingly in **AI Product / APM / Business Systems** interviews as an independent end-to-end portfolio project.

---

## 1. Your 60-Second Story

> *"I built **Invoice Intelligence** as a full-stack accounts-payable automation console on 100% synthetic Indian GST invoices. Rather than sending every PDF straight to a multimodal LLM, it demonstrates the product trade-offs that matter in real finance ops: a deterministic rules-first pipeline with confidence-gated AI escalation, explainable risk scoring, vendor KYC controls, mandatory override rationales in an immutable audit log, and a reproducible 40-invoice benchmark."*

Why interviewers respect this framing:
- **Demonstrates real PM instincts** — workflow mapping, failure modes, auditability, cost/latency trade-offs, and measurable iteration.
- **Concrete & inspectable** — reviewers can toggle STP confidence gates, inspect risk flags, and test the exception queue live.
- **Resilient deployment** — if the Render free-tier backend is asleep on first load, the Vercel frontend serves an Interactive Sandbox immediately while waking the live API in the background.

---

## 2. Portfolio Summary Bullets

- Built **Invoice Intelligence**, a full-stack accounts-payable automation platform with a **human-in-the-loop (HITL) exception-routing pipeline** separating clean straight-through invoices from low-confidence, duplicate, and mismatch cases.
- Implemented **confidence-scoring gates, checksum/arithmetic validations, and SHA-256 duplicate heuristics**, achieving **100% control recall (3/3 duplicates, 2/2 arithmetic errors)** and improving deterministic 11-field macro F1 from **72.7% → 100%** on a 40-invoice synthetic GST benchmark (rules layer).
- Added **vendor onboarding KYC gates (`Pending → Verified / Blocked`), two-/three-way PO matching, deterministic risk scoring, and immutable override audit logs** with an interactive policy simulator illustrating the trade-off between automation rate and risk leakage.

*(Tip: Once you run step `2b` in Docker/CI with Tesseract or on real SROIE scans, you can add the exact measured raster-OCR F1 and CER/WER numbers right alongside the rules-layer figures.)*

---

## 3. High-Probability Interview Questions & Sharp Answers

### Q1: "Why did you build this as an AP automation console?"
- **Answer:** *"Invoice intake is a classic messy enterprise workflow where accuracy, auditability, and cost trade off directly. Building the whole loop — upload, OCR, validation, risk scoring, vendor KYC, PO matching, override audit, and payments — lets you see and test how product guardrails turn raw document extraction into a safe finance system."*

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

1. **`/case-study`** — Lead with the *As-Is vs. To-Be* map, synthetic data disclosure, and the real benchmark before-vs-after story.
2. **`/policies`** — Drag the **STP confidence slider** from `65%` → `95%` and toggle *"Require verified vendor KYC"* to show the live trade-off curve.
3. **`/upload`** — Click **Noisy scan (Review)** or **Duplicate (Blocked)** and watch the 6-stage pipeline stepper route the document automatically.
4. **`/review` → `/invoices/inv-kav-771`** — Show the bank-detail change fraud signal (`+25`), toggle **Original vs. Preprocessed** + **OCR tokens**, click **Approve** to trigger the **mandatory override rationale modal**, then ask *"Any suspicious flags?"* in Ask Invoice AI.
5. **`/vendors/v-ravi`** — Show the KYC readiness checklist (`Pending KYC` blocking STP) and flip it to `Verified`.
6. **`/audit-log`** — Close on the immutable governance trail showing your exact override rationale and `predicted → corrected` edits, exportable as CSV.
