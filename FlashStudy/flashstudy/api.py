from __future__ import annotations

import json
import logging
import sqlite3
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from . import exchange
from .store import DEFAULTS, IMAGE_ID, NAME, VERSION, Store, asset_lists, card_filter, copy_card, day, folder_decks, get_card, get_row, now, require_name, save_card, uid

LOG = logging.getLogger(NAME)


def settings(db):
    return {**DEFAULTS, **{r["key"]: json.loads(r["value"]) for r in db.execute("SELECT * FROM settings")}}


def chosen_decks(db, scope):
    if scope.get("folder"):
        return folder_decks(db, scope["folder"])
    return scope.get("decks")


def select_cards(db, scope):
    where, params = card_filter(db, chosen_decks(db, scope), scope.get("query", ""), scope.get("filter", ""))
    return where, params


def apply_rating(db, key, result, seconds):
    row = get_row(db, "cards", key)
    level, due = row["level"], row["due"]
    if result is not None:
        intervals = settings(db)["intervals"]
        step = min(level, len(intervals) - 1)
        due = now() + (intervals[step] * 86400 if result else 600)
        level = min(level + 1, len(intervals)) if result else 0
    db.execute("""UPDATE cards SET seen=?,due=?,level=?,correct=correct+?,wrong=wrong+? WHERE id=?""",
               (now(), due, level, int(result is True), int(result is False), key))
    db.execute("INSERT INTO events VALUES(?,?,?,?,?,?)", (uid(), key, now(), day(), result, seconds))


def ensure_version(store):
    with store.db() as db:
        version = db.execute("SELECT value FROM settings WHERE key='__appVersion'").fetchone()
        previous = json.loads(version[0]) if version else None
        has_data = db.execute("SELECT EXISTS(SELECT 1 FROM decks UNION ALL SELECT 1 FROM folders)").fetchone()[0]
    if previous and previous != VERSION and has_data:
        exchange.write_backup(store, store.path / "backups" / "before-update")
    if previous != VERSION:
        with store.db(True) as db:
            db.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", ("__appVersion", json.dumps(VERSION)))


def automatic_backup(store, check_version=False):
    if check_version:
        ensure_version(store)
    with store.db() as db:
        prefs = settings(db)
        row = db.execute("SELECT value FROM settings WHERE key='__lastBackup'").fetchone()
        has_data = db.execute("SELECT EXISTS(SELECT 1 FROM decks UNION ALL SELECT 1 FROM folders)").fetchone()[0]
    if not has_data or not prefs["backupEvery"] or (row and now() - json.loads(row[0]) < prefs["backupEvery"] * 86400):
        return
    root = Path(prefs["backupFolder"]) if prefs["backupFolder"] else store.path / "backups" / "auto"
    exchange.write_backup(store, root)
    import re
    pattern = re.compile(r"FlashStudy-\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d-[\da-f]{6}\.flashcards")
    copies = sorted((p for p in root.iterdir() if p.is_file() and pattern.fullmatch(p.name)), reverse=True)
    for old in copies[prefs["backupKeep"]:]:
        old.unlink()
    with store.db(True) as db:
        db.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", ("__lastBackup", str(now())))


