# LevelDub

**Watch what you enjoy, at your level.**

LevelDub turns any English video (a YouTube link or an MP4) into a language lesson. It rewrites the dialogue in the language you're learning at your CEFR level (A1–C2), voices it with natural speech timed to the original lines, and plays it back over the original picture with film-style subtitles in both languages. While you watch, hold **T** to ask a tutor about anything you just heard.

It is not a translator. An A1 learner hears short, high-frequency present-tense sentences; a C1 learner hears idiomatic native speech. Every line is timed to the moment the original line is spoken.

**Dub languages:** Spanish (neutral Latin American), French (European), German (Hochdeutsch), Portuguese (Brazilian). **Source videos:** English, up to 15 minutes.

▶ **[Watch the 30-second demo](docs/demo.mp4)**

---

## What you see

1. **Home**: a slowly turning night globe with greetings from around the world drifting behind it. Paste a YouTube link (or switch to *Upload MP4*), pick a **language** and **level**, and press the arrow.
2. **The flight** (loading screen): a first-person boarding pass with your level stamped on it, a pull-out through the jet's window, takeoff, and a night globe where the jet flies home → destination (Spain, France, Germany or Brazil). The jet's position on the route is the job's **real progress**; it lands, the country lights up, and *Start watching* fades into the player when the dub is ready. A video that was already dubbed at that level still gets the flight, just a short one.
3. **The player**: the original video with the dubbed audio as a separate synchronized track (instant switch to the original audio), subtitles in both languages that appear and disappear together, a transcript side panel, keyboard shortcuts and fullscreen.
4. **The tutor**: hold **T** (or the mic button) and ask, in English, the target language or a mix: *"What does this mean?"*, *"Why is it in the past tense?"*, *"How do you say that?"*. A small bubble shows a live waveform while you speak. The video pauses, the answer is **spoken back**, and a *Click for details* chip expands into a card with the line, its translation, an explanation of the target-language words, key vocabulary and slow pronunciation. Playback resumes by itself.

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
 5. Adapt ──────────────── Gemini: the target language at the CEFR level, per line, within a syllable budget
        │                    └─▶ Gemini audio (in parallel): speaker gender/age, merge split speakers → cast voices
 6. Generate speech ────── ElevenLabs TTS per line (context-aware prosody, level-specific pace)
 7. Synchronize ────────── trim silence → measure → rewrite lines that are too long → gentle time-stretch
        │                    every clip anchored at its original line's start (no cumulative drift)
 8. Subtitles ──────────── WebVTT (target + English), cue IDs = segment IDs
 9. Publish ────────────── full-length dubbed audio track (separate from the video) + per-line clips
```

The player keeps the original video untouched and plays the dubbed track as a separate, synchronized audio element (the video is muted in dubbed mode), so the two languages never overlap and switching audio is instant.

### Synchronization

Each dubbed line has a **slot**: from its original start until just before the next line (it may spill up to 1.2 s into silence). Clips are always placed at the original line's start time, never after the previous clip, so timing errors cannot accumulate. Fitting runs in three passes:

1. **Budget before speech:** Gemini gets a spoken-syllable limit per line computed from the slot length, the language's speaking rate and the level's pace. A per-language syllable counter (Spanish, French, German, Portuguese) pre-checks the output and shortens obvious overruns before any audio is paid for.
2. **Measure after speech:** each clip's real duration is measured after trimming edge silence. Lines needing more than a 15% speed-up are rewritten shorter by Gemini and re-voiced (whichever version fits better is kept).
3. **Fit:** remaining overruns get a pitch-preserving time-stretch (max 1.5×; anything beyond is faded out at the slot end, which is rare).

`pnpm verify-sync <trackId>` measures the result independently: it transcribes the finished track and compares where each line is actually heard with where it should start. On the test videos the mean onset error is about 0.07 s, with no drift between the first and second half.

### Subtitles

A dialogue segment can run for ten seconds or more (it's the unit the dub is built from), which is too much text to show at once. The player splits each segment into **film-style cues** of at most two short lines (about 42 characters each), breaking at sentence and clause ends and never right after a function word (*de*, *le*, *der*, *the*…). Cues are timed within the dubbed audio, and the English is shown in the same windows, so both languages always appear and disappear together (`apps/web/src/player/subtitleCues.ts`).

### The tutor

Push-to-talk records with `MediaRecorder` and sends the audio to the server, where ElevenLabs Scribe transcribes the question (language detected, so mixed English/Spanish works). Gemini answers from the current and recent lines in both languages and the learner's level, and is told to **teach the target language**: what the line means, the words and structures that carry the meaning, never commentary on the video's topic. The spoken answer is generated with ElevenLabs. Answers are kept in the Tutor tab.

## Architecture

```
apps/
  server/                 Fastify API + in-process job runner (TypeScript, tsx)
    src/ai/               Provider integrations only: elevenlabs.ts, gemini.ts, content-hash cache, HTTP retry
    src/media/            ffmpeg/ffprobe, yt-dlp, Demucs wrappers
    src/pipeline/         Domain logic: segmenter, timing/fit, syllables, adaptation, voices, speech, mixer, subtitles
    src/jobs/             Job runner, progress context, ingest and dub pipelines
    src/db/               SQLite (node:sqlite) schema + repositories
    src/services/         Submissions/dedup, tutor, live channel, difficulty, insights, quizzes
    src/http/             Routes (thin)
    scripts/verify-sync.ts
  web/                    Vite + React 19 + Tailwind 4
    src/pages/            Home, Job (loading flight), Watch, Quiz
    src/components/home/  NightGlobe (d3-geo canvas), FloatingWords, RecentList
    src/components/loading/  FlightScene (three.js), FlightLoader (overlays), destinations per language
    src/player/           PlayerController (headless), audio/video sync, subtitle cues, controls
    src/tutor/            Push-to-talk, tutor state, answer bubble and card
    src/learning/         Learning-session tracker (batches events to the API)
    src/lib/features.ts   Feature toggles (e.g. QUIZ_ENABLED)
