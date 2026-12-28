import type { BusinessType } from "../shared/catalog";

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  EMAIL?: { send(message: Record<string, unknown>): Promise<unknown> };
  APP_NAME: string;
  /** The address people visit, such as https://app.example.com. Links in emails need it. */
  APP_URL?: string;
  /** Encrypts saved sign-ins and signs codes. Changing it signs everyone out and drops connections. */
  APP_SECRET?: string;
  /** Comma separated. These people see the admin screen. */
  ADMIN_EMAILS?: string;
  /**
   * Keeps a test version private. People sign in with this passcode instead of an emailed code, and only
   * people in ADMIN_EMAILS, or already on a team, get in. 16 characters or more.
   */
  PRIVATE_PASSCODE?: string;
  ANTHROPIC_API_KEY?: string;
  ANTHROPIC_MODEL: string;
  EMAIL_FROM?: string;
  RESEND_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Optional. Shows star ratings next to competitors. */
  GOOGLE_PLACES_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_GRAPH_VERSION: string;
  /** Local use only: shows sign-in codes on screen and lets the site check read localhost. */
  DEV_MODE?: string;
  /** Local use only: one address standing in for every outside service. */
  FAKE_SERVICES?: string;
};

export type Business = {
  id: string;
  account_id: string;
  name: string;
  type: BusinessType;
  website: string | null;
  host: string | null;
  timezone: string;
  tag_key: string;
  tag_seen_at: number | null;
  created_at: number;
};

export type Draft = {
  id: string;
  business_id: string;
  agent: string;
  kind: string;
  title: string;
  reason: string;
  body: string;
  target: string;
  checks: string;
  refs: string;
  status: string;
  error: string | null;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
  reject_reason: string | null;
};

/** An error whose message is written for the owner and safe to show. */
export class UserError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502 | 503 = 400) {
    super(message);
  }
}
