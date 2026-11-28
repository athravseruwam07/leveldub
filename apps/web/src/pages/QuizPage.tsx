import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ArrowLeft, Check, CircleExclamationPoint, Headphones, LoaderCircle, Pause, Play, RotateCcw, SearchX, WifiOff, X } from "lucide-react";
import type { PlaybackManifest, Quiz, QuizQuestion, QuizQuestionKind, QuizResult } from "@leveldub/shared";
import { api, toRequestError, type RequestError } from "../api/client";
import { AppHeader } from "../components/AppHeader";
import { Button, ButtonLink } from "../components/Button";
import { ProgressBar } from "../components/ProgressBar";
import { StatusView } from "../components/StatusView";
import { cx } from "../lib/cx";

type Load =
  | { status: "loading"; creating: boolean }
  | { status: "missing-session" }
  | { status: "error"; error: RequestError }
  | { status: "ready"; quiz: Quiz };

/**
 * `/quiz/:quizId` shows a quiz; `/quiz/new?session=<id>` builds one for a
 * learning session first (or reopens the one already made) and then
 * replaces the URL with the quiz's own.
 */
export function QuizPage() {
  const { quizId = "" } = useParams();
  const [params] = useSearchParams();
  const sessionId = params.get("session");
  const navigate = useNavigate();
  const creating = quizId === "new";
  const [state, setState] = useState<Load>({ status: "loading", creating });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (creating && !sessionId) {
      setState({ status: "missing-session" });
      return;
    }
    const controller = new AbortController();
    setState({ status: "loading", creating });
    const load = creating && sessionId ? api.createQuiz(sessionId, controller.signal) : api.getQuiz(quizId, controller.signal);
    load.then(
      (quiz) => {
        if (controller.signal.aborted) return;
        setState({ status: "ready", quiz });
        if (creating) navigate(`/quiz/${encodeURIComponent(quiz.id)}`, { replace: true });
      },
      (raw: unknown) => {
        const error = toRequestError(raw);
        if (controller.signal.aborted || error.kind === "aborted") return;
        setState({ status: "error", error });
      },
    );
    return () => controller.abort();
    // `navigate` is stable; re-running on it would refetch.
  }, [quizId, sessionId, creating, attempt]);

  useEffect(() => {
    const previous = document.title;
    document.title = "Quiz · LevelDub";
    return () => {
      document.title = previous;
    };
  }, []);

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main className="mx-auto w-full max-w-2xl px-4 pb-16 sm:px-6">
        {state.status === "loading" ? (
          <BuildingView creating={state.creating} />
        ) : state.status === "missing-session" ? (
          <StatusView icon={<SearchX className="size-5" strokeWidth={1.75} />} title="No video to quiz you on" actions={<ButtonLink to="/">Go home</ButtonLink>}>
            Open a video and watch a little first, then ask for a quiz.
          </StatusView>
        ) : state.status === "error" ? (
          <QuizError error={state.error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <QuizRunner key={state.quiz.id} quiz={state.quiz} />
        )}
      </main>
    </div>
  );
}

function BuildingView({ creating }: { creating: boolean }) {
  return (
    <div className="animate-fade-in flex flex-col items-center px-6 py-24 text-center" role="status" aria-live="polite">
      <LoaderCircle className="animate-spin-slow mb-6 size-8 text-accent" strokeWidth={1.75} aria-hidden />
      <h1 className="font-display text-2xl font-semibold tracking-[-0.02em] text-ink-50 sm:text-[1.75rem]">
        {creating ? "Building your quiz from the lines you found tricky…" : "Loading your quiz…"}
      </h1>
      {creating && <p className="mt-3 max-w-sm text-[15px] leading-relaxed text-ink-400">This usually takes a few seconds.</p>}
    </div>
  );
}

function QuizError({ error, onRetry }: { error: RequestError; onRetry: () => void }) {
  if (error.notFound) {
    return (
      <StatusView icon={<SearchX className="size-5" strokeWidth={1.75} />} title="This quiz doesn't exist" actions={<ButtonLink to="/">Go home</ButtonLink>}>
        The link may be incomplete, or the quiz was removed.
      </StatusView>
    );
  }
  return (
    <StatusView
      tone={error.unreachable ? "neutral" : "danger"}
      icon={error.unreachable ? <WifiOff className="size-5" strokeWidth={1.75} /> : <CircleExclamationPoint className="size-5" strokeWidth={1.75} />}
      title={error.unreachable ? "Can't reach the server" : "Couldn't build the quiz"}
      actions={
        <>
          <Button onClick={onRetry}>Try again</Button>
          <ButtonLink to="/" variant="secondary">
            Home
          </ButtonLink>
        </>
      }
    >
      {error.message}
    </StatusView>
  );
}

