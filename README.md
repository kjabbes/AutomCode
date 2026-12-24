# AutomCode

A coding agent for VS Code that runs against your own LLM server: on your PC, on your network, or one you reach over HTTPS. It reads your code, plans changes, edits files and runs commands, and every step waits for your OK unless you turn on Auto. It works with any chat model: a model without native tool calls gets the tools in text form, and a small context gets a smaller prompt.

**Status: version 0.7.0.** Everything below works and is covered by more than 600 tests against a mock server. One real model has been tried so far, `google/gemma-4-e4b` in LM Studio. There is no release to download yet: you build the `.vsix` yourself (see [Install](#install)). [GUIDE.md](GUIDE.md) is the how-to for every feature.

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
- **Servers.** Ollama, LM Studio, llama.cpp, vLLM and other OpenAI-compatible or Anthropic-Messages-compatible servers. Servers on this PC are found automatically, and any other server takes one settings entry. Models that would run in a provider's cloud are refused.
- **A model per mode.** Several servers can be connected at once, and each mode can use its own model, for example a large model for plans and a fast one for building. The header always shows which server and model answer.
- **Chat.** A calm chat in light and dark with four modes: Ask, Plan, Build and Diag. Choose one with its button, or type it: `/plan add a login`. Replies stream in and can be stopped at any time. It sits on the right, in the Secondary Side Bar, or on the left (see [Where it lives](GUIDE.md#where-it-lives)).
- **Focus.** Drag files and folders onto the Focus view under the chat, or pin them with **Add to Chat** in the Explorer or an editor tab ([more ways](GUIDE.md#focus)). The model gets a tree of each pinned folder and works inside the focus. Anything outside it needs your OK.
- **Any model.** Every model gets the tools. A model without native tool calls writes them in text, and AutomCode reads the usual shapes (a `tool` or `json` block, `<tool_call>`, plain JSON). Chat templates without a system role, thinking models and servers that only answer in one piece work too. The context size comes from the server where it says so (Ollama, LM Studio, llama.cpp, vLLM), or from the error when a prompt was too long.
- **Small contexts.** Pinned files, `AUTOMCODE.md`, links and skills share a budget that grows with the model's context, and long tool results are cut where the model can read on.
- **Tools.** The model reads, lists and searches files, asks you questions, edits, creates and deletes files, and runs commands. Each step shows as one quiet row you can open.
- **Changes.** Every edit shows a diff preview with Apply and Reject, and can be opened in VS Code's diff editor. Each applied change can be undone, step by step.
- **Manual or Auto.** The Ⓐ button next to Send switches between them; every new chat starts in Manual. Manual asks before every edit, delete, command and script. Auto applies edits inside the focus and runs safe commands such as `git status` by itself, and in Diag scripts that only read. Build and test commands such as `npm test` ask unless you list them in `automcode.auto.safeCommands`, because they run the project's own code. `git push`, installs, changes outside the focus, network and system commands always ask.
- **Plans.** A plan written in Plan mode ends with a "Build this plan" card.
- **Skills.** Instructions for one kind of task, called with `/` and their name. AutomCode brings its first one, `/windows-service-check`, and you add your own to the same folder: one folder with a `SKILL.md` per skill (Agent Skills), no code. The instructions of the four modes are such files too, so you can read and change them. This works with every model, also one without tool calls. A skill can't give the model any rights, and scripts in a skill are never run.
- **Diag.** Finds problems in code, such as harmful security issues and overengineering, and the cause of a fault on this PC. It writes short scripts that read services, event logs, disks, processes or settings, runs them here and answers from their output, also without an open folder. Each script is shown with what the check found in it, and asks first; in Auto, a script that only reads runs by itself. For another computer it writes a script for you to run there, and you paste the output back.
- **Links.** Paste a link to a web page, a Markdown or text document, or an API description (an OpenAPI or Swagger JSON file) into the chat. AutomCode asks once for each new host, reads the link with one GET request, and then answers from it: a page in parts, by section or by search; an API's endpoints, parameters, bodies, responses and schemas. It never calls an API itself. What you read stays in the chat until New chat. YAML files, PDFs and images aren't read; for a PDF, copy the text you need into the chat. A page built with JavaScript shows little, because AutomCode doesn't run scripts.
- **Transcripts.** Each chat is written to a Markdown file as it goes: the conversation, every tool step, your decisions, a table of the changes with their checkpoints, and the errors. They go to AutomCode's own folder, one subfolder per project, or to a folder you choose with `automcode.transcripts.folder`.
- **Handoff.** The Handoff button or `/handoff` writes a document for the next session: the goal, the approved plan, what was done, the decisions, the open points and suggested next steps. Only the short "Architecture and approach" paragraph comes from the model. **Use as Context** in the document's title bar starts a new chat with it pinned.
- **Context line.** A thin line above the composer shows how full the model's context is, counted with the server's own numbers once it reports them. From 70 % a **Compact** link appears; `/compact` does the same. Compacting replaces the older turns with a summary for the model, and the chat and the transcript keep everything. From 85 % AutomCode compacts by itself; in one long request it shortens the older tool results instead.

- **One folder.** Everything AutomCode writes is in `%LOCALAPPDATA%\.automcode` (macOS and Linux: `~/.local/share/.automcode`): skills, transcripts, handoffs, and a `cache` you can delete at any time. Your projects stay as they are. The guide shows [what is where](GUIDE.md#where-automcode-keeps-its-files).

## Install
You need VS Code 1.106 or later, and Node.js 22 or later to build the package.

```sh
git clone https://github.com/kjabbes/AutomCode.git
cd AutomCode
npm install
npm run package
```

Then install `automcode-0.7.0.vsix`: in the Extensions view, click **…** › **Install from VSIX…**, or run `code --install-extension automcode-0.7.0.vsix`. If you have 0.5.0 or earlier, uninstall it first: the extension ID changed to `visualgate.automcode`. [GUIDE.md](GUIDE.md) covers connecting a server, the modes, Manual and Auto, the records and troubleshooting.

## Configure
Diag, Plan and Handoff need no setup. Each feature below takes one entry in your user settings: press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS), run **Preferences: Open User Settings (JSON)**, and paste the entry between the outer `{ }`, with a comma between entries. [GUIDE.md](GUIDE.md#9-settings) lists more settings.

### LLM server and API key
Servers on this PC are found automatically: Ollama (11434), LM Studio (1234) and llama.cpp (9931, 8080). For any other server, run **AutomCode: Add LLM Server**. It checks the URL from the server's docs, offers the models and writes this entry for you:

```jsonc
"automcode.servers": [
  { "name": "gpu", "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
]
```

If the server needs an API key, AutomCode asks for it and keeps it in VS Code's secret storage, never in the settings. Once the list has an entry, AutomCode uses only the listed servers and stops searching this PC.

### A model per mode
Each mode can have a model of its own, for example a large one for Diag. Run **AutomCode: Assign Models to Modes**, or name a model or one of your servers yourself:

```jsonc
"automcode.models": { "diag": "my-large-model" }
```

The other keys are `ask`, `plan`, `build` and `summary`, which writes the summaries. A mode without a key uses the default model.

### Hide or remove LLMs
**AutomCode: Manage LLMs** hides models you don't use, shows them again, and removes servers from your list. If a mode uses one of them, it asks for a replacement first. Nothing is deleted on the server. Hidden models are kept in this setting:

```jsonc
"automcode.hiddenModels": ["my-old-model"]
```

### Skills
A skill holds instructions for one kind of task. Type `/` in the chat and pick one. This needs no setup, and your own skills go into the same folder ([how](#build-your-own-skill)). To use a second folder as well, for example a shared one, name it:

```jsonc
"automcode.skills.folder": "C:\\skills"
```

### Auto
The Ⓐ button next to Send turns Auto on for one chat. Commands that run your project's own code, such as `npm test`, still ask until you add them to the list of safe commands. Your list replaces the built-in one, so keep its entries:

```jsonc
"automcode.auto.safeCommands": [
  "git status", "git diff", "git log", "git show", "git branch --list", "git rev-parse",
  "dir", "ls", "Get-ChildItem", "Get-Content", "type", "Select-String",
  "node --version", "npm --version", "python --version",
  "npm test"
]
```

### Transcripts
Each chat is written to AutomCode's own folder, one subfolder per project. To have the transcripts and handoff documents somewhere else, for example in your notes, name a folder:

```jsonc
"automcode.transcripts.folder": "~/Documents/AutomCode"
```

## Build your own skill
A skill is a folder with a `SKILL.md`, in `%LOCALAPPDATA%\.automcode\skills`. This one finds out why a Windows service stopped. It comes with AutomCode ([the same file](examples/skills/windows-service-check/SKILL.md)), so you can use it as a pattern:

```text
%LOCALAPPDATA%\.automcode\skills\
└─ windows-service-check\
   └─ SKILL.md
```

```markdown
---
name: windows-service-check
description: Find out why a Windows service stopped or doesn't start. Use when the user mentions a stopped service or a failed service start.
---
# Windows service check
1. Ask for the service name if it is missing.
2. Read the service's state, start type and account.
3. Read the Service Control Manager events of the last 24 hours in the System log.
4. Name the cause with its evidence, then the fix as text. Don't restart the service.
```

1. Type `/skills` in the chat and click **Open the skills folder**. Add a folder for your skill with a `SKILL.md` in it.
2. Type `/`: your skill is in the menu, without a reload. To try the one above, ask in Diag: `/diag /windows-service-check why did the Print Spooler stop?` Or choose **Diag** first, type `/` and pick the skill.
3. The chat names the skill it used.

The rules that most often go wrong:
- `name` is exactly the name of the folder: only lowercase letters, digits and hyphens. The names of modes and commands, such as `plan` or `undo`, are taken.
- `description` is required. The menu shows it next to the name.
- Longer material goes into more files in the same folder, such as `references/api.md`. Name them in the `SKILL.md`, and the model reads them when it needs them.
- Scripts inside a skill are never run. The model can only read them.

`/skills` lists the modes and skills. Click a name to read or change what the model is told. It also says for each folder it skipped what is wrong with it.

To add a default skill to AutomCode itself, put its folder into `examples/skills`. Nothing else has to change.

## Try it from source
You need Node.js 22 or later and VS Code 1.106 or later.

1. Clone the repository and run `npm install` in it.
2. Open the folder in VS Code and press **F5** to start **Run AutomCode (mock server)**. It builds the extension, starts a small test server on `127.0.0.1:11434` and opens a second VS Code window. AutomCode sits in that window's Secondary Side Bar. If it is hidden, click the AutomCode icon in the Activity Bar or press **Ctrl+Alt+B**.
3. In that window, open a small project to try things on (**File › Open Folder**). Without a folder, only Diag has tools. In a workspace you haven't trusted, AutomCode only chats.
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
   | `script Get-Service Spooler` | In Diag: runs the script on this PC. The card shows what the check found; in Auto a script that only reads runs by itself. Try `script Restart-Service Spooler` and reject it. |
   | `outside`, `secret` | Tries to read a file outside the focus, or `.env`. |
   | `badjson`, `loop`, `announce` | Sends a broken call, repeats a call, or only promises work, to try the guards. |

   Edits and deletes need Build mode. Commands run in Build, and a few that only read also in Diag (for example `run node --version`). The model `mock-notools:1b` has no tool support, so you can see how such a model gets the tools in text form.

6. To try the records, click the transcript button in the header after the first message. After three messages, `/compact` summarises the first one (the test server sends a fixed summary), and `/handoff` writes and opens a handoff document. Type `/` in the composer for the modes, commands and skills, and `/skills` to read them.

7. To try several servers, start **Run AutomCode (two mock servers)** instead. A second test server starts on port 1234 with the models `big-coder:30b` and `mock-planner:14b`, and AutomCode finds both. Set `"automcode.models": { "plan": "mock-planner:14b" }` in the test window's workspace settings: Plan replies then come from the second server, and the header shows it.

To use a real server, choose **Run AutomCode** and set it up as described in [Configure](#configure).

If Ollama is already running on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm test` runs the unit and integration tests, the network-call scan and the colour contrast check.

`npm run smoke -- --url http://127.0.0.1:1234 --model <name>` tries AutomCode with a model on your own server: five questions, three times each, in a temporary project. It takes some minutes and prints how often each one worked.

## Documents
- [GUIDE.md](GUIDE.md): installing AutomCode, and a how-to for every feature.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.

## License
[MIT](LICENSE)
