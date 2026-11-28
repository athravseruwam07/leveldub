/**
 * Press-and-hold dictation through the browser's Web Speech API
 * (`SpeechRecognition` / `webkitSpeechRecognition`). Absent in some
 * browsers (e.g. Firefox), in which case the mic is simply not offered.
 */
import { useCallback, useEffect, useRef, useState } from "react";

interface RecognitionAlternative {
  transcript: string;
}
interface RecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: RecognitionAlternative;
}
interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [index: number]: RecognitionResult };
}
interface RecognitionErrorEvent {
  readonly error: string;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type RecognitionConstructor = new () => Recognition;

function recognitionConstructor(): RecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const speechRecognitionSupported = recognitionConstructor() !== null;

export interface Dictation {
  supported: boolean;
  listening: boolean;
  /** Live transcript while listening. */
  transcript: string;
  error: string | null;
  start: () => void;
  /** Stops listening; `onFinal` receives the transcript once recognition settles. */
  stop: () => void;
}

const ERRORS: Record<string, string> = {
  "not-allowed": "Microphone access is blocked. Allow it in your browser to ask by voice.",
  "service-not-allowed": "Voice input isn't available in this browser.",
  "audio-capture": "No microphone was found.",
  network: "Voice input needs a network connection.",
};

export function useDictation(onFinal: (text: string) => void, lang = navigator.language || "en-US"): Dictation {
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<Recognition | null>(null);
  const textRef = useRef("");
  const onFinalRef = useRef(onFinal);
  onFinalRef.current = onFinal;

  useEffect(() => () => recRef.current?.abort(), []);

  const start = useCallback(() => {
    const Ctor = recognitionConstructor();
    if (!Ctor || recRef.current) return;
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    textRef.current = "";
    setTranscript("");
    setError(null);
    rec.onresult = (event) => {
      let text = "";
      for (let i = 0; i < event.results.length; i++) text += event.results[i]?.[0]?.transcript ?? "";
      textRef.current = text;
      setTranscript(text);
    };
    rec.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      setError(ERRORS[event.error] ?? "Voice input stopped unexpectedly.");
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      const text = textRef.current.trim();
      setTranscript("");
      if (text) onFinalRef.current(text);
    };
    try {
      rec.start();
      recRef.current = rec;
      setListening(true);
    } catch {
      setError("Voice input couldn't start.");
    }
  }, [lang]);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  return { supported: speechRecognitionSupported, listening, transcript, error, start, stop };
}
