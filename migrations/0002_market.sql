-- Local searches, AI answers and competitors.

ALTER TABLE businesses ADD COLUMN searches_set INTEGER NOT NULL DEFAULT 0; -- 1 once searches were suggested or edited
ALTER TABLE businesses ADD COLUMN market_at INTEGER NOT NULL DEFAULT 0;    -- when to ask AI and look at competitors next
ALTER TABLE businesses ADD COLUMN place_id TEXT;

CREATE TABLE tracked_searches (
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, term)
);

-- From Search Console. A day without a row means the site wasn't shown.
CREATE TABLE search_days (
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  day TEXT NOT NULL,
  clicks INTEGER NOT NULL,
  impressions INTEGER NOT NULL,
  position REAL NOT NULL,
  PRIMARY KEY (business_id, term, day)
);

CREATE TABLE ai_answers (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  answer TEXT NOT NULL,
  sources TEXT NOT NULL, -- JSON: title and url of each page the answer used
  named INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX ai_answers_business ON ai_answers (business_id, created_at);

CREATE TABLE competitors (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  website TEXT NOT NULL,
  host TEXT NOT NULL,
  place_id TEXT,
  result TEXT,          -- JSON: score, what's missing and page titles
  problem TEXT,
  checked_at INTEGER,
  hidden INTEGER NOT NULL DEFAULT 0, -- 1 when the owner removed it, so it isn't suggested again
  UNIQUE (business_id, host)
);
