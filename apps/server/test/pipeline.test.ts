import { describe, expect, it } from "vitest";
import { adaptationGuide, CEFR, CEFR_LEVELS, overallProgress, type DialogueSegment } from "@leveldub/shared";
import { parseYouTubeId } from "../src/media/youtube.js";
import { segmentWords, type TimedWord } from "../src/pipeline/segmenter.js";
import { countSyllables } from "../src/pipeline/syllables.js";
import { displayWindows, toVtt } from "../src/pipeline/subtitles.js";
import { decideFit, MAX_TEMPO, planSlots, syllableBudget } from "../src/pipeline/timing.js";
import { segmentIndexAt } from "../src/services/tutorContext.js";

function words(spec: [string, number, number, string?][]): TimedWord[] {
  return spec.map(([text, start, end, speaker]) => ({ text, start, end, speaker: speaker ?? "s0" }));
}

describe("segmentWords", () => {
  it("splits on speaker changes and long pauses, with stable IDs", () => {
    const segs = segmentWords(
      "v1",
      words([
        ["Hello", 0, 0.4],
        ["there.", 0.45, 0.8],
        ["Hi!", 1.0, 1.3, "s1"],
        ["How", 3.0, 3.2, "s1"],
        ["are", 3.25, 3.4, "s1"],
        ["you?", 3.45, 3.8, "s1"],
      ]),
    );
    expect(segs.map((s) => s.text)).toEqual(["Hello there.", "Hi!", "How are you?"]);
    expect(segs.map((s) => s.id)).toEqual(["seg_0001", "seg_0002", "seg_0003"]);
    expect(segs[1]!.speaker).toBe("s1");
    expect(segs[2]!.start).toBe(3);
  });

  it("closes a line at a sentence end once it is long enough", () => {
    const segs = segmentWords(
      "v1",
      words([
        ["This", 0, 0.3],
        ["is", 0.35, 0.5],
        ["sentence", 0.55, 0.9],
        ["one.", 0.95, 1.3],
        ["And", 1.35, 1.5],
        ["this", 1.55, 1.7],
        ["is", 1.75, 1.85],
        ["two.", 1.9, 2.3],
      ]),
    );
    expect(segs.map((s) => s.text)).toEqual(["This is sentence one.", "And this is two."]);
  });

  it("folds tiny same-speaker fragments into the previous line", () => {
    const segs = segmentWords("v1", words([["Okay", 0, 0.3], ["so", 0.35, 0.5], ["here.", 0.55, 1.3], ["Right.", 1.35, 1.6]]));
    expect(segs.map((s) => s.text)).toEqual(["Okay so here. Right."]);
  });

  it("never exceeds the hard maximum length", () => {
    const many = Array.from({ length: 60 }, (_, i) => [`w${i}`, i * 0.3, i * 0.3 + 0.25] as [string, number, number]);
    const segs = segmentWords("v1", words(many));
    for (const s of segs) expect(s.end - s.start).toBeLessThanOrEqual(11.01);
    expect(segs.flatMap((s) => s.words).length).toBe(60);
  });
});

describe("timing", () => {
  const seg = (id: string, start: number, end: number): DialogueSegment => ({
    id,
    videoId: "v",
    index: 0,
    start,
    end,
    speaker: "s0",
    text: "x",
    words: [],
  });

  it("anchors slots to original starts and lets lines spill into silence, not into the next line", () => {
    const slots = planSlots([seg("a", 1, 2), seg("b", 2.5, 4), seg("c", 10, 11)], 12);
    expect(slots[0]).toMatchObject({ start: 1, end: 2.44 });
    expect(slots[1]!.end).toBeCloseTo(5.2); // 1.2 s spill into the gap
    expect(slots[2]!.end).toBe(12); // capped at video end
  });

  it("keeps overlapping speakers' full original window", () => {
    const slots = planSlots([seg("a", 0, 3), seg("b", 2, 4)], 5);
    expect(slots[0]!.end).toBe(3);
  });

  it("decides speed-ups, rewrites and truncation", () => {
    const slot = { segmentId: "a", start: 0, end: 2, duration: 2 };
    expect(decideFit(1.5, slot, true)).toEqual({ tempo: 1, needsRewrite: false, truncate: false });
    expect(decideFit(2.2, slot, true).needsRewrite).toBe(false);
    expect(decideFit(3, slot, true).needsRewrite).toBe(true);
    expect(decideFit(2.8, slot, false)).toMatchObject({ tempo: 1.4, truncate: false });
    expect(decideFit(4, slot, false)).toEqual({ tempo: MAX_TEMPO, needsRewrite: false, truncate: true });
  });

  it("gives lower levels smaller syllable budgets", () => {
    const slot = { segmentId: "a", start: 0, end: 3, duration: 3 };
    expect(syllableBudget(slot, "es", "A1")).toBeLessThan(syllableBudget(slot, "es", "C2"));
  });
});

