# AutomCode

A coding agent for VS Code that runs against your own LLM server. It can read your code, plan changes, edit files and run commands. Every step waits for your approval unless you switch it to Auto.

**Status: Phase 3 of 5.** The agent works: pinning, the 8 tools, diffs with Apply and Undo, and Manual or Auto with a command policy. So far it has been tested against a mock server; tests with real models come next. Transcripts and the context line follow in Phase 4 (see [ARCHITECTURE.md](ARCHITECTURE.md#22-phases-and-acceptance)). There is no packaged release yet.

## Privacy
- **No telemetry.** AutomCode contains no analytics, crash reporting, update checks or cloud fallback. There is no telemetry code at all, so there is nothing to switch off.
- **Network guard.** Every request goes through one guarded function.
  - localhost is always allowed.
  - LAN hosts are allowed only after you add them to an allowlist.
  - Public hosts are allowed only when allowlisted and over HTTPS. While one is in use, the header shows a permanent "Remote" marker.
  - Everything else is blocked.
- **Isolated chat view.** The webview has no network access at all: no CDNs, no web fonts, no remote scripts.
- **Secrets stay out.** `.env` files, keys and certificates reach the model only after you say yes. Values that look like keys or passwords are masked in everything the model sees: file contents, search hits and command output. The session transcript (Phase 4) is masked the same way.

## Features
Available now:
- **Servers.** Ollama, LM Studio, llama.cpp and other OpenAI-compatible or Anthropic-Messages-compatible servers, found automatically on startup. Models that would run in a provider's cloud are hidden and refused.
- **Chat.** A calm sidebar chat in light and dark with three modes: Ask, Plan and Build. Replies stream in and can be stopped at any time.
- **Focus.** Pin files and folders with `@`, or with **Add to Chat** in the Explorer or an editor tab. The model gets a tree of each pinned folder and works inside the focus. Anything outside it needs your OK.
- **Tools.** The model reads, lists and searches files, asks you questions, edits, creates and deletes files, and runs commands. Each step shows as one quiet row you can open.
- **Changes.** Every edit shows a diff preview with Apply and Reject, and can be opened in VS Code's diff editor. Each applied change can be undone, step by step.
- **Manual or Auto.** Manual asks before every edit, delete and command. Auto applies edits inside the focus and runs safe commands such as `npm test` or `git status` by itself. `git push`, installs, changes outside the focus, network and system commands always ask.
- **Plans.** A plan written in Plan mode ends with a "Build this plan" card.

Planned:
- **Several servers (Phase 3b).** A model per job, for example a large model for plans and a fast one for building.
- **Records (Phase 4).** Each session is written to a Markdown transcript, and a handoff document can be generated for the next session.

## Try it from source
You need Node.js 20 or later and VS Code 1.95 or later.

1. Clone the repository and run `npm install` in it.
2. Open the folder in VS Code and press **F5** to start **Run AutomCode (mock server)**. It builds the extension, starts a small test server on `127.0.0.1:11434` and opens a second VS Code window. AutomCode sits in that window's activity bar.
3. In that window, open a small project to try things on (**File › Open Folder**). Without a folder, or in a workspace you haven't trusted, AutomCode only chats.
4. Chat with the test server. Put one of these words in a message to try other cases:

   | Word | What happens |
   |---|---|
   | `slow` | The reply streams slowly, so you can try Stop. |
   | `think` | The reply starts with a hidden thinking block. |
   | `fail` | The connection drops halfway through. |
   | `error` | The server answers HTTP 500. |
   | `flaky` | The first try fails and Retry works. |
   | `stall` | One word arrives, then nothing until `automcode.timeoutSec` runs out. |

5. To try the agent, write one instruction per line. The test server then calls the tools the way a real model would:

   | Line | What the test server does |
   |---|---|
   | `read src/app.ts` | Reads the file. |
   | `edit src/app.ts` | Reads the file, then adds a comment to its first line: try Apply, Open diff and Undo. |
   | `create notes.md`, `delete notes.md` | Creates a new file, or deletes one. |
   | `run npm test` | Runs the command. In Auto it runs by itself; `run git push` still asks. |
   | `list`, `search <text>` | Lists the files, or searches the code. |
   | `ask` | Asks you a question with two options. |
   | `outside`, `secret` | Tries to read a file outside the focus, or `.env`. |
   | `badjson`, `loop`, `announce` | Sends a broken call, repeats a call, or only promises work, to try the guards. |

   Edits, deletes and commands need Build mode. The model `mock-notools:1b` has no tool support, so you can see how AutomCode chats with such a model.

To use a real server, choose **Run AutomCode** instead. AutomCode probes Ollama (11434), LM Studio (1234) and llama.cpp (9931, 8080) on this PC. For a server elsewhere, set `automcode.server.url` and add the host to `automcode.network.allowedHosts`. Both are user settings: a workspace can't change them. If the server needs a key, run **AutomCode: Set API Key**. The key is kept in VS Code's secret storage.

If Ollama is already running on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm test` runs the unit and integration tests, the network-call scan and the colour contrast check.

## Documents
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.

## License
[MIT](LICENSE)