// ── Taking the quiz ────────────────────────────────────────────────────

const KIND_LABEL: Record<QuizQuestionKind, string> = {
  listening: "Listening",
  vocabulary: "Vocabulary",
  translation: "Translation",
  fill_blank: "Fill in the blank",
};

function QuizRunner({ quiz }: { quiz: Quiz }) {
  const [result, setResult] = useState<QuizResult | null>(quiz.result);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const manifest = useManifest(quiz.trackId);
  const language = manifest?.track.language;

  const total = quiz.questions.length;
  const question = quiz.questions[index];

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [index, result]);

  if (result) return <QuizResults quiz={quiz} result={result} manifest={manifest} />;

  if (!question) {
    return (
      <StatusView title="Nothing to quiz yet" actions={<ButtonLink to={`/watch/${encodeURIComponent(quiz.trackId)}`}>Back to the video</ButtonLink>}>
        Watch a bit more of the video, then try again.
      </StatusView>
    );
  }

  const answer = answers[question.id] ?? "";
  const last = index === total - 1;
  const canContinue = answer.trim().length > 0;

  const submit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await api.submitQuiz(quiz.id, {
        answers: quiz.questions.map((q) => ({ questionId: q.id, answer: (answers[q.id] ?? "").trim() })),
      });
      setResult(res);
      window.scrollTo({ top: 0 });
    } catch (raw) {
      setSubmitError(toRequestError(raw).message);
    } finally {
      setSubmitting(false);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!canContinue || submitting) return;
    if (last) void submit();
    else setIndex((i) => i + 1);
  };

  return (
    <div className="animate-rise-in pt-6 sm:pt-10">
      <BackToVideo trackId={quiz.trackId} />
      <p className="mt-6 text-sm leading-relaxed text-ink-400">{quiz.basis}</p>
      <div className="mt-5 flex items-center gap-4">
        <ProgressBar value={index / total} label="Quiz progress" size="sm" className="flex-1" />
        <span className="tabular shrink-0 text-xs font-medium text-ink-400">
          {index + 1} of {total}
        </span>
      </div>

      <form onSubmit={onSubmit} className="mt-8" key={question.id}>
        <p className="text-[11px] font-semibold tracking-wider text-accent uppercase">{KIND_LABEL[question.kind]}</p>
        <h1 ref={headingRef} tabIndex={-1} className="no-focus-outline mt-2 font-display text-2xl leading-snug font-semibold tracking-[-0.02em] text-ink-50 sm:text-[1.75rem]">
          {question.prompt}
        </h1>
        <QuestionBody question={question} language={language} answer={answer} onAnswer={(a) => setAnswers((prev) => ({ ...prev, [question.id]: a }))} />

        {submitError && (
          <p className="mt-6 text-sm text-danger" role="alert">
            {submitError}
          </p>
        )}
        <div className="mt-8 flex items-center justify-between gap-3">
          <Button variant="ghost" onClick={() => setIndex((i) => Math.max(i - 1, 0))} disabled={index === 0 || submitting}>
            Back
          </Button>
          <Button type="submit" disabled={!canContinue || submitting}>
            {submitting && <LoaderCircle className="animate-spin-slow size-4" strokeWidth={2} aria-hidden />}
            {last ? (submitting ? "Checking…" : "Check answers") : "Next"}
          </Button>
        </div>
      </form>
    </div>
  );
}

interface QuestionBodyProps {
  question: QuizQuestion;
  /** Target language of the track, for `lang` attributes. */
  language: string | undefined;
  answer: string;
  onAnswer: (answer: string) => void;
}

