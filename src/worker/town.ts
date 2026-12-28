const STATES = "A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|PR|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]";
const STREET = "st|street|ave|avenue|rd|road|blvd|boulevard|dr|drive|ln|lane|way|ct|court|pl|place|pkwy|parkway|hwy|highway|sq|square|ter|terrace|cir|circle|plaza|pike|trail|loop";
const UNIT = "(?:suite|ste|unit|apt|bldg|building|floor|#)\\.?\\s*[\\w-]+";

/** Finds the town in an address however it was typed: "12 Willow St, Springfield, IL 62701" or "12 Willow St Springfield IL". */
export function townOf(address = ""): { town: string; region?: string } | null {
  const line = address.replace(/\s*\n\s*/g, ", ").replace(/[\s,]*\b(usa|u\.s\.a?\.?|us|united states( of america)?)\.?\s*$/i, "").trim();
  const us = new RegExp(`^(.+?)[\\s,]+(${STATES})\\.?(?:[\\s,]+\\d{5}(?:-\\d{4})?)?$`, "i").exec(line);
  const parts = (us ? us[1]! : line).split(",").map((p) => p.trim()).filter(Boolean);
  if (!us) {
    // Elsewhere, or a state written out: the town is the part before the last one.
    const town = parts.length > 2 ? parts.at(-2)! : "";
    return town && !/^\d/.test(town) ? { town, region: /^[A-Za-z]{2}\b/.exec(parts.at(-1)!)?.[0].toUpperCase() } : null;
  }
  let town = parts.at(-1)!.replace(new RegExp(`^${UNIT}\\s*`, "i"), "");
  // Without a comma after the street, the town is what follows "St" or "Ave".
  if (/^\d/.test(town)) town = new RegExp(`^\\d\\S*\\s+\\S.*?\\s(?:${STREET})\\b\\.?(?:\\s+[NSEW]{1,2}\\b)?(?:\\s+${UNIT})?\\s+(.+)$`, "i").exec(town)?.[1] ?? "";
  return town ? { town, region: us[2]!.toUpperCase() } : null;
}
