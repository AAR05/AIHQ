# Privacy policy — AI Command Centre

Last updated: 30 November 2026

AI Command Centre is a desktop app that sends one prompt to several AI tools and
shows their answers side by side. It is built so that nothing leaves your
computer unless you connect a service that lives on the internet.

## What the app stores, and where

Everything is kept on the machine you installed it on, in the app's own data
folder (`%APPDATA%\AI Command Centre\data` on Windows,
`~/Library/Application Support/AI Command Centre/data` on macOS,
`~/.config/AI Command Centre/data` on Linux):

- **Session history** — the prompts you send and the answers that come back.
- **Connections** — which agents and platforms you enabled, including any API
  key you typed in, or a reference to an environment variable that holds one.
- **Layout** — theme, tile order and sizes, and which panels are open.

There is no account and no sign-in. The developer runs no server that receives
this data, and does not collect analytics, telemetry, crash reports or
identifiers.

## What leaves your computer

Only the requests needed to answer the prompt you just sent, sent straight from
your machine to the provider you chose:

- **Cloud AI platforms** (OpenRouter, OpenAI, Anthropic, Google, Groq, and any
  other endpoint you add) receive your prompt and their own API key. Their
  privacy policy governs what they do with it.
- **Local runtimes** (LM Studio, Ollama, and similar) run on your own hardware,
  so nothing leaves the machine.
- **Agent CLIs** (Claude Code, Codex, …) run locally and talk to their own
  services under their own terms.
- **Update checks** fetch the release feed from GitHub
  (`github.com/AAR05/AIHQ`), which sees your IP address as any download does.

Nothing else is uploaded. The app's local web interface listens on
`127.0.0.1` only and refuses cross-origin writes.

## The optional phone companion

If you start the app with `CC_LAN=1`, it opens a port on your local network so a
paired iPhone or iPad on the same Wi-Fi can drive the same board. Pairing is by
a six-digit code shown on the computer; unpaired devices see only the pairing
page. The companion is off unless you turn it on, and it never talks to the
internet on its own.

## Deleting your data

Delete the data folder above (or use **File → Open data folder**), or uninstall
the app — the installer leaves the folder alone on purpose so a reinstall keeps
your history. Deleting the folder removes everything the app ever stored.

## Children

The app is a general-purpose developer tool and is not directed at children.

## Changes and contact

Changes to this policy are made in this file in the repository, so its history
is the record. Questions: open an issue at
<https://github.com/AAR05/AIHQ/issues>.
