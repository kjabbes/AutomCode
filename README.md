# AutomCode

A coding agent for VS Code that runs against your own LLM server: on your PC, on your network, or one you reach over HTTPS. It reads your code, plans changes, edits files and runs commands, and every step waits for your OK unless you turn on Auto. It works with any chat model: a model without native tool calls gets the tools in text form, and a small context gets a smaller prompt.

**Status: version 0.6.0.** Everything below works and is covered by about 450 tests against a mock server; tests with real models come next. There is no release to download yet: you build the `.vsix` yourself (see [Install](#install)). [GUIDE.md](GUIDE.md) is the how-to for every feature.

<img width="1204" height="676" alt="image" src="https://github.com/user-attachments/assets/a483119f-08f9-4a65-a8ea-831d22787cc2" />

## Privacy
- **No telemetry.** AutomCode contains no analytics, crash reporting, update checks or cloud fallback. There is no telemetry code at all, so there is nothing to switch off.
- **Network guard.** Every request goes through one guarded function.
  - localhost is always allowed.
  - LAN hosts are allowed only when you set them up as a server or add them to an allowlist.
  - Public hosts are allowed the same way, and only over HTTPS. While one is in use, the header shows a permanent "Remote" marker.
  - The one exception is a link you pass on in the chat (a web page, a text document or an API description): AutomCode asks for each new host with a card that shows the full link, and then makes one GET request to it. Redirects must stay on that host.
  - Everything else is blocked.
- **Isolated chat view.** The webview has no network access at all: no CDNs, no web fonts, no remote scripts.
- **Secrets stay out.** `.env` files, keys and certificates reach the model only after you say yes. Values that look like keys or passwords are masked in everything the model sees: file contents, search hits and command output. Transcripts and handoff documents are masked the same way.

## Features
Available now:
- **Servers.** Ollama, LM Studio, llama.cpp, vLLM and other OpenAI-compatible or Anthropic-Messages-compatible servers. Servers on this PC are found automatically, and any other server takes one settings entry. Models that would run in a provider's cloud are hidden and refused.
- **A model per mode.** Several servers can be connected at once, and each mode can use its own model, for example a large model for plans and a fast one for building. The header always shows which server and model answer.
- **Chat.** A calm chat in light and dark with four modes: Ask, Plan, Build and Diag. Replies stream in and can be stopped at any time. It sits on the right, in the Secondary Side Bar, or on the left (see [The chat on the right or the left](#the-chat-on-the-right-or-the-left)).
- **Focus.** Drag files and folders onto the Focus view under the chat, or pin them with `@` or with **Add to Chat** in the Explorer or an editor tab. The model gets a tree of each pinned folder and works inside the focus. Anything outside it needs your OK.
- **Any model.** Every model gets the tools. A model without native tool calls writes them in text, and AutomCode reads the usual shapes (a `tool` or `json` block, `<tool_call>`, plain JSON). Chat templates without a system role, thinking models and servers that only answer in one piece work too. The context size comes from the server where it says so (Ollama, LM Studio, llama.cpp, vLLM), or from the error when a prompt was too long.
- **Small contexts.** Pinned files, `AUTOMCODE.md`, links and skills share a budget that grows with the model's context, and long tool results are cut where the model can read on.
- **Tools.** The model reads, lists and searches files, asks you questions, edits, creates and deletes files, and runs commands. Each step shows as one quiet row you can open.
- **Changes.** Every edit shows a diff preview with Apply and Reject, and can be opened in VS Code's diff editor. Each applied change can be undone, step by step.
- **Manual or Auto.** The Ⓐ button next to Send switches between them; every new chat starts in Manual. Manual asks before every edit, delete and command. Auto applies edits inside the focus and runs safe commands such as `git status` by itself. Build and test commands such as `npm test` ask unless you list them in `automcode.auto.safeCommands`, because they run the project's own code. `git push`, installs, changes outside the focus, network and system commands always ask.
- **Plans.** A plan written in Plan mode ends with a "Build this plan" card.
- **Skills.** Agent Skills: a folder with a `SKILL.md` per skill. Set the folder in `automcode.skills.folder` and turn the Skills switch on in the chat (it starts off). The model then picks the skills that fit each message, and `@` picks one for the whole chat. This works with every model, also one without tool calls. Scripts in a skill are never run.
- **Diag.** Finds problems in code, such as harmful security issues and overengineering, and helps find the cause of a fault in a running system. Diag only reads, and runs a fixed list of read-only commands. For a remote system it writes a script for you to run, and you paste the output back.
- **Links.** Paste a link to a web page, a Markdown or text document, or an API description (an OpenAPI or Swagger JSON file) into the chat. AutomCode asks once for each new host, reads the link with one GET request, and then answers from it: a page in parts, by section or by search; an API's endpoints, parameters, bodies, responses and schemas. It never calls an API itself. What you read stays in the chat until New chat. YAML files, PDFs and images aren't read; for a PDF, copy the text you need into the chat. A page built with JavaScript shows little, because AutomCode doesn't run scripts.
- **Transcripts.** Each chat is written to a Markdown file as it goes: the conversation, every tool step, your decisions, a table of the changes with their checkpoints, and the errors. They go to `.automcode/transcripts/` in the workspace folder, or to a folder you choose with `automcode.transcripts.folder`. A new `.automcode/` folder gets its own `.gitignore`, so git leaves it out.
- **Handoff.** The Handoff button or `/handoff` writes a document for the next session: the goal, the approved plan, what was done, the decisions, the open points and suggested next steps. Only the short "Architecture and approach" paragraph comes from the model. **Use as Context** in the document's title bar starts a new chat with it pinned.
- **Context line.** A thin line above the composer shows how full the model's context is, counted with the server's own numbers once it reports them. From 70 % a **Compact** link appears; `/compact` does the same. Compacting replaces the older turns with a summary for the model, and the chat and the transcript keep everything. From 85 % AutomCode compacts by itself; in one long request it shortens the older tool results instead.

## Install
You need VS Code 1.106 or later, and Node.js 22 or later to build the package.

```sh
git clone https://github.com/kjabbes/AutomCode.git
cd AutomCode
npm install
npm run package
```

Then install `automcode-0.6.0.vsix`: in the Extensions view, click **…** › **Install from VSIX…**, or run `code --install-extension automcode-0.6.0.vsix`. If you have 0.5.0 or earlier, uninstall it first: the extension ID changed to `visualgate.automcode`. [GUIDE.md](GUIDE.md) covers connecting a server, the modes, Manual and Auto, the records and troubleshooting.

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
You need Node.js 22 or later and VS Code 1.106 or later.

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
   | `run npm test` | Runs the command. In Auto it asks first, since it runs the project's own code; `run git push` asks too. |
   | `list`, `search <text>` | Lists the files, or searches the code. |
   | `ask` | Asks you a question with two options. |
   | `outside`, `secret` | Tries to read a file outside the focus, or `.env`. |
   | `badjson`, `loop`, `announce` | Sends a broken call, repeats a call, or only promises work, to try the guards. |

   Edits and deletes need Build mode. Commands run in Build, or in Diag when they are on Diag's read-only list (for example `run node --version`). The model `mock-notools:1b` has no tool support, so you can see how such a model gets the tools in text form.

6. To try the records, look at `.automcode/transcripts/` in the project after the first message, or click the transcript button in the header. After three messages, `/compact` summarises the first one (the test server sends a fixed summary), and `/handoff` writes and opens a handoff document. Type `/` in the composer for the list of commands.

7. To try several servers, start **Run AutomCode (two mock servers)** instead. A second test server starts on port 1234 with the models `big-coder:30b` and `mock-planner:14b`, and AutomCode finds both. Set `"automcode.models": { "plan": "mock-planner:14b" }` in the test window's workspace settings: Plan replies then come from the second server, and the header shows it.

To use a real server, choose **Run AutomCode** and set it up as described in [Use your own server](#use-your-own-server).

If Ollama is already running on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm test` runs the unit and integration tests, the network-call scan and the colour contrast check.

## Documents
- [GUIDE.md](GUIDE.md): installing AutomCode, and a how-to for every feature.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.

## License
[MIT](LICENSE)
