# Framecast

**Record your screen. Share a link. Keep your videos.**

Framecast is a self-hostable, open-source alternative to Loom. It combines a browser recording studio, a video library, and timestamped viewer feedback in a single Node.js application. No external services, object storage, or accounts with third parties are required.

![Framecast video library](docs/library.jpg)

## Quickstart

Requires **Node.js 24 or later**. FFmpeg is optional but recommended for seekable recordings, thumbnails, and exported trims.

```bash
git clone https://github.com/mehdinote/framecast.git
cd framecast
npm install && npm run dev
```

Open **http://localhost:5173**. The first launch seeds three playable demo videos with chapters, comments, and reactions.

### Docker

```bash
docker compose up --build -d
```

Open **http://localhost:4310**. Videos and the SQLite database persist in the `framecast-data` volume.

### Production

```bash
npm ci
npm run build
ADMIN_TOKEN="replace-with-a-long-random-secret" npm start
```

## Deploy to Vercel

The Vercel deployment uses a serverless API and a **private Vercel Blob store**. Browsers upload videos and thumbnails directly to Blob, and each video's metadata, chapters, comments, and reactions are stored as JSON in the same store. Share links work across browsers and devices. The self-hosted Express, SQLite, and Docker setup remains unchanged.

1. Import this repository into Vercel. The included `vercel.json` selects Vite and runs `npm run build:vercel`.
2. Create a private Blob store and connect it to the project for Production and Preview. The connection provides `BLOB_STORE_ID` for OIDC authentication; `BLOB_READ_WRITE_TOKEN` is also supported.
3. Deploy. If Blob was connected after the first deployment, redeploy so the function receives the storage settings.

On the hosted site, visitors can publish recordings without an account. Editing access is tied to a signed cookie in the browser that published the video, so clearing that browser's cookies removes editing access. Each visitor's edits to demo videos are separate from other visitors' views. Passcode-protected videos are delivered through short-lived signed media URLs after access checks.

Hosted videos use non-destructive playback trimming. Uploads default to a maximum of 200 MB per video, and the hosted storage limit defaults to 800 MB.

| Variable | Default | Description |
| --- | --- | --- |
| `ADMIN_TOKEN` | unset | Optional token that allows an administrator to manage every hosted video |
| `FRAMECAST_RESTRICTED` | `false` | Set to `true` together with `ADMIN_TOKEN` to allow only the administrator to publish |
| `MAX_UPLOAD_MB` | `200` | Maximum hosted video size |
| `MAX_STORAGE_MB` | `800` | Maximum total size of hosted media |
| `SESSION_SECRET` | generated | Optional secret for signing cookies; otherwise generated and stored in private Blob storage |

## Watch and discuss

![Framecast watch page](docs/watch-page.jpg)

## Features

| Area | What you can do |
| --- | --- |
| Recording studio | Record screen + webcam, screen only, or camera only. A 30 fps canvas compositor places a draggable circular webcam bubble over the screen. |
| Capture controls | Toggle the microphone, include system audio when the browser provides it, use a three-second countdown, pause, resume, and review before publishing. |
| Uploads | Drag and drop WebM or MP4 files, capture a thumbnail, and follow upload progress. |
| Library | Search titles and descriptions, filter by tag or visibility, sort, switch between grid and list views, rename, copy links, and delete. |
| Playback | Stream through HTTP byte ranges, seek smoothly, change speed from 0.75x to 2x, use keyboard shortcuts, and download the video. |
| Editing | Set start and end points with interactive sliders. Save instant playback bounds or export a shorter file with FFmpeg. Restore the original at any time. |
| Chapters | Create, edit, and reorder timestamped sections that viewers can click to jump through the video. |
| Feedback | Leave comments pinned to a timestamp and add 🔥, 👏, 👀, ❤️, or 💡 reactions. View counts are recorded when playback starts. |
| Sharing | Choose public, unlisted, or passcode-protected access. Passcodes are hashed with scrypt; unlocked viewers receive signed, HttpOnly cookies. |

## Architecture

```mermaid
flowchart LR
    A[Screen capture] --> C[Canvas compositor]
    B[Webcam] --> C
    M[Microphone and system audio] --> D[Web Audio mixer]
    C --> E[MediaRecorder WebM]
    D --> E
    E --> F[React studio]
    U[WebM / MP4 upload] --> F
    F -->|Multipart upload| G[Express API]
    G --> H[(SQLite metadata)]
    G --> I[Video and thumbnail files]
    G <--> J[Optional FFmpeg]
    J --> I
    H --> K[Watch page]
    I -->|HTTP 206 byte ranges| K
```

The frontend uses React, TypeScript, Vite, and Tailwind CSS. The backend uses Express and Node's built-in SQLite module. In production, Express serves both the API and the compiled frontend.

### How trimming works