function QuestionBody({ question, language, answer, onAnswer }: QuestionBodyProps) {
  const listening = question.kind === "listening" && question.clipUrl !== null;
  const [heard, setHeard] = useState(!listening);

  return (
    <div className="mt-6 flex flex-col gap-5">
      {listening && question.clipUrl && <ClipPlayer url={question.clipUrl} onHeard={() => setHeard(true)} />}

      {question.sentence && (
        <p lang={language} className="rounded-xl bg-white/[0.035] px-4 py-3.5 text-lg leading-relaxed text-ink-50 ring-1 ring-white/[0.06]">
          <Sentence text={question.sentence} filled={question.kind === "fill_blank" ? answer : ""} />
        </p>
      )}

      {heard &&
        (question.choices ? (
          <div role="radiogroup" aria-label="Choices" className="flex flex-col gap-2">
            {question.choices.map((choice, i) => {
              const selected = choice === answer;
              return (
                <button
                  key={`${i}-${choice}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onAnswer(choice)}
                  className={cx(
                    "animate-fade-in flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left text-[15px] ring-1 transition-colors duration-150",
                    selected ? "bg-accent/10 text-ink-50 ring-accent/50" : "text-ink-200 ring-white/10 hover:bg-white/[0.04]",
                  )}
                >
                  <span
                    aria-hidden
                    className={cx(
                      "flex size-5 shrink-0 items-center justify-center rounded-full ring-1",
                      selected ? "bg-accent ring-accent" : "ring-ink-500",
                    )}
                  >
                    {selected && <span className="size-2 rounded-full bg-accent-ink" />}
                  </span>
                  <span lang={question.kind === "translation" ? undefined : language}>{choice}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <label className="block">
            <span className="sr-only">Your answer</span>
            <input
              type="text"
              value={answer}
              onChange={(event) => onAnswer(event.currentTarget.value)}
              placeholder="Type your answer"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              lang={language}
              autoFocus
              className="h-12 w-full rounded-xl bg-ink-850 px-4 text-[15px] text-ink-50 ring-1 ring-white/10 placeholder:text-ink-500 focus:ring-white/25 focus:outline-none"
            />
          </label>
        ))}
    </div>
  );
}

/** Renders "____" as a visible blank, filled with the typed or chosen answer. */
function Sentence({ text, filled }: { text: string; filled: string }) {
  const parts = text.split(/_{2,}/);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && (
            <span className={cx("mx-0.5 inline-block min-w-16 border-b-2 px-1 text-center", filled ? "border-accent text-accent" : "border-ink-500")}>
              {filled || <span className="sr-only">blank</span>}
            </span>
          )}
        </span>
      ))}
    </>
  );
}

function ClipPlayer({ url, onHeard }: { url: string; onHeard: () => void }) {
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [plays, setPlays] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const onHeardRef = useRef(onHeard);
  onHeardRef.current = onHeard;

  useEffect(() => {
    const el = new Audio(url);
    el.preload = "auto";
    audioRef.current = el;
    el.onended = () => {
      setPlaying(false);
      onHeardRef.current();
    };
    el.onerror = () => {
      setPlaying(false);
      setFailed(true);
      onHeardRef.current();
    };
    return () => {
      el.onended = null;
      el.onerror = null;
      el.pause();
    };
  }, [url]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    el.currentTime = 0;
    setPlaying(true);
    setPlays((n) => n + 1);
    el.play().catch(() => {
      setPlaying(false);
      setFailed(true);
      onHeardRef.current();
    });
  };

  return (
    <div className="flex items-center gap-4 rounded-xl bg-white/[0.035] px-4 py-3.5 ring-1 ring-white/[0.06]">
      <button
        type="button"
        onClick={toggle}
        disabled={failed}
        className="inline-flex size-12 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink transition-colors duration-200 hover:bg-accent-bright disabled:opacity-40"
        aria-label={playing ? "Pause the clip" : plays > 0 ? "Play the clip again" : "Play the clip"}
      >
        {playing ? <Pause className="size-5 fill-current" strokeWidth={1.5} /> : plays > 0 ? <RotateCcw className="size-5" strokeWidth={2} /> : <Play className="ml-0.5 size-5 fill-current" strokeWidth={1.5} />}
      </button>
      <div className="min-w-0 text-sm leading-snug">
        <p className="flex items-center gap-1.5 font-semibold text-ink-50">
          <Headphones className="size-4 text-ink-400" strokeWidth={1.75} aria-hidden />
          {failed ? "The clip couldn't be played" : playing ? "Listening…" : plays > 0 ? "Listen again" : "Listen to the line"}
        </p>
        <p className="mt-0.5 text-ink-400">{failed ? "Answer from memory instead." : plays > 0 ? "Then choose your answer." : "The choices appear after you've heard it."}</p>
      </div>
    </div>
  );
}

// ── Results ────────────────────────────────────────────────────────────

function QuizResults({ quiz, result, manifest }: { quiz: Quiz; result: QuizResult; manifest: PlaybackManifest | null }) {
  const byId = useMemo(() => new Map(quiz.questions.map((q) => [q.id, q])), [quiz.questions]);
  const firstWrong = result.results.find((r) => !r.correct && byId.get(r.questionId)?.segmentId);
  const rewatchAt = segmentStart(manifest, firstWrong ? (byId.get(firstWrong.questionId)?.segmentId ?? null) : null);
  const ratio = result.total > 0 ? result.score / result.total : 0;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), []);

  return (
    <div className="animate-rise-in pt-6 sm:pt-10">
      <BackToVideo trackId={quiz.trackId} />
      <div className="mt-8 flex items-end gap-4">
        <h1 ref={headingRef} tabIndex={-1} className="no-focus-outline font-display text-5xl leading-none font-bold tracking-[-0.02em] text-ink-50 sm:text-6xl">
          <span className="tabular">{result.score}</span>
          <span className="text-ink-500"> / {result.total}</span>
        </h1>
      </div>
      <p className="mt-3 text-[15px] text-ink-300">
        {ratio === 1 ? "Every answer right. This level suits you." : ratio >= 0.6 ? "Solid. Have a look at the ones you missed." : "These lines are worth another listen."}
      </p>
      <p className="mt-1 text-sm text-ink-500">{quiz.basis}</p>

      <div className="mt-6 flex flex-wrap gap-3">
        {firstWrong && rewatchAt !== null && (
          <ButtonLink to={`/watch/${encodeURIComponent(quiz.trackId)}?t=${Math.max(0, Math.floor(rewatchAt * 10) / 10)}`}>
            <RotateCcw className="size-4" strokeWidth={2} aria-hidden />
            Rewatch tricky lines
          </ButtonLink>
        )}
        <ButtonLink to={`/watch/${encodeURIComponent(quiz.trackId)}`} variant={firstWrong && rewatchAt !== null ? "secondary" : "primary"}>
          Back to the video
        </ButtonLink>
      </div>

      <ol className="mt-10 flex flex-col divide-y divide-white/[0.06] border-t border-white/[0.06]">
        {result.results.map((r, i) => {
          const q = byId.get(r.questionId);
          return (
            <li key={r.questionId} className="py-5">
              <div className="flex gap-3">
                <span
                  className={cx(
                    "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full",
                    r.correct ? "bg-success/15 text-success" : "bg-danger/15 text-danger",
                  )}
                  aria-label={r.correct ? "Correct" : "Incorrect"}
                >
                  {r.correct ? <Check className="size-3.5" strokeWidth={2.5} /> : <X className="size-3.5" strokeWidth={2.5} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-ink-500">
                    {i + 1}. {q ? KIND_LABEL[q.kind] : "Question"}
                  </p>
                  <p className="mt-0.5 text-[15px] leading-snug text-ink-100">{q?.prompt ?? ""}</p>
                  {q?.sentence && (
                    <p lang={manifest?.track.language} className="mt-1 text-sm text-ink-400">
                      <Sentence text={q.sentence} filled={r.expected} />
                    </p>
                  )}
                  <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                    <dt className="text-ink-500">You said</dt>
                    <dd className={cx("min-w-0 break-words", r.correct ? "text-success" : "text-danger")}>{r.given || "—"}</dd>
                    {!r.correct && (
                      <>
                        <dt className="text-ink-500">Answer</dt>
                        <dd className="min-w-0 break-words text-ink-50">{r.expected}</dd>
                      </>
                    )}
                  </dl>
                  {r.explanation && <p className="mt-2 text-sm leading-relaxed text-ink-300">{r.explanation}</p>}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function BackToVideo({ trackId }: { trackId: string }) {
  return (
    <Link
      to={`/watch/${encodeURIComponent(trackId)}`}
      className="inline-flex items-center gap-1.5 rounded-md text-sm font-medium text-ink-400 transition-colors duration-200 hover:text-ink-50"
    >
      <ArrowLeft className="size-4" strokeWidth={2} aria-hidden />
      Back to the video
    </Link>
  );
}

/** The quiz's track manifest (language, line timings), or null while loading or unavailable. */
function useManifest(trackId: string): PlaybackManifest | null {
  const [manifest, setManifest] = useState<PlaybackManifest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.getPlayback(trackId, controller.signal).then(setManifest, () => undefined);
    return () => controller.abort();
  }, [trackId]);
  return manifest;
}

/** Where to start watching to hear a line again, slightly before it. */
function segmentStart(manifest: PlaybackManifest | null, segmentId: string | null): number | null {
  if (!manifest || !segmentId) return null;
  const seg = manifest.segments.find((s) => s.id === segmentId);
  if (!seg) return null;
  const adapted = manifest.adaptedSegments.find((a) => a.segmentId === segmentId);
  return Math.max(0, Math.min(seg.start, adapted?.start ?? seg.start) - 0.3);
}
