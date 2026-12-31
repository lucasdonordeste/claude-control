<div align="center">

# Claude Control

**The control panel for [Claude Code](https://www.anthropic.com/claude-code), right in your editor sidebar.**

Watch every live session and its subagent tree, get told the moment one needs you, find the config that is broken without saying so, read your token and cache analytics, and edit models, permissions, MCP servers, skills and hooks without opening a single JSON file.

[![Open VSX Version](https://img.shields.io/open-vsx/v/lucasdonordeste/claude-control?label=Open%20VSX)](https://open-vsx.org/extension/lucasdonordeste/claude-control)
[![Open VSX Downloads](https://img.shields.io/open-vsx/dt/lucasdonordeste/claude-control)](https://open-vsx.org/extension/lucasdonordeste/claude-control)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`no telemetry` · `no third parties` · `VS Code + Cursor` · `macOS · Windows · Linux`

<br />

<img src="https://raw.githubusercontent.com/lucasdonordeste/claude-control/main/media/panel.png" alt="Claude Control panel — Global scope with Config toggles plus Plugins, Skills, Agents, Commands, MCP servers and Hooks" width="360" />

<br />
<br />

### Agent Office — your agents, in 3D

<img src="https://raw.githubusercontent.com/lucasdonordeste/claude-control/main/media/mission.png" alt="Agent Office — a 3D office where each Claude Code session is a realistic person at a desk; one stands and waves while its question is answered from the panel beside it" width="720" />

Every live session is a person at a desk; its subagents pull up stools beside it; the one that needs you stands up and waves. Click someone to see what they are doing; Enter to resume.

<br />

### Plan usage, live in your status bar

![Claude plan usage in the status bar — session and weekly gauges filling and changing color](https://raw.githubusercontent.com/lucasdonordeste/claude-control/main/media/statusbar.gif)

Your **session (5h)** and **weekly (7d)** usage, each with its own gauge and color — green → amber → red as you consume. Auto-refreshes every 60s; click it to open the panel.

</div>

---

## Why Claude Control

Claude Code tells you almost nothing about itself. Sessions run in terminals you cannot see; a hook whose script you deleted fails in silence; a `settings.json` with a trailing comma is ignored whole; a skill defined twice quietly loses to the other copy; and the token accounting for every turn sits on your disk unread.

Claude Control reads all of it — from `~/.claude` and your project's `.claude/` — and puts it in one panel. Nothing leaves your machine.

- **It watches.** Every session on the machine, what each one is doing right now, and which one is stuck waiting for an answer.
- **It acts.** Resume, inspect or stop a session. Flip plugins. Install hooks. Move a leaked API key out of a config file.
- **It checks.** The failures Claude Code never reports, found before they cost you an afternoon.
- **It stays out of the way.** Native look that adapts to your theme, with a precise, instrument-panel aesthetic.

## Features

### 🏢 Agent Office — the whole team at a glance

Run **Claude Control: Open the Agent Office** (or the 🚀 in the panel's title bar) for a full-tab, game-like 3D office with everything running on the machine:

- **Every session is a person at a desk**: realistic, motion-captured people who type while it works, lean back when idle, and **stand up and wave when it needs you**. Subagents sit beside their session; when one starts, its session's person walks over to explain the task.
- **Answer from there** (**Q**): Claude's questions with their real options, or your own words. For sessions in tmux, permission requests and plans too.
- **Read and continue the conversation**: click a person to see what was said and send a message. Works for sessions in tmux or in a terminal of the same window; for the rest, one click opens the conversation.
- **Monitors show the real thing**: what each session is doing now, the last things it did, and its task progress.
- **An hourglass per desk** is the context used. **The wall** has the 5-hour and weekly limits and the actual time.
- **The whiteboard** (**B**) is every session's real tasks. **The bookshelf** (**M**) is Claude's memories, searchable; when a session reads or writes one, its person goes and takes that book.
- **Other squads next door**: Grok Build / Cursor and OpenCode sessions get their own offices, with their real activity, to-dos, questions and conversation. Hire, message and dismiss them from there too: OpenCode through its own local server, Cursor through its own commands (there, a message is copied for you to paste). Turn it off with `claudeControl.missionControl.otherAgents`.
- **A game room**: idle agents play four in a row and Reversi, chat on the sofa and lend a hand in other offices. Scripted, so it spends no tokens; real work always interrupts. Turn it off with `claudeControl.missionControl.gameRoom`.
- **MCP calls you can see**: the server's name and badge on the screen, and a courier who delivers its box to the desk.
- **This project or all of them**: one switch decides which sessions, squads and memories are shown.
- **Hire** (**C**) a new agent with a name, a folder, a first task and its permissions; **dismiss** one, which ends the real session after a confirmation and keeps the conversation; **rename** anyone; **arrange** the desks (**O**); adopt **pets**.
- **In English or Portuguese**: set `claudeControl.language`, or let it follow the editor.
- **Day and night** (**N**), **live image tuning** (**G**), reduced-motion and low-power modes. Rendered only while visible, bundled locally: no network.

### 📡 Live — every session, everywhere

The tab that makes the rest make sense. Claude Code keeps a registry of running sessions, so this is not a guess:

- **Every session on the machine**, grouped by project, with the open one first — including sessions in terminals outside your editor.
- **What it's doing this second** — "editing `main.js`", "running `npm test`", "delegating to a subagent" — with its live to-do list and progress.
- **The subagent tree**, nested by real parentage, each agent showing its type, task, tokens and whether it is still running.
- **"Waiting for you"** — a session blocked on a question is highlighted, flagged on the tab and in the status bar, and can raise a notification. It is the one thing you genuinely cannot see from another window.
- **Background agents** (`claude --bg`): their state, what they are doing, and — when one is blocked — what it needs and the reply it suggests. Attach, logs, stop, restart or remove in one click, and get notified the moment one stops to ask.
- **Actions**: resume in a terminal at the right directory — or attach to the live pane when the session runs in tmux — open it on claude.ai when Remote Control is on, open the transcript or the folder, or stop a stuck session.

### 📊 Metrics — where your plan actually goes

- **Session (5h)** and **weekly (7d)** usage, the same numbers as `/usage`, with a trend sparkline.
- **Burn rate**: how fast the window is filling and when it runs out — or that it resets before it can.
- **Tokens by day, project and model**, counted from your own transcripts.
- **Which tools it reached for, and how often they failed** — a tool erroring one
  call in ten is a broken setup nothing else tells you about.
- **When you actually work** — a 24-hour histogram of your turns.
- **Cache efficiency** — the share of each prompt replayed from cache rather than re-sent. It is the number that decides what a long session costs, and nothing else surfaces it.
- No monetary estimate, on purpose: prices change, and a stale table would print confident wrong numbers.

### 🔎 Prompt search — everything you have ever asked

Claude Code records every prompt you send, across every project. **Claude Control: Search prompt history** searches all of it — ranked by where the term falls, whole-word hits and recency — then resumes that session, copies the prompt, or opens its transcript. Every other search in this ecosystem stops at one conversation.

### 🩺 Doctor — the failures nothing reports

- **Secrets in plain text** across `settings.json`, `~/.claude.json`, project settings and `.mcp.json` — masked, with one click to move them to a `${VAR}` reference (file backed up, export line copied to your clipboard).
- **Broken hooks** — a script that is missing or not executable, ignoring the ones deliberately guarded with `[ -x … ]`.
- **Invalid JSON**, which makes Claude Code discard an entire config file without a word.
- **Settings Claude Code silently ignores** — modes a project may not set, `env` a project may not change, keys that no longer do anything, malformed rules.
- **MCP servers that need to sign in again**, and **skills/agents/commands shadowed** by a duplicate name.
- **Disk usage** per cache directory, with guarded cleanup and an archive that moves old transcripts aside rather than deleting them.

### ⚙️ Configure without the JSON

| | |
|---|---|
| 🧠 **Claude Code** | Set the **model** (labelled from Claude Code's own catalog), **per-model reasoning effort** and **startup permission mode**; switch **idle compaction**, **claude.ai sync** and **git attribution**; edit the **allow / ask / deny** rules and **environment variables**, validated before they're written. |
| ⚡ **Hooks** | Every 2.x event, plus a **library of six ready-made hooks** — protect secret files, keep writes inside the project, format after each edit, audit shell commands, run tests before finishing, log session starts — installed as real scripts you can read and edit. |
| 🧩 **Plugins** | Enable/disable with a switch and **install new ones** from your marketplace. Written safely, with a backup. |
| ✨ **Skills · Agents · Commands** | Browse everything from your plugins and your own, see **which plugin each came from**, and scaffold new ones with current frontmatter. |
| 🔌 **MCP servers** | See every configured server (from both `settings.json` and `~/.claude.json`) and **add popular ones** from a curated list. |
| 🔔 **Notifications** | Toggle Claude Code **sound** and **desktop notifications** — and install the hooks in one click if you don't have them. |
| 📁 **Project scope** | `CLAUDE.md`, project `settings.json`, `commands/`, `skills/`, `agents/` and `.mcp.json` for the open folder. |

## Compatibility

- **Editors:** Visual Studio Code and Cursor (any VS Code 1.75+ compatible editor).
- **Platforms:** macOS, Windows and Linux. Paths are resolved per-OS; everything reads from your local `~/.claude` and workspace.
- **Language:** the UI defaults to **English**, with **Portuguese (pt-br)** auto-selected when your editor's display language is Portuguese.

## Install

**Cursor** — open **Extensions**, search for **"Claude Control"**, and install. (Cursor uses the Open VSX registry, where this extension is published.) Or grab it from the [Open VSX page](https://open-vsx.org/extension/lucasdonordeste/claude-control).

**VS Code** — install **Claude Control Panel** from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=lucasdonordeste.claude-control-panel) (the same extension; the Marketplace reserves the shorter name). Or download `claude-control.vsix` from [Releases](https://github.com/lucasdonordeste/claude-control/releases) and run **"Extensions: Install from VSIX…"**.

Then **reload the window** and click the **sliders icon** in the Activity Bar.

## Privacy

Claude Control runs **on your machine** and has **no telemetry and no third parties**.

It makes exactly **two** network requests, both to Anthropic, both switchable off:

- **The plan-usage gauge** reads the **existing local Claude Code token** (from `~/.claude/.credentials.json` or the macOS Keychain) and calls **Anthropic's own usage API** — exactly what `/usage` already does. Results are cached in a temporary file shared with Claude Code's own statusline, so we rarely call it at all. The token is never logged, stored, or sent anywhere else. Off via `claudeControl.planUsage.enabled`.
- **The status banner** fetches the **public status page** (`status.claude.com`) every five minutes to tell you when Claude Code or the API is degraded. It is an anonymous `GET`: no token, no cookie, no query string, no identifying header — the same request your browser makes when you open that page, carrying nothing about you or your machine. Off via `claudeControl.status.enabled`, and then it is never requested at all.

Neither is telemetry: nothing is ever reported *about* you, to us or to anyone. We have no server.

If you use Grok Build, Cursor or OpenCode, the Agent Office also reads their local session files, read-only and only while it is open. Nothing is sent to them until you hire, message or dismiss someone; for OpenCode that starts its own server on 127.0.0.1, password-protected, until the window closes. With "only this project" on, the conversations of other projects are not read. Off via `claudeControl.missionControl.otherAgents`.

Everything else — sessions, subagents, metrics, health checks — is computed by reading your local files. **Transcripts are never uploaded and never leave the machine**, and the Doctor's secret scanner only ever displays a masked value (`pk_4••••552G`); the full credential is written nowhere except back into your own config or your clipboard, and only when you ask for it.

## Requirements

[Claude Code](https://www.anthropic.com/claude-code) installed, with its configuration in `~/.claude`. The panel reads whatever is there; nothing else to set up.

## Good to know

- **Most config changes** — plugins, model, effort, permissions, hooks — take effect when you **restart your Claude Code session** (the panel reminds you). A `.bak` backup is written before every change.
- **Sound / notification toggles** rely on hook scripts installed from here, because those are what read the on/off flags. If yours came from somewhere else the panel says so in Doctor rather than showing switches that do nothing.
- **The live usage gauge** uses the same Claude.ai login token that powers `/usage`. If you authenticate only with an API key the gauge stays empty — everything else still works.
- **Live sessions** need Claude Code 2.1 or newer — that is when the session registry arrived. Everything else works on older versions.
- **Stopping a session** sends SIGTERM, so Claude Code flushes its transcript and cleans up. Anything it had not yet written is lost — hence the confirmation.
- **The first Metrics load** parses your transcripts once (about a second for ~100 sessions); after that results are cached per file and only what changed is re-read.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). It's a small, no-build plain-JS extension: `npm install`, then press **F5** to launch an Extension Development Host. `npm test` runs the unit tests and `npm run lint` the linter.

The data layer lives in `src/` — one focused module per concern (`registry`, `session`, `agents`, `metrics`, `doctor`, `config`, `hooklib`, `actions`, `guests`), all pure enough to test without VS Code. The webview is four plain scripts in `media/`, loaded in order: `icons` → `ui` → `views` → `main`. The Agent Office is `media/mission-layout.js` (pure, unit-tested), `media/mission-people.js` (the characters), `media/mission-play.js` (the game and the dialogues, pure) and `media/mission.js` (the three.js scene); three.js itself is a vendored bundle rebuilt with `npm run vendor:three`.

## License

[MIT](LICENSE) © Lucas do Nordeste
