# LevelDub × VoiceOS

Control a LevelDub video by voice and ask the tutor about what you just heard.
VoiceOS runs `leveldub.ts` as a local MCP server; each tool calls the LevelDub
server on this computer, which forwards commands to the open player over its
live channel.

| Say | Tool | What happens |
|---|---|---|
| "What did he just say?", "What does *madrugar* mean?", "Why is it *fuera*?", "Explain that in English", "How do I pronounce that?" | `leveldub_ask_tutor` | Video pauses, an answer card appears, VoiceOS speaks the answer, playback resumes |
| "Pause", "Continue", "Say that again", "Say that slower", "Go back ten seconds", "Next line" | `leveldub_playback` | Runs the same player action as the on-screen controls |
| "Hide English subtitles", "Show Spanish subtitles" | `leveldub_subtitles` | |
| "Play it in English", "Back to Spanish" | `leveldub_audio` | |
| "Make it easier", "Make it harder", "Switch to A2" | `leveldub_difficulty` | Switches level at the same moment (generates the level first if it doesn't exist yet) |
| "What am I watching?" | `leveldub_now_playing` | |

| File | Purpose |
|---|---|
| `voiceos.integration.json` | Manifest: tool names, routing descriptions, input schemas |
| `leveldub.ts` | MCP server over stdio (Node 23.6+ or Bun), no dependencies |
| `verify.ts` | End-to-end check against a running LevelDub server |

## Install in VoiceOS

1. Start LevelDub (`pnpm start` in the repo) and open a video in the browser.
2. VoiceOS → **Apps** → **Custom** → **Create**, paste and send:

   ```
   node /path/to/leveldub/voiceos-integration/leveldub.ts
   ```

   It appears under **My Apps** as "Leveldub". The box only accepts commands
   starting with `node`, `npx`, `bunx`, `uvx`, `deno` or `docker`. After
   changing this folder, turn the app's switch off and on so VoiceOS restarts it.
3. Hold your VoiceOS key and say "pause" or "what did she just say?".

Set `LEVELDUB_URL` if the server isn't on `http://127.0.0.1:8787`.

## Test

```sh
node verify.ts [trackId]
```

Plays the part of an open player (session, live stream, state reports), calls
every tool like VoiceOS does and checks what reaches the player. It makes one
real Gemini call (the tutor) and starts no dub jobs.

## Add a tool

1. Declare it in `tools` in `voiceos.integration.json`: a snake_case `name`, a
   `description` that says what it does and "Use when the user …", and an
   `inputSchema`.
2. Add a handler with the same name to `handlers` in `leveldub.ts`. Return plain
   data with a `say` field; throw `ToolError` with a message the user can act on.
3. Bump `version`, run `verify.ts`, and restart the app in VoiceOS.