def create_app(store: Store, web=None, shutdown=None, app_port=None):
    app = FastAPI(title=NAME, docs_url=None, redoc_url=None, openapi_url=None)
    downloads = {}

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        host = request.headers.get("host", "")
        if app_port and host != f"127.0.0.1:{app_port}":
            return JSONResponse({"detail": "Доступ разрешён только с этого компьютера."}, 403)
        if request.method not in ("GET", "HEAD"):
            origin = request.headers.get("origin")
            if request.headers.get("x-flashstudy") != "1" or (origin and (urlsplit(origin).scheme != "http" or urlsplit(origin).netloc != host)):
                return JSONResponse({"detail": "Запрос отклонён."}, 403)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        if request.url.path.startswith("/api") and not request.url.path.startswith("/api/image/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    def invalid(_request, _error):
        return JSONResponse({"detail": "Проверьте параметры запроса."}, 422)

    def rejected(_request, error):
        detail = str(error) if isinstance(error, ValueError) and type(error) is ValueError else "Файл повреждён или данные имеют неверный формат."
        return JSONResponse({"detail": detail}, 400)

    for exception in (ValueError, KeyError, TypeError, zipfile.BadZipFile, OverflowError):
        app.add_exception_handler(exception, rejected)

    def io_error(_request, error):
        LOG.error("Ошибка операции с файлами или базой данных", exc_info=error)
        return JSONResponse({"detail": "Не удалось выполнить операцию. Проверьте свободное место и доступ к файлам."}, 500)

    app.add_exception_handler(OSError, io_error)
    app.add_exception_handler(sqlite3.DatabaseError, io_error)

    @app.get("/api/health")
    def health():
        return {"app": NAME, "version": VERSION}

    @app.get("/api/library")
    def library():
        with store.db() as db:
            return {"folders": [dict(r) for r in db.execute("SELECT * FROM folders ORDER BY name")],
                    "decks": [dict(r) for r in db.execute("""SELECT d.*,count(c.id) total,
                        COALESCE(sum(c.starred),0) stars, COALESCE(sum(c.seen>0),0) studied,
                        COALESCE(max(c.seen),0) last
                        FROM decks d LEFT JOIN cards c ON c.deck=d.id GROUP BY d.id""")],
                    "settings": {key: value for key, value in settings(db).items() if key in DEFAULTS},
                    "path": str(store.path), "version": VERSION}

    @app.post("/api/folder")
    def folder(data: dict):
        key = data.get("id")
        name = require_name(data.get("name"))
        with store.db(True) as db:
            if key:
                get_row(db, "folders", key)
                db.execute("UPDATE folders SET name=? WHERE id=?", (name, key))
            else:
                parent = data.get("parent")
                if parent:
                    get_row(db, "folders", parent)
                key = uid()
                db.execute("INSERT INTO folders VALUES(?,?,?)", (key, parent, name))
        return {"id": key}

    @app.post("/api/deck")
    def deck(data: dict):
        key = data.get("id")
        with store.db(True) as db:
            row = get_row(db, "decks", key) if key else {}
            row = {**dict(row), **data}
            name = require_name(row.get("name"))
            dest = row.get("folder")
            if dest:
                get_row(db, "folders", dest)
            description = str(row.get("description", ""))[:20000]
            favorite = int(bool(row.get("favorite")))
            if key and not data.get("copy"):
                db.execute("UPDATE decks SET name=?,description=?,favorite=?,folder=?,updated=? WHERE id=?",
                           (name, description, favorite, dest, now(), key))
            else:
                new_key = uid()
                db.execute("INSERT INTO decks(id,name,description,favorite,folder,created,updated) VALUES(?,?,?,?,?,?,?)",
                           (new_key, name, description, favorite, dest, now(), now()))
                if key:
                    for card_id, in db.execute("SELECT id FROM cards WHERE deck=? ORDER BY position,id", (key,)).fetchall():
                        copy_card(db, card_id, new_key)
                key = new_key
        return {"id": key}

    @app.post("/api/remove")
    def remove(data: dict):
        kinds = {"deck": "decks", "folder": "folders"}
        table = kinds.get(data.get("kind"))
        if not table:
            raise ValueError("Неизвестный тип объекта.")
        with store.db(True) as db:
            db.execute(f"DELETE FROM {table} WHERE id=?", (data["id"],))
        return {"ok": True}

    @app.post("/api/open")
    def open_deck(data: dict):
        with store.db(True) as db:
            db.execute("UPDATE decks SET opened=? WHERE id=?", (now(), data["id"]))
        return {"ok": True}

    @app.post("/api/cards")
    def cards(data: dict):
        with store.db() as db:
            where, params = select_cards(db, data)
            start = max(0, int(data.get("offset", 0)))
            limit = min(150, max(1, int(data.get("limit", 30))))
            count = db.execute("SELECT count(*) FROM cards c" + where, params).fetchone()[0]
            rs = db.execute("SELECT c.* FROM cards c" + where + " ORDER BY c.deck,c.position,c.id LIMIT ? OFFSET ?",
                            [*params, limit, start])
            return {"cards": asset_lists(db, [dict(r) for r in rs]), "total": count}

    @app.get("/api/card/{key}")
    def card(key: str):
        with store.db() as db:
            return get_card(db, key)

    @app.post("/api/card")
    def put_card(data: dict):
        with store.db(True) as db:
            get_row(db, "decks", data["deck"])
            return get_card(db, save_card(db, data, data["deck"], data.get("id")))

    @app.post("/api/bulk")
    def bulk(data: dict):
        action = data["action"]
        keys = list(dict.fromkeys(data.get("ids", [])))
        with store.db(True) as db:
            if data.get("scope") is not None:
                where, params = select_cards(db, data["scope"])
                keys = [r[0] for r in db.execute("SELECT c.id FROM cards c" + where + " ORDER BY c.deck,c.position,c.id", params)]
            get_ids = "SELECT value FROM json_each(?)"
            serialized = json.dumps(keys)
            affected = [r[0] for r in db.execute(f"SELECT DISTINCT deck FROM cards WHERE id IN ({get_ids})", (serialized,))]
            result = []
            if action == "delete":
                db.execute(f"DELETE FROM cards WHERE id IN ({get_ids})", (serialized,))
            elif action in ("star", "unstar"):
                db.execute(f"UPDATE cards SET starred=? WHERE id IN ({get_ids})", (int(action == "star"), serialized))
            elif action in ("copy", "move", "duplicate"):
                dest = data.get("target")
                if action != "duplicate":
                    get_row(db, "decks", dest)
                    affected.append(dest)
                for key in keys:
                    card_row = get_row(db, "cards", key)
                    target = card_row["deck"] if action == "duplicate" else dest
                    if action != "move":
                        result.append(copy_card(db, key, target))
                    elif card_row["deck"] != target:
                        pos = db.execute("SELECT COALESCE(MAX(position),-1)+1 FROM cards WHERE deck=?", (target,)).fetchone()[0]
                        db.execute("UPDATE cards SET deck=?,position=? WHERE id=?", (target, pos, key))
            else:
                raise ValueError("Неизвестное действие.")
            db.executemany("UPDATE decks SET updated=? WHERE id=?", [(now(), key) for key in affected])
        return {"ids": result}

    @app.post("/api/order")
    def order(data: dict):
        with store.db(True) as db:
            card = get_row(db, "cards", data["id"])
            ids = [r[0] for r in db.execute("SELECT id FROM cards WHERE deck=? ORDER BY position,id", (card["deck"],))]
            if "position" in data:
                destination = int(data["position"]) - 1
                if not 0 <= destination < len(ids):
                    raise ValueError("Укажите позицию от 1 до " + str(len(ids)) + ".")
            else:
                target = data["before"]
                if target not in ids:
                    raise ValueError("Карточки должны принадлежать одному набору.")
                destination = ids.index(target)
            if ids[destination] != card["id"]:
                ids.remove(card["id"])
                ids.insert(destination, card["id"])
                # Normalise the set since deletions may leave gaps in positions.
                db.executemany("UPDATE cards SET position=? WHERE id=?", enumerate(ids))
                db.execute("UPDATE decks SET updated=? WHERE id=?", (now(), card["deck"]))
        return {"ok": True}

    @app.post("/api/image")
    def image_upload(file: UploadFile = File(...)):
        with store.db(True) as db:
            key = store.put_asset(db, file.file.read(40 * 1024**2 + 1))
            row = get_row(db, "assets", key)
            return {k: row[k] for k in ("id", "width", "height")}

    @app.get("/api/image/{key}")
    def image(key: str, original: bool = False):
        if not IMAGE_ID.fullmatch(key):
            raise HTTPException(404, "Изображение отсутствует.")
        with store.db() as db:
            row = db.execute("SELECT mime FROM assets WHERE id=?", (key,)).fetchone()
        if not row:
            raise HTTPException(404, "Изображение отсутствует.")
        path = store.asset_path(key, not original)
        if not path.is_file() and not original:
            path = store.asset_path(key)
            original = True
        if not path.is_file():
            raise HTTPException(404, "Файл изображения отсутствует.")
        return FileResponse(path, media_type=row["mime"] if original else "image/webp",
                            headers={"Cache-Control": "private, max-age=86400"})

    @app.post("/api/study")
    def study(data: dict):
        with store.db() as db:
            where, params = select_cards(db, data)
            sort = "c.deck,c.position,c.id"
            if data.get("mode") == "review":
                where += (" AND " if where else " WHERE ") + "c.due<=?"
                params.append(now())
                sort = "c.due,c.deck,c.position,c.id"
            rows = db.execute("SELECT c.id,c.starred FROM cards c" + where + " ORDER BY " + sort, params)
            return [dict(row) for row in rows]

    @app.post("/api/study/mark")
    def mark(data: dict):
        rating = data.get("result")
        if rating is not None and type(rating) is not bool:
            raise ValueError("Некорректная оценка.")
        with store.db(True) as db:
            apply_rating(db, data["id"], rating, max(0, min(600, int(data.get("seconds", 0)))))
        return {"ok": True}

    @app.get("/api/session/{key}")
    def session(key: str):
        with store.db() as db:
            value = db.execute("SELECT value FROM sessions WHERE key=?", (key,)).fetchone()
            return json.loads(value[0]) if value else None

    @app.put("/api/session/{key}")
    def save_session(key: str, data: dict):
        with store.db(True) as db:
            if data.get("mark"):
                rating = data["mark"].get("result")
                if rating is not None and type(rating) is not bool:
                    raise ValueError("Некорректная оценка.")
                apply_rating(db, data["mark"]["id"], rating, max(0, min(600, int(data["mark"].get("seconds", 0)))))
            progress = data.get("progress")
            value = json.dumps({**progress, "scope": data.get("scope", {})} if progress else None)
            db.execute("INSERT OR REPLACE INTO sessions VALUES(?,?,?)", (key, value, now()))
        return {"ok": True}

    @app.get("/api/stats")
    def stats():
        with store.db() as db:
            total = dict(db.execute("""SELECT count(*) total, COALESCE(sum(seen>0),0) studied,
                COALESCE(sum(starred),0) stars, COALESCE(sum(correct),0) correct,
                COALESCE(sum(wrong),0) wrong FROM cards""").fetchone())
            timeline = [dict(r) for r in db.execute("""SELECT day,count(DISTINCT card) cards,count(*) attempts,
                 sum(seconds) seconds, COALESCE(sum(result=1),0) correct,COALESCE(sum(result=0),0) wrong
                 FROM events GROUP BY day ORDER BY day DESC""")]
            hard = [dict(r) for r in db.execute("""SELECT c.id,c.front_text,c.back_text,c.wrong,c.correct,d.name,d.id deck
                FROM cards c JOIN decks d ON d.id=c.deck WHERE wrong>0 ORDER BY wrong DESC,correct LIMIT 30""")]
            return {**total, "today": next((row["cards"] for row in timeline if row["day"] == day()), 0),
                    "seconds": sum(row["seconds"] for row in timeline), "days": timeline, "hard": hard}

    @app.post("/api/stats/reset")
    def reset(data: dict):
        with store.db(True) as db:
            db.execute("DELETE FROM events WHERE card IN (SELECT id FROM cards WHERE deck=?)", (data["id"],))
            db.execute("UPDATE cards SET correct=0,wrong=0,seen=0,due=0,level=0 WHERE deck=?", (data["id"],))
            for key, value in db.execute("SELECT key,value FROM sessions").fetchall():
                progress = json.loads(value)
                if not progress:
                    continue
                decks = chosen_decks(db, progress.get("scope", {}))
                if decks is None or data["id"] in decks:
                    db.execute("DELETE FROM sessions WHERE key=?", (key,))
        return {"ok": True}

    @app.post("/api/settings")
    def set_settings(data: dict):
        with store.db(True) as db:
            if data.get("reset"):
                db.executemany("DELETE FROM settings WHERE key=?", [(key,) for key in DEFAULTS])
                return DEFAULTS
            result = {key: value for key, value in data.items() if key in DEFAULTS}
            for key, options in {"theme": ("system", "light", "dark"), "direction": ("front", "back", "random"),
                                 "cardSize": ("normal", "large", "wide")}.items():
                if key in result and result[key] not in options:
                    raise ValueError("Некорректная настройка.")
            for key, limits in {"font": (13, 24), "animation": (0, 1000), "backupEvery": (0, 365),
                                "backupKeep": (1, 100)}.items():
                if key in result and not limits[0] <= int(result[key]) <= limits[1]:
                    raise ValueError("Значение настройки вне допустимого диапазона.")
                if key in result:
                    result[key] = int(result[key])
            if "intervals" in result and (not 1 <= len(result["intervals"]) <= 20 or
                    any(type(v) is not int or not 1 <= v <= 3650 for v in result["intervals"])):
                raise ValueError("Укажите от 1 до 20 интервалов в днях (от 1 до 3650).")
            if "keys" in result and (set(result["keys"]) != set(DEFAULTS["keys"]) or
                    len(set(result["keys"].values())) != len(DEFAULTS["keys"]) or
                    any(not isinstance(v, str) or not v or len(v) > 40 or v == "Escape" for v in result["keys"].values())):
                raise ValueError("Горячие клавиши должны быть уникальными. Escape зарезервирована.")
            if result.get("backupFolder") and (not Path(result["backupFolder"]).is_absolute() or
                                                 str(result["backupFolder"]).startswith(("//", "\\\\"))):
                raise ValueError("Укажите полный путь к папке.")
            db.executemany("INSERT OR REPLACE INTO settings VALUES(?,?)", [(k, json.dumps(v)) for k, v in result.items()])
            return {key: value for key, value in settings(db).items() if key in DEFAULTS}

    def stage(file):
        import shutil
        path = exchange.temp_path(store, ".incoming")
        try:
            file.file.seek(0, 2)
            if file.file.tell() > exchange.MAX_ARCHIVE:
                raise ValueError("Файл превышает допустимый размер.")
            file.file.seek(0)
            with path.open("wb") as target:
                shutil.copyfileobj(file.file, target, 1024**2)
            return path
        except BaseException:
            path.unlink(missing_ok=True)
            raise

    @app.post("/api/import")
    def import_file(file: UploadFile = File(...), options: str = Form("{}")):
        data = json.loads(options)
        extension = Path(file.filename or "input.txt").suffix.lower()
        path = stage(file)
        try:
            if data.get("preview"):
                result = exchange.load_import(path, extension, data)
                if result.get("type") == "backup":
                    return {"backup": True}
                decks = result["decks"]
                samples = [{"front": exchange.clean(c.get("front"))[0], "back": exchange.clean(c.get("back"))[0],
                            "images": len(c.get("frontImages", [])) + len(c.get("backImages", []))}
                           for d in decks[:5] for c in d["cards"][:10]][:10]
                return {"total": sum(len(d["cards"]) for d in decks), "decks": len(decks),
                        "sample": samples, "skipped": result.get("skipped", 0)}
            return exchange.import_cards(store, path, extension, data, data.get("target"), data.get("duplicate", "skip"), data.get("folder"))
        finally:
            path.unlink(missing_ok=True)

    @app.post("/api/export")
    def export(data: dict):
        path = exchange.temp_path(store, ".flashcards")
        try:
            if data.get("backup"):
                exchange.backup(store, path)
                name = "FlashStudy-backup.flashcards"
            else:
                with store.db() as db:
                    decks = chosen_decks(db, data)
                    folders = []
                    if decks is None or data.get("folder"):
                        all_folders = [dict(r) for r in db.execute("SELECT * FROM folders")]
                        if data.get("folder"):
                            allowed = {data["folder"]}
                            before = 0
                            while before != len(allowed):
                                before = len(allowed)
                                allowed.update(f["id"] for f in all_folders if f["parent"] in allowed)
                            folders = [{**f, "parent": f["parent"] if f["parent"] in allowed else None}
                                       for f in all_folders if f["id"] in allowed]
                        else:
                            folders = all_folders
                    if decks is None:
                        decks = [r[0] for r in db.execute("SELECT id FROM decks ORDER BY name,id")]
                exchange.export_share(store, path, decks, folders, data.get("filter", ""), data.get("ids"),
                                      data.get("stars", False), not any(data.get(k) for k in ("filter", "ids", "query")),
                                      data.get("query", ""))
                name = "FlashStudy-sets.flashcards"
            if data.get("direct"):
                return FileResponse(path, filename=name, media_type="application/zip", background=BackgroundTask(path.unlink, missing_ok=True))
            key = uid()
            with store.lock:
                for expired in [k for k, item in downloads.items() if item[2] < now()]:
                    downloads.pop(expired)[0].unlink(missing_ok=True)
                downloads[key] = (path, name, now() + 1800)
            return {"url": "/api/download/" + key, "name": name}
        except BaseException:
            path.unlink(missing_ok=True)
            raise

    @app.post("/api/backup")
    def backup_now():
        with store.db() as db:
            folder_name = settings(db)["backupFolder"]
        destination = Path(folder_name) if folder_name else store.path / "backups" / "manual"
        return {"path": str(exchange.write_backup(store, destination))}

    @app.get("/api/download/{key}")
    def download(key: str):
        with store.lock:
            item = downloads.pop(key, None)
        if not item:
            raise HTTPException(404, "Подготовьте файл для скачивания снова.")
        path, name, expires = item
        if expires < now():
            path.unlink(missing_ok=True)
            raise HTTPException(404, "Срок скачивания истёк.")
        return FileResponse(path, filename=name, media_type="application/zip",
                            background=BackgroundTask(path.unlink, missing_ok=True))

    @app.post("/api/restore")
    def restore(file: UploadFile = File(...)):
        path = stage(file)
        try:
            exchange.restore(store, path)
            return {"ok": True}
        finally:
            path.unlink(missing_ok=True)

    @app.post("/api/shutdown")
    def stop():
        if shutdown:
            shutdown()
        return {"ok": True}

    if web:
        app.mount("/", StaticFiles(directory=web, html=True), name="interface")
    return app

