/**
 * Second-level public suffixes common in consumer-product answers. Not the whole Public Suffix List:
 * an unlisted one (say, a .gov.xx domain) groups one level too high, which shows up as an odd
 * domain in the table rather than a wrong number elsewhere.
 */
const TWO_LEVEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk",
  "com.au", "net.au", "org.au", "edu.au",
  "co.nz", "org.nz",
  "co.jp", "ne.jp", "or.jp",
  "com.br", "com.mx", "com.ar", "com.tr", "com.sg", "com.hk", "com.tw", "com.cn",
  "co.in", "co.za", "co.kr", "co.il",
]);

/** Hostname without "www.", lowercased; "" for anything that is not an http(s) URL. */
export function hostOf(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The registrable domain: reviews.example.co.uk -> example.co.uk, m.youtube.com -> youtube.com. */
export function registrableDomain(hostOrUrl: string): string {
  const host = hostOrUrl.includes("://") ? hostOf(hostOrUrl) : hostOrUrl.toLowerCase().replace(/^www\./, "");
  if (!host || /^[\d.]+$/.test(host) || host.includes(":")) return host;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join(".");
  return TWO_LEVEL_SUFFIXES.has(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

/** Whether `domain` is `owned` or a subdomain of it. */
export function domainMatches(domain: string, owned: string): boolean {
  return domain === owned || domain.endsWith(`.${owned}`);
}
