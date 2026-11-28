import { readdir } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { AppError } from "../errors.js";
import { run } from "./process.js";

const ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** Extract the 11-character video ID from any common YouTube URL form. */
export function parseYouTubeId(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim().match(/^https?:\/\//i) ? input.trim() : `https://${input.trim()}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const m = /^\/(?:shorts|embed|live|v)\/([^/?#]+)/.exec(url.pathname);
      id = m?.[1] ?? null;
    }
  }
  return id && ID_RE.test(id) ? id : null;
}

export interface YouTubeInfo {
  id: string;
  title: string;
  durationSec: number;
  isLive: boolean;
}

function mapYtdlpError(stderr: string): AppError {
  const s = stderr.toLowerCase();
  if (s.includes("private video")) return new AppError("VIDEO_PRIVATE", "This YouTube video is private.");
  if (s.includes("sign in to confirm your age") || s.includes("age-restricted"))
    return new AppError("VIDEO_AGE_RESTRICTED", "This video is age-restricted, so it can't be downloaded.");
  if (s.includes("members-only") || s.includes("join this channel"))
    return new AppError("VIDEO_MEMBERS_ONLY", "This video is only available to channel members.");
  if (s.includes("not available in your country") || s.includes("geo"))
    return new AppError("VIDEO_GEO_BLOCKED", "This video isn't available in this region.");
  if (/video (is )?unavailable|has been removed|does not exist|no longer available|account associated with this video has been terminated/.test(s))
    return new AppError("VIDEO_UNAVAILABLE", "This YouTube video is unavailable. Check the link and try again.");
  if (s.includes("sign in to confirm you") && s.includes("bot"))
    return new AppError(
      "YOUTUBE_BLOCKED",
      "YouTube is temporarily blocking downloads from this server. Try again later, or upload the MP4 instead.",
      { retryable: true },
    );
  if (s.includes("http error 429") || s.includes("too many requests"))
    return new AppError("YOUTUBE_RATE_LIMITED", "YouTube is rate-limiting downloads right now. Try again in a minute.", {
      retryable: true,
    });
  return new AppError("YOUTUBE_FAILED", "We couldn't download this YouTube video. Try again, or upload the MP4 instead.", {
    retryable: true,
    cause: stderr.slice(-800),
  });
}

export async function fetchYouTubeInfo(id: string): Promise<YouTubeInfo> {
  const r = await run(config.binaries.ytdlp, [
    // Only the fields we need: full JSON for long videos can be several MB.
    "--print",
    "%(.{id,title,duration,is_live,live_status})j",
    "--no-playlist",
    "--no-warnings",
    "--skip-download",
    `https://www.youtube.com/watch?v=${id}`,
  ]);
  if (r.code !== 0) throw mapYtdlpError(r.stderr);
  const j = JSON.parse(r.stdout.trim().split("\n").pop() ?? "{}") as { id: string; title?: string; duration?: number; is_live?: boolean; live_status?: string };
  return {
    id: j.id,
    title: j.title ?? `YouTube video ${id}`,
    durationSec: j.duration ?? 0,
    isLive: j.is_live === true || j.live_status === "is_live" || j.live_status === "is_upcoming",
  };
}

/** Download a ≤720p MP4 (H.264 preferred) into dir; returns the file path. */
export async function downloadYouTube(id: string, dir: string, onProgress: (fraction: number) => void): Promise<string> {
  // Video and audio download separately; weight them so progress is monotonic.
  let part = 0;
  let last = 0;
  const r = await run(
    config.binaries.ytdlp,
    [
      "--no-playlist",
      "--no-warnings",
      "--newline",
      "--no-part",
      "-f",
      "bv*[height<=720][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/bv*[height<=720]+ba/b",
      "--merge-output-format",
      "mp4",
      "-o",
      path.join(dir, "source.%(ext)s"),
      `https://www.youtube.com/watch?v=${id}`,
    ],
    {
      onLine: (line) => {
        const m = /\[download\]\s+([\d.]+)%/.exec(line);
        if (!m) return;
        const pct = Number(m[1]) / 100;
        if (pct < last - 0.5) part = Math.min(part + 1, 1);
        last = pct;
        onProgress(Math.min(0.98, (part === 0 ? pct * 0.8 : 0.8 + pct * 0.2)));
      },
    },
  );
  if (r.code !== 0) throw mapYtdlpError(r.stderr);
  const files = (await readdir(dir)).filter((f) => f.startsWith("source."));
  const mp4 = files.find((f) => f.endsWith(".mp4")) ?? files[0];
  if (!mp4) throw new AppError("YOUTUBE_FAILED", "The YouTube download finished without a video file.", { retryable: true });
  return path.join(dir, mp4);
}
