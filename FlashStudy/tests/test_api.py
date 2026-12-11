from __future__ import annotations

import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from openpyxl import Workbook
from PIL import Image

from flashstudy.api import automatic_backup, create_app
from flashstudy.store import Store

HEAD = {"X-FlashStudy": "1"}


class AppTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.store = Store(self.root / "library")
        self.client = TestClient(create_app(self.store))
        self.deck = self.post("/deck", {"name": "Анатомия"})["id"]

    def post(self, path, body, client=None):
        response = (client or self.client).post("/api" + path, json=body, headers=HEAD)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def card(self, front="Термин", back="Ответ", **fields):
        return self.post("/card", {"deck": self.deck, "front": front, "back": back, **fields})

    def upload(self, path, data, name, options=None, client=None):
        return (client or self.client).post("/api" + path, headers=HEAD,
                                           files={"file": (name, data)}, data={"options": json.dumps(options or {})})

    def image(self, color="white", fmt="PNG"):
        stream = io.BytesIO()
        Image.new("RGB", (1200, 750), color).save(stream, fmt)
        raw = stream.getvalue()
        response = self.upload("/image", raw, "photo." + fmt.lower())
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["id"], raw

    def archive(self, **fields):
        prep = self.post("/export", fields)
        response = self.client.get(prep["url"])
        self.assertEqual(response.status_code, 200)
        return response.content

    def test_images_only_multiple_originals_and_restart(self):
        front, raw = self.image()
        back, _ = self.image("navy", "JPEG")
        webp, _ = self.image("green", "WEBP")
        card = self.card("", "", frontImages=[front], backImages=[webp, back])
        self.assertEqual([x["id"] for x in card["backImages"]], [webp, back])
        restarted = TestClient(create_app(Store(self.store.path)))
        self.assertEqual(restarted.get("/api/image/" + front + "?original=1").content, raw)
        preview = restarted.get("/api/image/" + front)
        self.assertEqual(preview.headers["content-type"], "image/webp")
        with Image.open(io.BytesIO(preview.content)) as image:
            self.assertEqual(image.width, 1000)
        self.assertEqual(restarted.get("/api/card/" + card["id"]).json(), card)
        self.store.asset_path(front).unlink()
        self.assertEqual(restarted.get("/api/image/" + front + "?original=1").status_code, 404)
        self.assertEqual(self.upload("/image", b"garbage", "broken.png").status_code, 400)
        blank = self.client.post("/api/card", json={"deck": self.deck, "front": ""}, headers=HEAD)
        self.assertEqual(blank.status_code, 400)

    def test_study_scope_stars_rating_session_reset(self):
        folder = self.post("/folder", {"name": "Школа"})["id"]
        nested = self.post("/folder", {"name": "Естествознание", "parent": folder})["id"]
        self.post("/deck", {"id": self.deck, "folder": nested})
        first = self.card(starred=True)["id"]
        second = self.card("Ещё один")["id"]
        other_deck = self.post("/deck", {"name": "Другой", "folder": folder})["id"]
        other = self.post("/card", {"front": "Другой вопрос", "back": "Да", "deck": other_deck})["id"]
        self.assertEqual({row["id"] for row in self.post("/study", {"folder": folder})}, {first, second, other})
        self.assertEqual(len(self.post("/study", {"decks": [self.deck, other_deck]})), 3)
        response = self.client.put("/api/session/test", headers=HEAD, json={
            "progress": {"current": first}, "scope": {"decks": [self.deck]},
            "mark": {"id": first, "result": True, "seconds": 9}})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.client.get("/api/session/test").json()["current"], first)
        self.assertEqual(self.post("/study", {"folder": folder, "filter": "star"}), [{"id": first, "starred": 1}])
        self.assertEqual({row["id"] for row in self.post("/study", {"folder": folder, "filter": "plain"})}, {second, other})
        self.assertNotIn(first, [row["id"] for row in self.post("/study", {"decks": [self.deck], "mode": "review"})])
        self.post("/study/mark", {"id": second, "result": False, "seconds": 3})
        self.assertEqual(self.client.get("/api/stats").json()["today"], 2)
        self.client.put("/api/session/other", headers=HEAD, json={"scope": {"decks": [other_deck]}, "progress": {"current": other}})
        self.post("/stats/reset", {"id": self.deck})
        self.assertIsNone(self.client.get("/api/session/test").json())
        self.assertEqual(self.client.get("/api/session/other").json()["current"], other)
        self.assertEqual(self.client.get("/api/card/" + first).json()["starred"], 1)
        self.assertEqual(self.client.get("/api/stats").json()["studied"], 0)

    def test_export_import_to_an_independent_library(self):
        picture, raw = self.image()
        first = self.card("<b>Система</b>", "<mark>Схема</mark>", starred=True, backImages=[picture])
        self.card("Изучить позже", "ответ")
        self.post("/study/mark", {"id": first["id"], "result": True})
        receiver = TestClient(create_app(Store(self.root / "recipient")))
        archive = self.archive(decks=[self.deck], filter="star")
        preview = self.upload("/import", archive, "deck.flashcards", {"preview": True}, receiver)
        self.assertEqual(preview.json()["total"], 1, preview.text)
        imported = self.upload("/import", archive, "deck.flashcards", client=receiver)
        self.assertEqual(imported.status_code, 200, imported.text)
        row = self.post("/cards", {}, receiver)["cards"][0]
        self.assertEqual((row["front"], row["back"], row["starred"], row["seen"]), ("<b>Система</b>", "<mark>Схема</mark>", 0, 0))
        self.assertEqual(receiver.get("/api/image/" + picture + "?original=1").content, raw)
        self.assertEqual(len(self.post("/cards", {})["cards"]), 2)
        starred = self.archive(decks=[self.deck], filter="star", stars=True)
        self.assertEqual(self.upload("/import", starred, "star.flashcards", client=receiver).status_code, 200)
        self.assertEqual(sum(r["starred"] for r in self.post("/cards", {}, receiver)["cards"]), 1)

    def test_full_backup_restore_and_invalid_archive(self):
        picture, raw = self.image()
        card = self.card("<u>Снимок</u>", "", starred=True, backImages=[picture])
        self.post("/study/mark", {"id": card["id"], "result": True, "seconds": 8})
        self.post("/settings", {"theme": "dark"})
        full = self.archive(backup=True)
        self.card("Лишняя", "Удалится при восстановлении")
        response = self.upload("/restore", full, "backup.flashcards")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.post("/cards", {})["total"], 1)
        self.assertTrue(list((self.store.path / "backups" / "before-restore").glob("*.flashcards")))
        self.assertEqual(self.client.get("/api/stats").json()["seconds"], 8)
        self.assertEqual(self.client.get("/api/library").json()["settings"]["theme"], "dark")
        self.assertEqual(self.client.get("/api/image/" + picture + "?original=1").content, raw)
        self.assertEqual(self.upload("/restore", b"no zip", "broken.flashcards").status_code, 400)
        unsafe = io.BytesIO()
        with zipfile.ZipFile(unsafe, "w") as archive:
            archive.writestr("../outside", "invalid")
        self.assertEqual(self.upload("/import", unsafe.getvalue(), "bad.flashcards").status_code, 400)
        self.assertEqual(self.post("/cards", {})["total"], 1)

    def test_formats_duplicate_policies_and_order(self):
        self.card("Ядро", "Описание")
        data = "Термин;Определение\nЯдро;Новое определение\nКлетка;\"Много;\nстрок\"".encode("utf-8-sig")
        options = {"header": True, "separator": ";", "target": self.deck}
        result = self.upload("/import", data, "table.csv", {**options, "duplicate": "update"})
        self.assertEqual(result.json(), {"imported": 1, "updated": 1, "skipped": 0}, result.text)
        skipped = self.upload("/import", data, "table.csv", options)
        self.assertEqual(skipped.json()["skipped"], 2)
        copy = self.upload("/import", data, "table.csv", {**options, "duplicate": "copy"})
        self.assertEqual(copy.json()["imported"], 2)
        self.assertEqual(self.upload("/import", "Раз\tДва".encode(), "notes.tsv").json()["imported"], 1)
        self.assertEqual(self.upload("/import", "Вопрос~Ответ|Термин~Определение".encode(), "notes.txt",
                                     {"separator": "~", "rowSeparator": "|"}).json()["imported"], 2)
        self.assertEqual(self.upload("/import", json.dumps([["Что?", "Так"]]).encode(), "list.json").json()["imported"], 1)
        book = Workbook()
        book.active.append(["Цифра", 0])
        buf = io.BytesIO()
        book.save(buf)
        self.assertEqual(self.upload("/import", buf.getvalue(), "table.xlsx").json()["imported"], 1)
        cards = self.post("/cards", {"decks": [self.deck]})["cards"]
        self.post("/order", {"id": cards[-1]["id"], "before": cards[0]["id"]})
        self.assertEqual(self.post("/cards", {"decks": [self.deck]})["cards"][0]["id"], cards[-1]["id"])

    def test_scale_filter_transfer_and_local_boundary(self):
        payload = json.dumps([[f"Термин №{i}", f"Ответ {i}"] for i in range(6000)], ensure_ascii=False).encode()
        response = self.upload("/import", payload, "large.json", {"target": self.deck})
        self.assertEqual(response.json()["imported"], 6000, response.text)
        batch = self.post("/cards", {"offset": 5910, "limit": 24, "decks": [self.deck]})
        self.assertEqual((len(batch["cards"]), batch["total"]), (24, 6000))
        select = {"decks": [self.deck], "query": "ТЕРМИН №42"}
        self.assertEqual(self.post("/cards", select)["total"], 111)
        self.post("/bulk", {"action": "star", "scope": select})
        self.assertEqual(self.post("/cards", {"filter": "star"})["total"], 111)
        second = self.post("/deck", {"name": "Готово"})["id"]
        self.post("/bulk", {"action": "move", "scope": {**select, "filter": "star"}, "target": second})
        self.assertEqual(self.post("/cards", {"decks": [second]})["total"], 111)
        protected = TestClient(create_app(self.store, app_port=43210), base_url="http://127.0.0.1:43210")
        self.assertEqual(protected.get("/api/health", headers={"Host": "invalid.example"}).status_code, 403)
        self.assertEqual(protected.post("/api/settings", json={}).status_code, 403)
        self.assertEqual(protected.post("/api/settings", headers={**HEAD, "Origin": "https://invalid.example"}, json={}).status_code, 403)

    def test_safe_formatting_and_automatic_backup(self):
        html = '<img src="https://invalid.example" onerror="x"><b style="color:red;position:fixed">Привет</b><script>alert()</script>'
        card = self.card(html, "Определение")
        self.assertNotIn("<script", card["front"])
        self.assertNotIn("<img", card["front"])
        self.assertNotIn("position", card["front"])
        self.assertIn("color:red", card["front"])
        self.post("/settings", {"backupEvery": 1, "backupKeep": 1})
        automatic_backup(self.store, True)
        copies = list((self.store.path / "backups" / "auto").glob("*.flashcards"))
        self.assertEqual(len(copies), 1)
        automatic_backup(self.store)
        self.assertEqual(list((self.store.path / "backups" / "auto").glob("*.flashcards")), copies)
        with self.store.db(True) as db:
            db.execute("UPDATE settings SET value='\"0.9.0\"' WHERE key='__appVersion'")
        automatic_backup(self.store, True)
        self.assertEqual(len(list((self.store.path / "backups" / "before-update").glob("*.flashcards"))), 1)
        self.assertEqual(self.post("/cards", {})["total"], 1)

    def test_schema_upgrade_preserves_images_and_restores_old_snapshot(self):
        image, raw = self.image()
        card = self.card("Схема", "", backImages=[image], starred=True)
        with self.store.db(True) as source:
            source.execute("DROP INDEX cards_deck_starred")
            source.execute("PRAGMA user_version=1")
        upgraded = Store(self.store.path)
        with upgraded.db() as db:
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 2)
        previous = next((self.store.path / "backups" / "before-update").glob("*.flashcards"))
        recipient = TestClient(create_app(Store(self.root / "upgraded")))
        restored = self.upload("/restore", previous.read_bytes(), "old.flashcards", client=recipient)
        self.assertEqual(restored.status_code, 200, restored.text)
        self.assertEqual(recipient.get("/api/card/" + card["id"]).json()["starred"], 1)
        self.assertEqual(recipient.get("/api/image/" + image + "?original=1").content, raw)


if __name__ == "__main__":
    unittest.main()

