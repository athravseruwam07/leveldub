# LevelDub

Watch videos you actually enjoy in the language you're learning. LevelDub takes an English video (a YouTube link or an MP4), rewrites its dialogue as Spanish at your CEFR level (A1–C2), voices it with natural speech, and plays it back over the original picture with synchronized Spanish and English subtitles.

It is not a translator: an A1 learner hears short, high-frequency present-tense sentences, a C1 learner hears idiomatic native Spanish, and every line is timed to the moment the original line is spoken.

## How it works

```
YouTube URL / MP4 upload
        │
        ▼
 1. Load video ─────────── yt-dlp download or upload → ffprobe validation → H.264/AAC MP4 (faststart)
 2. Extract audio ──────── 44.1 kHz master WAV + compact mono MP3 for transcription
        │                    └─▶ Demucs (in parallel): remove voices, keep music/effects ("background")
 3. Transcribe ─────────── ElevenLabs Scribe: word timestamps + speaker diarization
 4. Segment ────────────── words → dialogue lines with stable IDs (seg_0001…) on the canonical timeline
 5. Adapt ──────────────── Gemini: CEFR-level Spanish per line, within a per-line syllable budget
        │                    └─▶ Gemini audio (in parallel): speaker gender/age, merge split speakers → cast voices
 6. Generate speech ────── ElevenLabs TTS per line (context-aware prosody, level-specific pace)
 7. Synchronize ────────── trim silence → measure → rewrite lines that are too long → gentle time-stretch
        │                    every clip anchored at its original line's start (no cumulative drift)
 8. Subtitles ──────────── WebVTT (Spanish + English), cue IDs = segment IDs
 9. Publish ────────────── full-length dubbed audio track (separate from the video) + per-line clips
```

The player keeps the original video untouched and plays the dubbed track as a separate, synchronized audio element (the video is muted in Spanish mode), so English and Spanish dialogue never overlap and switching audio is instant.

### Synchronization

Each dubbed line has a **slot**: from its original start until just before the next line (it may spill up to 1.2 s into silence). Clips are always placed at the original line's start time, never after the previous clip, so timing errors cannot accumulate. Fitting runs in three passes:

1. **Budget before speech:** Gemini gets a spoken-syllable limit per line computed from the slot length, the language's speaking rate and the level's pace. A Spanish syllable counter pre-checks the output and shortens obvious overruns before any audio is paid for.
2. **Measure after speech:** each clip's real duration is measured after trimming edge silence. Lines needing more than a 15% speed-up are rewritten shorter by Gemini and re-voiced (whichever version fits better is kept).
3. **Fit:** remaining overruns get a pitch-preserving time-stretch (max 1.5×; anything beyond is faded out at the slot end, which is rare).

`pnpm verify-sync <trackId>` measures the result independently: it transcribes the finished Spanish track and compares where each line is actually heard with where it should start. On the test videos the mean onset error is about 0.07 s, with no drift between the first and second half.

## Architecture

```
apps/
  server/                 Fastify API + in-process job runner (TypeScript, tsx)
    src/ai/               Provider integrations only: elevenlabs.ts, gemini.ts, content-hash cache, HTTP retry
    src/media/            ffmpeg/ffprobe, yt-dlp, Demucs wrappers
    src/pipeline/         Pure-ish domain logic: segmenter, timing/fit, syllables, adaptation, voices, speech, mixer, subtitles
    src/jobs/             Job runner, progress context, ingest and dub pipelines
    src/db/               SQLite (node:sqlite) schema + repositories
    src/services/         Submission/dedup logic, tutor context
    src/http/             Routes (thin)
    scripts/verify-sync.ts
  web/                    Vite + React app
    src/player/           PlayerController (headless), audio/video sync, subtitle lookup, controls
    src/learning/         Learning-session tracker (batches events to the API)
    src/pages/            Home, Processing, Watch
packages/
  shared/                 Types and config shared by server and web: languages, CEFR levels, domain model,
                          job stages, API contract, player actions
voiceos-integration/      VoiceOS MCP integration (starter; Phase 2 connects it to the tutor and player)
```

**Data model** (SQLite, `apps/server/src/db/database.ts`):

| Table | Purpose |
|---|---|
| `videos` | Source (YouTube ID / upload hash for dedup), metadata, file locations, background-separation result |
| `transcripts` | Original transcript provenance (provider, model, detected language, raw JSON path) |
| `segments` | Canonical timeline: stable `seg_NNNN` IDs, start/end, speaker, original text, word timings |
| `tracks` | One dubbed track per (video, language, level): audio file, voices, models used, fit stats |
| `track_segments` | Adapted line per segment: text, per-line clip, timeline window, tempo applied |
| `subtitle_tracks` | WebVTT files per track (adapted + original) |
| `jobs` | Async processing jobs: stage, real progress, skipped stages, typed errors, attempts |
| `learning_sessions` | A learner watching a track: level, last position, activity |
| `learning_events` | Extensible interaction log keyed by video time and segment ID (play, pause, seek, rate, audio mode, subtitles, replays…) |

