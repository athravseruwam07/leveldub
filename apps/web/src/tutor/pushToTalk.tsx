/**
 * Push-to-talk for the tutor: hold T (or the mic button) to ask about the
 * moment you're watching. The video pauses on press, the question is
 * recorded while held and sent on release; Escape cancels.
 *
 * Recording uses MediaRecorder and the server transcribes, so it works in
 * every modern browser and with questions that mix English and Spanish.
 * Works the same in fullscreen: the key listener is global and the card
 * renders inside the fullscreen player.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { fullscreenElement, onFullscreenChange } from "../player/fullscreen";

export const PUSH_TO_TALK_KEY = "t";
export const PUSH_TO_TALK_LABEL = "T";

/** Releases shorter than this are treated as an accidental tap. */
const MIN_RECORDING_MS = 450;
/** Hard stop so a stuck key can't record forever. */
const MAX_RECORDING_MS = 30_000;

export type PushToTalkState = "idle" | "starting" | "listening" | "sending";

export interface PushToTalk {
  supported: boolean;
  state: PushToTalkState;
  /** 0–1 microphone level while listening, for a meter (read in rAF). */
  level: MutableRefObject<number>;
  start: () => void;
  stop: () => void;
  cancel: () => void;
}

interface Handlers {
  /** Pressed: pause and show the listening card. */
  onStart: () => void;
  /** Released with audio. */
  onRecorded: (audio: Blob) => Promise<void>;
  /** Tap, cancel or mic failure; `message` explains a failure. */
  onAbort: (opts: { resume: boolean; message?: string }) => void;
}

const supported =
  typeof window !== "undefined" && typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

function pickMimeType(): string | undefined {
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported?.(type)) return type;
  }
  return undefined;
}

function micErrorMessage(error: unknown): string {
  const name = (error as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Microphone access is blocked. Allow it for this site in your browser, then hold T again.";
  if (name === "NotFoundError") return "No microphone was found.";
  return "The microphone couldn't start. Check it isn't in use by another app.";
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

export function usePushToTalk(enabled: boolean, handlers: Handlers): PushToTalk {
  const [state, setState] = useState<PushToTalkState>("idle");
  const stateRef = useRef<PushToTalkState>("idle");
  const set = (s: PushToTalkState) => {
    stateRef.current = s;
    setState(s);
  };
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const level = useRef(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const audioCtx = useRef<AudioContext | null>(null);
  const chunks = useRef<Blob[]>([]);
  const startedAt = useRef(0);
  const requestedAt = useRef(0);
  /** Released (or cancelled) while the mic was still starting. */
  const pendingEnd = useRef<"stop" | "cancel" | null>(null);
  const discard = useRef(false);
  const meterFrame = useRef(0);
  const maxTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const teardown = useCallback(() => {
    cancelAnimationFrame(meterFrame.current);
    if (maxTimer.current) clearTimeout(maxTimer.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void audioCtx.current?.close().catch(() => undefined);
    audioCtx.current = null;
    recorder.current = null;
    level.current = 0;
  }, []);

  const finish = useCallback(
    (mode: "stop" | "cancel") => {
      const s = stateRef.current;
      if (s === "starting") {
        pendingEnd.current = mode;
        return;
      }
      if (s !== "listening" || !recorder.current) return;
      discard.current = mode === "cancel" || Date.now() - startedAt.current < MIN_RECORDING_MS;
      if (recorder.current.state !== "inactive") recorder.current.stop();
    },
    [],
  );

  const start = useCallback(() => {
    if (!supported || !enabled || stateRef.current !== "idle") return;
    pendingEnd.current = null;
    requestedAt.current = Date.now();
    set("starting");
    handlersRef.current.onStart();
    void (async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        stream.current = media;
        const mimeType = pickMimeType();
        const rec = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
        recorder.current = rec;
        chunks.current = [];
        rec.ondataavailable = (e) => {
          if (e.data.size) chunks.current.push(e.data);
        };
        // Released while the browser was asking for mic permission: explain, don't just vanish.
        const permissionPrompted = !!pendingEnd.current && Date.now() - requestedAt.current > 800;
        rec.onstop = () => {
          const blob = new Blob(chunks.current, { type: rec.mimeType || mimeType || "audio/webm" });
          const tooShort = discard.current;
          teardown();
          if (permissionPrompted) {
            set("idle");
            handlersRef.current.onAbort({ resume: false, message: "Microphone is ready. Hold T, ask your question, then let go." });
            return;
          }
          if (tooShort || blob.size < 1000) {
            set("idle");
            handlersRef.current.onAbort({ resume: true });
            return;
          }
          set("sending");
          void handlersRef.current.onRecorded(blob).finally(() => set("idle"));
        };

        // Level meter.
        try {
          const ctx = new AudioContext();
          audioCtx.current = ctx;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          ctx.createMediaStreamSource(media).connect(analyser);
          const data = new Uint8Array(analyser.fftSize);
          const tick = () => {
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (const v of data) sum += ((v - 128) / 128) ** 2;
            level.current = Math.min(1, Math.sqrt(sum / data.length) * 4);
            meterFrame.current = requestAnimationFrame(tick);
          };
          tick();
        } catch {
          // The meter is decoration; recording works without it.
        }

        rec.start(250);
        startedAt.current = Date.now();
        set("listening");
        maxTimer.current = setTimeout(() => finish("stop"), MAX_RECORDING_MS);
        if (pendingEnd.current) {
          // Released while the mic was starting: a tap, or a cancel.
          discard.current = true;
          rec.stop();
        }
      } catch (error) {
        teardown();
        set("idle");
        handlersRef.current.onAbort({ resume: false, message: micErrorMessage(error) });
      }
    })();
  }, [enabled, finish, teardown]);

  const stop = useCallback(() => finish("stop"), [finish]);
  const cancel = useCallback(() => finish("cancel"), [finish]);

  // Global hold-T, plus Escape to cancel. Ignored while typing in a field.
  useEffect(() => {
    if (!enabled || !supported) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (stateRef.current === "listening" || stateRef.current === "starting")) {
        event.preventDefault();
        cancel();
        return;
      }
      if (event.key.toLowerCase() !== PUSH_TO_TALK_KEY || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      if (!event.repeat) start();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== PUSH_TO_TALK_KEY) return;
      stop();
    };
    // Switching away mid-question: keep what was said and send it.
    const onBlur = () => stop();
    // In native fullscreen the browser takes Escape to exit and the page may
    // never see the key, so leaving fullscreen mid-question counts as cancel.
    const offFullscreen = onFullscreenChange(() => {
      if (fullscreenElement()) return;
      if (stateRef.current === "listening" || stateRef.current === "starting") cancel();
    });
    // Capture phase: Escape while asking must cancel the question only, before
    // the player's shortcuts see it (Escape there also exits fullscreen).
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      offFullscreen();
    };
  }, [enabled, start, stop, cancel]);

  useEffect(() => () => teardown(), [teardown]);

  return useMemo(() => ({ supported, state, level, start, stop, cancel }), [state, start, stop, cancel]);
}

/** Lets the player bar's mic button reach push-to-talk without prop drilling. */
export const PushToTalkContext = createContext<PushToTalk | null>(null);

export function usePushToTalkContext(): PushToTalk | null {
  return useContext(PushToTalkContext);
}
