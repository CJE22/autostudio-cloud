// Polite website access for dealership research: honest user agent, robots.txt (merged '*' groups, longest rule
// wins), crawl delay (at least 2 s), size limits and block detection. Never solves CAPTCHAs, never logs in, never
// retries around a block, never leaves the dealer's own website. Ported from the original AutoStudio.

export const UA_BASE = "AutoStudioResearch/2.0 (independent photo-service research; low-rate; respects robots.txt)";
const MAX_BYTES = 6_000_000;

export class Blocked extends Error {}

const CHALLENGE = /cf-challenge|challenge-platform|verify you are (a )?human|are you a robot|px-captcha|incapsula incident|request unsuccessful|access denied|bot detection|unusual traffic/i;

export function visibleWords(html: string): number {
  return html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
}

export function detectBlock(status: number, html: string): string | null {
  if ([401, 403, 429, 503].includes(status)) return `HTTP ${status}`;
  const n = visibleWords(html || "");
  if (CHALLENGE.test(html || "") && n < 600) return "bot challenge / CAPTCHA page";
  if (/captcha/i.test(html || "") && n < 250) return "CAPTCHA page";
  if (/type=["']password["']/i.test(html || "") && n < 400) return "login required";
  return null;
}

interface Rule { allow: boolean; path: string }
export interface Robots { rules: Rule[]; delay: number | null; signals: Record<string, string>; sitemaps: string[] }

/** Parses robots.txt for our agent: groups naming "autostudio" win over '*'; all '*' groups are merged. */
export function parseRobots(text: string, agent = "autostudioresearch"): Robots {
  const groups: Array<{ agents: string[]; rules: Rule[]; delay: number | null }> = [];
  let cur: (typeof groups)[number] | null = null;
  const signals: Record<string, string> = {}; const sitemaps: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim();
    if (k === "user-agent") { if (!cur || cur.rules.length || cur.delay != null) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); } cur.agents.push(v.toLowerCase()); }
    else if (k === "allow" || k === "disallow") { if (cur && (v || k === "allow")) cur.rules.push({ allow: k === "allow", path: v }); }
    else if (k === "crawl-delay") { if (cur && Number.isFinite(Number(v))) cur.delay = Number(v); }
    else if (k === "content-signal") for (const part of v.split(",")) { const [a, b] = part.split("="); if (a) signals[a.trim().toLowerCase()] = (b ?? "").trim().toLowerCase(); }
    else if (k === "sitemap") sitemaps.push(v);
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && agent.startsWith(a.replace(/\/.*$/, ""))));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  const delays = use.map((g) => g.delay).filter((d): d is number => d != null);
  return { rules: use.flatMap((g) => g.rules), delay: delays.length ? Math.max(...delays) : null, signals, sitemaps };
}

