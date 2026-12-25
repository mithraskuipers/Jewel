import json
import os
import re
from pathlib import Path
from urllib.parse import quote

from flask import Flask, abort, jsonify, send_file, send_from_directory

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
LIBRARY_DIR = Path(os.environ.get("CD_LIBRARY_DIR", BASE_DIR / "library")).resolve()
WALLPAPER_DIR = BASE_DIR / "data" / "wallpapers"

AUDIO_EXTS = {".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif", ".tif", ".tiff"}

FRONT_NAMES = ("front", "cover", "folder", "art")
BACK_NAMES = ("back", "backcover", "back-cover", "rear")
DISC_NAMES = ("disc", "cd", "label", "disk")

app = Flask(__name__, static_folder=None)

_num_re = re.compile(r"(\d+)")
_leading_track_re = re.compile(r"^\s*\d{1,3}\s*[-._)]\s*")


def natural_key(value):
    return [int(part) if part.isdigit() else part.lower() for part in _num_re.split(value)]


def guess_title(filename):
    stem = Path(filename).stem
    stem = _leading_track_re.sub("", stem)
    return stem.strip() or Path(filename).stem


def detect_art(entries):
    """Always auto-detect front/back/disc art, whatever the image
    extension. Recognised names (front/cover/back/disc/...) are matched
    first, regardless of file type; anything left over is filled in
    positionally so a folder only needs *some* images, not specific
    filenames, to get picked up."""
    images = sorted((f for f in entries if Path(f).suffix.lower() in IMAGE_EXTS), key=natural_key)
    used = set()

    def pick(names):
        for name in names:
            for f in images:
                if f in used:
                    continue
                if Path(f).stem.lower() == name:
                    used.add(f)
                    return f
        return None

    front = pick(FRONT_NAMES)
    back = pick(BACK_NAMES)
    disc = pick(DISC_NAMES)

    leftovers = [f for f in images if f not in used]
    if not front and leftovers:
        front = leftovers.pop(0)
    if not back and leftovers:
        back = leftovers.pop(0)
    if not disc and leftovers:
        disc = leftovers.pop(0)

    return front, back, disc or front


def safe_album_path(album_id):
    if not album_id or "/" in album_id or "\\" in album_id or album_id in (".", ".."):
        abort(404)
    album_path = (LIBRARY_DIR / album_id).resolve()
    if LIBRARY_DIR not in album_path.parents and album_path != LIBRARY_DIR:
        abort(404)
    if not album_path.is_dir():
        abort(404)
    return album_path


def build_album(album_id):
    album_path = safe_album_path(album_id)
    entries = sorted(p.name for p in album_path.iterdir() if p.is_file())

    # Optional metadata can name artwork and order tracks. Unlisted files
    # are still discovered automatically.
    manifest = {}
    manifest_path = album_path / "album.json"
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
            if not isinstance(manifest, dict):
                manifest = {}
        except (json.JSONDecodeError, OSError, UnicodeError):
            manifest = {}

    front, back, disc = detect_art(entries)
    art = manifest.get("art")
    if isinstance(art, dict):
        def art_override(key, fallback):
            name = art.get(key)
            return name if isinstance(name, str) and name in entries and Path(name).suffix.lower() in IMAGE_EXTS else fallback

        front = art_override("front", front)
        back = art_override("back", back)
        disc = art_override("disc", disc)

    audio_files = sorted(
        (f for f in entries if Path(f).suffix.lower() in AUDIO_EXTS), key=natural_key
    )
    ordered = []
    titles = {}
    if isinstance(manifest.get("tracks"), list):
        for entry in manifest["tracks"]:
            if not isinstance(entry, dict):
                continue
            name = entry.get("file")
            if not isinstance(name, str) or name not in audio_files or name in titles:
                continue
            title = entry.get("title")
            ordered.append(name)
            titles[name] = title if isinstance(title, str) and title.strip() else guess_title(name)
    ordered.extend(f for f in audio_files if f not in titles)
    tracks = [
        {"file": f, "title": titles.get(f, guess_title(f)), "url": f"/media/{quote(album_id)}/{quote(f)}"}
        for f in ordered
    ]

    title = manifest.get("title")
    artist = manifest.get("artist")
    return {
        "id": album_id,
        "title": title if isinstance(title, str) and title.strip() else album_id.replace("-", " ").replace("_", " ").title(),
        "artist": artist if isinstance(artist, str) and artist.strip() else "Unknown Artist",
        "year": manifest.get("year"),
        "art": {
            "front": f"/media/{quote(album_id)}/{quote(front)}" if front else None,
            "back": f"/media/{quote(album_id)}/{quote(back)}" if back else None,
            "disc": f"/media/{quote(album_id)}/{quote(disc)}" if disc else None,
        },
        "tracks": tracks,
    }


@app.route("/api/albums")
def api_albums():
    if not LIBRARY_DIR.is_dir():
        return jsonify([])
    album_ids = sorted(
        p.name for p in LIBRARY_DIR.iterdir() if p.is_dir() and not p.name.startswith(".")
    )
    albums = [build_album(album_id) for album_id in album_ids]
    albums = [a for a in albums if a["tracks"] or a["art"]["front"]]
    return jsonify(albums)


@app.route("/api/wallpapers")
def api_wallpapers():
    wallpapers = [{"id": "studio", "name": "Studio", "url": None}]
    if WALLPAPER_DIR.is_dir():
        for path in sorted(WALLPAPER_DIR.iterdir(), key=lambda p: natural_key(p.name)):
            if path.is_file() and path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".avif", ".svg"}:
                wallpapers.append({"id": path.name, "name": path.stem.replace("-", " ").replace("_", " ").title(),
                                   "url": f"/wallpapers/{quote(path.name)}"})
    return jsonify(wallpapers)


@app.route("/wallpapers/<path:filename>")
def wallpaper(filename):
    return send_from_directory(WALLPAPER_DIR, filename)


@app.route("/media/<album_id>/<path:filename>")
def media(album_id, filename):
    album_path = safe_album_path(album_id)
    target = (album_path / filename).resolve()
    if album_path not in target.parents or not target.is_file():
        abort(404)
    # conditional=True (Flask default) enables HTTP range responses,
    # which is required for seeking and for FLAC playback on iOS Safari.
    return send_file(target, conditional=True)


@app.route("/")
def index():
    return send_from_directory(WEB_DIR, "index.html")


@app.route("/<path:filename>")
def web_assets(filename):
    return send_from_directory(WEB_DIR, filename)


if __name__ == "__main__":
    from waitress import serve

    serve(app, host="0.0.0.0", port=5000, threads=4)
