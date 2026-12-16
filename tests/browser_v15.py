"""Check a mobile static site and an authenticated Node host with real browser storage."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
HOST = """
import {createJarvisServer} from './src/server.js';
const server = createJarvisServer({config:{dataDir:process.argv[1],devToken:'local-fixture-123'}});
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
"""


def exercise(browser, port, connected):
    page = browser.new_page(viewport={"width": 393, "height": 852}, is_mobile=True, has_touch=True)
    page.set_default_timeout(7000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(f"http://127.0.0.1:{port}/")
    page.wait_for_timeout(400)

    def go(name):
        page.locator(f'[data-go="{name}"]').first.evaluate("el=>el.click()")
        page.wait_for_timeout(400)

    def panel(name):
        block = page.locator(f'[data-j15="{name}"]')
        block.locator("summary").first.click()
        return block

    def command(block, action):
        block.locator(f'[data-jcmd="{action}"]').first.click()

    def submit(block, action):
        block.locator(f'[data-jform="{action}"] button').first.click()

    def fits(block):
        assert block.evaluate("e=>e.scrollWidth<=e.clientWidth+2 && e.getBoundingClientRect().right<=innerWidth+2")

    if connected:
        go("settings")
        page.locator('[data-action="connect"]').first.evaluate("el=>el.click()")
        page.locator("#tokenInput").fill("local-fixture-123")
        page.locator('[data-action="submit-token"]').first.click()
        page.wait_for_timeout(450)
    go("code")
    research = panel("research")
    command(research, "reading")
    expect(research.locator("[data-output] a")).to_have_count(9)
    research.locator('[name="query"]').fill("visual memory")
    research.locator('[name="mode"]').select_option("forensic")
    submit(research, "investigate")
    expect(research.locator("[data-output]")).to_contain_text("Search trail")
    assert "arxiv.org" in research.locator("[data-output] a").first.get_attribute("href")
    fits(research)
    screenshot = page.screenshot()
    if connected:
        research.locator('[name="scope"]').select_option("host")
        submit(research, "investigate")
        expect(research).to_contain_text("No matching evidence")
        watch = panel("watch")
        watch.locator('[name="title"]').fill("Evidence update")
        watch.locator('[name="mode"]').select_option("verified")
        submit(watch, "goal")
        expect(watch).to_contain_text("Evidence update")
        command(watch, "watch")
        expect(watch).to_contain_text("Pause")
        command(watch, "cancel")
        expect(watch).to_contain_text("cancelled")
        fits(watch)
        health = panel("host")
        command(health, "health")
        expect(health).to_contain_text("Patch checks")
        fits(health)
    else:
        research.get_by_text("Add a device source", exact=True).click()
        research.locator('[name="title"]').fill("Proof of device persistence")
        research.locator('[name="url"]').fill("https://example.org/proof")
        research.locator('[name="excerpt"]').fill("The turquoise notebook")
        submit(research, "saveSource")
        command(research, "mark")
        expect(research).to_contain_text("Clear review")
        research.locator('[name="query"]').fill("turquoise")
        research.locator('[name="mode"]').select_option("quick")
        submit(research, "investigate")
        expect(research.locator('[data-output]')).to_contain_text("Reviewed coverage target reached")
    go("memory")
    visual = panel("visual")
    visual.locator("[data-picture]").set_input_files(
        {"name": "app.png", "mimeType": "image/png", "buffer": screenshot}
    )
    visual.locator("[data-current] img").wait_for()
    visual.locator('[name="title"]').fill("Jarvis UI")
    visual.locator('[name="keep"]').check()
    submit(visual, "saveVisual")
    expect(visual).to_contain_text("100% visual similarity")
    fits(visual)
    go("code")
    go("memory")
    visual = panel("visual")
    expect(visual).to_contain_text("Jarvis UI")
    visual.locator("[data-output] img").first.wait_for()
    command(visual, "forget")
    expect(visual).to_contain_text("No matching references")
    assert not errors, errors
    print("PASS", "host" if connected else "static", "research, visual memory and mobile layout")
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", choices=["chromium", "webkit"], default="chromium")
    parser.add_argument("--executable")
    args = parser.parse_args()
    serve = partial(SimpleHTTPRequestHandler, directory=str(ROOT / "dist"))
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw, \
            ThreadingHTTPServer(("127.0.0.1", 0), serve) as static:
        threading.Thread(target=static.serve_forever, daemon=True).start()
        host = subprocess.Popen(["node", "--input-type=module", "-e", HOST, folder],
                                cwd=ROOT, stdout=subprocess.PIPE)
        try:
            port = int(host.stdout.readline())
            browser = getattr(pw, args.engine).launch(headless=True, executable_path=args.executable)
            exercise(browser, static.server_port, False)
            exercise(browser, port, True)
            browser.close()
        finally:
            host.terminate()
            host.wait()
            static.shutdown()
