# FrameZero — Free Worldwide Lossless Watch Party

A zero-cost, zero-backend, worldwide watch party web app with **100% original lossless video quality** and **NTP-style frame-accurate clock sync**.

## How it works (and why it's $0 worldwide)

- **100% Lossless Quality:** Everyone loads the exact same local video file (`.mp4`, `.webm`, `.mov`) on their own device. Zero re-encoding, zero upload bandwidth, zero quality loss — even for 4K HDR files. (Direct video URLs are also supported.)
- **Worldwide Peer-to-Peer WebRTC:** Rooms connect directly peer-to-peer using PeerJS's free cloud signaling server and free public Google + Cloudflare STUN servers. Once connected, play/pause/seek, chat, reactions, and voice travel directly between viewers with no central media server.
- **Near-Zero Perceived Lag (Physics Note):** True 0 ms ping across continents is physically impossible due to the speed of light. FrameZero solves this with:
  1. **NTP-style 4-timestamp clock sync** (rejecting jitter spikes by taking the median offset of the lowest-RTT samples).
  2. **Scheduled simultaneous starts** (`atHostTime = now + maxRTT/2 + buffer`) so every viewer hits the exact same frame at the same real-world instant.
  3. **Soft drift correction** (inaudible ±4% `playbackRate` nudges when drift is 45–380 ms; hard seek only above 380 ms).
- **File Verification:** Computes a fast partial SHA-256 fingerprint (first 1 MB + last 1 MB + file size) so viewers know immediately if they loaded the exact same file.

## Features

- Worldwide room codes & shareable invite links (`?room=XXXXXX`)
- Local file drag-and-drop & direct URL loader
- Automatic `.srt` → `.vtt` subtitle converter
- Host-only vs. everyone playback control toggle
- Live chat & floating emoji reactions
- Optional P2P voice chat (WebRTC audio)
- Live sync telemetry HUD (RTT ping, clock offset, drift ms, playback rate)
- Keyboard shortcuts: `Space` (play/pause), `←`/`→` (±5s), `M` (mute), `F` (fullscreen)

## Run Locally

Just serve the folder over HTTP (so WebRTC, clipboard, and crypto APIs work cleanly):

```powershell
# Using Python
python -m http.server 8080

# Or using Node.js
npx --yes serve . -l 8080
```

Then open `http://localhost:8080`.

## Deploy Worldwide for $0 (Static Hosting)

Because FrameZero has **no backend and no build step**, you can host it worldwide for free in under 1 minute on any of:

1. **Cloudflare Pages:** Drag & drop this folder in the Cloudflare dashboard (Pages → Upload assets).
2. **Netlify Drop:** Drag & drop this folder at [app.netlify.com/drop](https://app.netlify.com/drop).
3. **GitHub Pages:** Push this folder to a GitHub repo and enable Pages on the `main` branch.

> **Tip for strict NATs/corporate Wi-Fi:** Free STUN works for ~85–90% of global connections. For the remaining symmetric NATs, you can add a free-tier TURN relay (e.g., Cloudflare Calls / Metered Open Relay) inside `ICE_CONFIG` in `app.js`.