function ruleMatches(path: string, rule: string): boolean {
  const re = new RegExp("^" + rule.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$").replace(/\$$/, "$"));
  return re.test(path);
}
/** Google semantics: the longest matching rule wins; Allow wins a tie; no matching rule = allowed. */
export function robotsAllow(r: Robots, url: string): boolean {
  const u = new URL(url); const p = u.pathname + u.search;
  let best: Rule | null = null;
  for (const rule of r.rules) if (ruleMatches(p, rule.path) && (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow))) best = rule;
  return !best || best.allow;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** One research session for one website. */
export class Site {
  base: string; host: string; robots: Robots = { rules: [], delay: null, signals: {}, sitemaps: [] };
  delay: number; requests = 0; lastError: string | null = null; private last = 0;
  constructor(website: string, private ua: string, private f: Fetcher = fetch, minDelay = 2, private maxRequests = 40) {
    const u = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    this.base = `${u.protocol}//${u.host}`; this.host = u.host.toLowerCase(); this.delay = minDelay;
  }
  sameSite(url: string) { try { const strip = (h: string) => h.replace(/^www\d?\./, ""); return strip(new URL(url).host.toLowerCase()) === strip(this.host); } catch { return false; } }
  allowed(url: string) { return robotsAllow(this.robots, url); }
  private async wait() {
    if (this.requests >= this.maxRequests) throw new Blocked(`request limit for one website reached (${this.maxRequests})`);
    const dt = Date.now() - this.last;
    if (dt < this.delay * 1000) await new Promise((r) => setTimeout(r, this.delay * 1000 - dt));
    this.last = Date.now(); this.requests++;
  }
  async raw(url: string, binary = false): Promise<{ status: number; final: string; text: string; bytes?: Buffer }> {
    await this.wait();
    try {
      const r = await this.f(url, { headers: { "User-Agent": this.ua, Accept: binary ? "image/*,*/*;q=0.5" : "text/html,application/xml;q=0.9,*/*;q=0.5" }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
      const len = Number(r.headers.get("content-length") ?? 0);
      if (len > MAX_BYTES) return { status: 413, final: r.url || url, text: "" };
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BYTES) return { status: 413, final: r.url || url, text: "" };
      return { status: r.status, final: r.url || url, text: binary ? "" : buf.toString("utf8"), bytes: binary ? buf : undefined };
    } catch (e) { this.lastError = (e instanceof Error ? e.message : String(e)).slice(0, 200); return { status: 0, final: url, text: "" }; }
  }
  async loadRobots() {
    const r = await this.raw(`${this.base}/robots.txt`);
    if (r.status === 200 && r.text && !/<html/i.test(r.text.slice(0, 500))) {
      this.robots = parseRobots(r.text);
      if (this.robots.delay) this.delay = Math.max(this.delay, Math.min(this.robots.delay, 30));
      return r.text;
    }
    return null;
  }
  /** An HTML page of the dealer's own site; robots and blocks are checked, and a block stops the session. */
  async get(url: string) {
    if (!this.sameSite(url)) throw new Blocked(`refusing to leave the dealer's website: ${url}`);
    if (!this.allowed(url)) throw new Blocked(`robots.txt disallows ${new URL(url).pathname}`);
    const r = await this.raw(url);
    const b = detectBlock(r.status, r.text);
    if (b) throw new Blocked(b);
    if (r.final && !this.sameSite(r.final)) throw new Blocked(`redirected off the dealer's website to ${new URL(r.final).host}`);
    return r;
  }
  /** An image (may be on the dealer's photo CDN); robots of the dealer site are respected for same-site images. */
  async image(url: string) {
    if (this.sameSite(url) && !this.allowed(url)) return null;
    const r = await this.raw(url, true);
    return r.status === 200 && r.bytes?.length ? r.bytes : null;
  }
}

// ------------------------------------------------------------------ terms of use
const PROHIBIT = "(may not|shall not|must not|will not|agree not to|prohibit\\w*|not (be )?permitted|forbid\\w*|restrict\\w*|without (the )?(prior |express )*(written )?(permission|consent))";
const AUTOMATION = /(robot|spider|scrap\w*|crawl\w*|data[\s-]?min\w*|harvest\w*|automat\w* (means|device|system|tool|software|process|access|quer\w*)|bots?\b)/i;
const REUSE = /(images?|photo\w*|pictures?|content)/i;
const REUSE_ACT = /(derivative works?|reproduce|duplicate|copy|modify|redistribut\w*|may not be used|without .{0,40}permission)/i;
const HEADER = /(agree not to|you (may|shall|will|must) not|prohibited|not permitted|the following (is|are) prohibited)\s*[:-]?\s*$/i;
const SECTION = /^\s*(\d{1,2}(\.\d+)*\.?\s+[A-Z][A-Z &/,-]{3,}|[A-Z][A-Z &/,-]{6,})\s*$/;

export function scanTerms(text: string): { antiAutomation: string[]; noReuse: string[] } {
  const auto: string[] = [], reuse: string[] = []; let inList = 0;
  const prohibit = new RegExp(PROHIBIT, "i");
  for (let line of text.replace(/[ \t]+/g, " ").split(/\n+/)) {
    line = line.trim(); if (!line) continue;
    if (SECTION.test(line)) inList = 0;
    if (HEADER.test(line) || (line.endsWith(":") && new RegExp(PROHIBIT + "|may not|not do", "i").test(line))) { inList = 25; continue; }
    for (const s of line.split(/(?<=[.;])\s+/).map((x) => x.trim()).filter((x) => x.length > 15 && x.length < 1500)) {
      const prohibited = prohibit.test(s) || inList > 0;
      if (AUTOMATION.test(s) && prohibited) auto.push(s.slice(0, 260));
      else if (REUSE.test(s) && REUSE_ACT.test(s) && (new RegExp(PROHIBIT + "|not .{0,30}(use|copy)", "i").test(s) || inList > 0)) reuse.push(s.slice(0, 260));
    }
    inList = Math.max(0, inList - 1);
  }
  return { antiAutomation: [...new Set(auto)].slice(0, 4), noReuse: [...new Set(reuse)].slice(0, 4) };
}

export function htmlText(html: string): string {
  return html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr|section)>/gi, "\n")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/[ \t]+/g, " ");
}
export function links(html: string, base: string): Array<{ href: string; text: string }> {
  const out: Array<{ href: string; text: string }> = [];
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    try { out.push({ href: new URL(m[1].replace(/&amp;/g, "&"), base).toString(), text: htmlText(m[2]).trim().slice(0, 120) }); } catch { /* bad href */ }
  }
  return out;
}

