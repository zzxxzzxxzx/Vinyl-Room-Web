# VINYL ROOM - Desktop Studio PWA

Ambient vinyl record player web app with Liquid Glass UI, 21 curated 24/7 radio stations, local audio upload, 3-band EQ presets, Sleep Timer with fade-out, Media Session API, zoom lock, and full PWA support.

## Files Included
- `index.html` - Main app (separate clean assets, zoom prevention, Media Session, EQ, Sleep Timer, Custom Stations)
- `manifest.json` - PWA web app manifest
- `sw.js` - Service Worker for offline app shell caching
- `assets/` - Cover art (`cover-*.jpg`) and PWA icons (`icon-192.png`, `icon-512.png`)

## Deploy to GitHub Pages
1. Extract the ZIP and upload `index.html`, `manifest.json`, `sw.js`, `assets/`, and `README.md` to your repository root.
2. Enable **Settings -> Pages -> Deploy from a branch (`main` / `root`)**.
3. Open your GitHub Pages URL and click **Install App** (Desktop Chrome/Edge) or **Add to Home Screen** (iOS Safari).
