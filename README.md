<p align="center">
  <a href="#quick-start"><img src="docs/banner.jpg" alt="Meshelf, a self-hosted STL library and 3D model viewer for your homelab" width="100%"></a>
</p>

<h1 align="center">Meshelf: self-hosted STL library and 3D model viewer</h1>

<p align="center">
  <b>Great place to store and view your 3D models for homelab / self-hosting.</b><br>
  Upload STL files, look at them in 3D, measure, resize and split them for printing, render them in real surroundings, and watch how they print.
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
  <a href="#share-a-model-with-a-link">Share links</a> ·
  <a href="#settings-env">Settings</a> ·
  <a href="#system-requirements">Requirements</a> ·
  <a href="#support-the-project">Support</a>
</p>

> ⭐ **Like it? Remember to star the repo.** It helps other makers and homelabbers find it.

## Quick start

One command, no files needed. Choose your own password first:

```bash
docker run -d --name meshelf -p 3865:3865 -e SITE_PASSWORD='choose-a-password' -v meshelf-data:/data --restart unless-stopped arboff/meshelf:latest
```

Open **http://localhost:3865** and sign in.

![Meshelf library with folders, STL model thumbnails, tags and search](docs/library.jpg)

## Why Meshelf

- **Your files stay yours.** Models live on your own server. No account, no cloud, no tracking.
- **One small container.** No database to set up. Every model is a plain folder with your original STL, byte for byte.
- **A real 3D viewer.** Light, white, dark and cutting-mat backgrounds, matte to metal finishes, clear resin, wireframe, see-through, overhangs, and cutting a model open.
- **Measuring that snaps.** Distance, wall thickness, angle and diameter, with snapping to corners, edges and holes. Measurements are saved with the model.
- **Splitting for print.** Open a model and Meshelf shows you good places to cut, along creases where the seam hardly shows. Every part gets a square peg or a matching hole. Download them all as STL files in a ZIP.
- **Realistic renders.** Your model on a desk, a shelf, a garden table or in a forest, with real light and shadows. Ready to post.
- **Print simulation.** Watch it print layer by layer, in filament or resin, and see how long it takes.
- **Filament and resin estimates.** Grams, metres, millilitres and cost, worked out from walls, infill and supports, before you open a slicer.
- **Resizing and rotating.** Type millimetres, percent or degrees, or turn the model by hand. Both are saved, and the original file stays.
- **Private models.** A second password hides the models you don't want everyone to see.
- **Share with a link.** Send one model to a friend or a client. They view it in 3D, measure it and download it without a password, and see nothing else.
- **Tidy.** Folders inside folders, tags, notes, search, a trash you can undo, and a ZIP backup of everything.
- **Keeps the source.** Attach the AutoCAD DWG, or any other file, next to its STL.
- **Light and dark.** It follows your device, or you switch with one button.
- **Good on a phone.** Measure by touch, with a magnifier under your finger.
- **Runs on Intel, AMD and ARM**, including Apple Silicon Macs and a 64-bit Raspberry Pi.

### Split an STL file into parts that plug together

![A cat model with six suggested seams along its creases, and the same cat taken apart into seven parts with square pegs](docs/split.jpg)

### Render your model like a product photo

![STL models rendered on a desk, on a shelf, on a garden table and in a forest](docs/renders.jpg)

### Simulate the print, in filament and in resin

![Simulation of a gear printed in filament and a knot printed in resin](docs/simulation.jpg)

### Measure STL files in the browser

![Measuring distance, wall thickness, angle and radius on an STL model](docs/measure.jpg)

### Estimate filament and resin before you slice

![Filament weight, length and cost estimate for an STL file](docs/print-estimate.jpg)

### Cut a model open and change how it looks

![Section view of a vase with colour, surface and background options](docs/section-view.jpg)

### Turn it any way you like, in dark mode too

![Rotating an STL model with coloured rings in dark mode](docs/dark-mode.jpg)

### Share an STL file with a link

![Sharing an STL model with a link, and what the other person sees on a phone](docs/share.jpg)

### Made for phones too

![Meshelf on a phone: library, print simulation and a realistic render](docs/phone.jpg)

