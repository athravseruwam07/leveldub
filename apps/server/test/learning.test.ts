import { describe, expect, it } from "vitest";
import type { LearningEvent, LearningSignals } from "@leveldub/shared";
import { computeSignals, recommend, struggledSegments, struggleScore } from "../src/services/insights.js";
import { normalizeAnswer } from "../src/services/quiz.js";

const at = (offsetSec: number) => new Date(Date.now() - offsetSec * 1000).toISOString();
let n = 0;
function ev(type: LearningEvent["type"], segmentId: string | null, payload: Record<string, unknown> = {}, ago = 10): LearningEvent {
  return { id: `e${n++}`, sessionId: "s", type, videoTimeSec: 0, segmentId, payload, createdAt: at(ago) };
}

const calm: LearningSignals = { minutesWatched: 4, tutorQuestions: 0, replays: 0, slowReplays: 0, rewinds: 0, slowedPlayback: 0, difficultyChanges: 0 };

describe("learning engine", () => {
  it("counts struggle signals", () => {
    const s = computeSignals([
      ev("tutor_question", "seg_1"),
      ev("segment_replayed", "seg_1", { rate: 0.7 }),
      ev("segment_replayed", "seg_2"),
      ev("seek", "seg_1", { from: 40, to: 30 }),
      ev("seek", "seg_5", { from: 30, to: 60 }),
      ev("rate_changed", null, { rate: 0.75 }),
    ]);
    expect(s).toMatchObject({ tutorQuestions: 1, slowReplays: 1, replays: 1, rewinds: 1, slowedPlayback: 1 });
    expect(struggleScore(s)).toBeGreaterThanOrEqual(0.6);
  });

  it("recommends easier when struggling, harder when cruising, nothing right after a change", () => {
    const struggling = { ...calm, tutorQuestions: 2, slowReplays: 1 };
    expect(recommend("B1", struggling, struggleScore(struggling), null)).toMatchObject({ direction: "easier", level: "A2" });
    expect(recommend("A1", struggling, 1, null)).toBeNull();
    expect(recommend("B1", calm, 0, null)).toMatchObject({ direction: "harder", level: "B2" });
    expect(recommend("C2", calm, 0, null)).toBeNull();
    expect(recommend("B1", struggling, 1, Date.now() - 30_000)).toBeNull();
    expect(recommend("B1", { ...calm, minutesWatched: 1 }, 0, null)).toBeNull();
  });

  it("ranks the lines the learner struggled with most", () => {
    expect(
      struggledSegments([
        ev("seek", "seg_3", { from: 20, to: 10 }),
        ev("segment_replayed", "seg_2"),
        ev("tutor_question", "seg_1"),
        ev("quiz_answered", "seg_3", { correct: false }),
      ]),
    ).toEqual(["seg_1", "seg_3", "seg_2"]);
  });
});

describe("quiz grading", () => {
  it("ignores accents, case and punctuation", () => {
    expect(normalizeAnswer("¡Está  bien!")).toBe(normalizeAnswer("esta bien"));
    expect(normalizeAnswer("Corréo.")).toBe("correo");
    expect(normalizeAnswer("banco")).not.toBe(normalizeAnswer("correo"));
  });
});
