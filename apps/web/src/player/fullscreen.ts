/** Fullscreen API with WebKit-prefixed fallbacks. */
type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
};
type WebkitElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

export function isFullscreenSupported(): boolean {
  const doc = document as WebkitDocument;
  return Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
}

export function fullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

export async function requestFullscreen(el: HTMLElement): Promise<void> {
  const target = el as WebkitElement;
  if (typeof target.requestFullscreen === "function") {
    await target.requestFullscreen({ navigationUI: "hide" });
  } else if (typeof target.webkitRequestFullscreen === "function") {
    await target.webkitRequestFullscreen();
  } else {
    throw new Error("Fullscreen unsupported");
  }
}

export async function exitFullscreen(): Promise<void> {
  const doc = document as WebkitDocument;
  if (!fullscreenElement()) return;
  if (typeof doc.exitFullscreen === "function") await doc.exitFullscreen();
  else if (typeof doc.webkitExitFullscreen === "function") await doc.webkitExitFullscreen();
}

export function onFullscreenChange(handler: () => void): () => void {
  document.addEventListener("fullscreenchange", handler);
  document.addEventListener("webkitfullscreenchange", handler);
  return () => {
    document.removeEventListener("fullscreenchange", handler);
    document.removeEventListener("webkitfullscreenchange", handler);
  };
}