## System requirements

Meshelf has two sides: a small server that keeps your files, and your browser, which does the 3D work.

### The server

| | Minimum | Recommended |
| --- | --- | --- |
| Processor | 1 core, 64-bit Intel, AMD or ARM | 2 cores |
| Free memory | 256 MB | 1 GB |
| Disk | 200 MB for the app, plus your models | An SSD, with room for your models and a backup |
| Software | Docker with Compose | The same |

It uses about 40 MB of memory when nothing is happening. Memory only matters for how large a model it can prepare for fast loading:

| Free memory | Largest STL prepared for fast loading |
| --- | --- |
| 256 MB | 50 MB, about 1 million triangles |
| 1 GB | 200 MB, about 4 million triangles |
| 2 GB | 500 MB, about 10 million triangles |

Larger models still work. The browser then loads the original file, which takes longer on a slow connection.

### The computer or phone you view it on

| | Minimum | Recommended |
| --- | --- | --- |
| Browser | Chrome, Edge, Firefox or Safari from 2024 or newer | The latest version |
| Graphics | Any with WebGL 2, which includes graphics built into the processor | A separate graphics card, for renders |
| Memory | 4 GB | 8 GB, or 16 GB for models over 100 MB |

Viewing, measuring and the print simulation need little: they even work without a graphics card, only less smoothly. **Renders are the demanding part:** a 1920 pixel picture takes 7 to 18 seconds on an RTX 5070 Ti, and can take many minutes on weak graphics. Meshelf shows the expected time before you save, and smaller sizes are faster.

## Install on Coolify

There are two ways. Both keep your models in the `meshelf-data` volume when you redeploy.

| | Connect GitHub | Paste a compose file |
| --- | --- | --- |
| Uses | This repository, built on your server | The ready-made image |
| Updates | Deploys by itself on every push | You pull the latest image and redeploy |
| Best for | Changing Meshelf, or automatic updates from your own copy | Just running it |

### Connect GitHub

This uses Coolify's **Git Repository (with GitHub App)** source, with automatic webhooks and pull request previews.

