# AutomCode

A coding agent for VS Code that runs against your own LLM server. It can read your code, plan changes, edit files and run commands. Every step waits for your approval unless you switch it to Auto.

**Status: Phase 1, design only.** There is no code yet. This repository holds the research and the architecture. The extension follows in four more phases (see [ARCHITECTURE.md](ARCHITECTURE.md#22-phases-and-acceptance)).

## Privacy
- **No telemetry.** AutomCode contains no analytics, crash reporting, update checks or cloud fallback. There is no telemetry code at all, so there is nothing to switch off.
- **Network guard.** Every request goes through one guarded function.
  - localhost is always allowed.
  - LAN hosts are allowed only after you add them to an allowlist.
  - Public hosts are allowed only when allowlisted and over HTTPS. While one is in use, the header shows a permanent "Remote" marker.
  - Everything else is blocked.
- **Isolated chat view.** The webview has no network access at all: no CDNs, no web fonts, no remote scripts.
- **Secrets stay out.** `.env` files and anything that looks like a key or password are masked before they reach the model or the session transcript.

## Planned features
- **Servers.** Ollama, LM Studio, llama.cpp and other OpenAI-compatible or Anthropic-Messages-compatible servers, found automatically on startup.
- **Chat.** A calm sidebar chat with three modes: Ask, Plan and Build.
- **Focus.** Pin files and folders as the focus. Work stays inside it.
- **Changes.** Review every change in a real diff, apply or reject it, and undo any step.
- **Records.** Each session is written to a Markdown transcript, and a handoff document can be generated for the next session.

## Documents
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.

## License
[MIT](LICENSE)
