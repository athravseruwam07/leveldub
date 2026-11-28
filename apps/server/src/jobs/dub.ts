/**
 * Dub: adapt the canonical dialogue to one (language, level), voice it,
 * fit every line to its slot and publish an independent audio track plus
 * subtitles. The video itself is never modified.
 */
import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { CEFR, LANGUAGES, type CefrLevel, type DialogueSegment, type LanguageCode } from "@leveldub/shared";
import { limiter } from "../ai/http.js";
import { config } from "../config.js";
import { segments as segmentRepo } from "../db/segments.js";
import { tracks, type TrackRecord, type TrackSegmentRecord } from "../db/tracks.js";
import type { VideoRecord } from "../db/videos.js";
import { AppError } from "../errors.js";
import { encodeSamplesToM4a } from "../media/ffmpeg.js";
import { adaptDialogue, shortenLines } from "../pipeline/adaptation.js";
import { buildDuckedBackground, buildSpeechTimeline, mixTrack, writeSpeechWav } from "../pipeline/mixer.js";
import { renderClipSamples, synthesizeClip, type Clip } from "../pipeline/speech.js";
import { displayWindows, toVtt } from "../pipeline/subtitles.js";
import { countSyllables } from "../pipeline/syllables.js";
import { decideFit, planSlots, syllableBudget, type Slot } from "../pipeline/timing.js";
import { castVoices, profileSpeakers, type SpeakerProfile } from "../pipeline/voices.js";
import { forgetClone } from "../pipeline/cloning.js";
import { VoiceUnavailableError } from "../ai/elevenlabs.js";
import { ensureDir, paths } from "../storage/paths.js";
import type { JobContext } from "./context.js";
import { separationFor, vocalsPath } from "./ingest.js";

interface LineState {
  seg: DialogueSegment;
  slot: Slot;
  text: string;
  clip: Clip | null;
  tempo: number;
  truncate: boolean;
  rewritten: boolean;
}

