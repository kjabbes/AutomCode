# AutomCode

A coding agent for VS Code that runs against your own LLM server. It can read your code, plan changes, edit files and run commands. Every step waits for your approval unless you switch it to Auto.

**Status: Phase 3b of 5.** The agent works: pinning (also by drag and drop), the 8 tools, diffs with Apply and Undo, Manual or Auto with a command policy, and several LLM servers with a model per mode. The chat sits in the Secondary Side Bar or the Primary Side Bar, as you choose. So far it has been tested against a mock server; tests with real models come next. Transcripts and the context line follow in Phase 4 (see [ARCHITECTURE.md](ARCHITECTURE.md#22-phases-and-acceptance)). There is no packaged release yet.

<img width="699" height="556" alt="image" src="https://github.com/user-attachments/assets/f9d67739-961e-44b7-b7f4-99f3a8cf24d9" />

## Privacy
- **No telemetry.** AutomCode contains no analytics, crash reporting, update checks or cloud fallback. There is no telemetry code at all, so there is nothing to switch off.
- **Network guard.** Every request goes through one guarded function.
  - localhost is always allowed.
  - LAN hosts are allowed only when you set them up as a server or add them to an allowlist.
  - Public hosts are allowed the same way, and only over HTTPS. While one is in use, the header shows a permanent "Remote" marker.
  - Everything else is blocked.
- **Isolated chat view.** The webview has no network access at all: no CDNs, no web fonts, no remote scripts.
- **Secrets stay out.** `.env` files, keys and certificates reach the model only after you say yes. Values that look like keys or passwords are masked in everything the model sees: file contents, search hits and command output. The session transcript (Phase 4) is masked the same way.

## Features
Available now:
- **Servers.** Ollama, LM Studio, llama.cpp, vLLM and other OpenAI-compatible or Anthropic-Messages-compatible servers. Servers on this PC are found automatically, and any other server takes one settings entry. Models that would run in a provider's cloud are hidden and refused.
- **A model per mode.** Several servers can be connected at once, and each mode can use its own model, for example a large model for plans and a fast one for building. The header always shows which server and model answer.
- **Chat.** A calm chat in light and dark with three modes: Ask, Plan and Build. Replies stream in and can be stopped at any time. It sits on the right, in the Secondary Side Bar, or on the left (see [The chat on the right or the left](#the-chat-on-the-right-or-the-left)).
- **Focus.** Drag files and folders onto the Focus view under the chat, or pin them with `@` or with **Add to Chat** in the Explorer or an editor tab. The model gets a tree of each pinned folder and works inside the focus. Anything outside it needs your OK.
- **Tools.** The model reads, lists and searches files, asks you questions, edits, creates and deletes files, and runs commands. Each step shows as one quiet row you can open.
- **Changes.** Every edit shows a diff preview with Apply and Reject, and can be opened in VS Code's diff editor. Each applied change can be undone, step by step.
- **Manual or Auto.** Manual asks before every edit, delete and command. Auto applies edits inside the focus and runs safe commands such as `npm test` or `git status` by itself. `git push`, installs, changes outside the focus, network and system commands always ask.
- **Plans.** A plan written in Plan mode ends with a "Build this plan" card.

Planned:
- **Records (Phase 4).** Each session is written to a Markdown transcript, and a handoff document can be generated for the next session.

## The chat on the right or the left
The chat opens in the **Secondary Side Bar** on the right, so the Explorer keeps its place on the left. The AutomCode icon in the Activity Bar opens it there. The side bar on the left then shows a short note with **Open Chat** and **Move Chat Here**. **Ctrl+Alt+B** (**Cmd+Alt+B** on macOS) shows and hides the Secondary Side Bar, and **AutomCode: Open Chat** brings the chat up from anywhere.

To have the chat on the left, click **Move Chat Here**, click the side bar button in the chat's title bar, or run **AutomCode: Move Chat to Primary Side Bar**. The icon then opens the chat on the left, and the same title bar button moves it back. All three set `automcode.location`.

## Drag and drop
- **Onto the Focus view**, under the chat: drop files and folders from the Explorer, from editor tabs or from your file manager. This always works. Click a pin to open it, and use × or Delete to unpin it.
- **Onto the chat:** hold **Shift** while you drop files or folders from the Explorer or an editor tab. VS Code passes a drag to a chat view only while Shift is held. Since VS Code 1.140 there are reports that on Windows and Linux even that may not work, and chat views in other extensions have the same limit. If nothing happens, drop onto the Focus view instead.
- The chat pins only what is inside the workspace. To pin files from elsewhere, drop them on the Focus view or use **Add to Chat**.

## Use your own server
Servers on this PC are found automatically: Ollama (11434), LM Studio (1234) and llama.cpp (9931, 8080).

For any other server, add one entry to your user settings: the URL from the server's docs, and the model.

```jsonc
"automcode.servers": [
  { "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
]
```

You can also run **AutomCode: Add LLM Server**. It asks for the URL, checks the server, offers its models and writes the entry for you.
- **API key:** if the server needs one, AutomCode asks for it. The key is kept in VS Code's secret storage, never in the settings.
- **Nothing else to set:** a configured server needs no other setting.
- **Only listed servers:** once the list has an entry, AutomCode stops searching this PC and uses only the listed servers. Add LLM Server copies the servers it found into the list first.
- **Safety:** `automcode.servers` is a user setting, so a workspace can't add servers, and public hosts must use https.
- **More servers** go into the same list. `automcode.models` chooses a model per mode, for example `{ "plan": "gpu" }` to plan with the server named `gpu`.

Section 8 of [ARCHITECTURE.md](ARCHITECTURE.md#8-llm-providers-and-discovery) explains what AutomCode reads from the URL, how servers are named and how a model is chosen.

## Try it from source
You need Node.js 20 or later and VS Code 1.106 or later.

1. Clone the repository and run `npm install` in it.
2. Open the folder in VS Code and press **F5** to start **Run AutomCode (mock server)**. It builds the extension, starts a small test server on `127.0.0.1:11434` and opens a second VS Code window. AutomCode sits in that window's Secondary Side Bar. If it is hidden, click the AutomCode icon in the Activity Bar or press **Ctrl+Alt+B**.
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

6. To try several servers, start **Run AutomCode (two mock servers)** instead. A second test server starts on port 1234 with the models `big-coder:30b` and `mock-planner:14b`, and AutomCode finds both. Set `"automcode.models": { "plan": "mock-planner:14b" }` in the test window's workspace settings: Plan replies then come from the second server, and the header shows it.

To use a real server, choose **Run AutomCode** and set it up as described in [Use your own server](#use-your-own-server).

If Ollama is already running on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm test` runs the unit and integration tests, the network-call scan and the colour contrast check.

## Documents
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.

## License
[MIT](LICENSE)
