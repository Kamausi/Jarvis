"""Mobile speech integration test. No hardware microphone or accounts required."""
import argparse
import base64
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
requests = []


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "dist"), **kwargs)

    def do_GET(self):
        requests.append(self.path)
        super().do_GET()

    def log_message(self, *args):
        pass


def audio(words):
    with tempfile.TemporaryDirectory() as temp:
        text = Path(temp, "question.txt")
        wav = Path(temp, "question.wav")
        text.write_text(words + ".\n", encoding="utf8")
        subprocess.run(["node", "scripts/voice-media.mjs", "--portable", "--purpose", "personal",
                        str(text), str(wav)], cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
        return base64.b64encode(wav.read_bytes()).decode()


# Provide a real MediaStream, but feed the stream from recorded PCM. The
# AudioWorklet, speech engine, detector, session, speaker and UI run unmodified.
MIC = """() => {
    window.tracks=[];window.stages=[];
    window.addEventListener('click',()=>{
        if(!window.fake)window.fake=new AudioContext();
        fake.resume().catch(()=>{});
    },true);
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>{
        await fake.resume();
        window.sink=fake.createMediaStreamDestination();
        tracks.push(...sink.stream.getTracks());
        return sink.stream;
    }}});
    window.inject=async a=>{
        const raw=Uint8Array.from(atob(a),c=>c.charCodeAt(0));
        const src=fake.createBufferSource();
        src.buffer=await fake.decodeAudioData(raw.buffer);
        src.connect(sink);src.start();
    };
    new MutationObserver(()=>{
        const live=document.getElementById('hudLive')?.textContent;
        if(live!==stages[stages.length-1])stages.push(live);
    }).observe(document.body,{childList:true,subtree:true,characterData:true});
}"""


def exercise(page, base, offline):
    errors, posts = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: posts.append(r.url) if r.method == "POST" else None)
    page.set_default_timeout(60000)
    page.goto(base)
    page.evaluate(MIC)
    button = page.locator("[data-action=dash-voice]")
    start = page.locator("#startHandsFree")
    button.click()
    start.wait_for()
    assert page.evaluate("tracks.length===0")
    assert not any(path.startswith("/speech/") for path in requests)
    if offline:
        page.wait_for_function("navigator.serviceWorker.controller!=null")
    start.click()
    page.wait_for_function("document.getElementById('hudLive').textContent==='LISTENING'")
    for turn, phrase in enumerate(["what is eighteen times twenty four", "divide that by six"]):
        page.wait_for_timeout(650)
        page.evaluate("a=>inject(a)", audio(phrase))
        page.wait_for_function("n=>stages.filter(x=>x==='SPEAKING').length>=n", arg=turn + 1)
        page.wait_for_function("document.getElementById('hudLive').textContent==='LISTENING'")
    page.wait_for_timeout(650)
    page.evaluate("a=>inject(a)", audio("stop listening"))
    page.wait_for_function("tracks[0].readyState==='ended'")
    assert page.locator("#toast").text_content() == "Conversation ended."
    assert not page.locator("#voiceStopLabel").count()
    assert not posts
    assert requests.count("/speech/en015-0.bin") == 1
    if offline:
        page.context.set_offline(True)
    button.click()
    start.click()
    page.wait_for_function("document.getElementById('hudLive').textContent==='LISTENING'")
    page.locator("[data-action=dash-mic]").tap()
    assert page.evaluate("tracks.length===2&&tracks.every(t=>t.readyState==='ended')")
    button.click()
    page.locator("[data-action=dash-open-chat]").click()
    transcript = page.locator("#chatSpace").inner_text()
    assert "18*24 = 432." in transcript and "(18*24)/6 = 72." in transcript, transcript
    assert not errors, errors
    print("PASS · Two spoken turns, local stop, restart, touch release and transcript")
    if offline:
        print("PASS · Restart with the already-open page offline")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=("chromium", "webkit"), default="chromium")
    parser.add_argument("--executable")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = getattr(pw, args.engine).launch(headless=True, executable_path=args.executable)
        try:
            tab = browser.new_page(viewport={"width": 393, "height": 850}, is_mobile=True, has_touch=True)
            exercise(tab, "http://127.0.0.1:" + str(server.server_port), args.offline)
        finally:
            browser.close()
            server.shutdown()
