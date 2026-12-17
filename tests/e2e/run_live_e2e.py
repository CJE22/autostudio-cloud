"""Live-trial safeguard, end to end through the interface (Photoroom replaced by a 127.0.0.1 stand-in)."""
import os, sys, glob, json, time, urllib.request
from playwright.sync_api import sync_playwright
BASE = "http://127.0.0.1:3001"; MOCK = "http://127.0.0.1:4011"
LIVE = "E2EliveKeyABCDEFGHIJKLMNOP4321"
res = []
def check(n, ok, d=""): res.append(ok); print(f"  [{'PASS' if ok else 'FAIL'}] {n}" + (f": {d}" if d else ""))
def calls(): return json.loads(urllib.request.urlopen(MOCK + "/calls").read())
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"]); pg = b.new_page()
    pg.goto(BASE + "/settings")
    check("live processing shown OFF", "Live processing OFF" in pg.content())
    f = pg.locator("#lvkey"); check("live key field is hidden", f.get_attribute("type") == "password")
    f.fill("sandbox_ABCDEFGHIJKLMNOPQRSTUVW"); pg.get_by_role("button", name="Save live-trial key").click(); pg.wait_for_url("**live=**")
    check("sandbox key refused in live field", "Problem" in pg.content() and "sandbox_ABCDEFGHIJ" not in pg.content())
    pg.goto(BASE + "/settings"); pg.locator("#lvkey").fill(LIVE); pg.get_by_role("button", name="Save live-trial key").click(); pg.wait_for_url("**live=saved**")
    html = pg.content()
    check("live key saved, never shown", "Live-trial key saved" in html and LIVE not in html and LIVE not in pg.url)
    check("saving switched nothing on", "Live processing OFF" in html and len(calls()) == 0)
    pg.get_by_role("button", name="Check free-trial balance").click(); pg.wait_for_url("**live=checked**")
    html = pg.content()
    check("balance check shows plan and images", "free_trial" in html and "10" in html and "free trial rules met" in html)
    check("balance check used no image (account call only)", [c["url"] for c in calls()] == ["/v2/account"])
    # upload the synthetic black car as own photo, then prepare a live batch
    pg.goto(BASE + "/studio")
    pg.set_input_files("input[name=files]", "/tmp/blackcar2.jpg")
    pg.select_option("select[name=basis]", "own_photos")
    pg.get_by_role("button", name="Upload").click(); pg.wait_for_load_state("networkidle")
    # live credits are refused before the free photo check
    pg.goto(BASE + "/studio"); pg.locator("input[name=photo]").first.check()
    pg.locator("summary", has_text="Testing tools").click(); pg.select_option("select[name=live_test]", "compare")
    pg.get_by_role("button", name="Prepare LIVE free-trial test").click(); pg.wait_for_load_state("networkidle")
    check("live batch refused before the free photo check", "/studio/batches/" not in pg.url and len([c for c in calls() if c["url"] == "/v2/edit"]) == 0)
    # free photo check (sandbox outline) with approval
    pg.goto(BASE + "/settings"); pg.locator("#prkey").fill("sandbox_E2EsandboxKeyABCDEFGH"); pg.locator("#prkey").locator("xpath=ancestor::form").get_by_role("button", name="Save key").click(); pg.wait_for_load_state("networkidle")
    pg.goto(BASE + "/studio"); pg.locator("input[name=photo]").first.check()
    pg.get_by_role("button", name="Check selected photos (free)…").click(); pg.wait_for_url("**/studio/batches/**")
    pg.locator("input[name=confirm]").check(); pg.get_by_role("button", name="Approve and send").click(); pg.wait_for_load_state("networkidle")
    for _ in range(60):
        pg.goto(BASE + "/studio"); h = pg.content()
        if "Photo suitable" in h or "Photo OK, please check" in h or "Retake photo" in h: break
        time.sleep(1)
    h = pg.content()
    check("free photo check ran on the sandbox outline", "Photo suitable" in h or "Photo OK, please check" in h, "retake" if "Retake photo" in h else "")
    check("photo check used no live image", len([c for c in calls() if c["url"] == "/v2/edit"]) == 0)
    pg.goto(BASE + "/studio"); pg.locator("input[name=photo]").first.check()
    pg.locator("summary", has_text="Testing tools").click(); pg.select_option("select[name=live_test]", "compare")
    pg.get_by_role("button", name="Prepare LIVE free-trial test").click(); pg.wait_for_url("**/studio/batches/**")
    html = pg.content()
    check("approval page lists exactly 2 calls", "Exactly 2 call(s)" in html.replace("<b>", "").replace("</b>", ""))
    check("nothing sent before approval", len([c for c in calls() if c["url"] == "/v2/edit"]) == 0)
    pg.locator("input[name=confirm]").check(); pg.locator("input[name=no_payment]").check(); pg.locator("input[name=no_retry]").check()
    pg.get_by_role("button", name="Approve live free-trial batch").click(); pg.wait_for_load_state("networkidle")
    for _ in range(60):
        pg.reload(); h = pg.content()
        if ">done<" in h or ">stopped<" in h: break
        time.sleep(1)
    html = pg.content()
    check("batch done", ">done<" in html, html[html.find("Calls:"):html.find("Calls:") + 80])
    check("live processing switched OFF automatically", "live processing OFF" in html)
    edits = [c for c in calls() if c["url"] == "/v2/edit"]
    check("exactly 2 live calls", len(edits) == 2)
    check("live key used for live calls", all(c["key"] == LIVE for c in calls() if c["url"] in ("/v2/edit", "/v2/account")))
    bad = {"lighting.mode", "beautify.mode", "background.prompt", "expand.mode", "upscale.mode", "editWithAI.prompt"}
    check("no generative fields sent", all(not (set(c["fields"]) & bad) for c in edits))
    check("HD + new shadow model headers sent", all("pr-hd-background-removal" in c["headers"] and "pr-ai-shadows-model-version" in c["headers"] for c in edits))
    time.sleep(8)
    pg.goto(BASE + "/studio"); pg.locator(".thumb a").first.click(); pg.wait_for_load_state("networkidle")
    html = pg.content()
    check("simple view shows photo check and studio result", "Photo check (the original photo)" in html and "Approve for delivery" in html)
    for prov in ["hybrid-photoroom-shadow", "photoroom-live-native-studio-4x3"]:
        check(f"result version present: {prov}", f'data-provider="{prov}"' in html)
    pg.goto(BASE + "/settings"); check("settings shows OFF after batch", "Live processing OFF" in pg.content())
    b.close()
logs = open("/tmp/e2e.log").read()
check("live key not in server log", LIVE not in logs)
leak = [x for x in glob.glob(".next/**/*", recursive=True) if os.path.isfile(x) and LIVE.encode() in open(x, "rb").read()]
check("live key not in build output", not leak)
print(f"\n{sum(res)}/{len(res)} checks passed."); sys.exit(0 if all(res) else 1)
