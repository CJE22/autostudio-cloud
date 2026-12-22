import { describe, expect, it } from "vitest";
import { checkPolicy, detectBlock, extractContacts, listingPhotos, vehicleLinks, parseRobots, robotsAllow, scanTerms, Site, statedCount } from "@/lib/research/site";
import { classify, normDomain } from "@/lib/research/osm";
import { scoreDealer } from "@/lib/research";
import { summarize } from "@/lib/research/measure";

const page = (body: string) => `<html><body>${body}${" word".repeat(60)}</body></html>`;
function fakeFetch(map: Record<string, { status?: number; body: string }>) {
  const calls: string[] = [];
  const f = async (url: string) => { calls.push(url); const r = map[url]; return new Response(r?.body ?? "", { status: r ? r.status ?? 200 : 404 }); };
  return { f: f as unknown as typeof fetch, calls };
}

describe("robots.txt", () => {
  it("merges * groups, longest rule wins, reads crawl delay and content signals", () => {
    const r = parseRobots("User-agent: *\nAllow: /\nUser-agent: *\nDisallow: /inventory/\nAllow: /inventory/public\nCrawl-delay: 5\nContent-Signal: ai-input=no");
    expect(robotsAllow(r, "https://a.com/")).toBe(true);
    expect(robotsAllow(r, "https://a.com/inventory/x")).toBe(false);
    expect(robotsAllow(r, "https://a.com/inventory/public/1")).toBe(true);
    expect(r.delay).toBe(5); expect(r.signals["ai-input"]).toBe("no");
  });
  it("a group naming us wins over *", () => {
    expect(robotsAllow(parseRobots("User-agent: AutoStudioResearch\nDisallow: /\n\nUser-agent: *\nAllow: /"), "https://a.com/x")).toBe(false);
  });
});

describe("website checks", () => {
  it("detects blocks and anti-automation terms", () => {
    expect(detectBlock(403, "")).toBe("HTTP 403");
    expect(detectBlock(200, "<p>Please verify you are a human</p>")).toContain("CAPTCHA");
    expect(scanTerms("You agree not to:\nuse any robot, spider or scraper to access the site.").antiAutomation.length).toBe(1);
    expect(scanTerms("We sell cars. Our photos are great.").antiAutomation.length).toBe(0);
  });
  it("stops at robots.txt and never reads further", async () => {
    const { f, calls } = fakeFetch({ "https://dealer.test/robots.txt": { body: "User-agent: *\nDisallow: /" } });
    const { policy } = await checkPolicy(new Site("https://dealer.test", "test", f, 0));
    expect(policy.policy).toBe("blocked_robots"); expect(calls).toEqual(["https://dealer.test/robots.txt"]);
  });
  it("terms that forbid scraping block the inventory", async () => {
    const { f } = fakeFetch({ "https://dealer.test/": { body: page('<a href="/terms">Terms of Use</a>') },
      "https://dealer.test/terms": { body: page("<h1>Terms and Conditions</h1><p>You may not use any robot, spider or other automated means to access this site.</p>" + "x".repeat(600)) } });
    const { policy } = await checkPolicy(new Site("https://dealer.test", "test", f, 0));
    expect(policy.policy).toBe("blocked_terms"); expect(policy.crawl_allowed).toBe(false);
  });
  it("a CAPTCHA page is access_restricted, not bypassed", async () => {
    const { f } = fakeFetch({ "https://dealer.test/": { status: 200, body: "<p>Are you a robot? captcha</p>" } });
    expect((await checkPolicy(new Site("https://dealer.test", "test", f, 0))).policy.policy).toBe("access_restricted");
  });
  it("extracts contacts, stated inventory and listing photos", () => {
    const c = extractContacts('<a href="tel:+1 (802) 860-4393">call</a> <a href="mailto:sales@dealer.test">mail</a> "telephone": "802-444-8713"', "https://dealer.test/");
    expect(c.phones.map((p) => p.number)).toEqual(["8028604393", "8024448713"]); expect(c.emails[0].email).toBe("sales@dealer.test");
    expect(statedCount("<p>Showing 1-20 of 57 vehicles</p>")).toBe(57);
    const site = new Site("https://www.dealer.test", "t", fetch, 0);
    const html = ['/pre-owned-cars/detail/2004-Jeep-Wrangler/1594275', '/details-2008-bmw-6_series-650i-used-wbaeb53558cx61909.html', '/498699/2024-Subaru-Impreza-Base-5-Door',
      '/2007-toyota-camry-xle-v6-%7C-milwaukee/7530445', '/inventory', '/about-us'].map((h) => `<a href="${h}">x</a>`).join("");
    expect(vehicleLinks(html, "https://www.dealer.test/", site).length).toBe(4);
    expect(listingPhotos('<img srcset="https://cdn.x/a_640.jpg 640w, https://cdn.x/a_1920.jpg 1920w"><img src="/logo.png">', "https://dealer.test/")).toEqual(["https://cdn.x/a_1920.jpg"]);
  });
});

describe("discovery and scoring", () => {
  it("keeps independent used-car dealers, drops franchises, chains and brokers", () => {
    const el = (tags: Record<string, string>) => ({ type: "node", id: 1, tags });
    expect(classify(el({ name: "Main St Auto Sales", website: "mainstauto.com", second_hand: "only" })).keep).toBe(true);
    expect(classify(el({ name: "CarMax Edison", website: "carmax.com" })).keep).toBe(false);
    expect(classify(el({ name: "Toyota of Edison", website: "toyotaofedison.com" })).keep).toBe(false);
    expect(classify(el({ name: "Best Lease Deals", website: "bestlease.com" })).keep).toBe(false);
    expect(classify(el({ name: "No Site Motors" })).keep).toBe(false);
    expect(normDomain("https://www.Dealer.com/inventory")).toBe("dealer.com");
  });
  it("only measured photo problems can qualify a dealership", () => {
    const busy = summarize([1, 2, 3, 4].map((i) => ({ url: `v${i}`, photos: [{ url: "p", width: 1600, height: 1200, busy: 0.2, uniform: false, otherVehicles: 1, vehicleShare: 0.3 }] })), [20, 22]);
    const s = scoreDealer({ inventory_size: 45, inventory_counted: true, assessment: busy, phone_verified: true, email: true, sources: 3, access: "allowed" });
    expect(s.qualified).toBe(true); expect(s.reasons.some((r) => r.reason.startsWith("Measured"))).toBe(true);
    const none = scoreDealer({ inventory_size: 45, inventory_counted: true, assessment: null, phone_verified: true, email: true, sources: 3, access: "allowed" });
    expect(none.qualified).toBe(false);
  });
});
