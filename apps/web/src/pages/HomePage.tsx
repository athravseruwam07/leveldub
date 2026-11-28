import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { ArrowRight, ChevronDown } from "lucide-react";
import {
  CEFR,
  SOURCE_LANGUAGE,
  TARGET_LANGUAGES,
  isCefrLevel,
  type AppConfig,
  type CefrLevel,
  type CreateJobResponse,
  type LanguageCode,
} from "@leveldub/shared";
import { api, toRequestError, uploadVideo } from "../api/client";
import { AppHeader } from "../components/AppHeader";
import { Button } from "../components/Button";
import { LevelPicker } from "../components/home/LevelPicker";
import { RecentList } from "../components/home/RecentList";
import { VideoSourceInput } from "../components/home/VideoSourceInput";
import { Notice } from "../components/Notice";
import { ProgressBar } from "../components/ProgressBar";
import { useResource } from "../hooks/useResource";
import { cx } from "../lib/cx";
import { formatPercent } from "../lib/format";
import { englishName } from "../lib/language";
import { readPref, writePref } from "../lib/storage";
import { normaliseUrl, parseYouTubeId } from "../lib/youtube";

type TargetOption = AppConfig["targetLanguages"][number];

const FALLBACK_TARGETS: TargetOption[] = TARGET_LANGUAGES.map((l) => ({ code: l.code, name: l.name, nativeName: l.nativeName }));
const isLevelPref = (v: unknown): v is CefrLevel => typeof v === "string" && isCefrLevel(v);

type Submission = { phase: "idle" } | { phase: "submitting" } | { phase: "uploading"; progress: number };

