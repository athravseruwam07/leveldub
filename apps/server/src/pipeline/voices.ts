/**
 * Voice casting: profile each original speaker from a short audio sample
 * (Gemini audio understanding), then give every speaker a distinct, fitting
 * ElevenLabs voice.
 */
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import type { DialogueSegment, VoiceAssignment } from "@leveldub/shared";
import { cachedJson, hashKey, sha256File } from "../ai/cache.js";
import { listVoices, type ElevenVoice } from "../ai/elevenlabs.js";
import { generateJson, geminiModel, inlineAudio, text } from "../ai/gemini.js";
import { createLogger } from "../logger.js";
import { ffmpeg } from "../media/ffmpeg.js";
import { cloneSpeaker } from "./cloning.js";

const logger = createLogger("voices");

export type Gender = "female" | "male" | "unknown";
export type AgeGroup = "child" | "young" | "adult" | "senior" | "unknown";

export interface SpeakerProfile {
  speaker: string;
  gender: Gender;
  age: AgeGroup;
  /**
   * Diarization sometimes splits one person into several speaker IDs. When
   * the voice matches an earlier speaker, this names it so both share a voice.
   */
  samePersonAs?: string | null;
}

const PROFILE_SCHEMA = {
  type: "object",
  properties: {
    speakers: {
      type: "array",
      items: {
        type: "object",
        properties: {
          speaker: { type: "string" },
          gender: { type: "string", enum: ["female", "male", "unknown"] },
          age: { type: "string", enum: ["child", "young", "adult", "senior", "unknown"] },
          same_person_as: {
            type: "string",
            description: "ID of an EARLIER-listed speaker whose clip is clearly the same person's voice, or empty string if none.",
          },
        },
        required: ["speaker", "gender", "age", "same_person_as"],
      },
    },
  },
  required: ["speakers"],
};

/** Speakers ordered by total speaking time, most first. */
function speakersByTalkTime(segments: DialogueSegment[]): string[] {
  const time = new Map<string, number>();
  for (const s of segments) time.set(s.speaker, (time.get(s.speaker) ?? 0) + (s.end - s.start));
  return [...time.entries()].sort((a, b) => b[1] - a[1]).map(([sp]) => sp);
}

/** Pick up to ~10 s of each speaker's clearest (longest) lines. */
function sampleWindows(segments: DialogueSegment[], speaker: string) {
  const mine = segments.filter((s) => s.speaker === speaker).sort((a, b) => b.end - b.start - (a.end - a.start));
  const picked: { start: number; end: number }[] = [];
  let total = 0;
  for (const s of mine) {
    if (total >= 10 || picked.length >= 3) break;
    const len = Math.min(s.end - s.start, 10 - total);
    if (len < 0.8) continue;
    picked.push({ start: s.start, end: s.start + len });
    total += len;
  }
  return picked;
}

export async function profileSpeakers(opts: {
  segments: DialogueSegment[];
  audioFile: string;
  workDir: string;
}): Promise<SpeakerProfile[]> {
  const speakers = speakersByTalkTime(opts.segments);
  const key = hashKey("speakers-v2", geminiModel(), await sha256File(opts.audioFile), speakers, opts.segments.length);
  try {
    return await cachedJson("speakers", key, async () => {
      const parts = [
        text(
          [
            "Each audio clip below is one speaker ID from a video, as labelled by an automatic diarizer. For each speaker:",
            "- classify the voice's perceived gender and age group so a dubbing voice can be cast ('unknown' only if the clip has no clear speech);",
            "- the diarizer sometimes splits ONE person into several IDs: if this clip is clearly the same person as an earlier-listed speaker, set same_person_as to that earlier ID, otherwise an empty string.",
          ].join("\n"),
        ),
      ];
      for (const sp of speakers) {
        const windows = sampleWindows(opts.segments, sp);
        if (!windows.length) continue;
        const out = path.join(opts.workDir, `sample_${sp}.mp3`);
        const filter = windows
          .map((w, i) => `[0:a]atrim=start=${w.start.toFixed(2)}:end=${w.end.toFixed(2)},asetpts=N/SR/TB[a${i}]`)
          .join(";");
        const concat = `${windows.map((_, i) => `[a${i}]`).join("")}concat=n=${windows.length}:v=0:a=1[out]`;
        await ffmpeg(["-i", opts.audioFile, "-filter_complex", `${filter};${concat}`, "-map", "[out]", "-ac", "1", "-b:a", "48k", out]);
        parts.push(text(`Speaker "${sp}":`), inlineAudio(await readFile(out)));
        await rm(out, { force: true });
      }
      const res = await generateJson<{ speakers: (SpeakerProfile & { same_person_as?: string })[] }>({
        label: `profile ${speakers.length} speakers`,
        system: "You are an audio analyst for a dubbing studio. Answer only with the requested JSON.",
        parts,
        schema: PROFILE_SCHEMA,
        temperature: 0,
        tier: "fast",
        timeoutMs: 45_000,
      });
      return speakers.map((sp, i): SpeakerProfile => {
        const p = res.speakers.find((x) => x.speaker === sp);
        if (!p) return { speaker: sp, gender: "unknown", age: "unknown", samePersonAs: null };
        // Only accept links to a speaker listed earlier (prevents cycles).
        const same = p.same_person_as && speakers.slice(0, i).includes(p.same_person_as) ? p.same_person_as : null;
        return { speaker: sp, gender: p.gender, age: p.age, samePersonAs: same };
      });
    });
  } catch (err) {
    logger.warn("Speaker profiling failed; casting without it", { error: String(err).slice(0, 300) });
    return speakers.map((sp) => ({ speaker: sp, gender: "unknown", age: "unknown" }));
  }
}