export function detectPlatform(html: string): string | null {
  const P: Array<[RegExp, string]> = [[/dealer\.com|ddc-|dealerdotcom/i, "Dealer.com"], [/dealerinspire/i, "Dealer Inspire"], [/dealeron/i, "DealerOn"],
    [/dealersocket|dealerfire/i, "DealerSocket"], [/carsforsale\.com/i, "Carsforsale.com"], [/dealercenter/i, "DealerCenter"], [/frazer/i, "Frazer"],
    [/autorevo/i, "AutoRevo"], [/dealerspike/i, "Dealer Spike"], [/wayne ?reaves|wrsweb/i, "Wayne Reaves"], [/automanager/i, "AutoManager"],
    [/dealr\.?cloud|dealrimages/i, "DealrCloud"], [/v12software|v12 software/i, "V12 Software"], [/wix\.com|wixstatic/i, "Wix"], [/squarespace/i, "Squarespace"], [/wp-content/i, "WordPress"]];
  return P.find(([re]) => re.test(html))?.[1] ?? null;
}

export interface Policy {
  checked_at: string; website: string; robots: "found" | "none"; terms_urls: string[]; anti_automation: string[]; no_reuse: string[];
  notes: string[]; policy: "allowed" | "blocked_robots" | "blocked_terms" | "access_restricted" | "unreachable" | "inactive_website";
  crawl_allowed: boolean; photo_analysis_allowed: boolean; platform?: string | null; content_signals: Record<string, string>; crawl_delay_s: number;
}

const TERMS_LINK = /terms|conditions|legal|tos\b|use-policy|acceptable-use/i;

/** Decides whether automated access is permitted BEFORE any inventory page is read; stores the evidence. */
export async function checkPolicy(s: Site): Promise<{ policy: Policy; home: string | null }> {
  const out: Policy = { checked_at: new Date().toISOString(), website: s.base, robots: "none", terms_urls: [], anti_automation: [], no_reuse: [], notes: [],
    policy: "allowed", crawl_allowed: false, photo_analysis_allowed: false, content_signals: {}, crawl_delay_s: s.delay };
  try {
    out.robots = (await s.loadRobots()) ? "found" : "none";
    out.content_signals = s.robots.signals; out.crawl_delay_s = s.delay;
    if (!s.allowed(`${s.base}/`)) { out.policy = "blocked_robots"; out.notes.push("robots.txt disallows automated access to this site."); return { policy: out, home: null }; }
    const h = await s.get(`${s.base}/`);
    if (h.status !== 200 || !h.text) { out.policy = "unreachable"; out.notes.push(`Website could not be opened (${h.status ? `HTTP ${h.status}` : s.lastError ?? "no response"}). AutoStudio does not bypass connection errors.`); return { policy: out, home: null }; }
    const words = visibleWords(h.text);
    if (words < 40 && (/\/lander|parked|domain.{0,20}(for sale|is available)|buy this domain/i.test(h.final + h.text) || words < 8)) {
      out.policy = "inactive_website"; out.notes.push("The website looks parked or inactive."); return { policy: out, home: null };
    }
    out.platform = detectPlatform(h.text);
    let tl = [...new Set(links(h.text, h.final).filter((a) => TERMS_LINK.test(`${a.text} ${a.href}`)).map((a) => a.href))].filter((u) => s.sameSite(u)).slice(0, 3);
    if (!tl.length) tl = ["/terms", "/terms-of-use", "/terms-of-service"].map((p) => s.base + p);
    for (const u of tl) {
      if (out.terms_urls.length >= 2 || !s.allowed(u)) continue;
      const t = await s.get(u).catch((e) => { if (e instanceof Blocked) throw e; return null; });
      if (!t || t.status !== 200 || t.text.length < 500) continue;
      const text = htmlText(t.text);
      if (!/terms|conditions|agreement/i.test(text.slice(0, 3000))) continue;
      out.terms_urls.push(t.final);
      const f = scanTerms(text); out.anti_automation.push(...f.antiAutomation); out.no_reuse.push(...f.noReuse);
    }
    if (out.anti_automation.length) { out.policy = "blocked_terms"; out.notes.push("The site's terms prohibit automated access. Inventory was not read."); return { policy: out, home: h.text }; }
    out.policy = "allowed"; out.crawl_allowed = true;
    if (!out.terms_urls.length) out.notes.push("No terms of use page found. robots.txt allows access.");
    if (out.no_reuse.length) out.notes.push("The terms restrict reuse of site images without written permission.");
    out.photo_analysis_allowed = s.robots.signals["ai-input"] !== "no";
    if (!out.photo_analysis_allowed) out.notes.push("robots.txt Content-Signal ai-input=no: photos are not analysed.");
    return { policy: out, home: h.text };
  } catch (e) {
    if (e instanceof Blocked) { out.policy = "access_restricted"; out.crawl_allowed = false; out.notes.push(`Stopped: ${e.message}. AutoStudio never bypasses CAPTCHAs, logins or blocks.`); return { policy: out, home: null }; }
    throw e;
  }
}

