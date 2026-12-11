from __future__ import annotations

import argparse
import base64
import io
import json
import os
from pathlib import Path
import plistlib
import re
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

from openpyxl import Workbook
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]


def url_read(url, context=None, data=None):
    handlers = [urllib.request.ProxyHandler({})]
    if context is not None:
        handlers.append(urllib.request.HTTPSHandler(context=context))
    with urllib.request.build_opener(*handlers).open(url, data=data, timeout=4) as response:
        return response.read()


def available_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def fixtures(directory, windows_source):
    sys.path.insert(0, str(windows_source))
    from flashstudy import exchange
    from flashstudy.store import Store, now, save_card, uid

    store = Store(directory / "windows-test")
    deck = uid()
    image = io.BytesIO()
    Image.new("RGB", (1320, 620), "white").save(image, "PNG")
    with store.db(write=True) as db:
        db.execute("INSERT INTO decks(id,name,description,created,updated) VALUES(?,?,?,?,?)",
                   (deck, "Набор Windows", "Тестовый набор", now(), now()))
        asset = store.put_asset(db, image.getvalue())
        save_card(db, {"front": "<b>Нейрон</b>", "back": "", "backImages": [asset], "starred": True}, deck)
        save_card(db, {"front": "Аксон", "back": "Отросток"}, deck)
    exchange.export_share(store, directory / "windows.flashcards", [deck], [], "", None, True)

    book = Workbook()
    active = book.active
    active.append(["Кедр", "Хвойное дерево"])
    active.append(["Берёза", "Лиственное дерево"])
    book.save(directory / "table.xlsx")


def verify_returned(directory):
    from flashstudy.exchange import import_cards
    from flashstudy.store import Store

    store = Store(directory / "windows-receiver")
    result = import_cards(store, directory / "ipad-export.flashcards", ".flashcards", {}, None, "skip", None)
    assert result["imported"] == 2, result
    with store.db() as database:
        assert database.execute("SELECT COUNT(*) FROM card_assets").fetchone()[0] == 1
        assert "<b>" in database.execute("SELECT front FROM cards ORDER BY position").fetchone()[0]
    print("Share archive from iPad accepted by the existing Windows importer.", flush=True)


def check_app(plain, secure, state):
    info = json.loads((state / "local-authority.json").read_text())
    certificate = ssl.DER_cert_to_PEM_cert(base64.b64decode(info["Cert"]))
    trust = ssl.create_default_context(cadata=certificate)
    html = url_read(secure, context=trust).decode()
    assert '<link rel="manifest" href="/app.webmanifest">' in html
    worker = url_read(secure + "sw.js", context=trust).decode()
    assert "flashstudy-shell-" in worker and "/icon-192.png" in worker
    manifest = json.loads(url_read(secure + "app.webmanifest", context=trust))
    assert manifest["display"] == "standalone"
    panel = url_read(plain).decode()
    return re.search(r'name="code" value="(\d{8})"', panel).group(1)


def run_case(args, workspace, grep=None):
    state = workspace / "cert"
    port, tls_port = available_port(), available_port()
    plain = f"http://127.0.0.1:{port}/"
    secure = f"https://127.0.0.1:{tls_port}/"
    exe = args.executable.resolve()
    proc = subprocess.Popen(
        [str(exe), "-loopback-only", "-no-browser", "-state-dir", str(state),
         "-http-port", str(port), "-https-port", str(tls_port)], creationflags=subprocess.CREATE_NO_WINDOW,
    )
    code = None
    try:
        until = time.monotonic() + 30
        while time.monotonic() < until:
            if proc.poll() is not None:
                raise RuntimeError(f"Installer exited with status {proc.returncode}.")
            try:
                if url_read(plain + "status") == b"FlashStudy iPad installer":
                    break
            except OSError:
                time.sleep(.2)
        else:
            raise RuntimeError("The installer did not start.")
        code = check_app(plain, secure, state)
        profile = plistlib.loads(url_read(plain + f"cert/{code}/FlashStudy-iPad.mobileconfig"))
        assert profile["PayloadType"] == "Configuration" and len(profile["PayloadContent"]) == 1
        cert = profile["PayloadContent"][0]
        assert cert["PayloadType"] == "com.apple.security.root"
        assert cert["PayloadContent"] == base64.b64decode(json.loads((state / "local-authority.json").read_text())["Cert"])
        if args.engine == "installer":
            print("Installer EXE, certificate download, certificate trust, HTTPS, manifest and worker verified.")
            return
        env = os.environ.copy()
        env.update(
            FLASHSTUDY_ENGINE=args.engine, FLASHSTUDY_IPAD_URL=secure,
            FLASHSTUDY_IPAD_FIXTURES=str(workspace), FLASHSTUDY_IPAD_OUTPUT=str(workspace / "ipad-export.flashcards"),
            FLASHSTUDY_STRESS_CARDS=str(args.cards),
        )
        if args.browsers:
            env["PLAYWRIGHT_BROWSERS_PATH"] = str(args.browsers.resolve())
        if args.screenshot:
            env["FLASHSTUDY_IPAD_SCREENSHOT"] = str(args.screenshot.resolve())
        if args.engine == "webkit":
            # Playwright WebKit's offline emulation also blocks Blob I/O on Windows.
            # Exercise the real network failure by shutting down the local installer.
            env.update(FLASHSTUDY_STOP_INSTALLER=plain + "finish", FLASHSTUDY_STOP_CODE=code)
        else:
            cmd = ("const fs=require('node:fs'),crypto=require('node:crypto'),"
                   "cert=new crypto.X509Certificate(Buffer.from(JSON.parse(fs.readFileSync(process.argv[1])).Cert,'base64'));"
                   "console.log(crypto.createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64'))")
            env["FLASHSTUDY_CERT_SPKI"] = subprocess.check_output(
                ["node", "-e", cmd, str(state / "local-authority.json")], text=True,
            ).strip()
        command = ["node", str(ROOT / "node_modules/@playwright/test/cli.js"), "test", "--reporter=list",
                   "--output", str(workspace / "playwright")]
        if grep:
            command.extend(["--grep", grep])
        subprocess.run(command, cwd=ROOT, env=env, check=True)
    finally:
        if code and proc.poll() is None:
            try:
                url_read(plain + "finish", data=urllib.parse.urlencode({"code": code}).encode())
                proc.wait(timeout=15)
            except (OSError, subprocess.TimeoutExpired):
                proc.terminate()
                proc.wait(timeout=10)
        elif proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)


def run(args):
    scratch = args.scratch.resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    workspace = Path(tempfile.mkdtemp(prefix="run-", dir=scratch))
    fixtures(workspace, args.windows_source)
    scenarios = [args.scenario] if args.scenario else (
        ["install, reload offline", "Windows archive and XLSX", "large tab-separated"] if args.engine == "webkit" else [None]
    )
    for grep in scenarios:
        run_case(args, workspace, grep)
    if (workspace / "ipad-export.flashcards").is_file():
        verify_returned(workspace)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--windows-source", type=Path, required=True)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--executable", type=Path, default=ROOT / "release" / "FlashStudy-iPad-Setup.exe")
    parser.add_argument("--engine", choices=["edge", "webkit", "installer"], default="edge")
    parser.add_argument("--browsers", type=Path)
    parser.add_argument("--screenshot", type=Path)
    parser.add_argument("--cards", type=int, default=6000)
    parser.add_argument("--scenario", help="Run only the browser test whose name matches this pattern.")
    run(parser.parse_args())

