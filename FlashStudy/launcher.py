from __future__ import annotations

import argparse
import logging
import os
import socket
import sys
import threading
import time
import webbrowser
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn

from flashstudy.api import automatic_backup, create_app, ensure_version
from flashstudy.store import NAME, Store


def data_path():
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"]) / NAME
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / NAME
    return Path(os.environ.get("XDG_DATA_HOME", str(Path.home() / ".local" / "share"))) / NAME


def lock_instance(path):
    guard = open(path / "instance.lock", "a+b")
    if guard.tell() == 0:
        guard.write(b" ")
        guard.flush()
    guard.seek(0)
    try:
        if sys.platform == "win32":
            import msvcrt
            msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        guard.close()
        return None
    return guard


def ready(url):
    address = urlsplit(url)
    if address.hostname != "127.0.0.1" or not address.port:
        return False
    connection = HTTPConnection("127.0.0.1", address.port, timeout=1)
    try:
        import json
        connection.request("GET", "/api/health")
        with connection.getresponse() as response:
            return response.status == 200 and json.load(response).get("app") == NAME
    except (OSError, ValueError):
        return False
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    path = (args.data or data_path()).resolve()
    path.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=path / "flashstudy.log", encoding="utf-8", level=logging.WARNING)
    url_file = path / "instance.url"
    guard = lock_instance(path)
    if guard is None:
        for _ in range(50):
            try:
                url = url_file.read_text(encoding="ascii").strip()
                if url.startswith("http://127.0.0.1:") and ready(url):
                    if not args.no_browser:
                        webbrowser.open(url)
                    return
            except OSError:
                pass
            time.sleep(0.2)
        raise RuntimeError("FlashStudy уже запускается или завершает работу. Повторите запуск.")
    try:
        url_file.unlink(missing_ok=True)
        for stale in (path / "staging").glob("*"):
            if stale.is_file() and stale.suffix in {".incoming", ".sqlite3", ".flashcards"}:
                stale.unlink(missing_ok=True)
        store = Store(path)
        root = Path(getattr(sys, "_MEIPASS", Path(__file__).parent))
        web = root / "dist"
        if not (web / "index.html").is_file():
            raise RuntimeError("Не найдены файлы интерфейса FlashStudy.")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", args.port))
            port = listener.getsockname()[1]
            url = f"http://127.0.0.1:{port}/"
            server = None

            def shutdown():
                server.should_exit = True

            app = create_app(store, web, shutdown, port)
            cfg = uvicorn.Config(app, host="127.0.0.1", port=port, log_config=None, access_log=False,
                                 loop="asyncio", http="h11", ws="none", proxy_headers=False)
            server = uvicorn.Server(cfg)
            finished = threading.Event()

            def backups():
                while not finished.is_set():
                    try:
                        automatic_backup(store)
                    except Exception:
                        logging.exception("Ошибка автоматического резервного копирования")
                    finished.wait(60)

            # Snapshot before this process can serve updates to the existing library.
            ensure_version(store)
            backup_thread = threading.Thread(target=backups, daemon=True)
            backup_thread.start()

            def reveal():
                for _ in range(80):
                    if finished.is_set():
                        return
                    if server.started:
                        url_file.write_text(url, encoding="ascii")
                        if not args.no_browser:
                            webbrowser.open(url)
                        return
                    time.sleep(0.1)

            threading.Thread(target=reveal, daemon=True).start()
            try:
                server.run(sockets=[listener])
            finally:
                finished.set()
                backup_thread.join()
    finally:
        url_file.unlink(missing_ok=True)
        guard.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        logging.exception("Ошибка запуска")
        if sys.platform == "win32" and getattr(sys, "frozen", False) and "--no-browser" not in sys.argv:
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, str(error), NAME, 16)
        else:
            raise

