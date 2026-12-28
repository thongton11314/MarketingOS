// Stand-ins for every outside service, plus a sample website, so the app can be
// tried and tested without real accounts. Nothing here runs in production.
import { createServer } from "node:http";

const DAY = 86_400_000;
const ymd = (back) => new Date(Date.now() - back * DAY).toISOString().slice(0, 10);

export function startFakes(port = 8790) {
  const state = { calls: [], fail: null, tag: "", pages: 0, posts: 0, reviews: startReviews() };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const type = req.headers["content-type"] ?? "";
    const input = type.includes("json") && raw ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const send = (status, body, headers = {}) => {
      const html = typeof body === "string";
      res.writeHead(status, { "content-type": html ? "text/html; charset=utf-8" : "application/json", ...headers });
      res.end(html ? body : JSON.stringify(body));
    };

    // Controls for the tests.
    if (url.pathname === "/_calls") return send(200, state.calls);
    if (url.pathname === "/_fail") { state.fail = input.match ? input : null; return send(200, {}); }
    if (url.pathname === "/_tag") { state.tag = input.html; return send(200, {}); }

    const [, host, ...rest] = url.pathname.split("/");
    const service = host.includes(".") && rest.length ? host : null;
    const path = "/" + rest.join("/");
    if (service || url.pathname.startsWith("/wp-json")) {
      state.calls.push({ service: service ?? "wordpress", method: req.method, path: service ? path : url.pathname, body: input });
      if (state.fail && url.pathname.includes(state.fail.match)) return send(state.fail.status, { error: { message: state.fail.message ?? "It broke." } });
    }

    if (!service) return website(url, req, input, state, send);
    const answer = services[service]?.({ method: req.method, path, url, input, state, port });
    if (answer?.redirect) return send(302, "", { location: answer.redirect });
    return answer ? send(200, answer) : send(404, { error: { message: `No stand-in for ${service}${path}` } });
  });
  return new Promise((ready) => server.listen(port, () => ready({ server, state })));
}

const startReviews = () => [
  { reviewId: "g1", reviewer: { displayName: "Dana R." }, starRating: "FIVE", comment: "Best gel manicure in town. My nails lasted three weeks!", createTime: new Date(Date.now() - 2 * DAY).toISOString() },
  { reviewId: "g2", reviewer: { displayName: "Chris" }, starRating: "TWO", comment: "Nice staff, but I waited 25 minutes past my appointment.", createTime: new Date(Date.now() - DAY).toISOString() },
  { reviewId: "g3", reviewer: { displayName: "Lee" }, starRating: "FOUR", comment: "Clean and friendly.", createTime: new Date(Date.now() - 9 * DAY).toISOString(), reviewReply: { comment: "Thank you, Lee!" } },
];

const back = (url, code) => {
  const to = new URL(url.searchParams.get("redirect_uri"));
  to.searchParams.set("code", code);
  to.searchParams.set("state", url.searchParams.get("state"));
  return { redirect: to.href };
};
const jwt = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;

