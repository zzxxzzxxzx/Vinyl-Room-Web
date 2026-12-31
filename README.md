# VINYL ROOM — Desktop Studio PWA

An ambient vinyl record player web app designed for desktop monitors, iPad, iPhone, and GitHub Pages. Built as a **zero-build, offline-capable static Progressive Web App** with precompiled Tailwind CSS, modular native ES JavaScript, a Liquid Glass / Matte Studio UI, real-time audio-reactive visuals, procedural ambient soundscapes, Focus/Pomodoro timer, live radio metadata, ID3/IndexedDB local playback, and YouTube / YT Music support.

---

## Highlights

- **Realistic & Interactive Turntable**:
  - Delta-time normalized vinyl spin across 60Hz, 120Hz ProMotion, and 144Hz displays.
  - **33⅓ / 45 RPM Speed Switch** on the plinth (syncs vinyl spin, local track speed, and offline synth pitch/tempo).
  - **Draggable Tonearm Scrubbing**: Drag the headshell to scrub local or YouTube tracks directly on the platter.
  - **4 Vinyl Pressing Finishes**: `Obsidian`, `Smoke`, `Amber`, and `Splatter`.
  - Touch-swipe left/right on the vinyl disc to switch tracks; tap the disc to play or pause.
- **21 Built-In Stations + Live Now Playing Metadata**:
  - 20 live 24/7 online radio streams spanning Lo-Fi, Chillhop, Jazz, Synthwave, Vaporwave, Electro, and Ambient.
  - **Live Track Metadata**: Automatically polls verified CORS-enabled APIs (Code Radio, 6 SomaFM channels, and FIP Jazz / Groove / Electro) to display live song titles, artists, and album art on the vinyl label.
  - 1 built-in offline Web Audio synthesizer (`Midnight Velvet Synth`) for zero-network listening.
- **Smart Local Audio Library (ID3 + IndexedDB)**:
  - Supports `.mp3`, `.wav`, `.m4a`, `.mp4a`, `.mp4`, `.aac`, `.ogg`, `.flac`, `.opus`, and `.webm`.
  - Pure-JS **ID3v2.3 / v2.4 parser** extracts song title, artist, album, and embedded cover art.
  - Persists uploaded tracks in **IndexedDB** so your local crate survives page refreshes (removable from the crate anytime).
- **Procedural Ambient Soundscape Mixer**:
  - Offline Web Audio layers mixed beneath any radio, local, synth, or YouTube source: **Vinyl Crackle & Dust**, **Rain on Window**, **Warm Fireplace**, and **Tape / Room Hum**.
  - Quick soundscape presets (`Pure Vinyl`, `Rainy Night`, `Cozy Loft`, `Clear`) + toggleable **Needle Drop SFX**.
- **Built-In Focus / Pomodoro Timer**:
  - `25 / 5`, `50 / 10`, and `15 / 3` presets with live header countdown, Web Audio chime notification, optional auto-pause music on break, and daily completed session counter.
- **Dual-Engine Studio Telemetry & Reactive Aura**:
  - **REAL FFT / LIVE FFT**: Reads live 3-band Web Audio frequency data (`BASS`, `MID`, `HIGH`) directly from local tracks, the built-in synth, ambience layers, and CORS-enabled radio streams.
  - **STREAM SYNC**: Automatically engages a 5-profile psychoacoustic Analog VU model whenever a radio stream or YouTube player restricts raw audio extraction, displaying a `BYPASSED` badge beside Tone EQ.
- **Liquid Glass & Matte Studio Themes**:
  - **Dark / Light / Auto** theme switching with dynamic album-art color extraction and adjustable Liquid Glass clarity.
  - Built-in backdrop presets, custom image upload, dim control, and idle desk screensaver mode.
- **Complete Backup & Shareable Presets**:
  - Export/Import full JSON backups (stations, favorites, collections, EQ, ambience, theme, backdrop, RPM, pitch, finish).
  - Copy a **Share Preset Link** (`#preset=...`) to share your studio setup with one URL.

