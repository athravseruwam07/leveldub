import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { ArrowRight, ChevronDown, LoaderCircle, X } from "lucide-react";
import {
  CEFR,
  CEFR_LEVELS,
  TARGET_LANGUAGES,
  isCefrLevel,
  type AppConfig,
  type CefrLevel,
  type CreateJobResponse,
  type LanguageCode,
} from "@leveldub/shared";
import { api, toRequestError, uploadVideo } from "../api/client";
import { Brand } from "../components/Brand";
import { FloatingWords } from "../components/home/FloatingWords";
import { NightGlobe } from "../components/home/NightGlobe";
import { RecentList } from "../components/home/RecentList";
import { useResource } from "../hooks/useResource";
import { cx } from "../lib/cx";
import { formatPercent } from "../lib/format";
import { normaliseUrl, parseYouTubeId } from "../lib/youtube";

type TargetOption = AppConfig["targetLanguages"][number];
type Mode = "link" | "file";
type Submission = { phase: "idle" } | { phase: "submitting" } | { phase: "uploading"; progress: number };

const FALLBACK_TARGETS: TargetOption[] = TARGET_LANGUAGES.map((l) => ({ code: l.code, name: l.name, nativeName: l.nativeName }));

const LINK_ERROR = "That doesn't look like a YouTube link. Try one that starts with youtube.com or youtu.be.";