const services = {
  "api.anthropic.com": ({ input, port }) => input.tools ? webAnswer(input, port) : ({
    id: "msg_test", type: "message", role: "assistant", model: input.model, stop_reason: "end_turn", stop_sequence: null,
    content: [{ type: "text", text: JSON.stringify(writeDraft(input)) }], usage: { input_tokens: 1500, output_tokens: 400 },
  }),
  "api.resend.com": () => ({ id: "email_test" }),
  "accounts.google.com": ({ url }) => back(url, "google-code"),
  "oauth2.googleapis.com": ({ input }) => ({
    access_token: "google-access", expires_in: 3600, scope: "https://www.googleapis.com/auth/business.manage",
    ...(input.grant_type === "authorization_code" ? { refresh_token: "google-refresh", id_token: jwt({ aud: input.client_id, email: "google.owner@example.com", email_verified: true, name: "Google Owner" }) } : {}),
  }),
  "mybusinessaccountmanagement.googleapis.com": () => ({ accounts: [{ name: "accounts/1" }] }),
  "mybusinessbusinessinformation.googleapis.com": () => ({
    locations: [
      { name: "locations/11", title: "Willow Street Nails", storefrontAddress: { locality: "Springfield", administrativeArea: "IL" } },
      { name: "locations/12", title: "Willow Street Nails North", storefrontAddress: { locality: "Sherman", administrativeArea: "IL" } },
    ],
  }),
  "mybusiness.googleapis.com": ({ method, path, input, state }) => {
    if (path.endsWith("/reviews")) return { reviews: state.reviews };
    if (path.endsWith("/reply")) {
      const review = state.reviews.find((r) => path.includes(`/reviews/${r.reviewId}/`));
      if (method === "DELETE") delete review.reviewReply;
      else review.reviewReply = { comment: input.comment };
      return {};
    }
    if (path.endsWith("/localPosts")) return { name: `accounts/1/locations/11/localPosts/${++state.posts}` };
    return method === "DELETE" ? {} : null;
  },
  "businessprofileperformance.googleapis.com": () => ({
    multiDailyMetricTimeSeries: [{
      dailyMetricTimeSeries: [["CALL_CLICKS", 3], ["WEBSITE_CLICKS", 7], ["BUSINESS_DIRECTION_REQUESTS", 4]].map(([dailyMetric, base]) => ({
        dailyMetric,
        timeSeries: { datedValues: Array.from({ length: 56 }, (_, i) => {
          const [year, month, day] = ymd(58 - i).split("-").map(Number);
          return { date: { year, month, day }, value: String(base + (i > 27 ? 1 : 0)) };
        }) },
      })),
    }],
  }),
  "places.googleapis.com": ({ path, input, port }) => {
    const place = (id, host, rating, userRatingCount) => ({ id, rating, userRatingCount, websiteUri: `http://${host}:${port}/`, googleMapsUri: `https://maps.google.com/?cid=${id}` });
    const all = [place("p1", "localhost", 4.8, 61), place("p2", "127.0.0.1", 4.6, 212)];
    return path.endsWith(":searchText") ? { places: input.textQuery.startsWith("Corner") ? all.slice().reverse() : all } : all.find((p) => path.endsWith(p.id));
  },
  "www.googleapis.com": ({ path, input, port }) =>
    input.scope === "generativeAi" ? { rows: Array.from({ length: 28 }, (_, i) => ({ keys: [ymd(30 - i)], clicks: i % 7 ? 0 : 1, impressions: 3 })) }
    : input.dimensions?.[0] === "date" ? { rows: input.dimensionFilterGroups[0].filters.some((f) => f.expression === "pedicure") ? []
      : Array.from({ length: 84 }, (_, i) => ({ keys: [ymd(86 - i)], clicks: i % 3 ? 0 : 1, impressions: 10, position: 14 - Math.floor(i / 7) * 0.6 })) }
    :
    path.endsWith("/sites") ? { siteEntry: [{ siteUrl: "sc-domain:localhost" }, { siteUrl: `http://localhost:${port}/` }] }
      : { rows: [["nail salon springfield", 31, 640, 6.2], ["gel manicure near me", 12, 410, 9.8]].map(([q, clicks, impressions, position]) =>
          ({ keys: [q], clicks, impressions, position: position + (input.endDate < ymd(20) ? 3 : 0) })) },
  "www.facebook.com": ({ url }) => back(url, "meta-code"),
  "graph.facebook.com": ({ method, path, state }) => {
    if (path.endsWith("/oauth/access_token")) return { access_token: "meta-access" };
    if (path.endsWith("/me/accounts")) return { data: [{ id: "501", name: "Willow Street Nails", access_token: "page-token", instagram_business_account: { id: "601" } }] };
    if (method === "DELETE") return { success: true };
    if (method === "GET") return { status_code: "FINISHED" };
    return { id: `501_${++state.posts}` };
  },
  "api.cloudflare.com": ({ path, url }) => {
    if (path.endsWith("/graphql")) return { data: { viewer: { zones: [{ httpRequests1dGroups: Array.from({ length: 28 }, (_, i) => ({
      dimensions: { date: ymd(28 - i) }, sum: { requests: 900 + i * 4, cachedRequests: 600 + i * 3, threats: i % 5, pageViews: 200 + i }, uniq: { uniques: 80 + i },
    })) }] } } };
    return { result: url.searchParams.get("name") ? [{ id: "zone1", name: url.searchParams.get("name") }] : [] };
  },
};