packages/
  shared/                 Types and config shared by server and web: languages, CEFR levels and per-language
                          guidance, domain model, job stages, API contract, player actions
voiceos-integration/      VoiceOS MCP integration: voice control of the player and the tutor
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
| `learning_events` | Interaction log keyed by video time and segment ID (play, pause, seek, rate, audio mode, subtitles, replays…) |
| `tutor_answers` | Tutor answers per session, with spoken-answer and pronunciation audio |

Media lives under `data/` (git-ignored): `videos/<id>/` holds the original MP4, audio and background stem; `tracks/<id>/` holds `dub.m4a`, per-line clips and VTT files. Videos and tracks are stored separately, so any number of languages and levels can exist for one video.

**Caching and reuse.** All AI results are cached by a hash of every input that affects them (`data/cache/`), so retries never pay twice. Submitting the same YouTube video or the same file again reuses the download, transcript and background; asking for a language and level that already exists finishes instantly; an identical in-flight job is shared. Jobs left running when the server stops resume on restart.

**Gemini models.** `GEMINI_MODEL` (default `gemini-4-hydrogen`) is tried first; on overload, rate limits or timeouts the model is cooled down and `GEMINI_FALLBACK_MODEL` (default `gemini-3.5-flash-lite`) is used, so a busy model costs latency or polish rather than a failed job.

### Learning features

- **Difficulty mid-video**: the level menu swaps to another level's track at the same moment without reloading the video; a missing level is generated in the background and switches in when ready.
- **Adaptive learning engine** (`apps/server/src/services/insights.ts`): tutor questions, replays, slow replays, rewinds and slowed playback become a struggle score and an easier/harder recommendation, plus a ranking of the lines the learner found hardest.
- **VoiceOS voice control** (`voiceos-integration/`): hold the VoiceOS key and say "pause", "say that slower", "go back ten seconds", "make it easier", or ask the tutor a question. VoiceOS calls LevelDub's MCP tools, which reach the open player through a **live channel** (server-sent events per learning session), so voice and on-screen controls run the same `PlayerAction`s.
- **Personalized quizzes** (hidden by default; set `QUIZ_ENABLED` in `apps/web/src/lib/features.ts`): a quiz built from the lines the learner struggled with, graded on the server.
- **Original voices (opt-in)**: `VOICE_CLONING=on` speaks each line in a clone of the original speaker's voice (ElevenLabs Instant Voice Cloning from the Demucs vocals stem).

### Adding a language