export function HomePage() {
  const navigate = useNavigate();
  const config = useResource((signal) => api.getConfig(signal), []);
  const videos = useResource((signal) => api.listVideos(signal), []);

  const configData = config.status === "success" ? config.data : null;
  const targets = configData?.targetLanguages.length ? configData.targetLanguages : FALLBACK_TARGETS;

  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [language, setLanguage] = useState<LanguageCode | null>(null);
  const [level, setLevel] = useState<CefrLevel>(() => readPref("level", isLevelPref) ?? "B1");
  const [submission, setSubmission] = useState<Submission>({ phase: "idle" });
  const [submitError, setSubmitError] = useState<string | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);

  const selectedLanguage: TargetOption = targets.find((t) => t.code === language) ?? targets[0] ?? FALLBACK_TARGETS[0]!;
  const busy = submission.phase !== "idle";
  const maxUploadMb = configData?.maxUploadMb ?? null;

  useEffect(() => writePref("level", level), [level]);
  useEffect(() => () => uploadAbort.current?.abort(), []);

  const validateUrl = (value: string): string | null => {
    if (!value.trim()) return null;
    return parseYouTubeId(value) ? null : "That doesn't look like a YouTube video link. Try one like youtube.com/watch?v=…";
  };

  const validateFile = (candidate: File): string | null => {
    const isMp4 = candidate.type === "video/mp4" || candidate.name.toLowerCase().endsWith(".mp4");
    if (!isMp4) return "Only MP4 videos are supported. Convert the file to .mp4 and try again.";
    if (maxUploadMb && candidate.size > maxUploadMb * 1024 * 1024) {
      return `That file is larger than the ${maxUploadMb} MB limit.`;
    }
    return null;
  };

  const onFileChange = (next: File | null) => {
    setSubmitError(null);
    setFile(next);
    setFileError(next ? validateFile(next) : null);
    if (next) {
      setUrl("");
      setUrlError(null);
    }
  };

  const onUrlChange = (next: string) => {
    setSubmitError(null);
    setUrl(next);
    if (urlError) setUrlError(validateUrl(next));
    if (next.trim() && file) {
      setFile(null);
      setFileError(null);
    }
  };

  const finish = (response: CreateJobResponse) => {
    const { job, reused } = response;
    if (job.trackId && (reused || job.status === "succeeded")) navigate(`/watch/${job.trackId}`);
    else navigate(`/jobs/${job.id}`);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setSubmitError(null);

    if (file) {
      const problem = validateFile(file);
      setFileError(problem);
      if (problem) return;
      const abort = new AbortController();
      uploadAbort.current = abort;
      setSubmission({ phase: "uploading", progress: 0 });
      try {
        const response = await uploadVideo({
          file,
          targetLanguage: selectedLanguage.code,
          level,
          signal: abort.signal,
          onProgress: (progress) => setSubmission({ phase: "uploading", progress }),
        });
        finish(response);
      } catch (raw) {
        const error = toRequestError(raw);
        if (error.kind !== "aborted") setSubmitError(error.message);
        setSubmission({ phase: "idle" });
      } finally {
        uploadAbort.current = null;
      }
      return;
    }

    if (!url.trim()) {
      setUrlError("Paste a YouTube link or choose an MP4 file to get started.");
      return;
    }
    const problem = validateUrl(url);
    setUrlError(problem);
    if (problem) return;

    setSubmission({ phase: "submitting" });
    try {
      const response = await api.createJobFromUrl({ url: normaliseUrl(url), targetLanguage: selectedLanguage.code, level });
      finish(response);
    } catch (raw) {
      setSubmitError(toRequestError(raw).message);
      setSubmission({ phase: "idle" });
    }
  };

  const offline =
    (config.status === "error" && config.error.unreachable) || (videos.status === "error" && videos.error.unreachable);
  const warnings = configData?.configWarnings ?? [];
  const recent = videos.status === "success" ? videos.data : [];
  const languageName = selectedLanguage.name || englishName(selectedLanguage.code);
  const levelInfo = CEFR[level];

  const retryAll = () => {
    config.reload();
    videos.reload();
  };

  const submitLabel = `Create ${languageName} dub`;

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main className="mx-auto w-full max-w-6xl px-4 pt-6 pb-20 sm:px-6 sm:pt-12">
        <section className="max-w-3xl">
          <p className="animate-rise-in mb-4 text-xs font-semibold tracking-[0.16em] text-accent uppercase">
            Learn {languageName} from real videos
          </p>
          <h1 className="animate-rise-in font-display text-[clamp(2.1rem,6vw,3.6rem)] leading-[1.04] font-normal tracking-tight text-ink-50 [animation-delay:40ms]">
            Any video, dubbed into {languageName} <em className="text-accent-bright italic">at your level.</em>
          </h1>
          <p className="animate-rise-in mt-5 max-w-2xl text-base leading-relaxed text-ink-300 [animation-delay:80ms] sm:text-[17px]">
            Paste a YouTube link or upload a clip. LevelDub rewrites the dialogue for your level, voices it in {languageName}, and
            plays it back with {languageName} and {englishName(SOURCE_LANGUAGE)} subtitles stacked together.
          </p>
        </section>

        <div className="mt-8 flex flex-col gap-3 sm:mt-10">
          {offline && (
            <Notice
              tone="offline"
              title="Can't reach the LevelDub server"
              action={
                <Button variant="secondary" onClick={retryAll}>
                  Try again
                </Button>
              }
            >
              Make sure the LevelDub backend is running. You can still fill in the form.
            </Notice>
          )}
          {warnings.length > 0 && (
            <Notice tone="warning" title="The server isn't fully configured">
              <ul className="mt-0.5 list-none space-y-0.5">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </Notice>
          )}
        </div>

        <form
          onSubmit={onSubmit}
          noValidate
          className="animate-rise-in mt-6 rounded-[1.5rem] bg-ink-900 p-4 ring-1 ring-white/[0.06] [animation-delay:120ms] sm:p-7 lg:p-8"
        >
          <div className="grid gap-8 lg:grid-cols-[1.1fr_1fr] lg:gap-10">
            <fieldset className="min-w-0" disabled={busy}>
              <legend className="mb-4 flex items-center gap-2.5 text-sm font-semibold text-ink-100">
                <StepNumber n={1} />
                Choose a video
              </legend>
              <VideoSourceInput
                url={url}
                onUrlChange={onUrlChange}
                urlError={urlError}
                onUrlBlur={() => setUrlError(validateUrl(url))}
                file={file}
                onFileChange={onFileChange}
                fileError={fileError}
                maxUploadMb={maxUploadMb}
                maxVideoSeconds={configData?.maxVideoSeconds ?? null}
                disabled={busy}
              />
              <p className="mt-4 px-1 text-[13px] leading-relaxed text-ink-500">
                Works best with videos that have clear {englishName(SOURCE_LANGUAGE)} dialogue.
              </p>
            </fieldset>

            <fieldset className="min-w-0" disabled={busy}>
              <legend className="mb-4 flex items-center gap-2.5 text-sm font-semibold text-ink-100">
                <StepNumber n={2} />
                Pick a language and level
              </legend>
              <LanguageSelect options={targets} value={selectedLanguage.code} onChange={setLanguage} disabled={busy} />
              <div className="mt-3">
                <LevelPicker value={level} onChange={setLevel} disabled={busy} />
              </div>
            </fieldset>
          </div>

          <div className="mt-8 flex flex-col gap-4 border-t border-white/[0.06] pt-6 sm:flex-row sm:items-center sm:justify-between">
            {submission.phase === "uploading" ? (
              <div className="flex min-w-0 flex-1 items-center gap-4" aria-live="polite">
                <div className="min-w-0 flex-1">
                  <p className="mb-2 flex justify-between text-sm">
                    <span className="font-medium text-ink-100">Uploading video…</span>
                    <span className="tabular text-ink-300">{formatPercent(submission.progress)}</span>
                  </p>
                  <ProgressBar value={submission.progress} label="Upload progress" />
                </div>
                <Button variant="ghost" onClick={() => uploadAbort.current?.abort()}>
                  Cancel
                </Button>
              </div>
            ) : (
              <>
                <p className="text-sm leading-relaxed text-ink-400">
                  {level} · <span className="text-ink-200">{levelInfo.label}</span>
                  <span className="hidden sm:inline"> — dialogue adapted and voiced in {languageName}.</span>
                </p>
                <Button type="submit" size="lg" disabled={busy} className="w-full sm:w-auto">
                  {submission.phase === "submitting" ? "Starting…" : submitLabel}
                  <ArrowRight className="size-4" strokeWidth={2.25} aria-hidden />
                </Button>
              </>
            )}
          </div>
          {submitError && (
            <Notice tone="danger" className="mt-4">
              {submitError}
            </Notice>
          )}
        </form>

        {recent.length > 0 && (
          <div className="mt-14">
            <RecentList videos={recent} />
          </div>
        )}
      </main>
    </div>
  );
}