export async function dub(ctx: JobContext, video: VideoRecord, language: LanguageCode, level: CefrLevel): Promise<TrackRecord> {
  const segs = segmentRepo.listForVideo(video.id);
  if (!segs.length) throw new AppError("NO_SPEECH", "We couldn't find any spoken dialogue in this video.");
  const track = tracks.upsertPending(video.id, language, level);
  const slots = planSlots(segs, video.durationSec);
  const cefr = CEFR[level];

  // ── Adapt language + cast voices (independent → parallel) ─────────────
  ctx.stage("adapting", `Rewriting ${segs.length} lines for ${level}`);
  let profiles: SpeakerProfile[] = [];
  const voicesPromise = profileSpeakers({ segments: segs, audioFile: video.sttAudioPath!, workDir: ctx.tmpDir }).then(async (p) => {
    profiles = p;
    if (!config.voiceCloning) return castVoices(profiles);
    // Cloning needs the isolated voices from separation.
    await separationFor(video);
    return castVoices(profiles, {
      videoId: video.id,
      videoTitle: video.title,
      segments: segs,
      vocalsWav: vocalsPath(video.id),
      workDir: ctx.tmpDir,
    });
  });
  const adapted = await adaptDialogue({
    videoTitle: video.title,
    segments: segs,
    slots,
    language,
    level,
    onProgress: (done, total) => ctx.progress(done / total, `${done} of ${total} lines adapted`),
  });
  const voices = await voicesPromise;
  ctx.progress(1, `${segs.length} lines adapted`);

  const lines: LineState[] = segs.map((seg, i) => ({
    seg,
    slot: slots[i]!,
    text: adapted.get(seg.id)!,
    clip: null,
    tempo: 1,
    truncate: false,
    rewritten: false,
  }));

  // ── Generate speech ────────────────────────────────────────────────────
  ctx.stage("generating_speech", `0 of ${lines.length} lines voiced`);
  // If ElevenLabs refuses a cloned voice (e.g. it needs verification), switch
  // that speaker to a stock voice once and carry on instead of failing.
  let recast: Promise<void> | null = null;
  const synthLine = async (l: LineState, i: number): Promise<Clip> => {
    const voice = voices[l.seg.speaker]!;
    try {
      return await synthesizeClip({
        text: l.text,
        voiceId: voice.voiceId,
        languageCode: language,
        speed: cefr.ttsSpeed,
        previousText: lines[i - 1]?.text,
        nextText: lines[i + 1]?.text,
      });
    } catch (err) {
      if (!(err instanceof VoiceUnavailableError) || !voice.cloned) throw err;
      recast ??= (async () => {
        ctx.log.warn("ElevenLabs refused a cloned voice; using stock voices instead", { speaker: l.seg.speaker });
        const stock = await castVoices(profiles);
        for (const [speaker, v] of Object.entries(voices)) {
          if (!v.cloned) continue;
          await forgetClone(video.id, v.voiceId);
          voices[speaker] = stock[speaker]!;
        }
      })();
      await recast;
      return synthLine(l, i);
    }
  };
  let voiced = 0;
  await Promise.all(
    lines.map(async (l, i) => {
      l.clip = await synthLine(l, i);
      voiced++;
      ctx.progress((voiced / lines.length) * 0.85, `${voiced} of ${lines.length} lines voiced`);
    }),
  );

  // Lines that need more than a small speed-up get rewritten shorter once.
  const tooLong = lines.filter((l) => decideFit(l.clip!.duration, l.slot, true).needsRewrite);
  if (tooLong.length) {
    ctx.progress(0.87, `Tightening ${tooLong.length} long ${tooLong.length === 1 ? "line" : "lines"} to fit the timing`);
    const shorter = await shortenLines({
      language,
      level,
      lines: tooLong.map((l) => {
        const targetSeconds = l.slot.duration * 0.95;
        const ratio = targetSeconds / l.clip!.duration;
        return {
          id: l.seg.id,
          english: l.seg.text,
          current: l.text,
          currentSeconds: Math.round(l.clip!.duration * 10) / 10,
          targetSeconds,
          maxSyllables: Math.max(2, Math.min(syllableBudget(l.slot, language, level), Math.floor(countSyllables(l.text, language) * ratio))),
        };
      }),
    });
    let refit = 0;
    await Promise.all(
      tooLong.map(async (l) => {
        const t = shorter.get(l.seg.id);
        if (t && t !== l.text) {
          const i = lines.indexOf(l);
          const candidate = await synthLine({ ...l, text: t }, i);
          // Keep whichever version fits better.
          if (candidate.duration < l.clip!.duration) {
            l.text = t;
            l.clip = candidate;
            l.rewritten = true;
          }
        }
        refit++;
        ctx.progress(0.87 + (refit / tooLong.length) * 0.13, `Re-voiced ${refit} of ${tooLong.length} tightened lines`);
      }),
    );
  }
  for (const l of lines) {
    const fit = decideFit(l.clip!.duration, l.slot, false);
    l.tempo = fit.tempo;
    l.truncate = fit.truncate;
  }
  ctx.progress(1, `${lines.length} lines voiced`);

  // ── Synchronize: fit, place, mix ───────────────────────────────────────
  ctx.stage("synchronizing", "Fitting each line to the original timing");
  const trackDir = ensureDir(paths.trackDir(track.id));
  const clipsDir = path.join(trackDir, "clips");
  await rm(clipsDir, { recursive: true, force: true });
  await mkdir(clipsDir, { recursive: true });

  const limit = limiter(6);
  let fitted = 0;
  const placed = await Promise.all(
    lines.map((l) =>
      limit(async () => {
        const samples = await renderClipSamples(l.clip!, l.tempo, l.truncate ? l.slot.duration : undefined);
        const clipPath = path.join(clipsDir, `${l.seg.id}.m4a`);
        await encodeSamplesToM4a(samples, 44_100, clipPath);
        fitted++;
        ctx.progress((fitted / lines.length) * 0.5, `${fitted} of ${lines.length} lines synchronized`);
        return { line: l, samples, clipPath, duration: samples.length / 44_100 };
      }),
    ),
  );

  ctx.progress(0.55, "Removing the original voices");
  let background = await separationFor(video);
  let backgroundMode: "separated" | "ducked" = "separated";
  const workBg = path.join(ctx.tmpDir, "background_ducked.wav");
  if (!background) {
    backgroundMode = "ducked";
    const windows = [
      ...segs.map((s) => ({ start: s.start, end: s.end })),
      ...placed.map((p) => ({ start: p.line.slot.start, end: p.line.slot.start + p.duration })),
    ];
    await buildDuckedBackground(video.audioPath!, windows, workBg);
    background = workBg;
  }

  ctx.progress(0.7, `Mixing the ${LANGUAGES[language].name} track`);
  const timeline = buildSpeechTimeline(
    placed.map((p) => ({ start: p.line.slot.start, samples: p.samples })),
    video.durationSec,
  );
  const speechWav = path.join(ctx.tmpDir, "speech.wav");
  await writeSpeechWav(timeline, speechWav);
  const dubTmp = path.join(ctx.tmpDir, "dub.m4a");
  await mixTrack({
    backgroundWav: background,
    speechWav,
    output: dubTmp,
    durationSec: video.durationSec,
    onProgress: (p) => ctx.progress(0.7 + p * 0.28, `Mixing the ${LANGUAGES[language].name} track`),
  });
  ctx.progress(1);

  // ── Publish ────────────────────────────────────────────────────────────
  ctx.stage("preparing_playback", "Writing subtitles");
  const dubPath = path.join(trackDir, "dub.m4a");
  await rename(dubTmp, dubPath);

  const records: TrackSegmentRecord[] = placed.map((p, i) => ({
    trackId: track.id,
    segmentId: p.line.seg.id,
    index: i,
    text: p.line.text,
    clipPath: p.clipPath,
    start: round(p.line.slot.start),
    end: round(p.line.slot.start + p.duration),
    tempo: round(p.line.tempo),
    rawDuration: round(p.line.clip!.duration),
  }));
  const dubWindows = displayWindows(records.map((r) => ({ id: r.segmentId, start: r.start, end: r.end })));
  // Subtitle timing for the adapted line covers its spoken audio (held briefly for reading).
  for (const r of records) {
    const w = dubWindows.get(r.segmentId)!;
    r.end = round(Math.max(r.end, w.end));
  }
  const targetVtt = path.join(trackDir, `${language}.vtt`);
  const sourceVtt = path.join(trackDir, `${video.sourceLanguage}.vtt`);
  await writeFile(targetVtt, toVtt(records.map((r) => ({ id: r.segmentId, start: r.start, end: r.end, text: r.text }))));
  await writeFile(sourceVtt, toVtt(segs.map((s) => ({ id: s.id, start: s.start, end: s.end, text: s.text }))));

  const stats = {
    lines: lines.length,
    rewritten: lines.filter((l) => l.rewritten).length,
    spedUp: lines.filter((l) => l.tempo > 1.001).length,
    maxTempo: round(Math.max(...lines.map((l) => l.tempo))),
    truncated: lines.filter((l) => l.truncate).length,
  };
  tracks.publish(
    track.id,
    records,
    [
      { language, kind: "adapted", level, vttPath: targetVtt },
      { language: video.sourceLanguage, kind: "original", level: null, vttPath: sourceVtt },
    ],
    {
      audioPath: dubPath,
      backgroundMode,
      voices,
      generation: {
        geminiModel: config.gemini.model,
        ttsModel: config.elevenlabs.ttsModel,
        sttModel: config.elevenlabs.sttModel,
        ttsSpeed: cefr.ttsSpeed,
        fit: stats,
      },
    },
  );
  ctx.log.info("Published track", { trackId: track.id, backgroundMode, ...stats });
  ctx.progress(1, "Ready");
  if (!existsSync(dubPath)) throw new Error("Dub file missing after publish");
  return tracks.get(track.id)!;
}

function round(n: number) {
  return Math.round(n * 1000) / 1000;
}
