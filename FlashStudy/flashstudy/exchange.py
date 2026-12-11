from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime
from html import escape
from pathlib import Path, PurePosixPath

from .store import IMAGE_ID, SCHEMA_VERSION, asset_lists, card_filter, clean, get_row, migrate, require_name, save_card, uid

MAX_ARCHIVE = 100 * 1024**3
MAX_TEXT = 64 * 1024**2
MAX_IMAGE = 40 * 1024**2


def temp_path(store, suffix):
    with tempfile.NamedTemporaryFile(dir=store.tmp, suffix=suffix, delete=False) as file:
        return Path(file.name)


def checked_zip(path):
    archive = zipfile.ZipFile(path)
    try:
        names = set()
        total = 0
        for item in archive.infolist():
            name = item.filename
            parts = name.rstrip("/").split("/")
            if (not name or any(part in ("", ".", "..") for part in parts) or "\\" in name
                    or ":" in name or name in names or item.flag_bits & 1
                    or item.external_attr >> 16 & 0o170000 == 0o120000
                    or PurePosixPath(name).is_absolute()):
                raise ValueError("Архив содержит небезопасные или повторяющиеся пути.")
            names.add(name)
            total += item.file_size
        if total > MAX_ARCHIVE or len(names) > 500_000:
            raise ValueError("Архив превышает допустимый размер.")
        return archive
    except BaseException:
        archive.close()
        raise


def read_limited(archive, name, limit):
    if archive.getinfo(name).file_size > limit:
        raise ValueError("Файл внутри архива превышает допустимый размер.")
    with archive.open(name) as file:
        result = file.read(limit + 1)
    if len(result) > limit:
        raise ValueError("Файл внутри архива превышает допустимый размер.")
    return result


def export_share(store, path, decks, folders, condition, ids, stars, keep_empty=False, query=""):
    with store.db() as db, zipfile.ZipFile(path, "w", allowZip64=True) as archive:
        assets = set()
        folder_ids = {row["id"] for row in folders}
        file = zipfile.ZipInfo("manifest.json")
        file.compress_type = zipfile.ZIP_DEFLATED
        encode = lambda obj: json.dumps(obj, ensure_ascii=False).encode("utf-8")
        with archive.open(file, "w", force_zip64=True) as manifest_file:
            header = {"format": "FlashStudy", "version": 1, "type": "share", "folders": folders}
            manifest_file.write(encode(header)[:-1] + b', "decks": [')
            first_deck = True
            for key in dict.fromkeys(decks):
                row = get_row(db, "decks", key)
                where, params = card_filter(db, [key], query=query, condition=condition)
                if ids:
                    where += " AND c.id IN (SELECT value FROM json_each(?))"
                    params.append(json.dumps(ids))
                cursor = db.execute("SELECT c.id,c.front,c.back,c.starred FROM cards c" + where +
                                    " ORDER BY c.position,c.id", params)
                batch = cursor.fetchmany(128)
                if not batch and not keep_empty:
                    continue
                if not first_deck:
                    manifest_file.write(b",")
                first_deck = False
                deck = {"name": row["name"], "description": row["description"],
                        "folder": row["folder"] if row["folder"] in folder_ids else None}
                manifest_file.write(encode(deck)[:-1] + b', "cards": [')
                first_card = True
                while batch:
                    for card in asset_lists(db, [dict(r) for r in batch]):
                        exported = {side: card[side] for side in ("front", "back")}
                        for side in ("frontImages", "backImages"):
                            exported[side] = [image["id"] for image in card[side]]
                            assets.update(exported[side])
                        if stars:
                            exported["starred"] = bool(card["starred"])
                        if not first_card:
                            manifest_file.write(b",")
                        first_card = False
                        manifest_file.write(encode(exported))
                    batch = cursor.fetchmany(128)
                manifest_file.write(b"]}")
            manifest_file.write(b"]}")
        for key in sorted(assets):
            if not store.asset_path(key).is_file():
                raise ValueError("В библиотеке отсутствует изображение. Экспорт прерван.")
            archive.write(store.asset_path(key), "images/" + key)


def backup(store, path):
    snapshot = temp_path(store, ".sqlite3")
    try:
        with store.db() as db:
            with closing(sqlite3.connect(snapshot)) as output:
                db.backup(output)
            with zipfile.ZipFile(path, "w", allowZip64=True) as archive:
                archive.writestr("manifest.json", json.dumps({"format": "FlashStudy", "version": 1, "type": "backup"}))
                archive.write(snapshot, "library.sqlite3", zipfile.ZIP_DEFLATED)
                for key, in db.execute("SELECT DISTINCT asset FROM card_assets"):
                    if not store.asset_path(key).is_file():
                        raise ValueError("В библиотеке отсутствует изображение. Копия не создана.")
                    archive.write(store.asset_path(key), "images/" + key)
    finally:
        snapshot.unlink(missing_ok=True)


