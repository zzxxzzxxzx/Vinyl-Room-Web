# VINYL ROOM — Desktop Studio PWA

An ambient vinyl record player web app designed for desktop monitors, iPad, iPhone, and GitHub Pages. Built as a zero-build, static Progressive Web App with a Liquid Glass / Matte Studio UI, real-time audio-reactive visuals, progressive tonearm tracking, 21 curated stations, local audio playback, and YouTube / YT Music support.

---

## Highlights

- **Realistic Turntable Physics**: Delta-time normalized vinyl spin across 60Hz, 120Hz ProMotion, and 144Hz displays, touch-swipe track switching on the vinyl disc, and progressive tonearm tracking that moves from the outer lead-in groove (`22 deg`) to the inner run-out groove (`43 deg`) based on elapsed song time.
- **21 Built-In Stations + Custom Sources**:
  - 20 live 24/7 online radio streams spanning Lo-Fi, Chillhop, Jazz, Synthwave, Vaporwave, Electro, and Ambient.
  - 1 built-in offline Web Audio synthesizer (`Midnight Velvet Synth`) for zero-network listening.
  - **Local Audio Upload**: Supports `.mp3`, `.wav`, `.m4a`, `.mp4a`, `.mp4`, `.aac`, `.ogg`, `.flac`, `.opus`, and `.webm` with timeline seeking, pitch control, and full real-time FFT.
  - **Custom Radio & YouTube / YT Music**: Add direct Icecast/Shoutcast stream URLs or YouTube/YT Music videos and playlists with a collapsible floating mini player.
- **Dual-Engine Studio Telemetry & Reactive Aura**:
  - **REAL FFT / LIVE FFT**: Reads live 3-band Web Audio frequency data (`BASS`, `MID`, `HIGH`) directly from local tracks, the built-in synth, and CORS-enabled radio streams, with automatic onset punch and quiet-break latching.
  - **STREAM SYNC**: Automatically engages a 5-profile psychoacoustic Analog VU model (Lo-Fi, Chillhop, Jazz, Synth, Ambient) whenever a radio stream or YouTube player restricts raw audio extraction, keeping the telemetry meters, turntable aura, Aurora orbs, 72-bar Halo, and Wave horizon smoothly reactive to station tempo, volume, and Tone EQ.
- **Liquid Glass & Matte Studio Themes**:
  - **Dark / Light / Auto** theme switching (follows system preference in Auto mode) with dynamic album-art color extraction.
  - **Liquid Glass Toggle**: Switch between translucent frosted glass (with adjustable clarity slider) and crisp zero-blur Matte Studio surfaces.
  - **Custom Backdrops & Idle Dim**: Built-in studio backdrop presets, custom image upload, dim level control, and idle desk screensaver mode.
- **Studio Audio Controls**:
  - **Tone EQ**: `Flat`, `Warm`, `Bass`, `Night`, plus a **Custom 3-Band EQ** (`Low`, `Mid`, `High`) powered by Web Audio `BiquadFilterNode`.
  - **Playback & Automation**: Pitch adjustment (`-8%` to `+8%`), track crossfade (`OFF`, `2s`, `4s`, `6s`), Sleep Timer with smooth fade-out, Auto-Reconnect for streams, Favorites, Custom Collections, and Media Session API integration (lock-screen & hardware media keys).
- **Power & Smoothness Optimized**:
  - Offscreen pre-rendered radial glow, orb, and stardust sprites with precomputed 72-bar trigonometric lookup tables.
  - Adaptive canvas DPR scaling, dirty-checked GPU-composited transforms, automatic 5-second idle `AudioContext.suspend()`, and full animation pause when the browser tab is hidden.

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

*Touch devices*: Swipe left or right directly on the vinyl disc to switch tracks, and tap the disc to play or pause.

---

## Project Structure

```text
.
├── index.html            # Main application (HTML, CSS, Audio Engine, Canvas Visualizer)
├── manifest.json         # PWA web app manifest (standalone display, theme metadata)
├── sw.js                 # Service Worker for offline app-shell caching (vinyl-room-v3)
├── README.md             # Project documentation
└── assets/
    ├── cover-amber.jpg   # Studio vinyl cover artwork (Amber)
    ├── cover-tokyo.jpg   # Studio vinyl cover artwork (Tokyo)
    ├── cover-velvet.jpg  # Studio vinyl cover artwork (Velvet)
    ├── icon-192.png      # PWA app icon (192x192)
    └── icon-512.png      # PWA app icon (512x512)
```

---

## Running Locally

Because Service Workers and ES/media APIs work best over HTTP(S), serve the folder with any static local server:

```bash
# Python 3
python3 -m http.server 8080

# Or Node.js
npx serve .
```

Then open `http://localhost:8080` in your browser.

---

## Deploying to GitHub Pages

1. Place `index.html`, `manifest.json`, `sw.js`, `README.md`, and the `assets/` folder in the root of your GitHub repository.
2. Push your changes to the `main` branch.
3. In your repository, go to **Settings -> Pages**.
4. Under **Build and deployment**, select **Deploy from a branch**, choose `main` and `/ (root)`, then click **Save**.
5. Once live, open your GitHub Pages URL:
   - **Desktop (Chrome / Edge)**: Click the **Install App** icon in the address bar.
   - **iPad / iPhone (Safari)**: Tap **Share -> Add to Home Screen**.

---

## Browser & Platform Notes

- **Live Radio Streams & FFT**: Stations that expose audio headers run in `LIVE FFT` mode using real Web Audio spectrum data; stations without cross-origin audio headers and YouTube embeds automatically fall back to `STREAM SYNC` so playback, telemetry, and background aura remain uninterrupted.
- **PWA Updates**: After deploying an update to GitHub Pages, refresh the page once (or reopen the installed PWA) so `sw.js` activates the latest cached shell.