- **Playback trim** stores start and end times in SQLite. The player stays within those bounds, even when FFmpeg is not installed. Downloads still contain the current full file.
- **Export trimmed video** encodes the selected range from the original recording. The shorter file is used for both playback and downloads.
- **Restore original** returns to the uploaded file and restores comments, chapters, and reactions that were outside the exported range.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4310` | Backend port |
| `HOST` | `127.0.0.1` | Bind address; Docker uses `0.0.0.0` inside the container |
| `DATA_DIR` | `./data` | SQLite database and media directory |
| `ADMIN_TOKEN` | unset | Enables owner sign-in and restricts management to the owner |
| `SEED_DEMO` | `true` | Set to `false` to start with an empty library |
| `MAX_UPLOAD_MB` | `500` | Maximum uploaded video size |
| `DISABLE_FFMPEG` | `false` | Set to `true` to disable server-side media processing |
| `COOKIE_SECURE` | `0` | Set to `1` to send session cookies only over HTTPS |
| `TRUST_PROXY` | `0` | Set to `1` behind a trusted reverse proxy |
| `BIND_ADDRESS` | `127.0.0.1` | Host interface published by Docker Compose |

The server reads environment variables directly; export them in your shell or prefix the start command. Docker Compose automatically reads a local `.env` file. See [.env.example](.env.example).

### Hosting for a team

Without `ADMIN_TOKEN`, Framecast runs in **local trusted mode**: everyone who can reach the server can manage the library. The default bind address is loopback. Before making the app accessible to others:

1. Set a long, random `ADMIN_TOKEN`.
2. Serve Framecast over HTTPS through a reverse proxy.
3. Set `COOKIE_SECURE=1`, and set `TRUST_PROXY=1` only if the proxy is trusted.
4. If using Docker, set `BIND_ADDRESS` as needed for your deployment.

Browser screen and camera capture require HTTPS or localhost. In protected mode, the owner sees the entire library, while other visitors see only public videos. Unlisted and passcode-protected videos remain available through their direct links, subject to the passcode.

To back up an instance, stop the server and copy the entire data directory.

## API overview

All endpoints are under `/api`. Management endpoints require an owner session when `ADMIN_TOKEN` is configured. Sessions and video unlocks use HttpOnly cookies.

| Method | Endpoint | Description |
| --- | --- | --- |
| GET | `/api/health` | Service health and FFmpeg availability |
| GET, POST, DELETE | `/api/session` | Read session, sign in with `{ "token": "..." }`, or sign out |
| GET | `/api/videos` | List videos; supports `q`, `tag`, `privacy`, and `sort=newest\|oldest\|views` |
| POST | `/api/videos` | Multipart upload with `video`, optional `thumbnail`, and metadata fields |
| GET | `/api/videos/:id` | Video details, chapters, comments, and reactions |
| PATCH | `/api/videos/:id` | Update title, description, tags, privacy, or passcode |
| DELETE | `/api/videos/:id` | Delete a video and its associated data |
| GET, HEAD | `/api/videos/:id/stream` | Stream video with `Range` support; add `?download=1` to download |
| GET | `/api/videos/:id/thumbnail` | Read the video thumbnail |
| POST | `/api/videos/:id/unlock` | Unlock with `{ "password": "..." }` |
| POST | `/api/videos/:id/view` | Increment the view counter |
| POST | `/api/videos/:id/trim` | Trim with `{ "start": 2, "end": 10, "mode": "playback" }` or `"ffmpeg"` |
| POST | `/api/videos/:id/restore` | Restore the original video |
| PUT | `/api/videos/:id/chapters` | Replace chapters with `{ "chapters": [{ "time": 0, "title": "Intro" }] }` |
| POST | `/api/videos/:id/comments` | Add `{ "author": "Alex", "body": "Looks good", "time": 4.2 }` |
| DELETE | `/api/videos/:id/comments/:commentId` | Delete a comment |
| POST | `/api/videos/:id/reactions` | Add `{ "emoji": "🔥", "time": 4.2 }` |

Append `?viewer=1` to a video request to preview it without owner privileges.

```bash
curl -F "video=@recording.webm" \
     -F "title=Weekly update" \
     -F "duration=18" \
     -F 'tags=["Product"]' \
     -F "privacy=unlisted" \
     http://localhost:4310/api/videos
```

## Development

```bash
npm run typecheck   # TypeScript checks
npm test            # API integration tests with Vitest and Supertest
npm run build       # Typecheck and production build
```

The test suite uses temporary databases and covers uploads, range requests, access control, trimming, comments, reactions, persistence, and library management. Install FFmpeg before running the full suite.

```text
framecast/
├── assets/          Bundled demo videos and thumbnails
├── server/          Express API, SQLite storage, and media processing
├── shared/          Shared TypeScript types and formatting helpers
├── src/             React library, recording studio, and watch page
└── tests/           Backend integration tests
```

## License

[MIT](LICENSE) © 2026 Mehdi El Haffad