function StepNumber({ n }: { n: number }) {
  return (
    <span className="tabular flex size-6 items-center justify-center rounded-full bg-white/[0.07] text-xs font-semibold text-ink-200" aria-hidden>
      {n}
    </span>
  );
}

function LanguageSelect({
  options,
  value,
  onChange,
  disabled,
}: {
  options: TargetOption[];
  value: LanguageCode;
  onChange: (code: LanguageCode) => void;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="sr-only">Language to learn</span>
      <span
        className={cx(
          "relative flex h-12 items-center rounded-xl bg-ink-850 ring-1 ring-white/[0.08] transition-shadow duration-200 focus-within:ring-2 focus-within:ring-accent/70",
          disabled && "opacity-60",
        )}
      >
        <span className="pointer-events-none pl-4 text-sm text-ink-400">Learning</span>
        <select
          value={value}
          disabled={disabled}
          onChange={(event) => {
            const next = options.find((o) => o.code === event.currentTarget.value);
            if (next) onChange(next.code);
          }}
          className="h-full min-w-0 flex-1 cursor-pointer appearance-none bg-transparent pr-10 pl-2 text-[15px] font-semibold text-ink-50 focus:outline-none"
        >
          {options.map((option) => (
            <option key={option.code} value={option.code} className="bg-ink-850">
              {option.nativeName}
              {option.nativeName !== option.name ? ` (${option.name})` : ""}
            </option>
          ))}
        </select>
        <ChevronDown className="pointer-events-none absolute right-3.5 size-4 text-ink-400" strokeWidth={2} aria-hidden />
      </span>
    </label>
  );
}
