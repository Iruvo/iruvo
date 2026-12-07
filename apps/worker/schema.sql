CREATE TABLE IF NOT EXISTS deals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                 -- house | try | external
  status TEXT NOT NULL,
  job_id INTEGER,
  task_type TEXT,
  task_title TEXT,
  task_summary TEXT,
  task_input TEXT,
  task_instruction TEXT,
  task_seed TEXT,
  client_idx INTEGER,
  provider_idx INTEGER,
  client_json TEXT,
  provider_json TEXT,
  evaluator_kind TEXT,
  evaluator_idx INTEGER,
  evaluator_json TEXT,
  budget_raw TEXT,
  deadline_min INTEGER,
  review_min INTEGER,
  expired_at INTEGER,
  description TEXT,
  description_hash TEXT,
  transcript_hash TEXT,
  terms_hash TEXT,
  terms_json TEXT,
  client_sig TEXT,
  provider_sig TEXT,
  rounds INTEGER DEFAULT 0,
  verdict_json TEXT,
  deliverable_json TEXT,
  deliverable_hash TEXT,
  onchain_state TEXT,
  onchain_checked_at INTEGER,
  fail_reason TEXT,
  ip_hash TEXT,
  locked_until INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS deals_created ON deals (created_at DESC);
CREATE INDEX IF NOT EXISTS deals_status ON deals (status);
CREATE INDEX IF NOT EXISTS deals_job ON deals (job_id);

CREATE TABLE IF NOT EXISTS messages (
  deal_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  round INTEGER,
  from_role TEXT,
  type TEXT,
  price TEXT,
  deadline_min INTEGER,
  review_min INTEGER,
  note TEXT,
  vendor TEXT,
  model TEXT,
  at TEXT,
  PRIMARY KEY (deal_id, seq)
);

CREATE TABLE IF NOT EXISTS txs (
  deal_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  step TEXT NOT NULL,
  hash TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (deal_id, seq)
);

CREATE TABLE IF NOT EXISTS agents (
  idx INTEGER PRIMARY KEY,
  agent_id INTEGER,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS meter (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rate (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at INTEGER
);