Media lives under `data/` (git-ignored): `videos/<id>/` holds the original MP4, audio and background stem; `tracks/<id>/` holds `dub.m4a`, per-line clips and VTT files. Videos and tracks are stored separately, so any number of levels can exist for one video.

**Caching and reuse.** All AI results are cached by a hash of every input that affects them (`data/cache/`), so retries never pay twice. Submitting the same YouTube video or the same file again reuses the download, transcript and background; asking for a level that already exists returns instantly; an identical in-flight job is shared. Jobs left running when the server stops resume on restart.

**Gemini models.** Calls go through the Gemini Interactions API. `GEMINI_MODEL` (default `gemini-4-hydrogen`) is tried first; on overload, rate limits or timeouts the model is cooled down for two minutes and `GEMINI_FALLBACK_MODEL` (default `gemini-3.5-flash-lite`) is used, so a busy model costs latency or polish rather than a failed job.

### Built for the next phases

- **VoiceOS tutor:** `GET /api/tracks/:trackId/context?t=<seconds>` returns the current line, recent lines (original + adapted), level and session: everything a tutor needs to answer "what did he just say?".
- **Voice-controlled playback:** every player behaviour is a `PlayerAction` (`packages/shared/src/player.ts`) dispatched to a headless `PlayerController`. Buttons, keyboard shortcuts and (later) voice commands use the same actions. The controller is exposed as `window.leveldub.dispatch(...)` while a video is open.
- **Dynamic difficulty:** tracks are independent audio files per level on a shared canonical timeline with stable segment IDs. `POST /api/videos/:videoId/tracks {targetLanguage, level}` generates another level for an existing video, reusing its transcript and background, so switching levels mid-video only needs to swap the audio source at the same position.
- **Adaptive learning and quizzes:** learning events carry the video time and segment ID; per-line clips (`clipUrl`) can be replayed or used as listening exercises.

## Setup

Requirements: Node 22.13+ (tested on 25), pnpm, ffmpeg/ffprobe, yt-dlp. Optional: Demucs for clean background audio.

```sh
brew install ffmpeg yt-dlp          # keep yt-dlp current: brew upgrade yt-dlp (YouTube changes often)
uv tool install demucs --python 3.11 --with "torch<2.9" --with "torchaudio<2.9" --with soundfile   # optional
pnpm install
cp .env.example .env                # then add your API keys
```

### Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | yes | | Dialogue adaptation and speaker analysis |
| `ELEVENLABS_API_KEY` | yes | | Transcription (Scribe) and Spanish speech |
| `GEMINI_MODEL` | | `gemini-4-hydrogen` | Main adaptation model |
| `GEMINI_FALLBACK_MODEL` | | `gemini-3.5-flash-lite` | Used when the main model is busy; first choice for quick audio checks |
| `GEMINI_THINKING_LEVEL` | | `low` | `low`, `medium` or `high` |
| `ELEVENLABS_STT_MODEL` | | `scribe_v2` | Transcription model |
| `ELEVENLABS_TTS_MODEL` | | `eleven_multilingual_v2` | Speech model |
| `ELEVENLABS_TTS_CONCURRENCY` | | `3` | Parallel TTS requests (match your plan) |
| `PORT` / `HOST` | | `8787` / `127.0.0.1` | API server |
| `DATA_DIR` | | `./data` | Videos, tracks, cache and database |
| `MAX_VIDEO_SECONDS` | | `600` | Longest accepted video |
| `MAX_UPLOAD_MB` | | `500` | Largest accepted upload |
| `JOB_CONCURRENCY` | | `2` | Videos processed at once |
| `SEPARATION` | | `auto` | `auto` (Demucs if installed), `demucs`, or `off` (duck the original audio instead) |

API keys are only read by the server and never sent to the browser.

## Run

```sh
pnpm dev            # API on :8787 and web app on http://localhost:5173 (proxies /api and /media)
pnpm start          # production: builds the web app and serves everything from :8787
pnpm test           # unit tests (segmentation, timing, syllables, subtitles, URL parsing…)
pnpm typecheck
pnpm verify-sync <trackId>   # measure real audio sync of a finished track
```

## API

See `packages/shared/src/api.ts` for the full typed contract.

| Method & path | Description |
|---|---|
| `GET /api/config` | Limits, target languages, configuration warnings |
| `POST /api/jobs` | Start from a YouTube URL `{url, targetLanguage, level}` |
| `POST /api/jobs/upload` | Start from an MP4 (multipart `file`, `targetLanguage`, `level`) |
| `GET /api/jobs/:id` · `GET /api/jobs/:id/events` | Job state · live Server-Sent Events |
| `POST /api/jobs/:id/retry` | Retry a failed job (cached steps are skipped) |
| `GET /api/videos` · `GET /api/videos/:id` | Library |
| `POST /api/videos/:id/tracks` | Generate another level for an existing video |
| `GET /api/tracks/:id/playback` | Everything the player needs |
| `GET /api/tracks/:id/context?t=` | Tutor context at a moment in the video |
| `POST /api/sessions` · `POST /api/sessions/:id/events` | Learning sessions and events |
