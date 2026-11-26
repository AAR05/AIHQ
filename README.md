# AI Command Centre

One prompt, every agent. A desktop command centre that sends a single prompt to
several AI agents at once and shows every answer side by side — no tab switching,
no per-tool setup.

![icon](build/icon.png)

## Running it

| Command | What it does |
| --- | --- |
| `npm run desktop` | Opens the desktop window (starts its own local server) |
| `npm start` | Browser only — open http://127.0.0.1:7717 |
| `npm run dist` | Builds (and signs) the Windows installer and a portable `.exe` into `release/` |
| `npm run cert:new` | Creates/refreshes the local code-signing certificate |
| `npm run stress` | Fault-injection suite against a running instance |
| `node scripts/make-icon.mjs` | Regenerates `build/icon.ico` + `build/icon.png` |

The packaged app is in `release/`:

- `AI-Command-Centre-Setup-1.0.0.exe` — installer with Start Menu and desktop shortcuts
- `AI-Command-Centre-1.0.0-portable.exe` — single file, no installation
- `win-unpacked/AI Command Centre.exe` — the raw unpacked app

## How agents connect (no key juggling)

- **Agent CLIs** — Claude Code, Codex, Gemini CLI, OpenCode, Cursor Agent, Aider,
  Qwen Code — are detected on PATH (plus common install folders) and reuse the
  login the tool already has. Nothing to paste.
- **Local runtimes** — LM Studio, Ollama, Jan, llama.cpp, LocalAI, vLLM,
  GPT4All, Text Gen WebUI — are probed on their usual ports. No key at all.
- **Cloud platforms** — OpenRouter (one key, many vendors), OpenAI, Anthropic,
  Gemini, Groq, DeepSeek, Mistral, Together, xAI, Cerebras, Fireworks,
  Perplexity, Freebuff — plus any OpenAI-compatible endpoint. Keys already in
  your environment or a `.env` file are picked up automatically.

Selection: a plain click focuses one agent; Ctrl/⌘-click adds another so they
answer together.

## Data and secrets

Everything stays on this machine. The app writes to:

```
%APPDATA%\AI Command Centre\data\state.json
```

That file holds integrations (including any API keys you entered) and session
transcripts. It is created with owner-only permissions and is ignored by git.
The server binds to `127.0.0.1` only and rejects cross-origin writes.

## Code signing

`npm run dist` signs both `AI Command Centre.exe` and the installer, so Windows
shows a publisher name instead of an unknown one. The certificate is
`build/signing/selfsigned.pfx` (gitignored, password in `password.txt` next to
it); `npm run cert:new` recreates it.

A self-signed certificate cannot win SmartScreen reputation, so the blue
"Windows protected your PC" panel can still appear until the app is widely
downloaded. To remove it for good, sign with a CA-issued OV/EV certificate: set
`CSC_LINK` (path or base64 of the `.pfx`) and `CSC_KEY_PASSWORD`, or add them as
GitHub secrets for the release workflow. No code change is needed — the build
prefers those variables over the local certificate.

## Automatic updates

Installed builds (`AI-Command-Centre-Setup-*.exe`) update themselves from this
repository's GitHub releases:

- a check 8 seconds after launch, then every 6 hours, plus **Help → Check for updates…**
- the new version downloads in the background
- a dialog offers **Restart and install**; sessions, history and keys are kept

To publish a version: bump `version` in `package.json`, then push a tag
`v1.1.0`. `.github/workflows/release.yml` runs the stress suite, builds, signs
(if the signing secrets exist) and publishes the installer, the portable exe and
`latest.yml` to a GitHub release — which is what the updater reads.

The portable `.exe` cannot replace itself, so it never auto-updates; download
the new one from the releases page.

## Hosted build (Vercel)

The same repository also deploys as a web app. `public/` is served statically and
`api/index.js` runs the hosted runtime (`server/cloud.js`) — stateless, no
filesystem, no child processes:

| Works hosted | Desktop only |
| --- | --- |
| Every cloud platform (OpenRouter, OpenAI, Anthropic, Gemini, Groq, DeepSeek, and the rest) | Agent CLIs (Claude Code, Codex, …) |
| One key for many models; keys from Vercel env vars or pasted in the browser | Local runtimes (LM Studio, Ollama, …) |
| Side-by-side answers, streamed live | Session history on disk |

Deploy: **vercel.com/new → import `AAR05/AIHQ` → Deploy**. `vercel.json` already
sets the output directory, the `/api/*` rewrite and a 300 s function limit.

Keys for a hosted deployment go in **Vercel → Settings → Environment Variables**
(`OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, …). Any visitor can
also paste a key under **Connect agents**; it is kept in that browser's
`localStorage` and sent only with that visitor's own requests.

## Limits

- Windows x64 only; the builds are not notarised for macOS.
- The app is local by design: it drives CLIs, local runtimes and APIs from this
  machine. The hosted build keeps only the cloud half.
- A hosted send is one request, so **Stop** ends the whole stream for that send.
