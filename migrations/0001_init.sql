-- Times are Unix milliseconds. Days are YYYY-MM-DD in the business's own time zone.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  checkin INTEGER NOT NULL DEFAULT 1,
  last_checkin_day TEXT,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);

CREATE TABLE login_codes (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX login_codes_email ON login_codes (email, created_at);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY, -- hash of the cookie value
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  closes_at INTEGER, -- set when the owner asks to close; data is deleted then
  created_at INTEGER NOT NULL
);

CREATE TABLE members (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, user_id)
);
CREATE INDEX members_user ON members (user_id);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('manager', 'staff')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (account_id, email)
);

CREATE TABLE businesses (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  website TEXT,
  host TEXT,
  timezone TEXT NOT NULL,
  tag_key TEXT NOT NULL UNIQUE,
  tag_seen_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX businesses_account ON businesses (account_id);

CREATE TABLE facts (
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (business_id, key)
);

CREATE TABLE agents (
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'ask' CHECK (level IN ('off', 'ask', 'easy')),
  next_run_at INTEGER NOT NULL,
  last_run_at INTEGER,
  last_result TEXT,
  last_error TEXT,
  PRIMARY KEY (business_id, agent)
);
CREATE INDEX agents_due ON agents (next_run_at);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  body TEXT NOT NULL,             -- JSON: field name to text
  target TEXT NOT NULL DEFAULT '{}', -- JSON: what the draft is about
  checks TEXT NOT NULL DEFAULT '[]', -- JSON: things that don't match the facts
  refs TEXT NOT NULL DEFAULT '{}',   -- JSON: where it was published, for undo
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN
    ('waiting', 'publishing', 'sending', 'ready', 'published', 'failed', 'rejected', 'undone')),
  dedupe_key TEXT,
  reject_reason TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  UNIQUE (business_id, dedupe_key)
);
CREATE INDEX drafts_business ON drafts (business_id, status, created_at);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  author TEXT NOT NULL,
  rating INTEGER NOT NULL,
  text TEXT NOT NULL,
  reply TEXT,
  reviewed_at INTEGER NOT NULL,
  UNIQUE (business_id, source, external_id)
);

CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  message TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'drafted', 'replied', 'closed')),
  created_at INTEGER NOT NULL
);
CREATE INDEX leads_business ON leads (business_id, created_at);
CREATE INDEX leads_status ON leads (status);

CREATE TABLE contacts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  consent INTEGER NOT NULL DEFAULT 0,
  consent_source TEXT,
  consent_at INTEGER,
  unsubscribe_token TEXT NOT NULL UNIQUE,
  last_visit_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (business_id, email)
);

-- Every yes and no a customer gave. Never edited.
CREATE TABLE consent_log (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  consent INTEGER NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE campaign_sends (
  draft_id TEXT NOT NULL REFERENCES drafts (id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts (id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'sent', 'skipped', 'failed')),
  PRIMARY KEY (draft_id, contact_id)
);

CREATE TABLE site_checks (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX site_checks_business ON site_checks (business_id, created_at);

-- From the website tag. visitor is a hash that changes every day, so nobody can be followed.
CREATE TABLE events (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  visitor TEXT NOT NULL,
  type TEXT NOT NULL,
  path TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX events_business_day ON events (business_id, day, visitor);

-- From Google and Cloudflare.
CREATE TABLE metrics (
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  metric TEXT NOT NULL,
  day TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (business_id, source, metric, day)
);

CREATE TABLE search_terms (
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  clicks INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  position REAL NOT NULL,
  previous_position REAL,
  PRIMARY KEY (business_id, term)
);

CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'meta', 'cloudflare', 'wordpress')),
  status TEXT NOT NULL CHECK (status IN ('choose', 'connected', 'signed_out')),
  label TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  secret TEXT NOT NULL, -- encrypted with APP_SECRET
  error TEXT,
  updated_at INTEGER NOT NULL,
  UNIQUE (business_id, provider)
);

CREATE TABLE oauth_states (
  id TEXT PRIMARY KEY, -- hash of the state value
  provider TEXT NOT NULL,
  user_id TEXT,
  business_id TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE usage (
  id TEXT PRIMARY KEY,
  business_id TEXT, -- kept after a business is deleted, so costs still add up
  agent TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cost_micros INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX usage_time ON usage (created_at);

CREATE TABLE activity (
  id TEXT PRIMARY KEY,
  account_id TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  business_id TEXT REFERENCES businesses (id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  problem INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX activity_time ON activity (created_at);
CREATE INDEX activity_business ON activity (business_id, created_at);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings (key, value) VALUES
  ('monthly_limit_cents', '5000'),
  ('business_limit_cents', '500'),
  ('stopped', '0');

CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL);
