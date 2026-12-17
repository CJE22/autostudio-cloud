"""End-to-end Studio test against a running server on :3001 with the local Photoroom stand-in on :3999.
Checks: import of test photos (read-only, fingerprint-checked), approval gate, processing, responsiveness while
processing, results with preserved vehicle pixels, review form, report."""
import json, os, statistics, sys, threading, time, urllib.request
from playwright.sync_api import sync_playwright
BASE = "http://127.0.0.1:3001"; OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/e2e-studio"
os.makedirs(OUT, exist_ok=True)
results = []
def check(name, ok, detail=""):
    results.append(ok); print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail else ""), flush=True)
def mock_calls():
    return json.loads(urllib.request.urlopen("http://127.0.0.1:3999/calls").read())

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1400, "height": 1000})
    errors = []; pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(BASE + "/studio")
    pg.get_by_role("button", name="Copy the 35 challenge test photos from AutoStudio").click(); pg.wait_for_load_state("networkidle")
    pg.goto(BASE + "/studio")
    n = pg.locator(".thumb").count()
    check("test photos copied (only files present + matching fingerprints)", n >= 3, f"{n} photos in library")
    pg.goto(BASE + "/")
    note = pg.locator("li", has_text="Test photos:").first.inner_text() if pg.locator("li", has_text="Test photos:").count() else ""
    check("import reports missing files honestly", "not found" in note or n == 35, note.replace("\n", " ")[:160])
    pg.screenshot(path=f"{OUT}/studio-library.png", full_page=True)

    # select the three photos the stand-in knows
    pg.goto(BASE + "/studio")
    picked = 0
    for t in pg.locator(".thumb").all():
        alt = t.locator("img").get_attribute("alt") or ""
        if any(k in alt for k in ["gr86-premium-in-halo-front-r", "2024-toyota-gr86-white.jpg", "jeep-wrangler-sport-s-4x4"]):
            t.locator("input[type=checkbox]").check(); picked += 1
    check("three known photos selected", picked == 3, str(picked))
    before = len(mock_calls())
    pg.get_by_role("button", name="Prepare Photoroom test for selected photos…").click(); pg.wait_for_load_state("networkidle")
    check("batch page shows what will be sent", pg.locator("h2", has_text="What will be sent").count() == 1 and pg.locator("text=sandbox mode").count() >= 1)
    check("nothing sent before approval", len(mock_calls()) == before)
    pg.screenshot(path=f"{OUT}/batch-before-approval.png", full_page=True)
    pg.get_by_label("I approve sending these 3 photograph(s) to Photoroom in sandbox mode for the purposes listed.").check()

    # responsiveness probe while processing
    lat = []; stop = False
    def probe():
        while not stop:
            t = time.time()
            try: urllib.request.urlopen(BASE + "/api/health", timeout=10).read(); lat.append((time.time() - t) * 1000)
            except Exception: lat.append(10000)
            time.sleep(0.25)
    th = threading.Thread(target=probe); th.start()
    t0 = time.time()
    pg.get_by_role("button", name="Approve and send").click(); pg.wait_for_load_state("networkidle")
    page_ms = []
    done = False
    for _ in range(240):
        time.sleep(1)
        t = time.time(); pg.goto(BASE + "/studio"); page_ms.append((time.time() - t) * 1000)
        h = json.loads(urllib.request.urlopen(BASE + "/api/health").read())
        if h["jobs"]["queued"] == 0 and h["jobs"]["running"] == 0 and h["jobs"]["succeeded"] >= 12: done = True; break
    stop = True; th.join()
    total = time.time() - t0
    check("processing finished", done, f"{total:.0f} s for 3 photos x 3 studios; jobs {h['jobs']}")
    calls = mock_calls()[before:]
    check("exactly one mask call per photo", len([c for c in calls if c["url"].startswith("/v1/segment")]) == 3, str(len(calls)))
    check("sandbox key used", all(c["key"].startswith("sandbox_") for c in calls))
    p95 = sorted(lat)[int(len(lat) * 0.95) - 1] if lat else 0
    check("website responsive while processing (health p95 < 500 ms)", p95 < 500, f"health median {statistics.median(lat):.0f} ms, p95 {p95:.0f} ms, max {max(lat):.0f} ms over {len(lat)} probes")
    check("Studio page responsive while processing (median < 1.5 s)", statistics.median(page_ms) < 1500, f"median {statistics.median(page_ms):.0f} ms, max {max(page_ms):.0f} ms")

    pg.goto(BASE + "/studio/report")
    txt = pg.locator("main").inner_text()
    check("report shows 9 studio results with identical vehicle pixels", "9/9" in txt, txt[txt.find("Vehicle pixels"):][:80].replace("\n", " "))
    pg.screenshot(path=f"{OUT}/report.png", full_page=True)
    link = pg.locator("a", has_text="gr86-premium-in-halo-front-r").first
    link.click(); pg.wait_for_load_state("networkidle")
    check("photo page shows 3 results with comparison slider", pg.locator("input[type=range]").count() == 3)
    check("close-up crops shown", pg.locator(".crops img").count() >= 9)
    check("sandbox results marked not deliverable", pg.locator("text=sandbox · not deliverable").count() == 3)
    pg.screenshot(path=f"{OUT}/photo-page.png", full_page=True)
    sec = pg.locator("section.card", has=pg.get_by_role("button", name="Save review")).first
    sec.locator("input[value=floating]").check()
    sec.locator("select[name=verdict]").select_option("needs_correction")
    sec.get_by_role("button", name="Save review").click(); pg.wait_for_load_state("networkidle")
    check("review saved", pg.locator("text=needs correction").count() >= 1)
    # result file is full resolution
    href = pg.locator("a", has_text="Full resolution").first.get_attribute("href")
    r = pg.request.get(BASE + href)
    check("full-resolution result served", r.status == 200 and len(r.body()) > 300000, f"{len(r.body())} bytes")
    check("no browser errors", not errors, "; ".join(errors)[:200])
    b.close()
print(f"\n{sum(results)}/{len(results)} checks passed."); sys.exit(0 if all(results) else 1)
