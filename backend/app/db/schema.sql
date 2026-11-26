-- Portable SQL (runs on SQLite for local dev; Postgres for production with minor type changes).

CREATE TABLE IF NOT EXISTS users (
    id              TEXT PRIMARY KEY,
    email           TEXT NOT NULL UNIQUE,
    push_token      TEXT,
    created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- One row per connected mailbox. Tokens must be encrypted at rest (KMS) in production.
CREATE TABLE IF NOT EXISTS mail_accounts (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id),
    provider        TEXT NOT NULL,              -- 'gmail' | 'outlook' | 'forwarding'
    address         TEXT NOT NULL,
    refresh_token   TEXT,                       -- encrypted
    history_id      TEXT,                       -- Gmail incremental-sync cursor
    last_synced_at  TEXT
);

-- Every message we looked at, so re-syncs are idempotent and failures retryable.
CREATE TABLE IF NOT EXISTS messages (
    message_id      TEXT NOT NULL,
    user_id         TEXT NOT NULL REFERENCES users(id),
    received_at     TEXT NOT NULL,
    sender          TEXT,
    subject         TEXT,
    stage           TEXT NOT NULL,              -- 'skipped' | 'extracted' | 'failed'
    reason          TEXT,                       -- prefilter reason or error
    extraction_json TEXT,                       -- raw AI output (audit + re-processing)
    PRIMARY KEY (user_id, message_id)
);

-- Original files (invoice PDFs, photos). Bytes live in object storage; this is the index.
CREATE TABLE IF NOT EXISTS documents (
    id              TEXT PRIMARY KEY,
    user_id         TEXT NOT NULL REFERENCES users(id),
    message_id      TEXT,
    filename        TEXT NOT NULL,
    mime_type       TEXT NOT NULL,
    storage_path    TEXT NOT NULL,
    sha256          TEXT NOT NULL,
    locked          INTEGER NOT NULL DEFAULT 0  -- password-protected PDF
);

CREATE TABLE IF NOT EXISTS orders (
    user_id         TEXT NOT NULL REFERENCES users(id),
    order_key       TEXT NOT NULL,
    merchant        TEXT,
    order_id        TEXT,
    invoice_number  TEXT,
    order_date      TEXT,
    invoice_date    TEXT,
    delivery_date   TEXT,
    status          TEXT NOT NULL,
    source_message_ids TEXT NOT NULL,           -- JSON array
    PRIMARY KEY (user_id, order_key)
);

-- The list the user sees.
CREATE TABLE IF NOT EXISTS products (
    user_id         TEXT NOT NULL REFERENCES users(id),
    product_key     TEXT NOT NULL,              -- order_key + '/' + item key
    order_key       TEXT NOT NULL,
    name            TEXT NOT NULL,
    brand           TEXT,
    model_number    TEXT,
    category        TEXT NOT NULL,
    serial_number   TEXT,
    price           REAL,
    currency        TEXT,
    purchase_date   TEXT,                       -- warranty start
    purchase_date_basis TEXT,                   -- invoice_date | delivery_date | order_date
    warranty_end    TEXT,                       -- standard component end (denormalised for sorting)
    return_deadline TEXT,
    return_source   TEXT,
    needs_review    INTEGER NOT NULL DEFAULT 0,
    review_reasons  TEXT,                       -- JSON array
    user_locked     INTEGER NOT NULL DEFAULT 0, -- user edited/confirmed: pipeline must not overwrite
    PRIMARY KEY (user_id, product_key)
);

CREATE TABLE IF NOT EXISTS warranty_components (
    user_id         TEXT NOT NULL,
    product_key     TEXT NOT NULL,
    name            TEXT NOT NULL,              -- standard | compressor | panel | ...
    months          INTEGER NOT NULL,
    start_date      TEXT NOT NULL,
    end_date        TEXT NOT NULL,
    source          TEXT NOT NULL,              -- document | knowledge_base | ai_estimate | user
    confidence      REAL NOT NULL,
    PRIMARY KEY (user_id, product_key, name)
);

-- Cache so the AI warranty estimate runs once per brand+model, not once per user.
CREATE TABLE IF NOT EXISTS warranty_estimates (
    lookup_key      TEXT PRIMARY KEY,           -- category|brand|model
    estimate_json   TEXT NOT NULL
);

-- Idempotency for notifications: one row per (product, kind, offset).
CREATE TABLE IF NOT EXISTS reminders_sent (
    user_id         TEXT NOT NULL,
    product_key     TEXT NOT NULL,
    kind            TEXT NOT NULL,              -- 'warranty:<component>' | 'return'
    days_before     INTEGER NOT NULL,
    sent_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, product_key, kind, days_before)
);