describe("countSyllables (Spanish)", () => {
  it("handles diphthongs and hiatus", () => {
    expect(countSyllables("hola", "es")).toBe(2);
    expect(countSyllables("ciudad", "es")).toBe(2);
    expect(countSyllables("poeta", "es")).toBe(3);
    expect(countSyllables("día", "es")).toBe(2);
    expect(countSyllables("¿Dónde está el correo?", "es")).toBe(8);
  });
});

describe("parseYouTubeId", () => {
  it.each([
    ["https://www.youtube.com/watch?v=jNQXAC9IVRw", "jNQXAC9IVRw"],
    ["https://youtu.be/jNQXAC9IVRw?t=3", "jNQXAC9IVRw"],
    ["youtube.com/shorts/jNQXAC9IVRw", "jNQXAC9IVRw"],
    ["https://m.youtube.com/watch?v=jNQXAC9IVRw&list=x", "jNQXAC9IVRw"],
    ["https://www.youtube.com/embed/jNQXAC9IVRw", "jNQXAC9IVRw"],
  ])("parses %s", (url, id) => expect(parseYouTubeId(url)).toBe(id));

  it.each(["https://vimeo.com/123", "not a url", "https://youtube.com/watch?v=short"])("rejects %s", (url) =>
    expect(parseYouTubeId(url)).toBeNull(),
  );
});

describe("subtitles", () => {
  it("writes WebVTT with segment IDs as cue identifiers", () => {
    const vtt = toVtt([{ id: "seg_0001", start: 1.5, end: 3.25, text: "Hola" }]);
    expect(vtt).toBe("WEBVTT\n\nseg_0001\n00:00:01.500 --> 00:00:03.250\nHola\n");
  });

  it("holds short lines for reading without overlapping the next", () => {
    const w = displayWindows([
      { id: "a", start: 0, end: 0.4 },
      { id: "b", start: 0.9, end: 2 },
      { id: "c", start: 5, end: 5.2 },
    ]);
    expect(w.get("a")!.end).toBeCloseTo(0.88);
    expect(w.get("c")!.end).toBeCloseTo(6.2);
  });
});

describe("overallProgress", () => {
  it("is monotonic across stages and respects skipped stages", () => {
    expect(overallProgress("queued", 0)).toBe(0);
    expect(overallProgress("transcribing", 0)).toBeLessThan(overallProgress("transcribing", 1));
    expect(overallProgress("transcribing", 1)).toBeLessThanOrEqual(overallProgress("adapting", 0));
    expect(overallProgress("adapting", 0, ["loading_video", "extracting_audio", "transcribing"])).toBe(0);
    expect(overallProgress("done", 0)).toBe(1);
  });
});

describe("segmentIndexAt", () => {
  it("finds the last segment starting at or before t", () => {
    const list = [{ start: 1 }, { start: 3 }, { start: 7 }];
    expect(segmentIndexAt(list, 0.5)).toBe(-1);
    expect(segmentIndexAt(list, 3)).toBe(1);
    expect(segmentIndexAt(list, 100)).toBe(2);
  });
});

describe("countSyllables (French, German, Portuguese)", () => {
  it("drops the French mute e", () => {
    expect(countSyllables("parle", "fr")).toBe(1);
    expect(countSyllables("parlent", "fr")).toBe(1);
    expect(countSyllables("Je parle avec mes amis demain", "fr")).toBe(9);
  });
  it("keeps German diphthongs as one syllable", () => {
    expect(countSyllables("heute", "de")).toBe(2);
    expect(countSyllables("Ich habe heute keine Zeit für dich", "de")).toBe(10);
  });
  it("splits Portuguese hiatus but not nasal diphthongs", () => {
    expect(countSyllables("dia", "pt")).toBe(2);
    expect(countSyllables("não", "pt")).toBe(1);
    expect(countSyllables("Não sei se ele vai poder vir amanhã", "pt")).toBe(12);
  });
});

describe("adaptationGuide", () => {
  it("leaves the Spanish guidance exactly as it was", () => {
    for (const level of CEFR_LEVELS) expect(adaptationGuide(level, "es")).toBe(CEFR[level].adaptationGuide);
  });
  it("never mentions Spanish for other languages", () => {
    for (const language of ["fr", "de", "pt"] as const) {
      for (const level of CEFR_LEVELS) expect(adaptationGuide(level, language)).not.toMatch(/Spanish|'ir a'|imperfecto|\(pretérito\)/);
    }
  });
});
