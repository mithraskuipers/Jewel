import json
import shutil
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from server import app as shelf


class ShelfTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(__file__).resolve().parent / (".test-" + uuid4().hex)
        self.root.mkdir()
        self.library = self.root / "library"
        self.walls = self.root / "wallpapers"
        self.album = self.library / "A & B"
        self.album.mkdir(parents=True)
        self.walls.mkdir()
        self.patches = [
            patch.object(shelf, "LIBRARY_DIR", self.library),
            patch.object(shelf, "WALLPAPER_DIR", self.walls),
        ]
        for item in self.patches:
            item.start()
        self.client = shelf.app.test_client()

    def tearDown(self):
        for item in self.patches:
            item.stop()
        if self.root.resolve().parent == Path(__file__).resolve().parent:
            shutil.rmtree(self.root)

    def test_metadata_and_discovery(self):
        for name in ["01 - First.mp3", "02 - Second.mp3", "cover.jpg", "alternate.png"]:
            (self.album / name).write_bytes(b"sample")
        (self.album / "album.json").write_text(json.dumps({
            "title": "Collection", "artist": "Artist",
            "art": {"front": "alternate.png"},
            "tracks": [{"file": "02 - Second.mp3", "title": "Second song"}],
        }), encoding="utf-8")
        album = self.client.get("/api/albums").json[0]
        self.assertEqual(album["title"], "Collection")
        self.assertEqual([t["title"] for t in album["tracks"]], ["Second song", "First"])
        self.assertIn("alternate.png", album["art"]["front"])
        response = self.client.get(album["tracks"][0]["url"], headers={"Range": "bytes=0-2"})
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response.data, b"sam")
        response.close()

    def test_invalid_manifest_falls_back(self):
        (self.album / "01 - Song.wav").write_bytes(b"sample")
        (self.album / "album.json").write_text("[]", encoding="utf-8")
        self.assertEqual(self.client.get("/api/albums").json[0]["tracks"][0]["title"], "Song")

    def test_wallpaper_listing(self):
        (self.walls / "Blue Sea.svg").write_text("<svg/>", encoding="utf-8")
        (self.walls / "notes.txt").write_text("notes", encoding="utf-8")
        items = self.client.get("/api/wallpapers").json
        self.assertEqual([item["name"] for item in items], ["Studio", "Blue Sea"])
        with self.client.get(items[1]["url"]) as response:
            self.assertEqual(response.status_code, 200)


if __name__ == "__main__":
    unittest.main()
