# Muverse

Muverse is a local dance-video practice app. It searches and plays YouTube dance videos, suggests chorus/highlight ranges, analyzes dancer formations, and stores user corrections in the browser for later playback.

## Features

### Automatic highlights

The highlight API reads uploader chapters and YouTube comments, then checks time-synced lyrics from LRCLIB to find repeated chorus lines and align them to the video. Clearly labeled chapter/comment ranges can be used directly. A comment must describe a real range; praise such as “love this part” is not a boundary. Verse, pre-chorus, and other explicitly named non-hook sections are excluded. The result is a suggestion and can be absent or inaccurate for edited videos, missing lyrics, live videos, or songs whose metadata is incomplete.

Completed highlight results are saved in browser `localStorage` by YouTube video ID so a later Random Dance session can reuse them without requesting the API again. The lyrics themselves are not stored. The YouTube Data API key is used by the server route and must never be committed.

### Formation analysis and correction

The optional Python worker downloads a temporary copy of the video, samples frames, detects people and pose keypoints with Ultralytics YOLO26s-pose, estimates each dancer's floor position, and uses four user-calibrated stage corners to map camera perspective to a top-down stage. It tracks positions across samples and returns a timeline of formations. The UI overlays a top-down map beside the YouTube player.

After analysis, choose any detected formation from the editor, drag each dot to correct its position, and enter a dancer name. The colored dot and label represent that dancer in the saved snapshot. Save the corrected plan to the clip or to a project (see below). The first successful automatic analysis of a clip becomes its shared **Original** formation in SQLite and is never overwritten by a user's edits. Re-run analysis if you change the stage calibration. Pose detection can still miss dancers when people are occluded, outside the frame, reflected in a mirror, or too small/blurred; the editor is provided to correct those cases.

### Random Dance

Choose **Random Dance** in a playlist, then press its play-all button. Muverse includes only videos with both a completed, non-empty highlight result and a saved, non-empty formation timeline. It shuffles eligible videos without repeating until the current round is exhausted, then starts another round. Each video plays from up to four seconds before its earliest saved highlight until four seconds after that highlight ends. Clips missing either saved analysis are skipped; the playlist shows how many are eligible.

The Random Dance page has a **Highlights & formations** switch. **Original** (the default) uses each clip's Original highlights and formation. **My Projects** uses the project picked for that clip (★ Random in Practice › My Projects; one project per clip). It uses that project's formation and highlights. If no project is picked, or the project has no highlights of its own, the clip uses the Original. The switch is remembered per account in the browser.

Signed-in users' edits and projects are stored with their account in SQLite, so they follow the account across browsers. Guests can watch, practice and play Random Dance with the Original, but cannot create or edit projects. If a video has not yet been analyzed and saved, it is not eligible for Random Dance.

The Random Dance landing page also includes three built-in starter sets: Trending, T-pop, and K-pop Mix. Each has six clips. Their saved highlight and formation data is bundled in `data/recommended-playlists.json`, so new installations can use them immediately without adding them to a user's personal Playlists. Browser edits override the bundled analysis for that browser.

### Accounts, Formation Studio and My Projects

**Metronome.** BPM comes from the clip's first analysis and is shared. Each user's own BPM change and beat-1 position are stored per account (`user_metronome`) and apply in both Original and My Projects. Until a user sets beat 1, the analyzed first beat is used. *Auto-detect BPM* asks before replacing a user's own values. Guests can adjust the metronome, but their changes are not saved.

Users can register and sign in (`/login`). Admins are set from a terminal on the server with `node scripts/set-admin.mjs <username>` (`--list`, `--remove`); there is no web button for this. Admins use `/admin/reports` to review proposals for the Original, open reports, and the Original history.

**Navigation.** The bottom-nav **My Projects** opens the project list. **Open in Studio** on a clip opens the Formation Studio editor.

**Guests** (not signed in) can watch and practice. Editing, saving, Studio, projects and formation analysis ask them to log in. The automatic highlights and the shared BPM can still be created by anyone's first visit. The first formation analysis needs a signed-in user, because the 4 corners marked decide the Original for everyone.

**Fixing an Original.** Users propose one of their saved projects as the clip's Original (*Propose as Original* in My Projects › Project actions or in Studio's `⋯` menu). The proposal stores a snapshot of the formation, the project's own highlights and its floor corners (`original_proposals`). Each user can have one pending proposal per clip; proposing again replaces it. Admins approve or reject it on the admin page, with a preview against the current Original. They can also use their own project as the Original directly (*Use as Original (admin)*). Every replaced Original is kept in `original_history` and can be reverted. Approving closes related reports. Project sections become Original snapshots at each section's start time.

**Re-analysis.** When a clip already has an Original, *Re-analyze into a project (4 corners)* in the formation `⋯` menu runs a new analysis into a project the user picks. The default is a new project; picking an existing project replaces its formation after a warning. The corners are stored with the project, and the Original never changes.

Formation data has three separate layers:

