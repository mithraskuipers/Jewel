# CD Shelf

A full-screen, touch-friendly CD collection player. Browse physical-style jewel cases, open a case to reveal its spinning disc, and play the audio files in your library.

## Start

On Windows, run `start.bat`. On macOS or Linux, run `bash start.sh`. The scripts create a local Python environment, install the server dependencies and start the player.

Open `http://localhost:5000` on the host. On a wall tablet, open the host computer's local address on port 5000. Use the full-screen button where supported, or add the page to the tablet's home screen for a standalone view. WebGL and a browser capable of decoding the chosen audio formats are required. The device may require a tap before audio can play.

## Wallpapers

Choose **Wallpaper** in the top bar. The selection applies across the app and is remembered in that browser. Add JPG, PNG, WebP, AVIF or SVG images to `data/wallpapers` and reload the page to see them in the picker. Images fill the screen with a centered crop. The built-in Studio backdrop is always available.

## Albums

Place each album in its own folder under `library`. Audio and artwork are discovered automatically. Supported audio extensions include MP3, FLAC, WAV, Ogg, M4A, AAC and Opus. Browser support varies by device. Name images `front`, `back` and `disc` for the most predictable result.

An optional `album.json` can set display metadata, artwork and track order:

```json
{
  "title": "Album title",
  "artist": "Artist name",
  "year": 2001,
  "art": {"front": "front.jpg", "back": "back.jpg", "disc": "disc.jpg"},
  "tracks": [
    {"file": "01 - First.mp3", "title": "First"}
  ]
}
```

Unlisted tracks follow the listed tracks in natural filename order. Set `CD_LIBRARY_DIR` to use a different library folder. Reload the page after changing library contents.

## Controls

Tap a case or use the arrow buttons to browse. Open the Collection grid to jump to any album. Tap **Open album** to start playback and reveal the player. Tap the disc to pause or resume. Closing the case keeps playback available in the mini player.

Keyboard controls include left and right to browse, Enter to open, Space to play or pause, Escape to return, M to mute, and P to hide or show the player. In the open player, left and right change tracks and Shift with either arrow seeks ten seconds.

## Development

The browser dependencies are included under `web/vendor` so playback does not require a CDN. To refresh them after changing dependency versions, run `npm ci` and `npm run vendor`. Three.js license information and GSAP license notices are included with the vendored files.

Run the server tests with `python -m unittest discover -s tests -v`. Check JavaScript syntax with `node --check web/app.js`.
