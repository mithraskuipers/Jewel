import json
import os
import re
from pathlib import Path

from flask import Flask, abort, jsonify, send_file, send_from_directory

BASE_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = BASE_DIR / "web"
LIBRARY_DIR = Path(os.environ.get("CD_LIBRARY_DIR", BASE_DIR / "library")).resolve()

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

    return front, back, disc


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

    # album.json is entirely optional and only ever contributes display
    # metadata (title/artist/year) — art and tracks are always detected
    # from the folder's actual files, so no filename ever needs listing.
    manifest = {}
    manifest_path = album_path / "album.json"
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            manifest = {}

    front, back, disc = detect_art(entries)

    audio_files = sorted(
        (f for f in entries if Path(f).suffix.lower() in AUDIO_EXTS), key=natural_key
    )
    tracks = [
        {"file": f, "title": guess_title(f), "url": f"/media/{album_id}/{f}"}
        for f in audio_files
    ]

    return {
        "id": album_id,
        "title": manifest.get("title") or album_id.replace("-", " ").replace("_", " ").title(),
        "artist": manifest.get("artist") or "Unknown Artist",
        "year": manifest.get("year"),
        "art": {
            "front": f"/media/{album_id}/{front}" if front else None,
            "back": f"/media/{album_id}/{back}" if back else None,
            "disc": f"/media/{album_id}/{disc}" if disc else None,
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
    app.run(host="0.0.0.0", port=5000, debug=True)