// ------------------------------------------------------------------ contact details and inventory
export function normPhone(p: string): string | null { const d = p.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return d.length === 10 && !/^(\d)\1{9}$/.test(d) ? d : null; }
export const fmtPhone = (d: string) => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;

export function extractContacts(html: string, url: string) {
  const phones = new Map<string, string>(); const emails = new Set<string>();
  for (const m of html.matchAll(/href=["']tel:([^"']+)["']/gi)) { const p = normPhone(decodeURIComponent(m[1])); if (p) phones.set(p, "link"); }
  for (const m of html.matchAll(/"telephone"\s*:\s*"([^"]+)"/gi)) { const p = normPhone(m[1]); if (p && !phones.has(p)) phones.set(p, "structured data"); }
  for (const m of html.matchAll(/href=["']mailto:([^"'?]+)/gi)) emails.add(decodeURIComponent(m[1]).toLowerCase().trim());
  for (const m of html.matchAll(/"email"\s*:\s*"([^"@\s]+@[^"\s]+)"/gi)) emails.add(m[1].toLowerCase());
  return { phones: [...phones].map(([number, label]) => ({ number, label, source_url: url })),
    emails: [...emails].filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && !/example|sentry|wixpress|domain\.com/.test(e)).map((email) => ({ email, source_url: url })) };
}

const INVENTORY_LINK = /(used|pre-?owned)?[-_ ]?(inventory|vehicles|cars-for-sale|used-cars|our-cars|search)/i;
const VDP = /(vehicle-details|\/vdp\/|\/details?[\/-]|\/inventory\/[^?#]*\d{4,}|\/used\/[A-Za-z-]+\/\d{4}-|\/\d{5,}\/(19|20)\d{2}-|\/(19|20)\d{2}-[^/?#]+\/\d{5,}$|\b[A-HJ-NPR-Z0-9]{17}\b)/i;

export function inventoryLinks(html: string, base: string, s: Site): string[] {
  return [...new Set(links(html, base).filter((a) => s.sameSite(a.href) && INVENTORY_LINK.test(`${a.href} ${a.text}`) && !VDP.test(a.href)).map((a) => a.href))].slice(0, 3);
}
export function vehicleLinks(html: string, base: string, s: Site): string[] {
  return [...new Set(links(html, base).filter((a) => s.sameSite(a.href) && VDP.test(a.href)).map((a) => a.href.split("#")[0]))];
}
/** "Showing 1-20 of 57 vehicles", "57 Vehicles", "57 results" - the count the dealer's own page states. */
export function statedCount(html: string): number | null {
  const t = htmlText(html);
  const m = t.match(/\bof\s+(\d{1,4})\s+(vehicles|results|cars|matches|listings)\b/i) ?? t.match(/\b(\d{1,4})\s+(vehicles|cars|results)\s+(found|available|in stock|matching)/i);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 && n < 5000 ? n : null;
}
/** Listing photo URLs on a vehicle page: structured data, og:image, then large <img> sources. */
export function listingPhotos(html: string, base: string): string[] {
  const out: string[] = [];
  const add = (u: string) => { try { const x = new URL(u.replace(/&amp;/g, "&"), base).toString(); if (/\.(jpe?g|png|webp)(\?|$)|\/photos?\/|image/i.test(x) && !/logo|icon|sprite|badge|carfax|placeholder|spacer/i.test(x)) out.push(x); } catch { /* bad url */ } };
  for (const m of html.matchAll(/"image"\s*:\s*(\[[^\]]*\]|"[^"]+")/gi)) { try { const v = JSON.parse(m[1]); (Array.isArray(v) ? v : [v]).forEach((u: unknown) => typeof u === "string" && add(u)); } catch { /* ignore */ } }
  for (const m of html.matchAll(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi)) add(m[1]);
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0]; const srcset = tag.match(/(?:data-)?srcset=["']([^"']+)["']/i)?.[1];
    if (srcset) { const best = srcset.split(",").map((x) => x.trim().split(/\s+/)).sort((a, b) => parseInt(b[1] ?? "0") - parseInt(a[1] ?? "0"))[0]?.[0]; if (best) add(best); }
    const src = tag.match(/(?:data-src|data-lazy|src)=["']([^"']+)["']/i)?.[1]; if (src) add(src);
  }
  return [...new Set(out)];
}