Languages are a registry (`packages/shared/src/languages.ts`): name, native name, ISO 639-3 code, speaking rate and regional variety. A new dub language also needs a syllable counter (`apps/server/src/pipeline/syllables.ts`), A2/B1 level guidance for its grammar (`packages/shared/src/cefr.ts`), prompt examples (`apps/server/src/pipeline/adaptation.ts`, `apps/server/src/services/tutor.ts`) and a flight destination (`apps/web/src/components/loading/destinations.ts`). Spanish keeps its original rules and wording; a test guards that.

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
| `GEMINI_API_KEY` | yes | | Dialogue adaptation, speaker analysis, tutor answers |
| `ELEVENLABS_API_KEY` | yes | | Transcription (Scribe), dubbed speech, tutor voice |
| `GEMINI_MODEL` | | `gemini-4-hydrogen` | Main model |
| `GEMINI_FALLBACK_MODEL` | | `gemini-3.5-flash-lite` | Used when the main model is busy or rate-limited |
| `GEMINI_THINKING_LEVEL` | | `low` | `low`, `medium` or `high` |
| `ELEVENLABS_STT_MODEL` | | `scribe_v2` | Transcription model |
| `ELEVENLABS_TTS_MODEL` | | `eleven_multilingual_v2` | Speech model |
| `ELEVENLABS_TTS_CONCURRENCY` | | `3` | Parallel TTS requests (match your plan) |
| `PORT` / `HOST` | | `8787` / `127.0.0.1` | API server |
| `DATA_DIR` | | `./data` | Videos, tracks, cache and database |
| `MAX_VIDEO_SECONDS` | | `900` | Longest accepted video (15 minutes) |
| `MAX_UPLOAD_MB` | | `500` | Largest accepted upload |
| `JOB_CONCURRENCY` | | `2` | Videos processed at once |
| `SEPARATION` | | `auto` | `auto` (Demucs if installed), `demucs`, or `off` (duck the original audio instead) |
| `DEMUCS_MODEL` | | `htdemucs` | `htdemucs_ft` gives cleaner music under the dub (about 4x slower) |
| `VOICE_CLONING` | | `off` | `on` speaks the dub in clones of the original speakers (only for voices you have the right to clone) |

API keys are only read by the server and never sent to the browser.

## Run

```sh
pnpm dev            # API on :8787 and web app on http://localhost:5173 (proxies /api and /media)
pnpm start          # production: builds the web app and serves everything from http://localhost:8787
pnpm test           # unit tests (segmentation, timing, syllables per language, subtitles, URL parsing…)
pnpm typecheck
pnpm verify-sync <trackId>   # measure real audio sync of a finished track
pnpm remix --all             # rebuild tracks' audio with the current mixer (no AI calls)
node voiceos-integration/verify.ts   # end-to-end check of the VoiceOS tools (server must be running)
```

The production server serves the built web app from disk on every request, so `pnpm build` is enough to update a running server.

## Keyboard shortcuts

| Key | Action |
|---|---|
| **Hold T** | Ask the tutor (Esc cancels) |
| Space / K | Play / pause |
| ← → | Back / forward 5 s |
| Shift + ← → | Previous / next line |
| R | Replay the current line |
| S / E | Toggle target-language / English subtitles |
| A | Switch dubbed / original audio |
| F | Fullscreen |

## API

See `packages/shared/src/api.ts` and `packages/shared/src/live.ts` for the full typed contract.

| Method & path | Description |
|---|---|
| `GET /api/config` | Limits, target languages, configuration warnings |
| `POST /api/jobs` | Start from a YouTube URL `{url, targetLanguage, level}` |
| `POST /api/jobs/upload` | Start from an MP4 (multipart `file`, `targetLanguage`, `level`) |
| `GET /api/jobs/:id` · `GET /api/jobs/:id/events` | Job state · live Server-Sent Events |
| `POST /api/jobs/:id/retry` | Retry a failed job (cached steps are skipped) |
| `GET /api/videos` · `GET /api/videos/:id` | Library |
| `POST /api/videos/:id/tracks` | Generate another language or level for an existing video |
| `GET /api/tracks/:id/playback` | Everything the player needs |
| `GET /api/tracks/:id/context?t=` | Tutor context at a moment in the video |
| `POST /api/sessions` · `POST /api/sessions/:id/events` | Learning sessions and events |
| `GET /api/live/:sessionId/stream` · `POST /api/live/:sessionId/state` | Live channel to an open player |
| `GET /api/live/current` · `POST /api/live/command` · `POST /api/live/difficulty` | Act on the player the user is watching (VoiceOS) |
| `POST /api/tutor/ask` · `POST /api/tutor/ask-audio` | Ask the tutor about the current moment (text, or a recorded question) |
| `POST /api/sessions/:id/difficulty` · `GET /api/sessions/:id/insights` | Change level mid-video · struggle signals and recommendation |
| `POST /api/sessions/:id/quiz` · `POST /api/quizzes/:id/answers` | Personalized quiz and grading |