/** An answer with web search. It names the sample business only when asked about pedicures. */
function webAnswer(input, port) {
  const named = input.messages[0].content.includes("pedicure");
  const cite = (url, title) => [{ type: "web_search_result_location", url, title, encrypted_index: "x", cited_text: "" }];
  return {
    id: "msg_web", type: "message", role: "assistant", model: input.model, stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 9000, output_tokens: 300, server_tool_use: { web_search_requests: 1 } },
    content: [
      { type: "text", text: "I'll look for Willow Street Nails and others.", citations: null }, // not part of the answer, so it must not count
      { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "x" }, caller: { type: "direct" } },
      { type: "web_search_tool_result", tool_use_id: "s1", content: [], caller: { type: "direct" } },
      { type: "text", text: "Corner Nail Studio is a strong choice, with online booking and a page for each service.", citations: cite(`http://127.0.0.1:${port}/`, "Corner Nail Studio | Springfield") },
      { type: "text", text: named ? " Willow Street Nails is known for calm spa pedicures." : " Several salons are also listed on Yelp.", citations: cite("https://www.yelp.com/search?x", "Best Nail Salons in Springfield") },
    ],
  };
}

/** Fixed drafts, chosen by which fields the app asked for. A rewrite puts the owner's note first, so tests can steer it. */
function writeDraft(input) {
  const wants = Object.keys(input.output_config.format.schema.properties);
  const ask = input.messages[0].content;
  const note = /The owner says: ([^]*)$/.exec(ask)?.[1];
  const text = {
    reply: ask.includes("Stars: 2") ? "Thank you for telling us, and we're sorry you waited. Please call us at (217) 555-0142 so we can make your next visit run on time."
      : "Thank you! We're so glad your gel manicure lasted three weeks. See you next time.",
    title: wants.includes("worth_it") ? "Gel Manicures in Springfield" : "Gel or regular polish: which lasts longer?",
    why: "People ask this often, and gel is on your price list.",
    google: "Not sure whether to choose gel or regular polish? A gel manicure is $45 and stays shiny for about two weeks. Walk in or book ahead at our Springfield salon.",
    facebook: "Gel or regular polish? Our gel manicure is $45 and holds up to dishes, gardening and grandkids. Which do you usually pick?",
    instagram: "Two weeks of shine. Gel manicure, $45. #springfieldil #gelnails #nailsalon",
    page_title: "Gel Manicures and Pedicures in Springfield | Willow Street Nails",
    meta_description: "Gel manicures for $45 and spa pedicures for $55 in Springfield. See prices and hours, then book your visit online or call Willow Street Nails today.",
    worth_it: true,
    body: "## How much is a gel manicure?\n\nA gel manicure is **$45**. It includes shaping, cuticle care and polish.\n\n## How long does it last?\n\nMost people get about two weeks.\n\n- Shaping\n- Cuticle care\n- Gel polish\n\nCall (217) 555-0142 to book.",
    subject: ask.includes("come-back") ? "It's been a while" : "Your question",
    message: ask.includes("come-back") ? "Hi {first_name},\n\nIt's been a few weeks since your last visit. A gel manicure is $45, and we have openings on weekday mornings.\n\nCall (217) 555-0142 to pick a time.\n\nWillow Street Nails"
      : "Hi,\n\nYes, we take walk-ins. A gel manicure is $45. Call (217) 555-0142 if you'd like us to hold a time.\n\nWillow Street Nails",
    services: "Gel manicure, $45\nSpa pedicure, $55\nPolish change, $18\nDiamond nails, $900",
    tone: "Friendly and calm",
  };
  if (wants.includes("searches")) return { searches: ["dog grooming", "Pet Groomer!"] };
  if (wants.includes("competitors")) return { competitors: [{ name: "Made Up Nails", site: "madeup.example" }, { name: "Yelp", site: "yelp.com" }, { name: "Corner Nail Studio", site: "127.0.0.1" }] };
  const out = Object.fromEntries(wants.map((k) => [k, text[k] ?? ""]));
  if (note) out[wants[0]] = `${note} ${out[wants[0]]}`;
  return out;
}

