"""Run the final Windows EXE with isolated libraries and a minimal PATH."""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path


def request(url, path, body=None, raw=None, content_type=None):
    if body is not None:
        raw = json.dumps(body).encode()
        content_type = "application/json"
    headers = {"X-FlashStudy": "1"}
    if content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url + path, data=raw, headers=headers)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=30) as resp:
        return resp.read()


def payload(image):
    token = "flashstudy-smoke-boundary"
    data = (
        "--" + token + '\r\nContent-Disposition: form-data; name="file"; filename="smoke.png"\r\n'
        "Content-Type: image/png\r\n\r\n"
    ).encode() + image + ("\r\n--" + token + "--\r\n").encode()
    return data, "multipart/form-data; boundary=" + token


def launch(binary, directory, browser=None):
    env = os.environ.copy()
    env["PATH"] = str(Path(env["SYSTEMROOT"]) / "System32")
    cmd = [str(binary), "--data", str(directory)]
    if browser:
        env["BROWSER"] = browser
    else:
        cmd.append("--no-browser")
    proc = subprocess.Popen(cmd,
                            env=env, creationflags=subprocess.CREATE_NO_WINDOW)
    until = time.monotonic() + 40
    marker = directory / "instance.url"
    while time.monotonic() < until and proc.poll() is None:
        try:
            url = marker.read_text()
            if json.loads(request(url, "api/health"))["app"] == "FlashStudy":
                assert url.startswith("http://127.0.0.1:")
                return proc, url
        except (OSError, ValueError):
            time.sleep(.2)
    if proc.poll() is None:
        proc.terminate()
    log = directory / "flashstudy.log"
    raise RuntimeError(log.read_text(encoding="utf-8") if log.exists() else f"EXE failed: {proc.poll()}")


def stop(proc, url):
    try:
        request(url, "api/shutdown", {})
        assert proc.wait(timeout=20) == 0
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)


def smoke(binary, root):
    import io
    from PIL import Image

    first = root / "first"
    proc, url = launch(binary, first)
    try:
        assert b"<title>FlashStudy</title>" in request(url, "")
        deck_id = json.loads(request(url, "api/deck", {"name": "Проверка EXE"}))["id"]
        buf = io.BytesIO()
        Image.new("RGB", (850, 320), "#cfe9ff").save(buf, "PNG")
        image = buf.getvalue()
        form, mime = payload(image)
        asset = json.loads(request(url, "api/image", raw=form, content_type=mime))["id"]
        assert asset == hashlib.sha256(image).hexdigest()
        card_id = json.loads(request(url, "api/card", {"deck": deck_id, "front": "Термин", "back": "",
                                                      "backImages": [asset], "starred": True}))["id"]
        request(url, "api/study/mark", {"id": card_id, "result": True, "seconds": 1})
    finally:
        stop(proc, url)
    proc, url = launch(binary, first)
    try:
        saved = json.loads(request(url, "api/card/" + card_id))
        assert saved["starred"] == 1 and saved["correct"] == 1
        assert request(url, "api/image/" + asset + "?original=1") == image
    finally:
        stop(proc, url)
    proc, independent = launch(binary, root / "second")
    try:
        assert json.loads(request(independent, "api/library"))["decks"] == []
    finally:
        stop(proc, independent)
    recorder = root / "record_browser.py"
    recorder.write_text("import sys\nfrom pathlib import Path\nPath(sys.argv[1]).write_text(sys.argv[2])\n", encoding="utf-8")
    marker = root / "browser.url"
    browser = f'"{Path(sys.executable).as_posix()}" "{recorder.as_posix()}" "{marker.as_posix()}" %s'
    proc, requested = launch(binary, first, browser)
    try:
        until = time.monotonic() + 10
        while not marker.exists() and time.monotonic() < until:
            time.sleep(.1)
        assert marker.read_text() == requested
        repeated = subprocess.run([str(binary), "--data", str(first), "--no-browser"], timeout=20,
                                  creationflags=subprocess.CREATE_NO_WINDOW)
        assert repeated.returncode == 0
        assert (first / "instance.url").read_text() == requested
    finally:
        stop(proc, requested)
    print("Release smoke: loopback, browser handoff, single instance, minimal PATH, image upload, restart persistence, shutdown and isolated profile passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("executable", type=Path)
    parser.add_argument("--scratch", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=args.scratch) as root:
        smoke(args.executable.resolve(), Path(root).resolve())