export function HomePage() {
  const navigate = useNavigate();
  const config = useResource((signal) => api.getConfig(signal), []);
  const videos = useResource((signal) => api.listVideos(signal), []);
  const configData = config.status === "success" ? config.data : null;
  const targets = configData?.targetLanguages.length ? configData.targetLanguages : FALLBACK_TARGETS;
  const maxUploadMb = configData?.maxUploadMb ?? null;

  const [mode, setMode] = useState<Mode>("link");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // Both start on their placeholders until the viewer picks.
  const [language, setLanguage] = useState<LanguageCode | null>(null);
  const [level, setLevel] = useState<CefrLevel | null>(null);
  const [submission, setSubmission] = useState<Submission>({ phase: "idle" });
  const [submitError, setSubmitError] = useState<string | null>(null);
  const uploadAbort = useRef<AbortController | null>(null);

  const chosenLanguage = targets.find((t) => t.code === language) ?? null;
  const busy = submission.phase !== "idle";

  useEffect(() => () => uploadAbort.current?.abort(), []);

  const linkOk = !!url.trim() && parseYouTubeId(url) !== null;
  const linkError = url.trim() && !linkOk ? LINK_ERROR : null;
  const picked = !!chosenLanguage && !!level;
  const canSubmit = !busy && picked && (mode === "link" ? linkOk : !!file && !fileError);

  const validateFile = (candidate: File): string | null => {
    const isMp4 = candidate.type === "video/mp4" || candidate.name.toLowerCase().endsWith(".mp4");
    if (!isMp4) return "Only .mp4 files work right now. Convert the video and upload it again.";
    if (maxUploadMb && candidate.size > maxUploadMb * 1024 * 1024) return `That file is larger than the ${maxUploadMb} MB limit.`;
    return null;
  };

  const takeFile = (next: File | undefined) => {
    if (!next) return;
    setSubmitError(null);
    const problem = validateFile(next);
    setFileError(problem);
    setFile(problem ? null : next);
  };

  // Always through the loading flight, even when this dub already exists: it lands right away.
  const finish = ({ job }: CreateJobResponse) => navigate(`/jobs/${job.id}`);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || !chosenLanguage || !level) return;
    setSubmitError(null);

    if (mode === "file" && file) {
      const abort = new AbortController();
      uploadAbort.current = abort;
      setSubmission({ phase: "uploading", progress: 0 });
      try {
        finish(
          await uploadVideo({
            file,
            targetLanguage: chosenLanguage.code,
            level,
            signal: abort.signal,
            onProgress: (progress) => setSubmission({ phase: "uploading", progress }),
          }),
        );
      } catch (raw) {
        const error = toRequestError(raw);
        if (error.kind !== "aborted") setSubmitError(error.message);
        setSubmission({ phase: "idle" });
      } finally {
        uploadAbort.current = null;
      }
      return;
    }

    setSubmission({ phase: "submitting" });
    try {
      finish(await api.createJobFromUrl({ url: normaliseUrl(url), targetLanguage: chosenLanguage.code, level }));
    } catch (raw) {
      setSubmitError(toRequestError(raw).message);
      setSubmission({ phase: "idle" });
    }
  };

  const offline =
    (config.status === "error" && config.error.unreachable) || (videos.status === "error" && videos.error.unreachable);
  const warnings = configData?.configWarnings ?? [];
  const recent = videos.status === "success" ? videos.data : [];
  const message = submitError ?? (mode === "link" ? linkError : fileError);

  return (
    <div className="flex min-h-svh flex-col">
      <section className="relative isolate flex min-h-svh flex-col overflow-x-clip bg-[radial-gradient(1200px_600px_at_50%_30%,rgba(255,255,255,0.035),transparent_60%)]">
        <FloatingWords />

        <header data-words-avoid className="relative z-10 flex items-center justify-between gap-4 px-5 pt-[18px]">
          <Brand />
        </header>

        <main className="relative z-10 flex min-h-0 flex-1 flex-col items-center px-4 pb-[clamp(150px,22vh,230px)]">
          <div data-words-globe className="relative min-h-[140px] w-full flex-1">
            <NightGlobe className="absolute inset-0 block size-full" />
          </div>

          <h1
            data-words-avoid
            className="mt-[18px] mb-[22px] max-w-[24ch] text-center font-display text-[clamp(26px,3.6vw,40px)] leading-[1.08] font-bold tracking-[-0.02em] text-balance text-ink-50"
          >
            Watch what you enjoy,
            <br /> <em className="text-ink-400 not-italic">at your level.</em>
          </h1>

          <form data-words-avoid onSubmit={onSubmit} noValidate className="flex w-[min(600px,100%)] flex-col gap-3">
            <div role="tablist" aria-label="Video source" className="flex gap-0.5 self-center rounded-full border border-white/10 bg-ink-850 p-[3px]">
              <Tab selected={mode === "link"} disabled={busy} onSelect={() => setMode("link")}>
                Paste link
              </Tab>
              <Tab selected={mode === "file"} disabled={busy} onSelect={() => setMode("file")}>
                Upload MP4
              </Tab>
            </div>

            {mode === "link" ? (
              <Field invalid={!!linkError}>
                <input
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste a YouTube link"
                  aria-label="YouTube link"
                  aria-describedby="intake-msg"
                  aria-invalid={!!linkError}
                  value={url}
                  disabled={busy}
                  onChange={(event) => {
                    setSubmitError(null);
                    setUrl(event.currentTarget.value);
                  }}
                  className="no-focus-outline min-w-0 flex-1 border-0 bg-transparent py-2 text-[15px] text-ink-50 outline-none placeholder:text-ink-400 disabled:opacity-60"
                />
                <GoButton disabled={!canSubmit} busy={submission.phase === "submitting"} />
              </Field>
            ) : (
              <DropZone
                file={file}
                uploading={submission.phase === "uploading" ? submission.progress : null}
                disabled={busy}
                onFile={takeFile}
                action={
                  submission.phase === "uploading" ? (
                    <button
                      type="button"
                      onClick={() => uploadAbort.current?.abort()}
                      className="grid size-[42px] shrink-0 place-items-center rounded-full bg-white/[0.06] text-ink-200 transition-colors hover:bg-white/10 hover:text-ink-50"
                      title="Cancel upload"
                    >
                      <X className="size-4" strokeWidth={2.4} aria-hidden />
                      <span className="sr-only">Cancel upload</span>
                    </button>
                  ) : (
                    <GoButton disabled={!canSubmit} busy={false} />
                  )
                }
              />
            )}

            <p id="intake-msg" role="status" className="-mt-1 ml-5 text-[13px] text-danger empty:hidden">
              {message}
            </p>

            <div className="flex flex-wrap justify-center gap-2">
              <PillSelect
                label="Language to learn"
                placeholder="Language"
                value={chosenLanguage?.code ?? null}
                disabled={busy}
                options={targets.map((t) => ({ value: t.code, content: <b className="font-medium">{t.name}</b> }))}
                display={(code) => targets.find((t) => t.code === code)?.name}
                onChange={(code) => setLanguage(code as LanguageCode)}
              />
              <PillSelect
                label="Your level"
                placeholder="Your level"
                value={level}
                disabled={busy}
                options={CEFR_LEVELS.map((l) => ({
                  value: l,
                  content: (
                    <>
                      <span className="w-[26px] shrink-0 font-mono text-[11px] text-ink-400 group-aria-selected/opt:text-ink-50">{l}</span>
                      <b className="font-medium">{CEFR[l].label}</b>
                    </>
                  ),
                }))}
                display={(l) =>
                  isCefrLevel(l) ? (
                    <>
                      <span className="mr-1.5 inline-grid h-[18px] place-items-center rounded-[5px] bg-accent px-[5px] font-mono text-[10.5px] leading-none text-accent-ink">
                        {l}
                      </span>
                      {CEFR[l].label}
                    </>
                  ) : null
                }
                onChange={(l) => isCefrLevel(l) && setLevel(l)}
              />
            </div>

            {offline && (
              <p className="text-center text-[13px] text-ink-400">
                Can't reach the LevelDub server.{" "}
                <button
                  type="button"
                  onClick={() => {
                    config.reload();
                    videos.reload();
                  }}
                  className="font-medium text-ink-50 underline underline-offset-[3px]"
                >
                  Try again
                </button>
              </p>
            )}
            {warnings.length > 0 && (
              <ul className="text-center text-[13px] text-ink-400">
                {warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </form>
        </main>
      </section>

      {recent.length > 0 && (
        <div className="mx-auto w-full max-w-3xl px-4 pb-20 sm:px-6">
          <RecentList videos={recent} />
        </div>
      )}
    </div>
  );
}

// ── Pieces ─────────────────────────────────────────────────────────────

function Tab({ selected, disabled, onSelect, children }: { selected: boolean; disabled: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      disabled={disabled}
      onClick={onSelect}
      className="rounded-full px-3.5 py-1.5 text-[13px] text-ink-400 transition-colors hover:text-ink-100 aria-selected:bg-ink-800 aria-selected:text-ink-50 disabled:opacity-60"
    >
      {children}
    </button>
  );
}

const FIELD = "flex min-h-[54px] items-center gap-2.5 rounded-full border bg-white/[0.03] py-1.5 pr-1.5 pl-5 transition-colors duration-150";

function Field({ invalid, children }: { invalid: boolean; children: ReactNode }) {
  return <div className={cx(FIELD, invalid ? "border-danger/55" : "border-white/10 focus-within:border-white/30")}>{children}</div>;
}

function GoButton({ disabled, busy }: { disabled: boolean; busy: boolean }) {
  return (
    <button
      type="submit"
      disabled={disabled || busy}
      title="Generate"
      className={cx(
        "grid size-[42px] shrink-0 place-items-center rounded-full transition-[background-color,color,transform] duration-150",
        disabled && !busy ? "cursor-not-allowed bg-white/[0.06] text-ink-400" : "bg-accent text-accent-ink hover:scale-105",
      )}
    >
      {busy ? (
        <LoaderCircle className="animate-spin-slow size-4" strokeWidth={2.4} aria-hidden />
      ) : (
        <ArrowRight className="size-4" strokeWidth={2.4} aria-hidden />
      )}
      <span className="sr-only">{busy ? "Starting…" : "Generate"}</span>
    </button>
  );
}

interface DropZoneProps {
  file: File | null;
  /** 0–1 while uploading. */
  uploading: number | null;
  disabled: boolean;
  onFile: (file: File | undefined) => void;
  action: ReactNode;
}

function DropZone({ file, uploading, disabled, onFile, action }: DropZoneProps) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const browse = () => {
    if (!disabled) input.current?.click();
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-label="Choose an MP4 file"
      aria-describedby="intake-msg"
      onClick={(event) => {
        if (!(event.target as HTMLElement).closest("button")) browse();
      }}
      onKeyDown={(event) => {
        if ((event.key === "Enter" || event.key === " ") && event.target === event.currentTarget) {
          event.preventDefault();
          browse();
        }
      }}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (!disabled) onFile(event.dataTransfer.files[0]);
      }}
      className={cx(
        FIELD,
        "no-focus-outline relative cursor-pointer overflow-hidden border-dashed",
        over ? "border-white/40 bg-white/[0.04]" : "border-white/10 focus-visible:border-white/30",
        disabled && "cursor-default",
      )}
    >
      <span className="min-w-0 flex-1 truncate text-[14.5px] text-ink-400">
        {uploading !== null && file ? (
          <>
            Uploading <b className="font-semibold text-ink-50">{file.name}</b> · <span className="tabular">{formatPercent(uploading)}</span>
          </>
        ) : file ? (
          <>
            <b className="font-semibold text-ink-50">{file.name}</b> · {(file.size / 1048576).toFixed(1)} MB
          </>
        ) : (
          <>
            Upload MP4
          </>
        )}
      </span>
      <input
        ref={input}
        type="file"
        accept="video/mp4,.mp4"
        hidden
        onChange={(event) => {
          onFile(event.currentTarget.files?.[0]);
          event.currentTarget.value = "";
        }}
      />
      {action}
      {uploading !== null && (
        <span aria-hidden className="absolute inset-x-5 bottom-0 h-[2px] overflow-hidden rounded-full bg-white/[0.06]">
          <span className="block h-full bg-ink-50 transition-[width] duration-200" style={{ width: `${Math.round(uploading * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

interface PillSelectProps {
  label: string;
  placeholder: string;
  value: string | null;
  disabled: boolean;
  options: { value: string; content: ReactNode }[];
  display: (value: string) => ReactNode;
  onChange: (value: string) => void;
}

/** Small pill that opens a listbox below it; the menu is capped to the space under it and scrolls. */
function PillSelect({ label, placeholder, value, disabled, options, display, onChange }: PillSelectProps) {
  const [open, setOpen] = useState(false);
  const [maxHeight, setMaxHeight] = useState(300);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const shown = value !== null ? display(value) : null;

  useEffect(() => {
    if (!open) return;
    const fit = () => {
      const below = window.innerHeight - (button.current?.getBoundingClientRect().bottom ?? 0) - 6 - 40;
      setMaxHeight(Math.max(120, Math.min(300, below)));
    };
    fit();
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("resize", fit);
    document.addEventListener("pointerdown", onPointer);
    // Focus the chosen option (or the first) so arrows work straight away.
    const items = menu.current?.querySelectorAll<HTMLButtonElement>("[role=option]");
    const current = [...(items ?? [])].find((el) => el.getAttribute("aria-selected") === "true") ?? items?.[0];
    current?.focus({ preventScroll: true });
    current?.scrollIntoView({ block: "nearest" });
    return () => {
      window.removeEventListener("resize", fit);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onMenuKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("[role=option]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? Math.min(items.length - 1, i + 1) : Math.max(0, i - 1);
      items[next]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={root} className="relative">
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={shown ? undefined : label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(event) => {
          if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="inline-flex h-9 items-center gap-1.5 rounded-full border border-white/10 pr-3 pl-[15px] text-[13.5px] transition-[border-color,background-color] duration-150 hover:border-white/25 hover:bg-white/[0.03] aria-expanded:border-white/30 aria-expanded:bg-white/[0.04] disabled:opacity-60"
      >
        <span className={cx("inline-flex items-center font-medium whitespace-nowrap", !shown && "text-ink-400")}>
          {shown ?? placeholder}
          {shown && <span className="sr-only"> ({label})</span>}
        </span>
        <ChevronDown
          className={cx("size-3.5 shrink-0 text-ink-400 transition-transform duration-150", open && "rotate-180")}
          strokeWidth={2.4}
          aria-hidden
        />
      </button>
      {open && (
        <div
          ref={menu}
          role="listbox"
          aria-label={label}
          onKeyDown={onMenuKey}
          style={{ maxHeight }}
          className="animate-fade-in absolute top-[calc(100%+6px)] left-0 z-20 min-w-[max(100%,190px)] overflow-y-auto overscroll-contain rounded-[14px] border border-white/10 bg-ink-800 p-1 shadow-[0_18px_40px_rgba(0,0,0,0.45)]"
        >
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              onClick={() => {
                onChange(option.value);
                close(true);
              }}
              className="group/opt no-focus-outline flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left text-[13.5px] whitespace-nowrap text-ink-50 transition-colors hover:bg-white/5 focus-visible:bg-white/[0.08] aria-selected:bg-white/[0.07]"
            >
              {option.content}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
