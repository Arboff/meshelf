<p align="center">
  <a href="#quick-start"><img src="docs/banner.jpg" alt="Meshelf, a self-hosted STL library and 3D model viewer for your homelab" width="100%"></a>
</p>

<h1 align="center">Meshelf: self-hosted STL library and 3D model viewer</h1>

<p align="center">
  <b>Great place to store and view your 3D models for homelab / self-hosting.</b><br>
  Upload STL files, look at them in 3D, measure them, and see how much filament or resin a print will take.
</p>

<p align="center">
  <a href="https://hub.docker.com/r/arboff/meshelf"><img src="https://img.shields.io/docker/pulls/arboff/meshelf?color=14594d&label=docker%20pulls" alt="Docker pulls"></a>
  <a href="https://hub.docker.com/r/arboff/meshelf/tags"><img src="https://img.shields.io/docker/image-size/arboff/meshelf/latest?color=14594d&label=image%20size" alt="Docker image size"></a>
  <a href="https://github.com/Arboff/meshelf/stargazers"><img src="https://img.shields.io/github/stars/Arboff/meshelf?color=e08a2e" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#install-on-coolify">Coolify</a> ·
  <a href="#install-with-docker-compose">Docker Compose</a> ·
  <a href="#open-it">Open it</a> ·
  <a href="#settings-env">Settings</a> ·
  <a href="#support-the-project">Support</a>
</p>

> ⭐ **Like it? Remember to star the repo.** It helps other makers and homelabbers find it.

## Quick start

One command, no files needed. Choose your own password first:

```bash
docker run -d --name meshelf -p 3865:3865 -e SITE_PASSWORD='choose-a-password' -v meshelf-data:/data --restart unless-stopped arboff/meshelf:latest
```

Open **http://localhost:3865** and sign in.

![Meshelf library with STL model thumbnails, tags and search](docs/library.jpg)

## Why Meshelf

- **Your files stay yours.** Models live on your own server. No account, no cloud, no tracking.
- **One small container.** No database to set up. Every model is a plain folder with your original STL, byte for byte.
- **A real 3D viewer.** Light, white, dark and cutting-mat backgrounds, matte to metal finishes, clear resin, wireframe, see-through, overhangs, and cutting a model open.
- **Measuring that snaps.** Distance, wall thickness, angle and diameter, with snapping to corners, edges and holes. Measurements are saved with the model.
- **Filament and resin estimates.** Grams, metres, millilitres and cost, worked out from walls, infill and supports, before you open a slicer.
- **Private models.** A second password hides the models you don't want everyone to see.
- **Tidy.** Names, tags, notes, search, a trash you can undo, and a ZIP backup of everything.
- **Keeps the source.** Attach the AutoCAD DWG, or any other file, next to its STL.
- **Good on a phone.** Measure by touch, with a magnifier under your finger.
- **Runs on Intel, AMD and ARM**, including Apple Silicon Macs and a 64-bit Raspberry Pi.

### Measure STL files in the browser

![Measuring distance, wall thickness, angle and radius on an STL model](docs/measure.jpg)

### Estimate filament and resin before you slice

![Filament weight, length and cost estimate for an STL file](docs/print-estimate.jpg)

### Cut a model open and change how it looks

![Section view of a vase with colour, surface and background options](docs/section-view.jpg)

### Made for phones too

![Meshelf on a phone: library, measuring and print estimate](docs/phone.jpg)

## Install on Coolify

You only paste a compose file. There is nothing to upload and no repository to connect.

1. In your project, choose **+ New**, then **Docker Compose Empty**.
2. Paste this and save:

   ```yaml
   services:
     meshelf:
       image: arboff/meshelf:latest
       environment:
         - SERVICE_URL_MESHELF_3865
         - SITE_PASSWORD=${SITE_PASSWORD:?}
         - PRIVATE_PASSWORD=${PRIVATE_PASSWORD:-}
         - MAX_UPLOAD_MB=${MAX_UPLOAD_MB:-512}
         - TRUST_PROXY=${TRUST_PROXY:-1}
       volumes:
         - meshelf-data:/data
       restart: unless-stopped

   volumes:
     meshelf-data:
   ```

3. Open **Environment Variables** and fill in `SITE_PASSWORD`. Add a different `PRIVATE_PASSWORD` if you want private models.
4. Coolify gives the service an address by itself. To use your own domain, set it on the service as `https://models.example.com:3865`. The `:3865` only tells Coolify which port the container listens on; visitors open `https://models.example.com`.
5. Press **Deploy**.

Your models are in the `meshelf-data` volume and stay there when you redeploy.

## Install with Docker Compose

Works on Linux, macOS, Windows, a NAS, Portainer or Dockge. It uses the ready-made image, so there is nothing to build.