def manifest(archive):
    data = json.loads(read_limited(archive, "manifest.json", MAX_TEXT))
    if not isinstance(data, dict) or data.get("format") != "FlashStudy" or data.get("version") != 1:
        raise ValueError("Формат или версия архива не поддерживается.")
    return data


def write_backup(store, directory):
    directory.mkdir(parents=True, exist_ok=True)
    name = "FlashStudy-" + datetime.now().strftime("%Y-%m-%d_%H-%M-%S") + "-" + uid()[:6] + ".flashcards"
    part = directory / (name + ".part")
    try:
        backup(store, part)
        result = directory / name
        part.replace(result)
        return result
    finally:
        part.unlink(missing_ok=True)


def restore(store, path):
    snapshot = temp_path(store, ".sqlite3")
    try:
        with store.lock, checked_zip(path) as archive:
            if manifest(archive).get("type") != "backup":
                raise ValueError("Для восстановления нужна полная резервная копия.")
            import shutil
            with archive.open("library.sqlite3") as incoming, snapshot.open("wb") as target:
                shutil.copyfileobj(incoming, target, 1024**2)
            with closing(sqlite3.connect(snapshot)) as source, store.db() as destination:
                source.execute("PRAGMA trusted_schema=OFF")
                version = source.execute("PRAGMA user_version").fetchone()[0]
                if not 1 <= version <= SCHEMA_VERSION:
                    raise ValueError("Версия базы данных в копии не поддерживается.")
                schema = "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name"
                entries = [tuple(r) for r in destination.execute(schema)]
                previous = [entry for entry in entries if entry[1] != "cards_deck_starred"] if version == 1 else entries
                if source.execute(schema).fetchall() != previous:
                    raise ValueError("Структура базы данных в копии не совпадает с форматом FlashStudy.")
                if source.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or source.execute("PRAGMA foreign_key_check").fetchone():
                    raise ValueError("Резервная копия содержит повреждённую базу данных.")
                migrate(source, version)
                for card_id, front, back, front_text, back_text in source.execute(
                        "SELECT id,front,back,front_text,back_text FROM cards"):
                    safe_front, plain_front = clean(front)
                    safe_back, plain_back = clean(back)
                    if (safe_front, safe_back, plain_front, plain_back) != (front, back, front_text, back_text):
                        source.execute("UPDATE cards SET front=?,back=?,front_text=?,back_text=? WHERE id=?",
                                       (safe_front, safe_back, plain_front, plain_back, card_id))
                source.commit()
                for key, in source.execute("SELECT DISTINCT asset FROM card_assets"):
                    if not IMAGE_ID.fullmatch(key):
                        raise ValueError("Резервная копия содержит некорректное изображение.")
                    raw = read_limited(archive, "images/" + key, MAX_IMAGE)
                    if hashlib.sha256(raw).hexdigest() != key:
                        raise ValueError("Контрольная сумма изображения в копии не совпадает.")
                    store.put_asset(destination, raw)
                destination.rollback()
                if destination.execute("SELECT EXISTS(SELECT 1 FROM decks UNION ALL SELECT 1 FROM folders UNION ALL SELECT 1 FROM settings UNION ALL SELECT 1 FROM sessions)").fetchone()[0]:
                    write_backup(store, store.path / "backups" / "before-restore")
                source.backup(destination)
    finally:
        snapshot.unlink(missing_ok=True)


def plain_card(a, b):
    return {"front": escape(str(a if a is not None else "")).replace("\n", "<br>"),
            "back": escape(str(b if b is not None else "")).replace("\n", "<br>")}


def normalise(data):
    if isinstance(data, list):
        result = {"decks": [{"name": "Импортированные карточки", "cards": data}]}
    elif isinstance(data, dict) and "decks" in data:
        result = data
    elif isinstance(data, dict) and "cards" in data:
        result = {"decks": [data]}
    else:
        raise ValueError("В файле не найден список карточек.")
    decks = result.get("decks")
    if not isinstance(decks, list) or not decks:
        raise ValueError("В файле не найдено ни одного набора.")
    for deck in decks:
        if not isinstance(deck, dict) or not isinstance(deck.get("cards"), list):
            raise ValueError("Некорректный список карточек.")
        for index, card in enumerate(deck["cards"]):
            if isinstance(card, list) and len(card) == 2:
                deck["cards"][index] = plain_card(*card)
            elif isinstance(card, dict) and "term" in card and "definition" in card:
                deck["cards"][index] = plain_card(card["term"], card["definition"])
            elif not isinstance(card, dict):
                raise ValueError("Не удалось прочитать одну из карточек.")
    return result


