# MarketingOS

Marketing agents for local business owners. Six agents read the website, reviews and numbers, then draft the work: review replies, posts, new pages, email answers and come-back emails. The owner approves from a phone, and nothing goes public before that.

## Try it on your computer

You need Node 22 or newer.

```sh
npm install
npm run dev
```

Open http://localhost:8787 and check the sample website, `localhost:8790`. Sign-in codes show on screen. Google, Facebook, Claude and email are stand-ins (`scripts/fakes.mjs`), so nothing real is sent and drafts are fixed samples. Sign in as `admin@example.com` to see the admin screen.

To see real drafts, put your own `ANTHROPIC_API_KEY` in `.dev.vars` and remove the `FAKE_SERVICES` line. Google, Facebook and email then need real keys too.

```sh
npm run typecheck
npm test
```

## Put it online

It runs as one Cloudflare Worker with a D1 database.

1. Sign in and create the database: `npx wrangler login`, then `npx wrangler d1 create marketingos`.
2. Put the `database_id` it prints in the `d1_databases` entry in `wrangler.jsonc`.
3. Run `npm run deploy`. It builds the app, updates the database and publishes.
4. Add each setting below with `npx wrangler secret put NAME`.

| Setting | Needed for | Where it comes from |
| --- | --- | --- |
| `APP_SECRET` | Everything | A random value: `openssl rand -base64 48`. Keep it. Changing it breaks saved connections. |
| `APP_URL` | Customer emails, the morning email | The address people visit, such as `https://app.example.com` |
| `ADMIN_EMAILS` | The admin screen | Your email. Separate several with commas. |
| `PRIVATE_PASSCODE` | A private test version (optional) | 16 characters or more, made up by you. While it is set, people sign in with it instead of an emailed code, and only `ADMIN_EMAILS` and people you invited get in. |
| `ANTHROPIC_API_KEY` | Writing drafts | [Claude Console](https://platform.claude.com) |
| `EMAIL_FROM` | Sign-in codes and all email | An address on a domain you have set up for sending |
| `RESEND_API_KEY` | Email through Resend | Leave it out to use Cloudflare Email Service, which needs the Workers Paid plan to email people outside your account |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in, reviews, posts, numbers | Google Cloud Console. Redirect address: `APP_URL/oauth/google/callback` |
| `GOOGLE_PLACES_KEY` | Star ratings next to competitors (optional) | Google Cloud Console, Places API (New). Google bills this after a free monthly amount. |
| `META_APP_ID`, `META_APP_SECRET` | Facebook and Instagram | Meta for Developers. Redirect address: `APP_URL/oauth/meta/callback` |

To have Cloudflare build it from GitHub instead, connect the repository under the Worker's Settings, Builds, with `npm run build` and `npx wrangler deploy`. That build doesn't change the database, so apply new files in `migrations` first with `npx wrangler d1 migrations apply DB --remote`.

Never set `DEV_MODE` or `FAKE_SERVICES` online. `DEV_MODE` shows sign-in codes to anyone.

### Approvals that take time

- **Google Business Profile**: Google must approve the project before its API works. [Request access](https://developers.google.com/my-business/content/prereqs). The profile has to be verified and active for 60 days.
- **Facebook and Instagram**: Meta must review the app before it can post for pages you don't own.

Until then, owners can paste reviews in, and copy approved posts across by hand.

## How it works

| Part | Where |
| --- | --- |
| Screens | `src/web` |
| API, sign-in and roles | `src/worker/api.ts`, `auth.ts` |
| The six agents | `src/worker/agents.ts` |
| Approve, publish, undo | `src/worker/drafts.ts` |
| Fact check | `src/worker/check.ts` compares prices, phone numbers, links and offers with the saved facts, without AI |
| Website check | `src/worker/sitecheck.ts` |
| Searches, AI answers, competitors | `src/worker/market.ts` |
| Website tag and numbers | `src/worker/tag.ts`, `insights.ts` |
| Google, Meta, Cloudflare, WordPress | `src/worker/connectors` |
| Schedule, every 15 minutes | `src/worker/cron.ts` |

**Cost.** Drafts use Claude Opus 5.6 (`ANTHROPIC_MODEL` in `wrangler.jsonc`), which requires 30-day data retention on the Anthropic side. If a safety check declines a harmless request, another Claude model answers it. The admin screen has a monthly limit for everyone ($50 to start) and for each business ($5), and an emergency stop.

**Searches, AI answers and competitors.** The app picks up to three local searches from the saved services and town, and the owner can change them. Once a month it asks Claude those questions with web search, without saying who is asking, and reads whether the business is named. Nearby competitors come only from the pages that answer used. Places in Google and views in Google's AI answers come from the owner's own Search Console. The SEO and Content agents use all of it to choose what to write next. Each monthly round uses the writing budget and counts toward the spending limits, including $0.01 for each web search.

**What goes out alone.** Nothing, unless an owner turns on "Do easy jobs alone" for Reviews. Then short replies to 5-star Google reviews go out when they pass the fact check.

**Privacy.** The tag sets no cookies, and visitor codes change every day. Saved sign-ins are encrypted. Owners can download their data, and it is deleted 30 days after they close.

## Not in this version

Text messages, Google Ads, photo uploads (posts take a photo link), a content calendar, search volumes, backlinks, a business's place on the Google map, and publishing to Wix, Squarespace or Shopify. Page titles are pasted in by hand on every website.
