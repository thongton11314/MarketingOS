import type { Business } from "./env";

const amounts = (s: string) => [...s.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g)].map((m) => Number(m[1]!.replace(/,/g, "")));
const percents = (s: string) => [...s.matchAll(/(\d+(?:\.\d+)?)\s?(?:%|percent) off/gi)].map((m) => Number(m[1]));
const phones = (s: string) => [...s.matchAll(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g)].map((m) => m[0].replace(/\D/g, "").slice(-10));
const hosts = (s: string) =>
  [...s.matchAll(/https?:\/\/([^\s/<>()"']+)/gi)].map((m) => m[1]!.toLowerCase().replace(/^www\./, ""));

/**
 * Compares a draft with the saved facts without asking the AI that wrote it.
 * Returns what doesn't match, in words the owner can act on.
 */
export function checkFacts(business: Business, facts: Record<string, string>, body: Record<string, string>): string[] {
  const text = Object.entries(body).filter(([k]) => k !== "image_url").map(([, v]) => v).join("\n");
  const known = Object.values(facts).join("\n");
  const problems: string[] = [];

  const prices = new Set(amounts(known));
  for (const a of new Set(amounts(text))) if (!prices.has(a)) problems.push(`$${a} isn't in your saved prices or offers.`);

  const numbers = new Set(phones(known));
  for (const p of new Set(phones(text))) if (!numbers.has(p)) problems.push(`The phone number ending ${p.slice(-4)} isn't yours.`);

  const allowed = new Set([...hosts(known), business.host?.replace(/^www\./, "")].filter(Boolean));
  for (const h of new Set(hosts(text))) if (!allowed.has(h)) problems.push(`The link to ${h} isn't one of yours.`);

  if (!facts.offers && /\b(\d+\s?% off|percent off|free gift|discount|half price|bogo)\b/i.test(text))
    problems.push("It mentions an offer, and you haven't saved any offers.");
  else {
    const saved = new Set(percents(facts.offers ?? ""));
    for (const n of new Set(percents(text))) if (!saved.has(n)) problems.push(`${n}% off isn't in your saved offers.`);
  }

  for (const word of (facts.avoid ?? "").split(/[,\n]/).map((w) => w.trim()).filter((w) => w.length > 2))
    if (text.toLowerCase().includes(word.toLowerCase())) problems.push(`It uses "${word}", which is on your never-say list.`);
  return problems;
}
