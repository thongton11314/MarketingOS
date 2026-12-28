import type { BusinessType, FactKey, Finding, SiteCheck } from "../shared/catalog";
import { type Env, UserError } from "./env";
import { openPage, type Page, publicUrl } from "./http";
import { townOf } from "./town";

type Parsed = {
  title: string;
  description: string;
  h1: string;
  headings: string[];
  links: { href: string; text: string }[];
  jsonLd: any[];
  viewport: boolean;
  noindex: boolean;
  social: boolean;
  siteName: string;
  images: number;
  imagesWithoutText: number;
  text: string;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"' };
const clean = (s: string) =>
  s.replace(/&(#x?[\da-f]+|\w+);/gi, (all, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? all;
    const n = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "";
  }).replace(/\s+/g, " ").trim();

export async function parseHtml(html: string): Promise<Parsed> {
  const p: Parsed = {
    title: "", description: "", h1: "", headings: [], links: [], jsonLd: [], viewport: false, noindex: false,
    social: false, siteName: "", images: 0, imagesWithoutText: 0, text: "",
  };
  let ld = "";
  let hidden = 0;
  const raw: string[] = [];
  const rewriter = new HTMLRewriter()
    .on("head > title", { text(t) { p.title += t.text; } })
    .on("meta", {
      element(e) {
        const name = (e.getAttribute("name") ?? e.getAttribute("property") ?? "").toLowerCase();
        const content = e.getAttribute("content") ?? "";
        if (name === "description") p.description = clean(content);
        if (name === "viewport") p.viewport = true;
        if (name === "robots" && /noindex/i.test(content)) p.noindex = true;
        if (name === "og:title" || name === "og:image") p.social = true;
        if (name === "og:site_name") p.siteName = clean(content);
      },
    })
    .on("h1, h2, h3", {
      element(e) {
        const isH1 = e.tagName === "h1";
        const at = p.headings.push("") - 1;
        e.onEndTag(() => {
          p.headings[at] = clean(p.headings[at]!);
          if (isH1 && !p.h1) p.h1 = p.headings[at]!;
        });
      },
      text(t) { p.headings[p.headings.length - 1] += t.text; },
    })
    .on("a[href]", {
      element(e) { p.links.push({ href: e.getAttribute("href")!, text: clean(e.getAttribute("aria-label") ?? "") }); },
      text(t) { p.links.at(-1)!.text += t.text; },
    })
    .on("img", {
      element(e) {
        p.images++;
        if (e.getAttribute("alt") === null) p.imagesWithoutText++;
      },
    })
    .on('script[type="application/ld+json"]', {
      text(t) {
        ld += t.text;
        if (t.lastInTextNode) {
          try {
            const data = JSON.parse(ld);
            p.jsonLd.push(...(Array.isArray(data) ? data : data["@graph"] ?? [data]));
          } catch {}
          ld = "";
        }
      },
    })
    .on("script, style, noscript, template, svg", {
      element(e) {
        try {
          e.onEndTag(() => { hidden--; });
          hidden++;
        } catch {} // <svg/> has no end tag
      },
    })
    .on("body", { text(t) { if (!hidden) raw.push(t.text); } })
    .on("body p, body li, body h1, body h2, body h3, body h4, body div, body tr, body section, body br", {
      element() { raw.push("\n"); },
    });
  await rewriter.transform(new Response(html)).arrayBuffer();
  p.title = clean(p.title);
  p.links.forEach((l) => { l.text = clean(l.text); });
  p.headings = p.headings.filter(Boolean);
  p.text = raw.join("").split("\n").map(clean).filter(Boolean).join("\n");
  return p;
}

const BUSINESS_LD = /Business|Salon|Restaurant|Store|Shop|Plumber|Electrician|Dentist|Clinic|Cafe|Bakery|Spa|Contractor|Gym|Physician/;
export const isBooking = (l: { href: string; text: string }) =>
  /\b(book|reserve|appointment|schedule)\b/i.test(l.text) || /\b(booking|appointments?|reserve)\b/i.test(l.href);

function guessType(text: string): BusinessType {
  const score = (re: RegExp) => (text.match(re) ?? []).length;
  const scores: [BusinessType, number][] = [
    ["salon", score(/\b(nails?|manicures?|pedicures?|salon|haircuts?|lash(es)?|spa|barber|waxing|facial)\b/gi)],
    ["restaurant", score(/\b(menu|restaurant|dine|dining|brunch|catering|takeout|cafe|coffee|entrees?)\b/gi)],
    ["home", score(/\b(plumb\w+|drains?|electric(al|ian)|hvac|roof(ing)?|repairs?|water heater|landscap\w+|handyman)\b/gi)],
    ["shop", score(/\b(add to cart|checkout|shop now|shipping|returns)\b/gi)],
    ["health", score(/\b(dentist|dental|clinic|patients?|chiropract\w+|gym|fitness|therapy|physician)\b/gi)],
  ];
  const best = scores.sort((a, b) => b[1] - a[1])[0]!;
  return best[1] >= 2 ? best[0] : "other";
}

function readHours(ld: any): string {
  if (ld?.openingHours) return [ld.openingHours].flat().join("\n");
  const specs = [ld?.openingHoursSpecification ?? []].flat();
  return specs.map((s: any) =>
    `${[s.dayOfWeek ?? []].flat().map((d: string) => String(d).split("/").pop()).join(", ")} ${s.opens} to ${s.closes}`).join("\n");
}

function readFacts(pages: Parsed[]): SiteCheck["facts"] {
  const facts: SiteCheck["facts"] = {};
  const put = (k: FactKey, v: unknown) => { if (typeof v === "string" && v.trim() && !facts[k]) facts[k] = v.trim().slice(0, 1500); };
  for (const p of pages) {
    const ld = p.jsonLd.find((x) => BUSINESS_LD.test(String(x?.["@type"])));
    put("phone", ld?.telephone);
    put("email", ld?.email);
    const a = ld?.address;
    put("address", typeof a === "string" ? a : a && [a.streetAddress, a.addressLocality, [a.addressRegion, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", "));
    put("hours", ld && readHours(ld));
    const tel = p.links.find((l) => l.href.startsWith("tel:"));
    put("phone", tel && (/\d{3}/.test(tel.text) ? tel.text.match(/[+(\d][\d\s().-]{8,}/)?.[0] : tel.href.slice(4)));
    put("email", p.links.find((l) => l.href.startsWith("mailto:"))?.href.slice(7).split("?")[0]);
    put("booking_url", p.links.find((l) => /^https?:/.test(l.href) && isBooking(l))?.href);
  }
  return facts;
}

export type FullCheck = SiteCheck & { texts: { path: string; text: string }[] };

export async function checkSite(env: Env, address: string, knownType?: BusinessType): Promise<FullCheck> {
  let home: Page;
  try {
    const url = publicUrl(env, address);
    home = await openPage(env, url).catch((e) => {
      // Some older sites have no https. Reading them anyway lets the report say so.
      if (e instanceof UserError || /^https?:/i.test(address.trim())) throw e;
      return openPage(env, publicUrl(env, `http://${url.host}${url.pathname}${url.search}`));
    });
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError("We couldn't open that website. Check the address, or try again in a minute.");
  }
  if (home.status >= 400)
    throw new UserError(`The website answered with an error (${home.status}), so we couldn't read it. Some sites block automatic visits.`);
  if (!home.type.includes("html")) throw new UserError("That address isn't a web page. Try your homepage.");

  const host = home.url.hostname.toLowerCase();
  const sameSite = (u: URL) => u.hostname.replace(/^www\./, "") === host.replace(/^www\./, "") && u.port === home.url.port;
  const first = await parseHtml(home.body);

  const paths = new Map<string, URL>();
  for (const l of first.links) {
    try {
      const u = new URL(l.href, home.url);
      if (/^https?:$/.test(u.protocol) && sameSite(u) && !/\.(pdf|jpe?g|png|webp|zip|mp4)$/i.test(u.pathname) && u.pathname !== home.url.pathname)
        paths.set(u.pathname, new URL(u.pathname + u.search, home.url));
    } catch {}
  }
  const [sitemap, ...rest] = await Promise.all([
    openPage(env, new URL("/sitemap.xml", home.url), 50_000).catch(() => null),
    ...[...paths.values()].slice(0, 10).map(async (u) => {
      const page = await openPage(env, u).catch(() => null);
      return { path: u.pathname, status: page?.status ?? 0, parsed: page && page.status < 400 && page.type.includes("html") ? await parseHtml(page.body) : null };
    }),
  ]);
  const read = [{ path: home.url.pathname, status: home.status, parsed: first as Parsed | null }, ...rest];
  const good: Parsed[] = read.flatMap((r) => (r.parsed ? [r.parsed] : []));

  const allText = good.map((p) => `${p.title}\n${p.text}`).join("\n");
  const type = knownType ?? guessType(allText);
  const ld = good.flatMap((p) => p.jsonLd).find((x) => BUSINESS_LD.test(String(x?.["@type"])));
  const name = clean(String(ld?.name ?? "")) || first.siteName
    // Many small sites are titled just "Home", so the main heading is a better name then.
    || [...first.title.split(/\s[|–—-]\s/), first.h1].find((t) => t && !/^(home ?page|home|welcome|index|untitled.*)$/i.test(t.trim())) || host;
  const facts = readFacts(good);

  const findings: Finding[] = [];
  const fine: string[] = [];
  let passed = 0;
  const check = (ok: boolean, okText: string, f: Finding) => {
    if (ok) { fine.push(okText); passed += f.weight; } else findings.push(f);
  };

  const thin = first.text.length < 250;
  if (thin)
    findings.push({
      id: "thin", weight: 95, title: "Google may see an almost empty homepage",
      why: "We found very little text when the page first loads. Search engines can miss text that is drawn in later.",
      todo: "Put your services, town and phone number in the page itself.",
    });
  if (first.noindex)
    findings.push({
      id: "noindex", weight: 100, title: "Your homepage tells Google to stay away",
      why: "A hidden setting asks search engines not to list this page.", todo: "Remove the \"noindex\" setting.",
    });
  check(home.url.protocol === "https:", "Secure address (https)", {
    id: "https", weight: 90, title: "The site isn't secure", why: "Browsers warn visitors before they open it.", todo: "Turn on https with your web host. It is usually free.",
  });
  check(first.viewport, "Fits a phone screen", {
    id: "mobile", weight: 85, title: "The site isn't set up for phones", why: "Most people looking for a local business are on a phone.", todo: "Add the setting that fits the page to the screen.",
  });

  const broken = read.filter((r) => r.status === 404 || r.status === 410 || r.status >= 500);
  check(!broken.length, "No broken links on the homepage", {
    id: "broken", weight: 80, title: broken.length === 1 ? "1 link is broken" : `${broken.length} links are broken`,
    why: `Visitors reach an error page at ${broken.slice(0, 3).map((b) => b.path).join(", ")}.`, todo: "Point these links to pages that work.",
  });

  const hasPhoneLink = good.some((p) => p.links.some((l) => l.href.startsWith("tel:")));
  check(hasPhoneLink, "Tap-to-call phone number", {
    id: "call", weight: 78, title: "Phone visitors can't tap to call", why: "We found no phone link, so people have to copy the number.", todo: "Turn the phone number into a call button at the top of every page.",
  });
  if (type === "salon" || type === "health")
    check(good.some((p) => p.links.some(isBooking)), "Booking link", {
      id: "book", weight: 76, title: "There's no clear way to book", why: "We found no booking link on the pages we read.", todo: "Add a Book button at the top of every page.",
    });

  const town = townOf(facts.address)?.town;
  if (town)
    check(first.title.toLowerCase().includes(town.toLowerCase()), "Your town is in the page title", {
      id: "town", weight: 74, title: `Your homepage title doesn't say ${town}`, why: "The title is the first thing Google shows, and people search with the town name.", todo: `Add what you do and "${town}" to the title.`,
    });

  const weak = read.filter((r) => r.parsed && (r.parsed.title.length < 15 || r.parsed.title.length > 70 || !r.parsed.description));
  const same = good.length > 1 && new Set(good.map((p) => p.title)).size < good.length;
  check(!weak.length && !same, "Clear titles and descriptions", {
    id: "titles", weight: 70,
    title: same ? "Several pages share the same title" : weak.length === 1 ? "1 page has a weak title or no description" : `${weak.length} pages have weak titles or no description`,
    why: "This is the text people read in Google before they choose who to call.", todo: "Write a clear title and description for each page.",
  });
  check(Boolean(ld), "Business details Google can read", {
    id: "details", weight: 60, title: "Google can't read your business details", why: "The site has no hidden business card with your name, address and hours.", todo: "Add it once, on the homepage.",
  });
  check(read.length >= 4, "Separate pages for your services", {
    id: "pages", weight: 58, title: "Most of your services share one page", why: `We could read ${read.length === 1 ? "only one page" : `only ${read.length} pages`}. A page per service gives Google more to show.`, todo: "Write one page for each main service, starting with the most popular.",
  });
  check(home.ms < 2500, "Quick to answer", {
    id: "slow", weight: 55, title: `The homepage took ${(home.ms / 1000).toFixed(1)} seconds to answer`, why: "People leave slow pages. This was one try, so check it again.", todo: "Ask your web host why, or shrink the largest photos.",
  });
  const noText = good.reduce((n, p) => n + p.imagesWithoutText, 0);
  check(noText === 0, "Photos have descriptions", {
    id: "photos", weight: 40, title: noText === 1 ? "1 photo has no description" : `${noText} photos have no description`, why: "Descriptions help blind visitors and Google Images.", todo: "Describe each photo in a few words.",
  });
  check(first.social, "Looks right when shared", {
    id: "share", weight: 30, title: "Links to your site look plain when shared", why: "Facebook and Messages have no title or photo to show.", todo: "Add a share title and photo.",
  });
  check(sitemap?.status === 200 && sitemap.body.includes("<"), "Page list for Google", {
    id: "sitemap", weight: 25, title: "There's no page list for Google", why: "A sitemap helps Google find every page.", todo: "Turn on the sitemap in your website builder.",
  });

  const missed = findings.reduce((n, f) => n + f.weight, 0);
  const score = Math.round((passed / (passed + missed)) * 100);

  return {
    // A site hidden from Google can't be healthy, whatever else is right.
    url: home.url.href, score: first.noindex ? Math.min(score, 20) : score, host, name: name.slice(0, 80), type, facts, good: fine,
    findings: findings.sort((a, b) => b.weight - a.weight),
    pages: read.map((r) => ({ path: r.path, status: r.status, title: r.parsed?.title ?? "", description: r.parsed?.description ?? "", h1: r.parsed?.h1 ?? "" })),
    texts: read.flatMap((r) => (r.parsed ? [{ path: r.path, text: r.parsed.text.slice(0, 12_000) }] : [])).slice(0, 8),
  };
}