def load_import(path, extension, config):
    if extension == ".flashcards":
        with checked_zip(path) as archive:
            data = manifest(archive)
            return data if data.get("type") == "backup" else normalise(data)
    if path.stat().st_size > MAX_TEXT:
        raise ValueError("Таблица или текстовый файл превышает 64 МБ.")
    if extension == ".xlsx":
        from openpyxl import load_workbook
        with checked_zip(path) as workbook_zip:
            if sum(item.file_size for item in workbook_zip.infolist()) > 256 * 1024**2:
                raise ValueError("Размер распакованных данных таблицы превышает 256 МБ.")
        with path.open("rb") as file:
            workbook = load_workbook(file, read_only=True, data_only=True)
            try:
                rows = list(workbook.active.iter_rows(min_col=1, max_col=2, values_only=True))
            finally:
                workbook.close()
    else:
        raw = path.read_bytes()
        try:
            text = raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("cp1251")
        if extension == ".json":
            return normalise(json.loads(text))
        if extension not in {".txt", ".csv", ".tsv", ""}:
            raise ValueError("Поддерживаются TXT, CSV, TSV, XLSX, JSON и .flashcards.")
        sep = config.get("separator") or ("\t" if extension != ".csv" else "")
        row_sep = config.get("rowSeparator") or "\n"
        if not sep:
            try:
                sep = csv.Sniffer().sniff(text[:4096], delimiters=",;\t").delimiter
            except csv.Error:
                sep = ","
        if row_sep == "\n" and len(sep) == 1:
            rows = list(csv.reader(io.StringIO(text, newline=""), delimiter=sep))
        else:
            rows = [line.split(sep, 1) for line in text.split(row_sep)]
    if config.get("header"):
        rows = rows[1:]
    result = []
    skipped = 0
    for row in rows:
        if len(row) >= 2 and all(value is not None and str(value).strip() for value in row[:2]):
            result.append(plain_card(*row[:2]))
        elif any(value is not None and str(value).strip() for value in row):
            skipped += 1
    if not result:
        raise ValueError("Не найдено строк с заполненными термином и определением. Проверьте разделители.")
    return {"decks": [{"name": "Импортированные карточки", "cards": result}], "skipped": skipped}


def import_cards(store, path, extension, config, target, duplicate, folder):
    data = load_import(path, extension, config)
    if data.get("type") == "backup":
        raise ValueError("Откройте настройки, чтобы восстановить резервную копию.")
    if duplicate not in {"skip", "copy", "update"}:
        raise ValueError("Выберите способ обработки дубликатов.")
    imported = skipped = updated = 0
    from contextlib import nullcontext
    with store.db(True) as db, (checked_zip(path) if extension == ".flashcards" else nullcontext()) as archive:
        if target:
            get_row(db, "decks", target)
        if folder:
            get_row(db, "folders", folder)
        folders = {}
        pending = list(data.get("folders", [])) if not target else []
        while pending:
            ready = [entry for entry in pending if not entry.get("parent") or entry["parent"] in folders]
            if not ready:
                raise ValueError("Архив содержит некорректную вложенность папок.")
            for entry in ready:
                key = uid()
                db.execute("INSERT INTO folders VALUES (?,?,?)", (key, folders.get(entry.get("parent"), folder), require_name(entry["name"])))
                folders[entry["id"]] = key
                pending.remove(entry)
        loaded = set()
        indexes = {}
        from .store import now
        for deck in data["decks"]:
            deck_id = target or uid()
            if not target:
                db.execute("INSERT INTO decks(id,folder,name,description,created,updated) VALUES(?,?,?,?,?,?)",
                           (deck_id, folders.get(deck.get("folder"), folder),
                            require_name(config.get("name") if len(data["decks"]) == 1 and config.get("name") else deck.get("name", "Импорт")),
                            str(deck.get("description", ""))[:20000], now(), now()))
            if deck_id not in indexes:
                existing = {}
                existing_cards = asset_lists(db, [dict(r) for r in db.execute("SELECT * FROM cards WHERE deck=? ORDER BY position", (deck_id,))])
                for old in existing_cards:
                    existing.setdefault(duplicate_key(old), old["id"])
                indexes[deck_id] = existing
            existing = indexes[deck_id]
            for card in deck["cards"]:
                identity = duplicate_key(card)
                previous = existing.get(identity)
                if previous and duplicate == "skip":
                    skipped += 1
                    continue
                for side in ("frontImages", "backImages"):
                    keys = card.get(side, [])
                    if not isinstance(keys, list) or len(keys) > 100:
                        raise ValueError("Некорректный список изображений.")
                    for image in keys:
                        if not archive or not isinstance(image, str) or not IMAGE_ID.fullmatch(image):
                            raise ValueError("Встроенные изображения поддерживаются в файлах .flashcards.")
                        if image not in loaded:
                            raw = read_limited(archive, "images/" + image, MAX_IMAGE)
                            if store.put_asset(db, raw) != image:
                                raise ValueError("Изображение в архиве повреждено.")
                            loaded.add(image)
                is_update = bool(previous and duplicate == "update")
                key = save_card(db, card, deck_id, previous if is_update else None)
                existing.setdefault(identity, key)
                if is_update:
                    updated += 1
                else:
                    imported += 1
    return {"imported": imported, "updated": updated, "skipped": skipped}


def duplicate_key(card):
    term = clean(card.get("front"))[1].casefold()
    if term:
        return ("term", term)
    images = card.get("frontImages", [])
    return ("images", tuple(img["id"] if isinstance(img, dict) else img for img in images))