- **Original** — the first successful automatic analysis of a clip, shared by everyone (`shared_analysis`). Users' edits never overwrite it.
- **Saved to clip** (older data) — a per-clip plan from earlier versions, stored in `user_analysis` for signed-in users or in the browser for guests. New plans can no longer be saved this way. If one exists it can still be shown, but editing it creates a project copy.
- **My Projects** (*Save to My Projects*) — the only editable plans and highlights. A project holds a formation plan and, once edited, its own highlights; until then it uses the Original highlights. Highlights work like formations: Original highlights are read-only (only admins can edit them, via *Original (admin)* in the highlight editor). Editing them creates a project copy or edits the selected project. Older per-clip personal highlight edits are moved into that clip's projects that have no highlights, or into a new project. The originals in `user_analysis` are kept. Original is read-only: on the Practice page, the edit (pencil) button on Original makes a new project copy. While editing, the panel shows which project is being edited, and you can switch to another project of the clip before making changes. Formation Studio also saves only to projects. A clip can have several projects. Signed-in users' projects are stored with the account (`user_data`, key `projects`) and merged with the browser copy on load. The first time a user signs in, projects that were saved only in that browser are uploaded to the account. The browser copy is kept, not deleted. Guests' projects stay in the browser.

## Technology and upstream projects

- [GridStage](https://github.com/ChangShengHsun/GridStage) — reference for the stage-calibration and top-down formation-editor workflow. Muverse's analyzer/UI in this branch is an independent implementation; GridStage source code was not copied into this repository. GridStage is MIT-licensed; see its [license](https://github.com/ChangShengHsun/GridStage/blob/main/LICENSE).
- [Ultralytics](https://github.com/ultralytics/ultralytics) — YOLO26s-pose runtime and model format used for person/pose detection. Its repository states AGPL-3.0 or Enterprise licensing; review those terms before distributing or operating the analyzer as a service. The pose weights are downloaded from [Ultralytics assets](https://github.com/ultralytics/assets/releases).
- [Next.js](https://github.com/vercel/next.js) / [React](https://github.com/facebook/react) — web app.
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [FFmpeg](https://ffmpeg.org/) — temporary video/audio download and media decoding in the local worker.
- [LRCLIB](https://lrclib.net/) — time-synced lyric lookup for highlight alignment.

## Run the web app

Install Node.js 20 LTS, clone this repository, and open the repository folder in VS Code. Create `.env.local` in the repository root:

```dotenv
YOUTUBE_API_KEY=your_key
AUDIO_ANALYSIS_URL=http://127.0.0.1:8765
```

Create a key in [Google Cloud Console](https://console.cloud.google.com/), enable **YouTube Data API v3**, and restrict the key to that API. Do not commit `.env.local`.

In the VS Code PowerShell terminal:

```powershell
npm install
npm run dev
```

Open <http://localhost:3100>. Keep this terminal open. The Python worker is a separate process in Ubuntu/WSL; see the [developer setup and handoff guide](docs/DEVELOPER_GUIDE.md).

## Repository map

- `app/page.tsx` — app state, playlist playback, and Random Dance sequencing.
- `components/youtube-player.tsx` — YouTube IFrame player, formation viewer/editor, and calibration controls.
- `lib/highlight-analysis.ts`, `lib/highlight-sources.ts`, `app/api/youtube/highlights/route.ts` — highlight analysis and source alignment.
- `lib/analysis-storage.ts`, `lib/auto-highlights.ts` — browser cache of analyses, synced with the server, with bundled defaults for the built-in starter playlists.
- `lib/db.ts`, `lib/schema.ts`, `lib/analysis-store.ts` — SQLite database (`data/muverse.db`, not in Git), schema/migrations, and the Original/personal analysis rules.
- `components/formation-studio.tsx`, `components/formation-projects.tsx`, `lib/formation-plan.ts`, `lib/project-data.ts` — Formation Studio, My Projects with account sync, section plans, and server-side project validation.
- `app/api/auth/*`, `app/api/me/*`, `lib/session.ts`, `scripts/set-admin.mjs` — accounts, per-user data, and admin roles.
- `data/recommended-playlists.json` — the three six-clip starter playlists and their saved highlight/formation data.
- `services/audio-analysis/server.py` — local loopback worker API.
- `services/audio-analysis/analyze_formations.py` — YOLO pose inference, floor projection, dancer tracking, and formation extraction.
- `docs/DEVELOPER_GUIDE.md` — full installation, exact commands, architecture, and troubleshooting.
- `services/audio-analysis/README.md` — worker-specific operation and analysis details.

## Data and privacy

For signed-in users, playlists, likes, watch history, personal highlight/formation edits, stage calibration, and My Projects are stored in the local SQLite database `data/muverse.db`. The browser keeps a copy of analyses and projects in `localStorage` for fast reads. Without signing in, analyses, clip plans and projects stay in that browser's `localStorage`, while playlists and history are not saved. Shared Original analyses are stored in SQLite for every user. `data/*.db` is ignored by Git. Back it up before moving or deleting it. The worker binds to `127.0.0.1`; video files used for analysis are temporary and removed after processing. YouTube and LRCLIB requests follow their respective service policies. Never add API keys or tokens to Git.
