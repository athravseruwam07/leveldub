import { useId, useRef, useState, type DragEvent } from "react";
import { FilePlay, Link2, Upload, X } from "lucide-react";
import { cx } from "../../lib/cx";
import { formatBytes } from "../../lib/format";

interface VideoSourceInputProps {
  url: string;
  onUrlChange: (url: string) => void;
  urlError: string | null;
  onUrlBlur: () => void;
  file: File | null;
  onFileChange: (file: File | null) => void;
  fileError: string | null;
  maxUploadMb: number | null;
  maxVideoSeconds: number | null;
  disabled?: boolean;
}

/** A YouTube URL field and an MP4 drop zone. Choosing one clears the other. */
export function VideoSourceInput(props: VideoSourceInputProps) {
  const { url, onUrlChange, urlError, onUrlBlur, file, onFileChange, fileError, maxUploadMb, maxVideoSeconds, disabled } = props;
  const urlId = useId();
  const urlErrorId = useId();
  const fileInputId = useId();
  const fileErrorId = useId();
  const fileHintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  const limits = [
    "MP4",
    maxUploadMb ? `up to ${maxUploadMb >= 1024 ? `${(maxUploadMb / 1024).toFixed(1)} GB` : `${maxUploadMb} MB`}` : null,
    maxVideoSeconds ? `${Math.floor(maxVideoSeconds / 60)} min max` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (disabled) return;
    const dropped = event.dataTransfer.files[0];
    if (dropped) onFileChange(dropped);
  };

  return (
    <div className="flex flex-col gap-4">
      <div>
        <label htmlFor={urlId} className="sr-only">
          YouTube link
        </label>
        <div
          className={cx(
            "flex h-14 items-center gap-3 rounded-2xl bg-ink-850 px-4 ring-1 transition-[box-shadow,background-color] duration-200 ease-soft focus-within:bg-ink-800 focus-within:ring-2",
            urlError ? "ring-danger/60 focus-within:ring-danger/70" : "ring-white/[0.08] focus-within:ring-accent/70",
            file && "opacity-60",
          )}
        >
          <Link2 className="size-5 shrink-0 text-ink-400" strokeWidth={1.75} aria-hidden />
          <input
            id={urlId}
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste a YouTube link"
            value={url}
            disabled={disabled}
            onChange={(event) => onUrlChange(event.currentTarget.value)}
            onBlur={onUrlBlur}
            aria-invalid={urlError ? true : undefined}
            aria-describedby={urlError ? urlErrorId : undefined}
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-ink-50 placeholder:text-ink-500 focus:outline-none"
          />
          {url && !disabled && (
            <button
              type="button"
              onClick={() => onUrlChange("")}
              className="-mr-1 inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors hover:bg-white/5 hover:text-ink-100"
              aria-label="Clear link"
            >
              <X className="size-4" strokeWidth={2} />
            </button>
          )}
        </div>
        {urlError && (
          <p id={urlErrorId} className="animate-fade-in mt-2 px-1 text-[13px] text-danger">
            {urlError}
          </p>
        )}
      </div>

      <div className="flex items-center gap-3 px-1 text-xs font-medium tracking-wider text-ink-500 uppercase" aria-hidden>
        <span className="h-px flex-1 bg-white/[0.07]" />
        or
        <span className="h-px flex-1 bg-white/[0.07]" />
      </div>

      <div>
        <input
          ref={inputRef}
          id={fileInputId}
          type="file"
          accept="video/mp4,.mp4"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          disabled={disabled}
          onChange={(event) => {
            const chosen = event.currentTarget.files?.[0] ?? null;
            onFileChange(chosen);
            event.currentTarget.value = "";
          }}
        />
        {file ? (
          <div
            className={cx(
              "flex items-center gap-3 rounded-2xl bg-ink-850 px-4 py-3.5 ring-1",
              fileError ? "ring-danger/60" : "ring-accent/35",
            )}
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent/10 text-accent">
              <FilePlay className="size-5" strokeWidth={1.75} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink-50">{file.name}</span>
              <span className="tabular block text-xs text-ink-400">{formatBytes(file.size)}</span>
            </span>
            {!disabled && (
              <button
                type="button"
                onClick={() => onFileChange(null)}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors hover:bg-white/5 hover:text-ink-100"
                aria-label={`Remove ${file.name}`}
              >
                <X className="size-4" strokeWidth={2} />
              </button>
            )}
          </div>
        ) : (
          <div
            onDragEnter={(event) => {
              event.preventDefault();
              dragDepth.current += 1;
              if (!disabled) setDragging(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.dataTransfer.dropEffect = disabled ? "none" : "copy";
            }}
            onDragLeave={() => {
              dragDepth.current = Math.max(dragDepth.current - 1, 0);
              if (dragDepth.current === 0) setDragging(false);
            }}
            onDrop={onDrop}
            className={cx(
              "relative flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-7 text-center transition-colors duration-200 ease-soft sm:py-9",
              dragging ? "border-accent bg-accent/[0.06]" : "border-ink-600 hover:border-ink-500 hover:bg-white/[0.02]",
              fileError && !dragging && "border-danger/60",
              url.trim() && "opacity-60",
            )}
          >
            <Upload className={cx("size-6 transition-colors", dragging ? "text-accent" : "text-ink-400")} strokeWidth={1.5} aria-hidden />
            <p className="text-sm text-ink-200">
              {dragging ? (
                "Drop to use this video"
              ) : (
                <>
                  Drop an MP4 here, or{" "}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => inputRef.current?.click()}
                    aria-describedby={cx(fileHintId, fileError && fileErrorId)}
                    className="rounded font-semibold text-accent underline-offset-4 hover:underline focus-visible:underline"
                  >
                    browse files
                  </button>
                </>
              )}
            </p>
            <p id={fileHintId} className="text-xs text-ink-500">
              {limits}
            </p>
          </div>
        )}
        {fileError && (
          <p id={fileErrorId} className="animate-fade-in mt-2 px-1 text-[13px] text-danger">
            {fileError}
          </p>
        )}
      </div>
    </div>
  );
}
