import { describe, expect, it } from "vitest";
import { pageToHtml } from "../src/shared/page";
import { checkFacts } from "../src/worker/check";
import type { Business, Env } from "../src/worker/env";
import { publicUrl } from "../src/worker/http";
import { verdict } from "../src/worker/insights";
import { isNamed, kindsOf } from "../src/worker/market";
import { sourceOf } from "../src/worker/tag";
import { townOf } from "../src/worker/town";

const live = {} as Env;

describe("which addresses we open", () => {
  it.each(["localhost", "http://127.0.0.1", "http://2130706433", "http://0x7f.1", "http://[::1]", "http://169.254.169.254/x", "http://10.0.0.8", "https://shop.com:8443",
    "https://user:pw@shop.com", "file:///etc/passwd", "http://printer.local", "intranet"])("refuses %s", (a) => {
    expect(() => publicUrl(live, a)).toThrow();
  });
  it("accepts a normal website, with or without https", () => {
    expect(publicUrl(live, " shop.com ").href).toBe("https://shop.com/");
    expect(publicUrl(live, "http://www.shop.com/a").href).toBe("http://www.shop.com/a");
  });
});

describe("fact check", () => {
  const shop = { host: "www.shop.com" } as Business;
  const facts = { services: "Gel manicure, $45\nFull set, $1,200", phone: "(217) 555-0142", avoid: "cheap, luxury" };
  const check = (text: string, f: Record<string, string> = facts) => checkFacts(shop, f, { text });

  it("passes what matches", () => {
    expect(check("Gel is $45, a full set is $1200. Call 217.555.0142 or see https://shop.com/book.")).toEqual([]);
  });
  it("catches a wrong price, phone, link, offer and word", () => {
    expect(check("Only $39!")).toHaveLength(1);
    expect(check("Call 217-555-9999")).toHaveLength(1);
    expect(check("See https://elsewhere.com")).toHaveLength(1);
    expect(check("Get 20% off today")).toHaveLength(1);
    expect(check("A luxury visit")).toHaveLength(1);
  });
  it("allows an offer once one is saved", () => {
    expect(check("Get 20% off today", { ...facts, offers: "20% off Tuesdays" })).toEqual([]);
    expect(check("Get 30% off today", { ...facts, offers: "20% off Tuesdays" })).toEqual(["30% off isn't in your saved offers."]);
  });
});

describe("local searches", () => {
  it("come from what the business does", () => {
    expect(kindsOf({ name: "Willow" }, { services: "Gel manicure, $45\nSpa pedicure, $55" })).toEqual(["nail salon", "pedicure"]);
    expect(kindsOf({ name: "Bob's Plumbing" }, {})).toEqual(["plumber"]);
    expect(kindsOf({ name: "Odd Jobs" }, {})).toEqual([]);
  });
  it.each([
    ["12 Willow Street, Springfield, IL 62701", "Springfield", "IL"], ["12 Willow St, Springfield IL 62701", "Springfield", "IL"], ["12 Willow St Springfield, IL", "Springfield", "IL"],
    ["12 Willow St. Springfield il 62701-1234", "Springfield", "IL"], ["12 Willow Street, Suite 4, Springfield, IL, 62701, USA", "Springfield", "IL"], ["12 Willow St Ste B\nSpringfield, IL 62701", "Springfield", "IL"],
    ["12 Main St St Louis, MO 63101", "St Louis", "MO"], ["12 Court Street N Little Rock AR", "Little Rock", "AR"], ["Springfield, IL", "Springfield", "IL"], ["1 King St, Toronto, ON M5V 2T6", "Toronto", "ON"],
  ])("finds the town in %j", (address, town, region) => {
    expect(townOf(address)).toEqual({ town, region });
  });
  it.each(["", "12 Willow Street", "Springfield", "12 Willow, IL"])("doesn't guess a town from %j", (address) => {
    expect(townOf(address)).toBeNull();
  });
});

describe("whether an answer names the business", () => {
  const b = { name: "Tom & Jo's Grill", host: "www.tomjo.com" };
  it("reads the answer and its sources", () => {
    expect(isNamed(b, "Try **Tom and Jo\u2019s Grill** first.", [])).toBe(true);
    expect(isNamed(b, "One place stands out.", [{ url: "https://tomjo.com/menu" }])).toBe(true);
    expect(isNamed(b, "Try Tom's Grill.", [{ url: "https://nottomjo.com" }])).toBe(false);
    expect(isNamed({ name: "Nail Bar", host: null }, "Thumbnail Barn is good.", [])).toBe(false);
    expect(isNamed({ name: "The Corner Nail Bar LLC", host: null }, "Corner Nail Bar is good.", [])).toBe(true);
  });
});

describe("page verdicts", () => {
  it("waits for 20 visits, then compares with the site's own average", () => {
    expect(verdict({ visits: 19, taps: 0 }, 0.3)).toBe("Too early");
    expect(verdict({ visits: 50, taps: 0 }, 0)).toBe("Improve");
    expect(verdict({ visits: 50, taps: 5 }, 0.3)).toBe("Improve");
    expect(verdict({ visits: 50, taps: 15 }, 0.3)).toBe("Keep");
    expect(verdict({ visits: 50, taps: 25 }, 0.3)).toBe("Do more");
  });
});

describe("where a visit came from", () => {
  it.each([
    ["https://www.google.com/", "", false, "Google"], ["", "", false, "Direct"], ["https://www.shop.com/a", "", false, "Direct"],
    ["https://www.google.com/", "", true, "Google Ads"], ["", "ig", false, "Instagram"], ["https://chatgpt.com/", "", false, "AI assistants"],
    ["https://blog.example.org/x", "", false, "blog.example.org"],
  ])("%s %s %s is %s", (ref, utm, ad, want) => {
    expect(sourceOf(ref, utm, ad, "shop.com")).toBe(want);
  });
});

describe("new pages", () => {
  it("keeps headings, lists and safe links, and shows everything else as text", () => {
    const html = pageToHtml('## Prices\n\nGel is **$45**. <script>alert(1)</script>\n\n- One\n- Two\n\n[Call](tel:+12175550142) [bad](javascript:alert(1))');
    expect(html).toContain("<h2>Prices</h2>");
    expect(html).toContain("<strong>$45</strong>");
    expect(html).toContain("<ul><li>One</li><li>Two</li></ul>");
    expect(html).toContain('<a href="tel:+12175550142">Call</a>');
    expect(html).not.toMatch(/<script|href="javascript/);
  });
});
