from __future__ import annotations

import hashlib
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from html import unescape
from pathlib import Path
from threading import RLock

import bleach
from bleach.css_sanitizer import CSSSanitizer

NAME = "FlashStudy"
VERSION = "1.0.0"
SCHEMA_VERSION = 2
IMAGE_ID = re.compile(r"[0-9a-f]{64}")
DEFAULTS = {
    "theme": "system", "font": 16, "cardSize": "large", "animation": 280,
    "direction": "front", "shuffle": False, "intervals": [1, 3, 7, 14, 30, 60],
    "backupEvery": 7, "backupKeep": 5, "backupFolder": "", "keys": {
        "flip": "Space", "next": "ArrowRight", "prev": "ArrowLeft", "star": "KeyS",
        "wrong": "Digit1", "right": "Digit2", "full": "KeyF"
    }
}

SCHEMA = """
CREATE TABLE folders(id TEXT PRIMARY KEY, parent TEXT REFERENCES folders(id) ON DELETE CASCADE,
                     name TEXT NOT NULL);
CREATE TABLE decks(id TEXT PRIMARY KEY, folder TEXT REFERENCES folders(id) ON DELETE CASCADE,
                   name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', favorite INTEGER NOT NULL DEFAULT 0,
                   created INTEGER NOT NULL, updated INTEGER NOT NULL, opened INTEGER NOT NULL DEFAULT 0);
CREATE TABLE cards(id TEXT PRIMARY KEY, deck TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
                   position INTEGER NOT NULL, front TEXT NOT NULL, back TEXT NOT NULL,
                   front_text TEXT NOT NULL, back_text TEXT NOT NULL, starred INTEGER NOT NULL DEFAULT 0,
                   created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0,
                   level INTEGER NOT NULL DEFAULT 0, correct INTEGER NOT NULL DEFAULT 0, wrong INTEGER NOT NULL DEFAULT 0);
CREATE TABLE assets(id TEXT PRIMARY KEY, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL);
CREATE TABLE card_assets(card TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
                         side TEXT NOT NULL CHECK(side IN ('front','back')), position INTEGER NOT NULL,
                         asset TEXT NOT NULL REFERENCES assets(id), PRIMARY KEY(card,side,position));
CREATE TABLE events(id TEXT PRIMARY KEY, card TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
                    at INTEGER NOT NULL, day TEXT NOT NULL, result INTEGER, seconds INTEGER NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sessions(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX decks_folder ON decks(folder);
CREATE INDEX cards_deck ON cards(deck, position, id);
CREATE INDEX cards_due ON cards(deck, due);
CREATE INDEX assets_used ON card_assets(asset);
CREATE INDEX events_card ON events(card,at);
CREATE INDEX events_date ON events(day,card);
PRAGMA user_version=1;
"""
MIGRATIONS = {2: """
CREATE INDEX cards_deck_starred ON cards(deck, starred, position);
PRAGMA user_version=2;
"""}


def migrate(db, version):
    remaining = [MIGRATIONS[target] for target in range(version + 1, SCHEMA_VERSION + 1)]
    if remaining:
        db.executescript("BEGIN IMMEDIATE;\n" + "\n".join(remaining) + "\nCOMMIT;")

TAGS = ["b", "strong", "i", "em", "u", "s", "p", "div", "br", "ul", "ol", "li", "span", "font", "sup", "sub", "mark"]
CSS = CSSSanitizer(allowed_css_properties=["color", "background-color"])


def clean(value):
    raw = str(value or "")
    if len(raw) > 200_000:
        raise ValueError("Текст стороны превышает допустимый размер.")
    html = bleach.clean(raw, tags=TAGS, attributes={"*": ["style"], "font": ["color"]},
                        css_sanitizer=CSS, strip=True)
    plain = re.sub(r"</?(?:br|p|div|li|ul|ol)\b[^>]*>", " ", html, flags=re.I)
    plain = unescape(re.sub(r"<[^>]*>", "", plain))
    plain = " ".join(plain.replace("\u200b", "").split())
    return html if plain else "", plain


