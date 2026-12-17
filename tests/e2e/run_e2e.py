"""End-to-end check against a running server on :3001 seeded by tests/e2e/seed.ts (throwaway data folder)."""
import re, sys, time, glob, os
from playwright.sync_api import sync_playwright
BASE = "http://127.0.0.1:3001"; OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/e2e-shots"
os.makedirs(OUT, exist_ok=True)
results = []
def check(name, ok, detail=""):
    results.append(ok); print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail else ""))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1400, "height": 900})
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    for path in ["/", "/discover", "/prospects", "/portfolio", "/clients", "/studio", "/business", "/settings"]:
        t = time.time(); r = pg.goto(BASE + path); ms = (time.time() - t) * 1000
        html = pg.content()
        check(f"{path} loads", r.status == 200, f"{ms:.0f} ms")
        check(f"{path} shows no secret value", "E2EFAKE" not in html)
        pg.screenshot(path=f"{OUT}/{path.strip('/') or 'home'}.png", full_page=True)
    # Discover: save a dealership -> it moves to Prospects, decision recorded
    pg.goto(BASE + "/discover")
    row = pg.locator("tr", has_text="E2E Test Motors")
    row.get_by_role("button", name="Save").click(); pg.wait_for_load_state("networkidle")
    pg.goto(BASE + "/prospects")
    check("saved dealership appears in Prospects", pg.locator("text=E2E Test Motors").count() > 0)
    pg.goto(BASE + "/discover")
    check("saved dealership left Discover", pg.locator("text=E2E Test Motors").count() == 0)
    # Home task done
    pg.goto(BASE + "/"); pg.locator("li", has_text="E2E test task").get_by_role("button", name="Done").click(); pg.wait_for_load_state("networkidle")
    pg.goto(BASE + "/"); check("task can be completed", pg.locator("text=E2E test task").count() == 0)
    # Settings: Stripe live key blocked, button disabled
    pg.goto(BASE + "/settings")
    stripe = pg.locator("section", has=pg.locator("h2", has_text="Stripe"))
    check("live Stripe key is blocked", stripe.locator("text=Blocked").count() > 0 and stripe.get_by_role("button", name="Test connection").is_disabled())
    adobe = pg.locator("section", has=pg.locator("h2", has_text="Adobe"))
    check("Adobe shown as unavailable", adobe.locator("text=API not available").count() > 0)
    pr = pg.locator("section", has=pg.locator("h2", has_text="Photoroom"))
    check("Photoroom sandbox key recognised", pr.locator("text=Sandbox key").count() > 0)
    # spending limit
    lim = pg.locator("tr", has_text="openai").first
    lim.locator("input[name=limit]").fill("5"); lim.get_by_role("button", name="Save").click(); pg.wait_for_load_state("networkidle")
    pg.goto(BASE + "/business")
    check("spending limit saved", pg.locator("tr", has_text="openai").locator("text=$5.00").count() > 0)
    # automation switches for unbuilt phases cannot be turned on
    pg.goto(BASE + "/settings")
    check("unbuilt automations cannot be switched on", pg.get_by_label("Automatic dealership discovery").is_disabled() and not pg.get_by_label("Automatic dealership discovery").is_checked())
    # self-test job through the in-process runner
    pg.get_by_role("button", name="Run self-test").click(); pg.wait_for_load_state("networkidle")
    ok = False
    for _ in range(20):
        time.sleep(0.5); h = pg.request.get(BASE + "/api/health").json()
        if h["jobs"]["succeeded"] >= 1: ok = True; break
    check("background job ran to success", ok, str(h["jobs"]))
    # backup
    pg.goto(BASE + "/settings"); pg.get_by_role("button", name="Back up now").click(); pg.wait_for_load_state("networkidle")
    pg.goto(BASE + "/settings")
    check("backup created", pg.locator("text=autostudio-cloud-").count() > 0 and len(glob.glob("/tmp/e2e/backups/*.tar.gz")) == 1)
    pg.screenshot(path=f"{OUT}/settings-after.png", full_page=True)
    check("no browser errors", not errors, "; ".join(errors)[:200])
    b.close()

leak = [f for f in glob.glob(".next/static/**/*.js", recursive=True) if "E2EFAKE" in open(f, errors="ignore").read()]
check("no secret in client bundles", not leak, ", ".join(leak))
print(f"\n{sum(results)}/{len(results)} checks passed."); sys.exit(0 if all(results) else 1)
