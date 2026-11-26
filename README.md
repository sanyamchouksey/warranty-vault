# Warranty Vault

Finds your purchase bills in Gmail, keeps every product in one list with its purchase date
and warranty, and reminds you **30 and 7 days before a warranty ends** and **before a return
window closes**.

There are two parts:

| Part | What it is | AI |
|---|---|---|
| `web/` | **The app that's live now.** A static site on GitHub Pages. Reads Gmail and PDF bills in the browser with rules, you confirm each warranty. | None |
| `backend/` | The Claude extraction pipeline for later (FastAPI + Python). | Claude, once an API key is added |

## The web app (`web/`)

Everything runs in the browser. Bills, dates and settings stay in that browser
(localStorage + IndexedDB); nothing is sent to a server.

```
Gmail search (shop domains + invoice/order/delivered subjects, no Promotions)
  → read each email + PDF attachments in the browser (pdf.js)
  → rules: doc type, shop, order no., invoice/order/delivery dates, items, printed warranty, return-by
  → merge the 3–5 emails of one order by shop + order number
  → purchase date = invoice > delivery > order
  → Confirm screen: you pick the warranty length (pre-filled when the bill prints it)
  → reminders: calendar file (.ics) with alerts, plus browser notifications
```

| File | Does |
|---|---|
| `web/js/parser.js` | Rule-based reader: dates (Indian day-first), shops, order/invoice numbers, items, warranty wording |
| `web/js/model.js` | Merges emails into orders → products, statuses, reminders, calendar export |
| `web/js/gmail.js` | Google sign-in (read-only) and Gmail fetch, in the browser |
| `web/js/pdftext.js` | PDF → text lines with pdf.js; password-protected PDFs |
| `web/js/store.js` | localStorage state, IndexedDB bill files |
| `web/js/app.js` | Screens: Overview, Find bills, Confirm, My products, Reminders |
| `web/css/base.css` | sort.money house stylesheet, unchanged |
| `web/tests/` | `npm test`: parser and model tests on made-up emails and PDFs |

### Run locally

```bash
npm test
npm start            # http://localhost:5173
```

### Deploy

Every push to `main` runs the tests and publishes `web/` to GitHub Pages
(`.github/workflows/pages.yml`).

### Connect Gmail (one-time)

1. console.cloud.google.com → new project → enable the **Gmail API**.
2. OAuth consent screen → External → add scope `https://www.googleapis.com/auth/gmail.readonly` → add your Google account under Test users.
3. Credentials → Create OAuth client ID → **Web application** → Authorised JavaScript origins: the site's origin (e.g. `https://<user>.github.io`) and `http://localhost:5173` for local testing.
4. Put the client ID in `web/config.js` (it is public, not a secret), or paste it in the app under Reminders → Gmail setup.

While the app is in Google's "Testing" mode, up to 100 listed test users can connect.
Opening it to everyone needs Google's OAuth verification for the restricted Gmail scope.

## Adding Claude later (`backend/`)

The rules in `web/js/parser.js` give each document a `confidence`. The plan is to send only
low-confidence documents (scanned bills, unusual shops) to `backend/app/pipeline/extractor.py`,
which uses Claude with structured outputs. See `backend/` and `docs/workflow.html`.

```bash
cd backend && python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # add ANTHROPIC_API_KEY
pytest -q
python scripts/try_invoices.py samples/        # live run on your own .eml / .pdf files
```

## Before a wider launch

- Warranty and return periods in `backend/app/knowledge/*.yaml` and `MERCHANTS` in `parser.js` are starting values; shops change them.
- Gmail's read-only scope is "restricted": public use needs Google verification and a yearly security assessment.