def uid():
    return uuid.uuid4().hex


def now():
    return int(time.time())


def day():
    return datetime.now().date().isoformat()


def slots(values):
    return ",".join("?" for _ in values)


def require_name(value):
    value = str(value or "").strip()
    if not value or len(value) > 240:
        raise ValueError("Укажите название длиной до 240 символов.")
    return value


class Store:
    def __init__(self, path: Path):
        self.path = path
        self.path.mkdir(exist_ok=True, parents=True)
        self.images = path / "images"
        self.images.mkdir(exist_ok=True)
        self.tmp = path / "staging"
        self.tmp.mkdir(exist_ok=True)
        self.file = path / "library.sqlite3"
        self.lock = RLock()
        with self.db() as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if not version:
                db.executescript("BEGIN IMMEDIATE;\n" + SCHEMA + "\nCOMMIT;")
                migrate(db, 1)
            elif version > SCHEMA_VERSION:
                raise ValueError("Эта версия приложения не поддерживает формат базы данных.")
            elif version < SCHEMA_VERSION:
                from .exchange import write_backup
                write_backup(self, self.path / "backups" / "before-update")
                migrate(db, version)
            db.execute("PRAGMA journal_mode=WAL")

    @contextmanager
    def db(self, write=False):
        with self.lock:
            db = sqlite3.connect(self.file, timeout=20)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            try:
                if write:
                    db.execute("BEGIN IMMEDIATE")
                yield db
                db.commit()
            except BaseException:
                db.rollback()
                raise
            finally:
                db.close()

    def asset_path(self, key, thumb=False):
        if not IMAGE_ID.fullmatch(key):
            raise ValueError("Некорректный идентификатор изображения.")
        return self.images / key[:2] / (key + (".preview.webp" if thumb else ""))

    def put_asset(self, db, raw):
        from io import BytesIO

        from PIL import Image, ImageOps

        if len(raw) > 40 * 1024**2:
            raise ValueError("Размер одного изображения ограничен 40 МБ.")
        key = hashlib.sha256(raw).hexdigest()
        target = self.asset_path(key)
        try:
            with Image.open(BytesIO(raw)) as im:
                types = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}
                mime = types.get(im.format)
                if not mime or im.width * im.height > 64_000_000 or getattr(im, "is_animated", False):
                    raise ValueError("Поддерживаются статические PNG, JPEG и WebP до 64 Мп.")
                if not target.is_file() or not self.asset_path(key, True).is_file():
                    im.load()
                    preview = ImageOps.exif_transpose(im)
                    preview.thumbnail((1000, 1000))
                    preview = preview.convert("RGBA" if "A" in preview.getbands() or "transparency" in preview.info else "RGB")
                    target.parent.mkdir(exist_ok=True)
                    thumb = self.asset_path(key, True)
                    part = thumb.with_suffix(".tmp")
                    preview.save(part, "WEBP", quality=86)
                    part.replace(thumb)
                if not target.is_file():
                    part = target.with_suffix(".tmp")
                    part.write_bytes(raw)
                    part.replace(target)
                db.execute("INSERT OR IGNORE INTO assets VALUES(?,?,?,?)", (key, mime, im.width, im.height))
        except (OSError, Image.DecompressionBombError) as exc:
            raise ValueError("Не удалось прочитать изображение. Проверьте файл.") from exc
        return key


def get_row(db, table, key):
    row = db.execute(f"SELECT * FROM {table} WHERE id=?", (key,)).fetchone()
    if row is None:
        raise ValueError("Объект больше не существует.")
    return row


def asset_lists(db, cards):
    by_id = {card["id"]: card for card in cards}
    for card in cards:
        card["frontImages"] = []
        card["backImages"] = []
    for start in range(0, len(cards), 500):
        ids = list(by_id) if len(cards) <= 500 else [c["id"] for c in cards[start:start+500]]
        for a in db.execute(f"""SELECT ca.card, ca.side, a.id, a.width, a.height
                             FROM card_assets ca JOIN assets a ON a.id=ca.asset
                             WHERE ca.card IN ({slots(ids)}) ORDER BY ca.position""", ids):
            by_id[a["card"]][a["side"] + "Images"].append({k: a[k] for k in ("id", "width", "height")})
    return cards


