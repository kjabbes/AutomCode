# AutomCode

A coding agent for VS Code that runs against your own LLM server. It can read your code, plan changes, edit files and run commands. Every step waits for your approval unless you switch it to Auto.

**Status: Phase 2 of 5.** The sidebar chat works. It finds a local server, streams replies, and has Stop, Retry and the three modes. File tools, diffs, Auto mode and transcripts come in Phases 3 and 4 (see [ARCHITECTURE.md](ARCHITECTURE.md#22-phases-and-acceptance)). There is no packaged release yet.

## Privacy
- **No telemetry.** AutomCode contains no analytics, crash reporting, update checks or cloud fallback. There is no telemetry code at all, so there is nothing to switch off.
- **Network guard.** Every request goes through one guarded function.
  - localhost is always allowed.
  - LAN hosts are allowed only after you add them to an allowlist.
  - Public hosts are allowed only when allowlisted and over HTTPS. While one is in use, the header shows a permanent "Remote" marker.
  - Everything else is blocked.
- **Isolated chat view.** The webview has no network access at all: no CDNs, no web fonts, no remote scripts.
- **Secrets stay out.** `.env` files and anything that looks like a key or password are masked before they reach the model or the session transcript. The filter arrives with file access in Phase 3; until then, the model only sees what you type.

## Features
Available now:
- **Servers.** Ollama, LM Studio, llama.cpp and other OpenAI-compatible or Anthropic-Messages-compatible servers, found automatically on startup. Models that would run in a provider's cloud are hidden and refused.
- **Chat.** A calm sidebar chat in light and dark with three modes: Ask, Plan and Build. Replies stream in and can be stopped at any time.

Planned:
- **Focus (Phase 3).** Pin files and folders as the focus. Work stays inside it.
- **Changes (Phase 3).** Review every change in a real diff, apply or reject it, and undo any step.
- **Records (Phase 4).** Each session is written to a Markdown transcript, and a handoff document can be generated for the next session.

## Try it from source
You need Node.js 20 or later and VS Code 1.95 or later.

1. Clone the repository and run `npm install` in it.
2. Open the folder in VS Code and press **F5** to start **Run AutomCode (mock server)**. It builds the extension, starts a small test server on `127.0.0.1:11434` and opens a second VS Code window. AutomCode sits in that window's activity bar.
3. Chat with the test server. Put one of these words in a message to try other cases:

   | Word | What happens |
   |---|---|
   | `slow` | The reply streams slowly, so you can try Stop. |
   | `think` | The reply starts with a hidden thinking block. |
   | `fail` | The connection drops halfway through. |
   | `error` | The server answers HTTP 500. |
   | `flaky` | The first try fails and Retry works. |
   | `stall` | One word arrives, then nothing until `automcode.timeoutSec` runs out. |

To use a real server, choose **Run AutomCode** instead. AutomCode probes Ollama (11434), LM Studio (1234) and llama.cpp (9931, 8080) on this PC. For a server elsewhere, set `automcode.server.url` and add the host to `automcode.network.allowedHosts`. Both are user settings: a workspace can't change them. If the server needs a key, run **AutomCode: Set API Key**. The key is kept in VS Code's secret storage.

If Ollama is already running on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm test` runs the unit and integration tests, the network-call scan and the colour contrast check.

## Documents
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.

## License
[MIT](LICENSE)