/** Premade voices known to sound natural in Spanish (and other target languages) with multilingual models, in preference order. */
const PREFERRED: Record<Exclude<Gender, "unknown">, { name: string; id: string; age: AgeGroup }[]> = {
  female: [
    { name: "Sarah", id: "EXAVITQu4vr4xnSDxMaL", age: "young" },
    { name: "Laura", id: "FGY2WhTYpPnrIDTdsKH5", age: "young" },
    { name: "Alice", id: "Xb7hH8MSUJpSbSDYk0k2", age: "adult" },
    { name: "Matilda", id: "XrExE9yKIg1WjnnlVkGX", age: "adult" },
    { name: "Jessica", id: "cgSgspJ2msm6clMCkdW9", age: "young" },
    { name: "Lily", id: "pFZP5JQG7iQjIQuC4Bku", age: "adult" },
  ],
  male: [
    { name: "George", id: "JBFqnCBsd6RMkjVDRZzb", age: "adult" },
    { name: "Brian", id: "nPczCjzI2devNBz1zQrb", age: "adult" },
    { name: "Daniel", id: "onwK4e9ZLuTAKqWW03F9", age: "adult" },
    { name: "Eric", id: "cjVigY5qzO86Huf0OWal", age: "adult" },
    { name: "Liam", id: "TX3LPaxmHKxFdv7VPQ9U", age: "young" },
    { name: "Chris", id: "iP95p4xoKVk53GoZ742B", age: "adult" },
    { name: "Bill", id: "pqHfZKP75CvOlQylNhV4", age: "senior" },
  ],
};

function labelGender(v: ElevenVoice): Gender {
  const g = v.labels?.gender?.toLowerCase();
  return g === "female" || g === "male" ? g : "unknown";
}

function labelAge(v: ElevenVoice): AgeGroup {
  const a = v.labels?.age?.toLowerCase() ?? "";
  if (a.includes("young")) return "young";
  if (a.includes("old") || a.includes("senior")) return "senior";
  if (a.includes("middle")) return "adult";
  return "unknown";
}

/** Original-voice cloning inputs; when given, each speaker is cloned before falling back to stock voices. */
export interface CloneOptions {
  videoId: string;
  videoTitle: string;
  segments: DialogueSegment[];
  vocalsWav: string;
  workDir: string;
}

/**
 * Assign each speaker a voice: a clone of their own voice when cloning is on
 * and possible, otherwise a distinct stock voice matching gender (and age).
 */
export async function castVoices(profiles: SpeakerProfile[], clone?: CloneOptions): Promise<Record<string, VoiceAssignment>> {
  const available = await listVoices();
  const byId = new Map(available.map((v) => [v.voice_id, v]));
  const used = new Set<string>();
  const result: Record<string, VoiceAssignment> = {};
  let alternate: Exclude<Gender, "unknown"> = "female";

  // Main speakers first (profiles are ordered by talk time) so they get the best voices.
  for (const p of profiles) {
    // Same person split across speaker IDs: reuse that person's voice.
    const twin = p.samePersonAs ? result[p.samePersonAs] : undefined;
    if (twin) {
      result[p.speaker] = { ...twin, speaker: p.speaker };
      continue;
    }
    if (clone) {
      // One person may be split across speaker IDs: clone from all their lines.
      const ids = new Set([p.speaker, ...profiles.filter((x) => x.samePersonAs === p.speaker).map((x) => x.speaker)]);
      const voiceId = await cloneSpeaker({
        videoId: clone.videoId,
        videoTitle: clone.videoTitle,
        speaker: p.speaker,
        lines: clone.segments.filter((s) => ids.has(s.speaker)),
        vocalsWav: clone.vocalsWav,
        workDir: clone.workDir,
      });
      if (voiceId) {
        result[p.speaker] = { speaker: p.speaker, voiceId, voiceName: "Original voice", gender: p.gender, cloned: true };
        continue;
      }
    }
    const gender: Exclude<Gender, "unknown"> =
      p.gender === "unknown" ? (alternate = alternate === "female" ? "male" : "female") : p.gender;
    const candidates = [
      // Preferred premade voices that exist on this account (or unknown list: trust the IDs).
      ...PREFERRED[gender]
        .filter((c) => available.length === 0 || byId.has(c.id))
        .sort((a, b) => Number(b.age === p.age) - Number(a.age === p.age))
        .map((c) => ({ id: c.id, name: c.name })),
      // Any other premade voice with matching labels.
      ...available
        .filter((v) => v.category === "premade" && labelGender(v) === gender)
        .sort((a, b) => Number(labelAge(b) === p.age) - Number(labelAge(a) === p.age))
        .map((v) => ({ id: v.voice_id, name: v.name })),
    ];
    const pick = candidates.find((c) => !used.has(c.id)) ?? candidates[0] ?? PREFERRED[gender][0]!;
    used.add(pick.id);
    result[p.speaker] = { speaker: p.speaker, voiceId: pick.id, voiceName: pick.name, gender: p.gender };
  }
  logger.info("Cast voices", {
    voices: Object.values(result).map((v) => `${v.speaker}→${v.voiceName}(${v.gender})`),
  });
  return result;
}