def get_card(db, key):
    return asset_lists(db, [dict(get_row(db, "cards", key))])[0]


def save_card(db, data, deck, key=None):
    front, front_text = clean(data.get("front"))
    back, back_text = clean(data.get("back"))
    images = [data.get(side + "Images", []) for side in ("front", "back")]
    for text, keys in zip((front_text, back_text), images):
        if not isinstance(keys, list) or len(keys) > 100:
            raise ValueError("На каждой стороне может быть до 100 изображений.")
        if not text and not keys:
            raise ValueError("Добавьте текст или изображение на обе стороны карточки.")
        for asset in keys:
            if not isinstance(asset, str) or not IMAGE_ID.fullmatch(asset):
                raise ValueError("Некорректное изображение.")
            get_row(db, "assets", asset)
    if key:
        if get_row(db, "cards", key)["deck"] != deck:
            raise ValueError("Карточка была перемещена в другой набор.")
        db.execute("""UPDATE cards SET front=?,back=?,front_text=?,back_text=?,starred=COALESCE(?,starred)
                      WHERE id=?""", (front, back, front_text, back_text,
                                      int(bool(data["starred"])) if "starred" in data else None, key))
        db.execute("DELETE FROM card_assets WHERE card=?", (key,))
    else:
        key = uid()
        position = db.execute("SELECT COALESCE(MAX(position),-1)+1 FROM cards WHERE deck=?", (deck,)).fetchone()[0]
        db.execute("""INSERT INTO cards(id,deck,position,front,back,front_text,back_text,starred,created)
                      VALUES (?,?,?,?,?,?,?,?,?)""",
                   (key, deck, position, front, back, front_text, back_text, int(bool(data.get("starred"))), now()))
    for side, keys in zip(("front", "back"), images):
        db.executemany("INSERT INTO card_assets VALUES(?,?,?,?)",
                       [(key, side, index, asset) for index, asset in enumerate(keys)])
    db.execute("UPDATE decks SET updated=? WHERE id=?", (now(), deck))
    return key


def copy_card(db, key, target):
    card = get_card(db, key)
    for side in ("frontImages", "backImages"):
        card[side] = [img["id"] for img in card[side]]
    return save_card(db, card, target)


def folder_decks(db, key):
    return [r[0] for r in db.execute("""WITH RECURSIVE tree(id) AS (
        SELECT id FROM folders WHERE id=? UNION SELECT f.id FROM folders f JOIN tree t ON f.parent=t.id)
        SELECT decks.id FROM decks JOIN tree ON decks.folder=tree.id ORDER BY decks.created, decks.id""", (key,))]


def card_filter(db, decks, query="", condition=""):
    params = []
    clauses = []
    if decks is not None:
        # A JSON array uses one SQLite parameter regardless of library size.
        import json
        clauses.append("c.deck IN (SELECT value FROM json_each(?))")
        params.append(json.dumps(decks))
    if query:
        db.create_function("fold", 1, lambda value: value.casefold(), deterministic=True)
        clauses.append("(instr(fold(c.front_text),?) OR instr(fold(c.back_text),?))")
        params.extend([query.casefold()] * 2)
    conditions = {
        "star": "c.starred=1", "plain": "c.starred=0", "seen": "c.seen>0",
        "unseen": "c.seen=0", "hard": "c.wrong>0 AND c.wrong>=c.correct",
        "new": "c.seen=0", "due": "c.due<=strftime('%s','now')",
        "images": "EXISTS(SELECT 1 FROM card_assets a WHERE a.card=c.id)",
        "noimages": "NOT EXISTS(SELECT 1 FROM card_assets a WHERE a.card=c.id)",
    }
    for value in condition.split(","):
        if value in conditions:
            clauses.append(conditions[value])
    return (" WHERE " + " AND ".join(clauses) if clauses else ""), params