---

## Visual Modes

| Mode | Description |
| :--- | :--- |
| **Aurora** | Band-mapped floating ambient orbs and radial studio glow synced to Bass, Mid, and High energy |
| **Halo** | 72-bar radial spectrum ring surrounding the turntable |
| **Wave** | Dual-layer real-time oscilloscope wave horizon |

---

## Keyboard Shortcuts

| Key | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `ArrowRight` / `ArrowLeft` | Next / Previous station or track |
| `Shift + ArrowRight` / `Shift + ArrowLeft` | Seek forward / backward 10 seconds |
| `ArrowUp` / `ArrowDown` | Volume up / down (`5%`) |
| `M` | Mute / Unmute |
| `L` | Toggle Favorite on active track |
| `S` | Open Studio Settings (Audio) |
| `?` | Open Keyboard Shortcuts & Crate settings |
| `F` | Toggle Fullscreen |
| `Esc` | Close active modal |

---

## Project Structure

```text
.
├── index.html            # Semantic HTML shell (links static CSS & ES module entrypoint)
├── manifest.json         # PWA web app manifest (separate any & maskable icons)
├── sw.js                 # Service Worker for offline app-shell caching (vinyl-room-v4)
├── README.md             # Project documentation
├── css/
│   ├── tailwind.css      # Precompiled minified Tailwind CSS v3.4.17 (offline-ready)
│   └── studio.css        # Liquid Glass, Matte Studio, Light Mode, Turntable & Finishes
├── js/
│   ├── app.js            # State store, DOM bindings, safe crate rendering & bootstrap
│   ├── audio.js          # Web Audio engine (FFT, EQ, RPM/Pitch, Crossfade, Sleep Timer)
│   ├── ambience.js       # Procedural soundscape mixer & needle drop SFX
│   ├── id3.js            # Pure-JS ID3v2.3 / v2.4 metadata & cover art parser
│   ├── metadata.js       # Live Now Playing poller (Code Radio, SomaFM, FIP)
│   ├── pomodoro.js       # Focus / Pomodoro timer with chime & daily counter
│   ├── stations.js       # 21 curated stations, EQ/backdrop presets & vinyl finishes
│   ├── storage.js        # IndexedDB local tracks, localStorage prefs, backup & share links
│   ├── utils.js          # HTML escaping, URL sanitization, time format & focus trap
│   ├── visualizer.js     # Audio-reactive Canvas, Stream Sync, spin & draggable tonearm
│   └── youtube.js        # Stabilized YouTube / YT Music IFrame engine & mini-dock
└── assets/
    ├── cover-amber.jpg   # Optimized 512x512 studio vinyl cover artwork (Amber)
    ├── cover-tokyo.jpg   # Optimized 512x512 studio vinyl cover artwork (Tokyo)
    ├── cover-velvet.jpg  # Optimized 512x512 studio vinyl cover artwork (Velvet)
    ├── icon-192.png      # PWA app icon (192x192)
    └── icon-512.png      # PWA app icon (512x512)
```

---

## Running Locally

Because ES modules and Service Workers require HTTP(S), serve the folder with any static local server:

```bash
# Python 3
python3 -m http.server 8080

# Or Node.js
npx serve .
```

Then open `http://localhost:8080` in your browser.

---

## Deploying to GitHub Pages

1. Commit and push `index.html`, `manifest.json`, `sw.js`, `README.md`, `css/`, `js/`, and `assets/` to the `main` branch.
2. In your repository, go to **Settings -> Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, choose `main` and `/ (root)`, then click **Save**.
4. Once live, open your GitHub Pages URL:
   - **Desktop (Chrome / Edge)**: Click the **Install App** icon in the address bar.
   - **iPad / iPhone (Safari)**: Tap **Share -> Add to Home Screen**.
