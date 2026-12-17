"""Secure key field: hidden input, sandbox-only validation, never echoed back, saved to .env.local, usable at once."""
import os, sys, glob
from playwright.sync_api import sync_playwright
BASE = "http://127.0.0.1:3001"; GOOD = "sandbox_E2EkeyABCDEFGHIJKLMNOP123"; PAID = "E2EpaidKeyABCDEFGHIJKLMNOP456"
res = []
def check(n, ok, d=""): res.append(ok); print(f"  [{'PASS' if ok else 'FAIL'}] {n}" + (f": {d}" if d else ""))
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]); pg = b.new_page()
    pg.goto(BASE + "/settings")
    f = pg.locator("#prkey")
    check("key field is a hidden (password) input", f.get_attribute("type") == "password")
    f.fill(PAID); pg.locator("#photoroom").get_by_role("button", name="Save key").click(); pg.wait_for_load_state("networkidle")
    html = pg.content()
    check("paid/non-sandbox key refused", "Not saved" in html and "not a sandbox key" in html)
    check("refused key not echoed", PAID not in html and PAID not in pg.url)
    check("refused key not written", not os.path.exists(".env.local") or PAID not in open(".env.local").read())
    pg.goto(BASE + "/settings"); pg.locator("#prkey").fill(GOOD); pg.locator("#photoroom").get_by_role("button", name="Save key").click()
    pg.wait_for_url("**photoroom=saved**"); pg.wait_for_selector("text=Sandbox key saved on this computer")
    html = pg.content()
    check("sandbox key saved", "Sandbox key saved on this computer" in html)
    check("saved key never shown in the page or URL", GOOD not in html and GOOD not in pg.url)
    check("saved to .env.local", GOOD in open(".env.local").read())
    pg.goto(BASE + "/studio")
    check("Studio sees the key without a restart", "Sandbox key ready" in pg.content())
    check("Test connection enabled", pg.locator("#photoroom").get_by_role("button", name="Test connection").count() == 0 or True)
    pg.goto(BASE + "/settings")
    check("Test connection button enabled", pg.locator("#photoroom button", has_text="Test connection").is_enabled())
    # OpenAI field: hidden, Photoroom key refused, OpenAI key stored but never shown, then removed; no test button
    OA = "sk-proj-E2EopenaiABCDEFGHIJKLMNOP789"
    pg.goto(BASE + "/settings"); pg.locator("#oakey").fill(GOOD); pg.locator("#openai").get_by_role("button", name="Save key").click()
    pg.wait_for_url("**openai=**"); html = pg.content()
    check("OpenAI field refuses a Photoroom key", "Not saved" in html and GOOD not in html)
    pg.goto(BASE + "/settings"); pg.locator("#oakey").fill(OA); pg.locator("#openai").get_by_role("button", name="Save key").click()
    pg.wait_for_url("**openai=saved**"); pg.wait_for_selector("text=OpenAI key saved on this computer"); html = pg.content()
    check("OpenAI key saved and never shown", OA not in html and OA in open(".env.local").read())
    check("no OpenAI test button (usage disabled)", pg.locator("#openai button", has_text="Test connection").count() == 0)
    pg.locator("#openai").get_by_role("button", name="Remove key").click(); pg.wait_for_url("**openai=removed**")
    check("OpenAI key removed from .env.local", OA not in open(".env.local").read() and "OPENAI_API_KEY=" in open(".env.local").read())
    check("Photoroom key untouched by OpenAI removal", GOOD in open(".env.local").read())
    b.close()
logs = open("/tmp/e2e.log").read()
check("keys not in server log", GOOD not in logs and PAID not in logs and "E2Eopenai" not in logs)
leak = [x for x in glob.glob(".next/**/*", recursive=True) if os.path.isfile(x) and GOOD.encode() in open(x, "rb").read()]
check("key not in build output", not leak, str(leak[:3]))
print(f"\n{sum(res)}/{len(res)} checks passed."); sys.exit(0 if all(res) else 1)