1. [Fork this repository](https://github.com/Arboff/meshelf/fork). A GitHub App can only see repositories of your own account.
2. Once per Coolify server: open **Sources > New source > GitHub App**, give it a name, choose **Register with GitHub**, then **Install repositories** and pick your fork. Coolify's guide has [every step with pictures](https://coolify.io/docs/applications/sources/github/app).
3. In your project, choose **+ New**, then **Git Repository (with GitHub App)**, and select your GitHub App, your `meshelf` fork and the `main` branch.
4. Choose **Docker Compose** as the way to build it, and set:

   | Field | Value |
   | --- | --- |
   | Base Directory | `/` |
   | Docker Compose Location | `/docker-compose.coolify.yml` |

5. Save, open **Environment Variables** and fill in `SITE_PASSWORD`. Add a different `PRIVATE_PASSWORD` if you want private models. Set both to **Not available during build**: only the running app needs them.
6. Set your domain on the service as `https://models.example.com:3865`. The `:3865` only tells Coolify which port the container listens on; visitors open `https://models.example.com`.
7. Press **Deploy**.

From now on, every push to `main` deploys itself. To get a new version of Meshelf, press **Sync fork** on your fork in GitHub.

If you turn on pull request previews, give them their own passwords. Each preview gets its own empty library, so your models are not in it.

**Without a fork:** choose **Public Repository** in step 3 and enter `https://github.com/Arboff/meshelf`. The other steps are the same, but you press **Redeploy** yourself to update.

### Paste a compose file

There is nothing to upload and no repository to connect.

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
         - PUBLIC_URL=${PUBLIC_URL:-}
       volumes:
         - meshelf-data:/data
       restart: unless-stopped

   volumes:
     meshelf-data:
   ```

3. Open **Environment Variables** and fill in `SITE_PASSWORD`. Add a different `PRIVATE_PASSWORD` if you want private models.
4. Coolify gives the service an address by itself. To use your own domain, set it on the service as `https://models.example.com:3865`.
5. Press **Deploy**.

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
         PUBLIC_URL: ${PUBLIC_URL:-}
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
| `PUBLIC_URL` | empty | The address people outside your home use, for example `https://models.example.com`. Shared links start with it. Empty uses the address you have open in the browser. |

After a change, run `docker compose up -d` again, or redeploy in Coolify.

Put a password in single quotes if it contains `$` or `#`.

## Update

```bash
docker compose pull
docker compose up -d
```

In Coolify, sync your fork if you connected GitHub, or pull the latest image and redeploy if you pasted the compose file. Your models are kept.

## Back up and move

Everything is in the `/data` folder: one folder per model, with the original STL untouched. Copy that folder, or use **Settings > Download everything as a ZIP** in the app. To move to a new server, copy `data` and `.env` across and start the container there.

## Folders

Press **New folder** in the library. Folders can go inside folders, and models you add while a folder is open land in it.

- **Move one model:** drag it onto a folder, or choose the folder under **Details**.
- **Move several:** press **Select**, tick them, then **Move**. This works on a phone too.
- **Move a folder:** drag it onto another one, or open it and press the move button next to its name.

Deleting a folder never deletes models. What was in it moves one level up. Searching inside a folder looks through everything below it, and the ZIP backup has the same folders.

## Share a model with a link

Open a model, press the link button at the top, then **Create link**. Anyone with the link can view that model in 3D, measure it and download the STL, without a password. They cannot change anything, and they don't see your notes, tags, attached files or other models.

**Stop sharing** ends the link at once. So does turning on **Private** or moving the model to the trash. Choose **Shared** in the library to see everything you have shared.

### Who can open the link

| You open Meshelf at | The link works |
| --- | --- |
| `http://localhost:3865` | Only on that computer |
| `http://192.168.1.20:3865` or `http://nas.local:3865` | Only on your home network |
| `https://models.example.com` | Anywhere |

Meshelf warns you when a link will not work outside your home. To make links work anywhere, give it an address that the internet can reach:

- **Coolify:** set a domain on the service. Nothing else is needed.
- **Cloudflare Tunnel:** point a hostname at `http://localhost:3865`. No open ports on your router.
- **Reverse proxy** (Caddy, Traefik, Nginx Proxy Manager): point your domain at port 3865 and forward ports 80 and 443 on your router to the proxy.
- **Port forwarding only:** forward a port on your router to 3865 and use your public IP address. This works, but it is not encrypted, so prefer one of the others.

Then set it in `.env`, so links use that address even when you open Meshelf from home:

```ini
PUBLIC_URL=https://models.example.com
TRUST_PROXY=1
```

With a VPN such as Tailscale, links work for the people on that VPN.

## Render a picture

Open a model and choose **Render**. Pick a place, the light and what the model is made of, then drag the picture to turn the model and scroll or pinch to move closer. **Save picture** gives you a finished image of up to 3840 pixels.

The quick pictures under **Look** > **Save picture** are cropped to your model too, from the angle you have on screen.

Saved pictures have a narrow strip at the bottom that says they were generated by Meshelf.

## Simulate a print

Under **Print**, press **Simulate the print**. You can pause, jump to any layer, change the speed and colour the walls, infill and supports. Change a setting, such as the infill or layer height, and the simulation follows.

The printing time includes speeding up, slowing down for corners and cooling small layers. For the best match, enter your printer's speed and acceleration, or your resin's exposure times, and choose **Use for all models**. It is a preview, not a file for your printer: you still need a slicer to print.

## Split a model into parts

Too big for your printer, or easier to print in pieces? Open a model and choose **Split**.

Meshelf looks for good places to cut by itself, such as the neck, shoulders and hips, and draws them on the model as dashed lines. They follow creases, so the seams hardly show once the parts are glued. Click a plus to take one, or press **Cut all**.

To choose the places yourself, use one of these:

| Tool | What it does |
| --- | --- |
| **Limb** | Click a leg, an arm, a tail or a handle, and it comes off where it meets the body |
| **Seam** | Draw along the model, roughly where it should come apart. The line finds the nearest crease and goes all the way around, and the cut is curved to follow it |
| **Knife** | Draw a line across the model for a straight cut |
| **Plane** | Puts a cutting plane into the model that you move by hand, for places that are hard to reach |

Every cut gets a square peg that narrows towards its tip, and a hole of the same shape. The hole is 0.2 mm wider on every side, so the parts slide together. Choose 0.1 or 0.3 mm if your printer needs it, swap the peg and the hole, or turn pegs off.

To adjust a cut, open it in the list. **Along the shape** turns a straight cut into one that follows the nearest crease, and **Straight** turns it back. For a curved cut, press **Move the line by hand** and drag its dots.

For a straight cut, press **Move and tilt by hand**. The arrow moves the plane, the rings tilt it and the dot slides it somewhere else. **Only at the dot** cuts just that spot and leaves everything else the plane goes through alone.

**Download parts** gives you a ZIP with one STL file for each part, in millimetres and standing on the plate. To print a model bigger, set its size under **Details** first or later: the cuts move along, and the gap stays the same.

Splitting works best on closed models. It runs in your browser, and your original file is never changed.

## Change the size and rotation

Under **Details**, type a new width, depth or height, or a percentage. With the lock on, the other sides follow.

For the rotation, type degrees, use the 90° buttons, or press **Turn by hand** and drag a ring. **Lay on a face** puts the side you pick on the plate.

You see both before you save them. Measurements, estimates and downloads then use them, and you can go back to the original at any time.

## Private models

Turn on **Private** for a model and it disappears from the library, search and tags until someone enters the second password. Private models lock again after an hour without use.

Private models cannot be shared with a link. The names of folders stay visible, so don't put anything secret in a folder name.

They are hidden by the site, not encrypted: anyone who can open the data folder on the server can read them.

## Put it online safely

The container speaks plain HTTP, which is fine at home. Before opening it to the internet, put it behind HTTPS with Coolify, Caddy, Traefik, Nginx Proxy Manager or a Cloudflare Tunnel, or reach it over a VPN such as Tailscale or WireGuard.

Ten wrong passwords pause sign-in for that visitor for a few minutes. Set `TRUST_PROXY=1` behind a proxy so that this counts each visitor separately, and then don't publish port 3865 as well.

## Tips

**Keys:** `D` distance, `T` thickness, `A` angle, `C` diameter, `W` wireframe, `F` fit the view, `Esc` stop.

**From AutoCAD:** export closed solids with `STLOUT`, and join overlapping parts with `UNION` first. STL files do not store their unit, so choose the one you drew in when you upload. Drop the DWG together with the STL and Meshelf keeps them together when the names match.

**Print estimates** are a guide and not a slicer. Set your own walls, infill and prices once, then choose **Use for all models**.

## Questions

**Which 3D file formats does it open?**
STL, both binary and ASCII. You can attach other files, such as DWG or STEP, to a model, but only the STL is shown in 3D.

**Does it send my models anywhere?**
No. The app and its fonts are served from your own container, and the 3D work happens in your browser.

**Can several people use it?**
Yes, everyone signs in with the same site password. There are no separate user accounts. To show someone a single model, [share a link](#share-a-model-with-a-link) instead.

**How large can a model be?**
Uploads are limited by `MAX_UPLOAD_MB`. On a fast desktop computer, an STL with one million triangles (50 MB) opens in 2 to 3 seconds and one with ten million (500 MB) in about 8. See [System requirements](#system-requirements) for the memory this takes.

## Support the project

Built by [Nikola Arbov](https://github.com/Arboff).

⭐ **[Star Meshelf on GitHub](https://github.com/Arboff/meshelf)** if it is useful to you. Found a bug or missing something? [Open an issue](https://github.com/Arboff/meshelf/issues).

If it made you happy, you can also buy me a spool of filament. Donations in Solana (SOL):

```
EKbQ1joicT41aVykmsuNhehqF7CN76PjntAVDxAEMatr
```

## Credits

The surroundings in the renders are lit by photos from [Poly Haven](https://polyhaven.com), which are free for any use (CC0).

## Development

Node 24 or newer. The server is Fastify in TypeScript, the app is React, Vite and three.js.

```bash
npm install
npm run dev:server   # API on port 3865, reads .env
npm run dev          # app with live reload
npm test
```
