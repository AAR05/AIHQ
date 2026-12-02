# AI Command Centre

**One prompt, every agent.** Ask Codex, Claude Code, LM Studio and any cloud model
the same question at the same time, and read every answer side by side — no tab
switching, no per-tool setup, no API keys for the tools you already have installed.

<img src="build/icon.png" width="96" alt="AI Command Centre icon">

---

## Download and install

Same app everywhere: Windows, macOS and Linux all get the window, the small local
server and zero-config agent detection. Grab the latest build from the
**[Releases page »](../../releases/latest)**.

The desktop app is just the desktop app: it opens its window and nothing else. An
optional iPhone or iPad companion ships in the source as well. It is off unless you
start the app with `CC_LAN=1`, so a normal install never opens a network port — see
[Use it from your iPhone or iPad](#use-it-from-your-iphone-or-ipad).

| Platform | File | What it is |
| --- | --- | --- |
| **Windows 10/11** (x64) | `AI-Command-Centre-Setup-<version>.exe` | Installer, per-user, **auto-updates**. Normal choice. |
| | `AI-Command-Centre-<version>-portable.exe` | Single file, nothing installed. |
| | `winget install AAR05.AICommandCentre` | Same installer from the terminal, once the package is merged into winget. |
| | `AI-Command-Centre-<version>-x64.appx` | Microsoft Store package — for the Store and for sideloading (see [Microsoft Store](#microsoft-store)). |
| **macOS 11+** (Apple silicon + Intel) | `AI-Command-Centre-<version>-arm64.dmg` / `-x64.dmg` | Drag into **Applications**. |
| | `AI-Command-Centre-<version>-<arch>-mac.zip` | What the auto-updater downloads — install from the `.dmg`. |
| **Linux** (x64) | `AI-Command-Centre-<version>.AppImage` | `chmod +x` and run, **auto-updates**. |
| | `AI-Command-Centre-<version>.deb` | Debian/Ubuntu package; install the new file to upgrade. |
| **iPhone / iPad** | nothing to download | Optional companion, **off by default**: start the app with `CC_LAN=1` to pair a phone. |

### Windows

1. Open the Releases page and click the `.exe` you want.
2. Run it. If Windows shows **"Windows protected your PC"**, choose **More info → Run anyway**
   (the builds are signed with a self-signed certificate — see [Code signing](#code-signing)).
3. The installer offers the licence terms, needs no administrator rights and
   installs per-user to `%LOCALAPPDATA%\Programs\AI Command Centre`.
4. Launch **AI Command Centre** from the Start Menu or desktop shortcut.
5. Prefer a terminal? `winget install AAR05.AICommandCentre` does the same once
   the manifest in `winget/` is merged upstream (see [winget](#winget)).

### macOS

1. Open the `.dmg` and drag **AI Command Centre** into **Applications**.
2. The first time, **right-click the app → Open → Open** (or *System Settings →
   Privacy & Security → Open Anyway*). The build is ad-hoc signed rather than
   notarised by Apple, so Gatekeeper asks once — see [Code signing](#code-signing).
3. Agents are found the same way as on Windows, Homebrew paths included.

### Linux

1. **AppImage:** `chmod +x AI-Command-Centre-<version>.AppImage` and run it. On
   Ubuntu 22.04+ install `libfuse2` first if nothing happens.
2. **Debian/Ubuntu:** `sudo apt install ./AI-Command-Centre-<version>.deb`, then
   launch **AI Command Centre** from your applications menu.
3. Agents installed with npm, pipx, Homebrew or a distro package are found on
   `PATH` as usual.

Nothing to configure on first run: the app starts a local server, scans your machine
for AI tools that are already logged in, and lists them.

### Uninstall

- **Windows:** Settings → Apps → AI Command Centre → Uninstall, or the uninstaller in
  `%LOCALAPPDATA%\Programs\AI Command Centre`.
- **macOS:** drag **AI Command Centre** from Applications to the Trash.
- **Linux:** `sudo apt remove ai-command-centre`, or delete the AppImage file.

Your history, keys and sessions live outside the app folder and survive
uninstalling on all three.

---

## Using it

1. **Pick agents.** Click a card to focus one agent. `Ctrl`-click (or `⌘`/`Shift`-click)
   to add more, so one prompt goes to all of them at once.
2. **Ask once.** Type a prompt, then press `Ctrl`+`Enter` (`⌘`+`Enter` on macOS) or
   click **Send**. Answers stream into their own panes, side by side.
3. **Stop** halts the running replies. **New session** clears the panes and keeps your
   agent selection. **Connect agents** opens the platform list if something is missing.

### Arranging the answers

Every selected agent becomes a tile in a grid: two agents sit side by side, three to
nine fill rows of three, and a narrow window folds to a single column. The grid is
yours to rearrange:

| To do this | Do that |
| --- | --- |
| Swap two agents | Drag anywhere on a tile's header — the dotted grip, the name, the whole bar — onto the other tile |
| Make a tile wider or taller | Drag its bottom-right corner — it snaps to whole grid cells |
| Resize without a mouse | Focus the corner and use the arrow keys; `Enter` shrinks the tile back to one cell |
| Go back to the automatic grid | **Reset layout** in the composer bar |

Order, sizes, theme and the collapsed rail are remembered on this machine, so the
board comes back the way you left it.

### Use it from your iPhone or iPad

The phone does not run the agents — your computer does. The iPhone or iPad becomes a
second screen for the same board: pick agents, send one prompt, watch every answer
stream in, stop a run.

The companion is not part of a normal desktop launch. Start it once for the session
with `CC_LAN=1 npm start` (PowerShell: `$env:CC_LAN="1"; npm start`) — the window
then shows the phone button and the pairing panel.

1. Keep **AI Command Centre** open and put both devices on the same Wi-Fi.
2. On the computer click the **phone button** in the top bar (or **File → Use on
   iPhone or iPad…**). The panel shows an address such as `http://192.168.1.23:8788`
   and a six-digit code.
3. Open that address in **Safari** on the phone, type the code, tap **Pair**. The
   device stays paired for 30 days.
4. Optional: **Share → Add to Home Screen** for a full-screen, one-tap tile.

| On the phone | What happens |
| --- | --- |
| Tap **‹** in the top bar | The agent list slides in over the board |
| Tap an agent | Adds it to the send (a second tap removes it) — the list closes itself |
| **Send** | The same prompt goes to every selected agent on the computer |

Things worth knowing:

- **Allow the firewall prompt** the first time (Windows Defender or macOS firewall).
  Without it the phone cannot reach the computer at all.
- The pairing code is readable only on the computer. A phone that is not paired gets
  a pairing page and nothing else; guesses are throttled to ten a minute.
- **Rotate code** in the same panel signs out every paired phone. The code and its
  secret live in `data/lan.json` — delete that file with the app closed to reset
  pairing completely.
- The computer must stay awake with the app running.
- It is off by default. `CC_LAN=1` turns the companion on for that run, and
  `CC_LAN_PORT=9000` moves it to another port.

### How agents connect (no key juggling)

- **Agent CLIs — zero setup.** Claude Code, Codex, Gemini CLI, OpenCode, Cursor Agent,
  Aider and Qwen Code are found on `PATH` (plus common install folders) and reuse the
  login those tools already have. Nothing to paste.
- **Local runtimes — zero setup.** LM Studio, Ollama, Jan, llama.cpp, LocalAI, vLLM,
  GPT4All and Text Generation WebUI are probed on their usual ports. Runs on your
  hardware, no key and no cost.
- **Cloud platforms — one key covers many models.** OpenRouter, OpenAI, Anthropic,
  Google Gemini, Groq, DeepSeek, Mistral, Together AI, xAI Grok, Cerebras, Fireworks,
  Perplexity and the Freebuff API, plus *any* OpenAI-compatible endpoint you add with
  **Connect manually**. Keys already in your environment or in a `.env` file are picked
  up automatically; otherwise paste a key once under **Connect agents** and it is stored
  locally.
- **Something not on the list?** Under **Connect agents** you can add a **Custom CLI**
  (any agent command on your `PATH`, `{prompt}` marks where the prompt goes) or a custom
  OpenAI-compatible endpoint with its own base URL and model.

### Where your data lives

Everything stays on your machine:

| Platform | File |
| --- | --- |
| Windows | `%APPDATA%\AI Command Centre\data\state.json` |
| macOS | `~/Library/Application Support/AI Command Centre/data/state.json` |
| Linux | `~/.config/AI Command Centre/data/state.json` |

That file holds your integrations (including any keys you typed) and session
transcripts. **File → Open data folder** opens it. The local server binds to
`127.0.0.1` only and rejects cross-origin writes.

The same folder holds `lan.json`, which contains the paired-device secret and the
current pairing code (only written when the companion is on). The companion listens
on the local network but answers only devices that have paired, and the server itself
stays on `127.0.0.1`.

---

## Automatic updates

The **installed** build updates itself from this repository's GitHub releases:

- checks 8 seconds after launch, then every 6 hours, plus **Help → Check for updates…**
- downloads the new version in the background
- asks before restarting; sessions, history and keys are kept

The **portable** `.exe` cannot replace itself while running, so it never self-updates —
download the new file from the Releases page. The Linux **AppImage** updates itself
the same way. The **macOS** build only self-updates once it is signed with an Apple
Developer ID ([Code signing](#code-signing)); with the ad-hoc build, download the
new `.dmg`. The `.deb` has no self-updater, so reinstall the new file to upgrade.

---

## Build from source

Requires **Node.js 20.11+** and npm.

```bash
git clone https://github.com/AAR05/AIHQ.git
cd AIHQ
npm ci
npm run desktop        # opens the desktop window (starts its own local server)
```

Other commands:

| Command | What it does |
| --- | --- |
| `npm start` | Browser only — open http://127.0.0.1:7717 |
| `npm run dev` | Same, restarting on file changes |
| `npm run dist` | Builds (and signs) the Windows installer + portable `.exe` into `release/` |
| `npm run dist:store` | Builds the signed Microsoft Store `.appx` (tiles included) |
| `npm run store:assets` | Regenerates the Store tiles in `build/appx/` and the 300 px listing logo |
| `npm run store:shots` | Captures a clean 1440 × 900 Store screenshot from a running instance |
| `npm run dist:mac` | Builds the macOS `.dmg` + `.zip` (run this on a Mac) |
| `npm run dist:linux` | Builds the `.AppImage` + `.deb` (run this on Linux) |
| `npm run stress` | Fault-injection suite against a running instance |
| `npm run cert:new` | Creates/refreshes the local code-signing certificate |
| `node scripts/make-icon.mjs` | Regenerates `build/icon.ico` + `build/icon.png` and the home-screen icons |

`npm run desktop` and `npm start` work identically on all three platforms. The
packaging commands are platform-bound — Windows installers are signed with the
certificate on this PC and macOS packages need Apple's tooling — so build each on
its own OS, or let [the GitHub workflow](#publishing-a-release) do the Mac and Linux
half for you.

`npm run dist` writes into `release/` (gitignored):

- `AI-Command-Centre-Setup-<version>.exe` — NSIS installer
- `AI-Command-Centre-<version>-portable.exe` — single-file build
- `latest.yml` — the update feed the installed app reads
- `win-unpacked/AI Command Centre.exe` — raw unpacked app

---

## Publishing a release

Everything people download comes from the [Releases page](../../releases). A release is
a *tag* — a label like `v1.0.3` pinned to one commit — plus the `.exe` files attached to
it. You never create the tag by hand: `gh release create v1.0.3` makes it for you,
pointing at `main`.

**Step 1 — bump the version and build, on this PC** (the signing certificate is here):

```bash
# change "version" in package.json, e.g. 1.0.2 → 1.0.3
git commit -am "Release 1.0.3"
npm run dist          # a few minutes; writes and signs both .exe files into release/
```

**Step 2 — upload it**

```bash
gh release create v1.0.3 --target main \
  release/AI-Command-Centre-Setup-1.0.3.exe \
  release/AI-Command-Centre-1.0.3-portable.exe \
  release/latest.yml \
  release/AI-Command-Centre-Setup-1.0.3.exe.blockmap
```

That is the whole process. Installed apps read `latest.yml` (version + SHA-512), notice a
higher version than their own, and download the new `Setup.exe` in the background.

**Step 3 — macOS and Linux build themselves on GitHub.** Creating that tag also
starts *Actions → “macOS and Linux builds”*: one Mac runner and one Linux runner
install the project, build the `.dmg`, `.zip`, `.AppImage` and `.deb`, and attach
them to the same release. There is nothing to type — follow it with `gh run watch`
or the Actions tab, and the files appear on the Releases page a few minutes later.
That workflow needs no secrets, so it stays switched on (unlike the Windows one
below). It can also be started by hand from the Actions tab, giving it the tag of a
release that already exists.

**Why the automated workflow is switched off.** `.github/workflows/release.yml` would do
step 2 on its own whenever a `v*` tag is pushed: GitHub's servers clone the repo, build
and upload. Those servers do not have the signing key (`build/signing/selfsigned.pfx`,
deliberately kept off GitHub), so the build would be unsigned — worse for the SmartScreen
warning, and it would overwrite the signed files already attached to that release. To use
it later, add the `.pfx` as the secret `CSC_LINK` and its password as `CSC_KEY_PASSWORD`
under **Settings → Secrets and variables → Actions**, then run
`gh workflow enable Release`. Until then, publish from your PC with the two steps above.

## Microsoft Store

The Windows package can be published in the Microsoft Store, and it also
sideloads on its own. `npm run dist:store` builds it:

```bash
npm run dist:store      # → release/AI-Command-Centre-<version>-x64.appx
```

- Tiles, splash and the Store logo are generated from the app icon by
  `npm run store:assets` — nothing to draw by hand.
- The identity in `package.json` (`AIHQ.CommandCentre`, `CN=AIHQ`) is a local
  placeholder. A real submission replaces it with the identity Partner Center
  reserves for you, through `APPX_IDENTITY_NAME`, `APPX_PUBLISHER` and
  `APPX_PUBLISHER_DISPLAY_NAME` (see `store/README.md`).
- To sideload it on a machine, the signing certificate must be trusted there
  first; the store build is signed with the same certificate as the installers.
- **Submission checklist, listing copy, screenshots and privacy policy: [store/README.md](store/README.md).**

The Store version has no auto-updater — the Store updates it. The GitHub
installer keeps using `latest.yml` as before; the two are independent, so a
machine should have one or the other, not both.

## winget

The manifests in `winget/manifests/a/AAR05/AICommandCentre/<version>/` let Windows
users run `winget install AAR05.AICommandCentre`. They are generated from the
built installer, so it is one command per release:

```bash
# after `npm run dist` and uploading the release assets
node scripts/make-winget.mjs
```

That fills in the version, the download URL and the SHA-256 of the `.exe`. To
publish, copy the folder into a fork of `microsoft/winget-pkgs` at the same path
and open a pull request; the first one is reviewed by hand, later versions are
usually merged within a day.

## Code signing

`npm run dist` signs `AI Command Centre.exe` and the installer with
`build/signing/selfsigned.pfx` (gitignored, password in `password.txt` beside it;
`npm run cert:new` recreates it). Windows then shows the publisher `AIHQ` instead of
an unknown one, but a self-signed certificate cannot build SmartScreen reputation, so
the "Windows protected your PC" panel can still appear.

To remove that warning for good, sign with a CA-issued OV/EV code-signing certificate:
set `CSC_LINK` (path or base64 of the `.pfx`) and `CSC_KEY_PASSWORD`. The build prefers
them over the local certificate — no code change needed.

### macOS

The Mac builds from the workflow are **ad-hoc signed**: macOS runs them, but
Gatekeeper asks once at first launch. Removing that prompt needs a paid Apple
Developer account and notarisation. With one, add these repository secrets and set
`"notarize": true` in the `build.mac` block of `package.json`:

| Secret | What it is |
| --- | --- |
| `CSC_LINK` | base64 of your *Developer ID Application* `.p12` |
| `CSC_KEY_PASSWORD` | that `.p12`'s password |
| `APPLE_ID` | your Apple ID email |
| `APPLE_APP_SPECIFIC_PASSWORD` | an app-specific password from appleid.apple.com |
| `APPLE_TEAM_ID` | your 10-character team ID |

The same workflow then signs, notarises and staples the app before it is uploaded.

---

## Hosted build (Vercel)

The same repository deploys as a web app: `public/` is served statically and
`api/index.js` runs the hosted runtime (`server/cloud.js`), which is stateless — no
filesystem access, no child processes.

| Works hosted | Desktop only |
| --- | --- |
| Every cloud platform (OpenRouter, OpenAI, Anthropic, Gemini, Groq, DeepSeek, …) | Agent CLIs (Claude Code, Codex, …) |
| One key for many models; keys from Vercel env vars or pasted in the browser | Local runtimes (LM Studio, Ollama, …) |
| Side-by-side answers, streamed live | Session history on disk |

Deploy: **vercel.com/new → import `AAR05/AIHQ` → Deploy**. `vercel.json` already sets
the output directory, the `/api/*` rewrite and a 300 s function limit.

Hosted keys go in **Vercel → Settings → Environment Variables** (`OPENROUTER_API_KEY`,
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, …). A visitor can also paste a key under
**Connect agents**; it stays in that browser's `localStorage` and is sent only with
that visitor's own requests.

---

## Limits and troubleshooting

- **Windows is the build tested by hand.** The macOS (Apple silicon + Intel) and
  Linux (x64) packages are assembled by GitHub Actions and are not notarised, so
  both warn the first time the app is opened.
- **SmartScreen warning** — expected for a self-signed build; see [Code signing](#code-signing).
- **An agent shows as offline** — the CLI must be installed and logged in (`claude`,
  `codex`, … from a terminal), or the local runtime must be running and serving its API.
- **The app is local by design** — it drives CLIs, local runtimes and APIs from your
  machine. The hosted build keeps only the cloud half.
- **The phone is a remote, not a copy of the app** — it needs the desktop build running
  on the same network; iOS cannot execute the CLIs or local runtimes itself.
- **Hosted Stop** ends the whole stream for that send, because a hosted send is one request.
- **License:** the app ships under the terms in `build/eula.txt` (free to use,
  all rights reserved), and the source stays `UNLICENSED`. Points that need
  changing: the developer name, the support URL and the privacy policy if this
  is ever sold or run as a service.
