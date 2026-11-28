const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "www.youtube-nocookie.com",
  "youtube-nocookie.com",
]);

const ID = /^[A-Za-z0-9_-]{11}$/;

/** Extracts the 11-character video ID from any common YouTube URL form. */
export function parseYouTubeId(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  if (host === "youtu.be") {
    const id = url.pathname.split("/")[1] ?? "";
    return ID.test(id) ? id : null;
  }
  const v = url.searchParams.get("v");
  if (v && ID.test(v)) return v;
  const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([A-Za-z0-9_-]{11})/);
  return match?.[1] ?? null;
}

/** Normalises user input into a full https URL (adds the scheme if missing). */
export function normaliseUrl(input: string): string {
  const raw = input.trim();
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}