1. Make an empty folder and save this in it as `compose.yml`:

   ```yaml
   services:
     meshelf:
       image: arboff/meshelf:latest
       container_name: meshelf
       ports:
         - "3865:3865"
       environment:
         SITE_PASSWORD: ${SITE_PASSWORD:?Set SITE_PASSWORD in .env}
         PRIVATE_PASSWORD: ${PRIVATE_PASSWORD:-}
         MAX_UPLOAD_MB: ${MAX_UPLOAD_MB:-512}
         TRUST_PROXY: ${TRUST_PROXY:-0}
       volumes:
         - ./data:/data
       restart: unless-stopped
   ```

2. Save your passwords next to it as `.env`:

   ```ini
   SITE_PASSWORD='choose-a-password'
   PRIVATE_PASSWORD='choose-another-one'
   ```

3. Start it:

   ```bash
   docker compose up -d
   ```

### On a Mac

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) or [OrbStack](https://orbstack.dev/), open Terminal, and follow the steps above. The image runs natively on Apple Silicon and Intel Macs.

### On Windows

Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and run the same steps in PowerShell.

### On a Linux server or Raspberry Pi

Install [Docker Engine](https://docs.docker.com/engine/install/) with the Compose plugin and follow the same steps. A Raspberry Pi needs a 64-bit system.

### Build it yourself

```bash
git clone https://github.com/Arboff/meshelf.git
cd meshelf
cp .env.example .env   # then set your passwords in .env
docker compose up --build
```

## Open it

| From | Address |
| --- | --- |
| The same computer | http://localhost:3865 |
| A phone or another computer at home | `http://<server address>:3865` |
| Coolify or a reverse proxy | The domain you set |

To find the server's address, run `hostname -I` on Linux, `ipconfig getifaddr en0` on a Mac, or `ipconfig` on Windows.

To use another port, change the first number: `"8080:3865"`.

On a phone, use **Add to Home screen** in the browser menu to keep it next to your apps.

## Settings (.env)

| Setting | Default | What it does |
| --- | --- | --- |
| `SITE_PASSWORD` | required | Opens the site. Changing it signs out every device. |
| `PRIVATE_PASSWORD` | empty | Shows private models. Must differ from the one above. Empty turns private models off. |
| `MAX_UPLOAD_MB` | `512` | Largest file you can upload, in megabytes. |
| `TRUST_PROXY` | `0` | How many reverse proxies stand in front: `1` behind Coolify, Traefik, Caddy or Nginx, `0` when you open the port directly. |

After a change, run `docker compose up -d` again, or redeploy in Coolify.

Put a password in single quotes if it contains `$` or `#`.

## Update

```bash
docker compose pull
docker compose up -d
```

In Coolify, pull the latest image and redeploy. Your models are kept.

## Back up and move

Everything is in the `/data` folder: one folder per model, with the original STL untouched. Copy that folder, or use **Settings > Download everything as a ZIP** in the app. To move to a new server, copy `data` and `.env` across and start the container there.

## Private models

Turn on **Private** for a model and it disappears from the library, search and tags until someone enters the second password. Private models lock again after an hour without use.

They are hidden by the site, not encrypted: anyone who can open the data folder on the server can read them.

## Put it online safely

The container speaks plain HTTP, which is fine at home. Before opening it to the internet, put it behind HTTPS with Coolify, Caddy, Traefik, Nginx Proxy Manager or a Cloudflare Tunnel, or reach it over a VPN such as Tailscale or WireGuard.

Ten wrong passwords pause sign-in for that visitor for a few minutes. Set `TRUST_PROXY=1` behind a proxy so that this counts each visitor separately, and then don't publish port 3865 as well.

## Tips

**Measuring keys:** `D` distance, `T` thickness, `A` angle, `C` diameter, `F` fit the view, `Esc` stop.

**From AutoCAD:** export closed solids with `STLOUT`, and join overlapping parts with `UNION` first. STL files do not store their unit, so choose the one you drew in when you upload. Drop the DWG together with the STL and Meshelf keeps them together when the names match.

**Print estimates** are a guide and not a slicer. Set your own walls, infill and prices once, then choose **Use for all models**.

## Questions

**Which 3D file formats does it open?**
STL, both binary and ASCII. You can attach other files, such as DWG or STEP, to a model, but only the STL is shown in 3D.

**Does it send my models anywhere?**
No. The app and its fonts are served from your own container, and the 3D work happens in your browser.

**Can several people use it?**
Yes, everyone signs in with the same site password. There are no separate user accounts.

**How large can a model be?**
Uploads are limited by `MAX_UPLOAD_MB`. A one-million-triangle STL (48 MB) opens in a couple of seconds on a desktop computer.

## Support the project

⭐ **[Star Meshelf on GitHub](https://github.com/Arboff/meshelf)** if it is useful to you. Found a bug or missing something? [Open an issue](https://github.com/Arboff/meshelf/issues).

If it made you happy, you can also buy me a spool of filament. Donations in Solana (SOL):

```
EKbQ1joicT41aVykmsuNhehqF7CN76PjntAVDxAEMatr
```

## Development

Node 24 or newer. The server is Fastify in TypeScript, the app is React, Vite and three.js.

```bash
npm install
npm run dev:server   # API on port 3865, reads .env
npm run dev          # app with live reload
npm test
```
