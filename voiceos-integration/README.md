# leveldub VoiceOS integration

A starter VoiceOS integration: a local MCP server that VoiceOS launches with
Node (or Bun). No dependencies and no build step.

| File | Purpose |
| --- | --- |
| `voiceos.integration.json` | Manifest: name, runtime, and the tools VoiceOS can call |
| `leveldub.ts` | MCP server over stdio (Bun or Node 23.6+); tool handlers live in `handlers` |
| `verify.ts` | Checks the manifest and calls every tool the way VoiceOS does |

## Install in VoiceOS

1. Open VoiceOS → **Apps** (left sidebar) → **Custom** tab → **Create**.
2. Paste this launch command into the box and send it:

   ```
   node /path/to/leveldub/voiceos-integration/leveldub.ts
   ```

   VoiceOS recognizes it as an MCP server and connects it. It then shows up
   under **My Apps** as "Leveldub".
3. Try it: "is leveldub connected?" or "leveldub, roll three twenty-sided dice".

The box only accepts commands starting with `node`, `npx`, `bunx`, `uvx`, `deno` or
`docker`, which is why this uses `node` rather than `bun`. After editing the
server, restart it from its page under **My Apps**.

## Test

```sh
/Applications/VoiceOS.app/Contents/Resources/bun-runtime/bun verify.ts
```

(or `bun verify.ts` if Bun is installed).

## Add a tool

1. Declare it in `tools` in `voiceos.integration.json`: a snake_case `name`, a
   `description` that says what it does and "Use when the user asks …", and an
   `inputSchema`.
2. Add a handler with the same name to `handlers` in `leveldub.ts`. Return plain
   data; throw `ToolError` with a message the user can act on.
3. Bump `version`, run `verify.ts`, and restart the app from **My Apps** in VoiceOS.

Tools that change things (send, create, delete) need a `confirmation` view in
the manifest. Read-only tools must not have one. Calls to the internet need a
`network` permission listing the domains.