function website(url, req, input, state, send) {
  if (url.pathname === "/wp-json/wp/v2/users/me") {
    const ok = req.headers.authorization === `Basic ${Buffer.from("editor:goodpassword").toString("base64")}`;
    return ok ? send(200, { name: "Editor", capabilities: { publish_pages: true } }) : send(401, { message: "Sorry, you are not allowed to do that." });
  }
  if (url.pathname.startsWith("/wp-json/wp/v2/pages")) return send(200, { id: ++state.pages, link: `http://localhost:${url.port}/new-page-${state.pages}` });

  const page = (title, body, description = "") => send(200, `<!doctype html><html lang="en"><head><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">${description && `<meta name="description" content="${description}">`}
<style>body{font:18px/1.6 Georgia,serif;max-width:640px;margin:40px auto;padding:0 20px}a{color:#8a3b5c}</style>${state.tag}</head><body>${body}</body></html>`);
  const nav = `<p><a href="/">Home</a> <a href="/services">Services</a> <a href="/gone">Gift cards</a></p>`;
  if (req.headers.host.startsWith("127.")) { // a competitor's website
    const links = `<p><a href="/">Home</a> <a href="/gel">Gel</a> <a href="/pedicures">Pedicures</a> <a href="/acrylics">Acrylics</a> <a href="tel:+12175550188">Call</a> <a href="/book">Book now</a></p>`;
    const name = { "/": "Nail Salon in Springfield", "/gel": "Gel Manicures", "/pedicures": "Spa Pedicures", "/acrylics": "Acrylic Nails", "/book": "Book a Visit" }[url.pathname];
    return name ? page(`${name} | Corner Nail Studio`, `<h1>${name}</h1>${links}<p>${"Corner Nail Studio is a nail salon in Springfield with online booking. ".repeat(5)}</p>`, `${name} at Corner Nail Studio in Springfield.`) : send(404, "<h1>Not found</h1>");
  }
  if (url.pathname === "/") return page("Home", `<h1>Willow Street Nails</h1>${nav}
<p>A calm neighborhood nail salon in Springfield. We do manicures, pedicures and gel nails, and we sterilize every tool between guests. Walk in, or book ahead and we'll have your chair ready. Free parking behind the building.</p>
<img src="/salon.jpg"><p><a href="tel:+12175550142">Call (217) 555-0142</a> <a id="book" href="#booking">Book an appointment</a> <a href="mailto:hello@willowstreet.example">Email us</a></p>
<p>Open Tuesday to Saturday, 9 to 6.</p>`);
  if (url.pathname === "/services") return page("Nail Services and Prices | Willow Street Nails", `<h1>Services</h1>${nav}
<ul><li>Gel manicure $45</li><li>Spa pedicure $55</li><li>Polish change $18</li></ul>`, "Manicures and pedicures with clear prices at Willow Street Nails in Springfield.");
  if (url.pathname === "/loop") return send(302, "", { location: "/loop" });
  return send(404, "<h1>Not found</h1>");
}
