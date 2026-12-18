# usephone

Turn any phone into a wireless **Mic**, **Camera**, **Mic + Cam**, and (with the native app) an **Extended Display** with mouse, keyboard, and Android control.

## Repository Structure

```text
usephone/
├── web/                  # Static PWA hosted on Vercel (index.html, app.html, receive-cam.html, assets/, sw.js)
├── worker/               # Cloudflare Worker signaling API (wrangler.toml, src/index.js)
├── desktop/              # Tauri v2 scaffold + GitHub Actions release workflow (Linux & Windows)
└── android/              # Kotlin companion app spec (CameraX, AudioRecord, MediaCodec, AccessibilityService)
```

## Local Development

1. **Start the Cloudflare Worker locally**:
   ```bash
   cd worker
   npx wrangler dev
   ```
2. **Serve the web app locally**:
   ```bash
   cd web
   npx serve .
   ```
   Open `http://localhost:3000/app.html` (`web/assets/js/config.js` automatically points to `http://127.0.0.1:8787` on localhost).

## Deploying

- **Worker (`worker/`)**: Create a Cloudflare KV namespace, set its `id` in `worker/wrangler.toml`, and run `npx wrangler deploy`. Set `SIGNALING_URL` in `web/assets/js/config.js` to your deployed Worker URL.
- **Web (`web/`)**: Deploy the `web/` directory as the Root Directory on Vercel Hobby.
