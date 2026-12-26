# AutomCode

AutomCode is a coding agent for VS Code that works with your own LLM server: on your PC, on your network, or one you reach over HTTPS. It reads your code, plans changes, edits files, runs commands, looks things up in your own notes, and finds faults on your PC and on other computers. Every change, command and script waits for your OK unless you turn on Auto.

It works with any chat model. A model without native tool calls gets the tools in text form, and a small context gets a smaller prompt.

![On the left, a change waits for your OK. On the right, the menu behind "/" shows the modes, commands and skills.](media/screenshot.png)

**Status:** the current version is 0.10.0, published on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=visualgate.automcode).
- **All features below are built** and covered by more than 800 tests against a test server.
- **Coming with the next version:** replies that [suggest the next step](GUIDE.md#the-next-step), and [second brains on a NAS](GUIDE.md#second-brains) or another server in your network.
- **Three real models have been tried** so far, all over the OpenAI-compatible API, among them `google/gemma-4-e4b` in LM Studio. Second brains and the next step have been tried with one of the three. Ollama's and Anthropic's own APIs have only been tried with the test server.

**On this page:** [What it does](#what-it-does) · [Get started](#get-started) · [Modes and commands](#modes-and-commands) · [Skills](#skills) · [Second brains](#second-brains) · [Settings](#settings) · [Files](#files) · [Privacy](#privacy) · [Report a problem](#report-a-problem) · [Development](#development) · [Documents](#documents)

## What it does
- **Changes code.** It reads, searches, edits, creates and deletes files, and runs commands. Each edit shows a diff with **Apply**, **Open diff** and **Reject**. Each applied change can be undone, but not what a command did.
- **Plans first, if you like.** A plan ends with a **Build this plan** card.
- **Suggests the next step.** When something clearly follows from a reply, such as the fix for a bug it found, the empty text field [shows it in gray](GUIDE.md#the-next-step). **Tab** takes it and **Enter** sends it. Nothing is sent by itself.
- **Finds faults on this PC, and on others.** Diag first checks which system it is on. Then it writes short scripts with the commands of that system, such as for services, event logs or disks, runs them after your OK, and answers from their output. It can do the same on [another computer](GUIDE.md#diag-find-problems) with Windows, Linux or macOS, over SSH or PowerShell remoting and with your own login.
- **Stays in the focus.** That is every open folder until you pin one: drag it onto the Focus view under the chat, or use **Add to Chat** in the Explorer. Anything outside needs your OK, except reading the pages of your second brains. A pinned file gives the model its text.
- **Uses your models.** Ollama, LM Studio, llama.cpp, vLLM and other servers with an OpenAI-compatible or Anthropic-compatible API. Each mode can have a model of its own.
- **Follows your instructions.** A [skill](#skills) holds the steps for one kind of task. An `AUTOMCODE.md` in the project root tells the model what it should always know, such as the build command, the code style or folders to leave alone. [`/remember`](#project-notes) adds a note to it and corrects the older ones.
- **Looks into your notes.** A [second brain](#second-brains) is a folder with your own notes on one topic. Connect as many as you like: every chat finds the pages that fit your message and reads the ones it needs. Pages that you tag as private stay in your network.
- **Reads links you paste:** web pages, text documents and API descriptions (OpenAPI or Swagger JSON). It asks before it contacts a new host, and never calls an API itself. PDFs and images aren't read.
- **Remembers your chats.** The clock at the top of the chat lists the project's earlier chats, also after a restart. Click one to [go on with it](#chat-history).
- **Keeps a record.** Each chat is written to a Markdown transcript, and `/handoff` writes a document for the next session. A line above the text field shows how full the model's context is. Before it overflows, older turns are replaced by a summary.

The [guide](GUIDE.md) explains each of these in detail.

## Get started
You need VS Code 1.106 or later.

**1. Install it**

In the Extensions view of VS Code, search for **AutomCode** and click **Install**. Or run this command:

```sh
code --install-extension visualgate.automcode
```

VS Code keeps it up to date. The guide has [more about installing and updating](GUIDE.md#2-install).

**2. Connect a model**

Start Ollama, LM Studio or llama.cpp, and AutomCode finds it by itself. If the header still says "No server", just send your message: AutomCode looks again. For any other server, run **AutomCode: Add LLM Server** and paste the URL from the server's docs ([more](#llm-server-and-api-key)).

**3. Ask something**

Open a project. The chat is in the Secondary Side Bar on the right, and you can [move it to the left](GUIDE.md#where-it-lives). If it is hidden, click the AutomCode icon in the Activity Bar or press **Ctrl+Alt+B** (**Cmd+Alt+B** on macOS). Write a question, or type `/` to see what there is.

If something doesn't work, the guide has a [list of messages and what to do](GUIDE.md#8-troubleshooting). If AutomCode itself breaks, please [report it](#report-a-problem).

## Modes and commands
Type `/` in the empty text field. The menu has the modes, the commands and the [skills](#skills).

| Mode | What it is for | What it may do |
|---|---|---|
| `/ask` | Questions and explanations | Read and search files, read links, ask you questions |
| `/plan` | A step-by-step plan before any code | The same as Ask |
| `/build` | Changes | Also edit, create and delete files, and run commands |
| `/diag` | Faults in code, on this PC or on another computer | Read files and run checks. A script that could change something always asks. It never edits a file |

All four can also read your [second brains](#second-brains).

`/plan add a login` switches to Plan and sends "add a login". The buttons below the text field switch the mode too.

| Command | What it does |
|---|---|
| `/brains` | Lists your [second brains](#second-brains), to connect them and to switch them on or off |
| `/compact` | Replaces older turns with a summary, to free context |
| `/handoff` | Writes a handoff document for the next session. **Use as Context** in its title bar starts a new chat with it |
| `/new` | Starts a new chat. The old one stays in the [chat history](#chat-history) |
| `/remember` | Adds the text behind it as a note to the project's `AUTOMCODE.md`, and corrects the older ones ([more](#project-notes)) |
| `/skills` | Lists the modes and skills, and opens their files |
| `/undo` | Undoes the last change |

**Enter** sends, **Shift+Enter** starts a new line, and **Esc** stops a reply but keeps what arrived. Click the model in the header to pick another one. The buttons next to it open the chat's transcript, write a handoff, list your earlier chats and start a new one.

### Manual and Auto
Every new chat starts in **Manual**: each edit, delete, command and script waits for your OK. The **Ⓐ** button next to Send turns on **Auto** for this chat. AutomCode then applies changes inside the focus and runs safe commands such as `git status` by itself. In Diag on Windows, it also runs scripts that only read; on macOS and Linux every script asks.

Even in Auto, it asks before:
- commands that run your project's own code, such as `npm test`, unless you [add them to the list](#auto)
- `git push`, installs, network and system commands
- changes outside the focus, such as in a [second brain](#second-brains), or in AutomCode's own folder
- commands in a folder outside the workspace
- commands that could show [private notes](#private-notes) to a model outside your network
- replacing more than one older note after `/remember`
- connecting to another computer, and every script for it
- anything with files that may hold secrets

### Project notes
The model gets the first 200 lines of the file `AUTOMCODE.md` in your project with every message. `/remember` adds a note to it, and creates the file if there is none:

```text
/remember Use yarn, not npm
```

If there are older notes, the model compares them with the new one. A card then shows each note that says the opposite, is out of date or says the same:
- **Replace** puts the new note in its place.
- **Keep both** adds the new note and leaves the older one.
- **Cancel** saves nothing.

When no older note is in the way, the new one is saved without a card. **Undo** takes it back in both cases.

- **In Auto,** a single older note is replaced without a card, and the chat says which one.
- **The model only points at older notes.** Nothing it writes gets into the file.
- **It can be wrong,** a small model more often than a large one, so read the card first.

The guide has [the details](GUIDE.md#project-notes-automcodemd).

### Chat history
The **clock** next to **+** lists the project's earlier chats, the latest first, also after a restart of VS Code. Click one to go on with it: the conversation, the mode, the pins and **Undo** are back, and the model knows what was said. **AutomCode: Chat History** shows the same list.

- **A chat you open starts in Manual,** like a new one.
- **Undo has a limit:** AutomCode keeps the copies it needs for two weeks, or [as long as you say](#files), and only for the 20 latest chats that changed files.
- **The trash can** in the list moves a chat to the recycle bin. Its transcript stays, and AutomCode never deletes a chat by itself.
- **Older chats,** from before AutomCode had this list, are only there as transcripts ([how to go on from one](GUIDE.md#new-chat-and-chat-history)).

## Skills
A skill is a text file with instructions for one kind of task. Type `/`, pick the skill and write your request behind its name:

```text
/diag /windows-service-check why did the Print Spooler stop?
```

- **Only its name calls a skill.** AutomCode never picks one by itself.
- **It runs in the mode you are in,** with that mode's tools and model. `/diag` in front chooses the mode.
- **It can't give the model any rights,** and scripts in a skill are never run.

AutomCode brings its first skill, `/windows-service-check`. The instructions of the four modes are files of the same kind, and all of them are in one folder (on macOS and Linux `~/.local/share/.automcode/skills`):

```text
%LOCALAPPDATA%\.automcode\skills\
├─ ask\ plan\ build\ diag\     the instructions of the modes
├─ windows-service-check\      a skill that comes with AutomCode
└─ my-skill\                   your own
   └─ SKILL.md
```

`/skills` lists them. Click a name to open its `SKILL.md`, or **Open the skills folder** to see them all.

### Build your own skill
A skill is a folder with a `SKILL.md` (the [Agent Skills](https://agentskills.io) format). It needs no code and no setting. [This one](examples/skills/windows-service-check/SKILL.md) comes with AutomCode and finds out why a Windows service stopped:

```markdown
---
name: windows-service-check
description: Find out why a Windows service stopped or doesn't start. Use when the user mentions a stopped service or a failed service start.
---
# Windows service check
1. If the user names no service, or asks for all, list the automatic services that aren't running. An ExitCode other than 0 and 1077 is a problem.
2. For a named service, and for each one with a problem, read its state, start type, account and ExitCode.
3. Read the errors of the Service Control Manager from the last 7 days in the System log. For several services, read them all at once, without a filter by name.
4. If the named service is running and the log has no error about it, say so and stop there.
5. Name the cause in the words of Windows: the meaning of the ExitCode, or the error in the log. If they don't explain it, say so instead of guessing. Then give the fix as text. For several services, use a table of the stopped ones: name, ExitCode, cause. Don't restart any service.
```

1. Type `/skills` and click **Open the skills folder**.
2. Add a folder with the name of your skill, and a `SKILL.md` in it.
3. Type `/`. Your skill is in the menu, without a reload. When you use it, the chat names it.

If it isn't in the menu, `/skills` says why. These rules go wrong most often:
- `name` is exactly the name of the folder: only lowercase letters, digits and hyphens. The names of modes and commands, such as `plan` or `undo`, are taken.
- `description` is required. The menu shows it next to the name.
- Longer material goes into more files in the same folder, such as `references/api.md`. Name them in the `SKILL.md`, and the model reads them when it needs them.

### Change a mode or a skill
Click its name in `/skills`, edit the file and save it. The change counts from your next message on.
- **A mode's file** changes what the model is told, not what the mode may do. Its tools and your approvals are fixed in AutomCode.
- **An update** leaves the files you changed as they are, and renews the others.
- **To get an original back,** delete its folder.

### Add a second folder
To use skills from another place as well, such as a shared folder, name it in your [user settings](#settings). Of two skills with the same name, the one in this folder counts:

```jsonc
"automcode.skills.folder": "C:\\skills"
```

A change counts from your next message on, and you can ask in the chat where your skills come from. If the folder is on a network share that doesn't answer, messages go on without it after a second; only a chat that uses a skill waits longer. On Windows, VS Code blocks a network server until you allow it: add its name, such as `["nas"]`, to the VS Code setting `security.allowedUNCHosts`.

## Second brains
A second brain is a folder with your own notes on one topic, such as your network at home or your garden. Connect one for each topic, as many as you like. Every chat then looks into them, in every mode and whatever project is open.

![On the left, two pages of a second brain answer a question. On the right, a new page waits for your OK.](media/second-brains.png)

### Add a second brain
Type `/brains`, choose **Add a brain…** and pick a folder, empty or with notes in it. AutomCode asks for a name and for one sentence about what it holds. Then it creates what is missing, and changes no file that is there:

```text
homelab\
├─ BRAIN.md        its name, what it holds, and the rules for its pages
├─ inbox\          new notes and files that you haven't sorted yet
├─ raw\            sources as they came
└─ wiki\           a page for each topic; chats look only in here
   ├─ index.md     a line for each page, below a heading for its topic
   └─ log.md       what was added or changed, and when
```

- **The pages are Markdown files.** Write them in VS Code, Obsidian or any other editor. AutomCode understands links such as `[[Backup]]`, tags and properties, and a change counts from your next message on. Put notes that you already have into `wiki`.
- **`/brains` lists them all.** A click switches a brain on or off. The buttons next to it open its `BRAIN.md` or disconnect it, and the folder stays as it is.
- **The folder can be in your network,** such as `\\nas\notes\homelab`. On Windows, VS Code blocks a server until you allow it, so AutomCode asks you once. While the server is off, chats go on without that brain and say so.
- **The model can write pages too.** In Build, ask for example "Add a page about the new router to brains/homelab". AutomCode shows the change and asks first.

### How a chat finds a page
1. **The Main Brain knows the topics.** It is built in and tells the model what each brain holds, so the model can find a page even when your question uses other words. AutomCode makes it anew for every message, from each `BRAIN.md` and the headings of each `index.md`. You never have to update it.
2. **AutomCode looks for pages that share words with your message,** on your PC and without an extra request. The chat shows which ones.
3. **The model reads the pages it needs,** without a card, and answers from them.

The search goes by words, not by meaning. So give each page a line in `index.md` with the words you would use in a question.

### Private notes
Some notes should never leave your network. Name a tag for them at the top of `BRAIN.md`:

```text
local-only: private
```

A page with this tag, as `tags: [private]` at its top or as `#private` in its text, never goes to a model outside your network: not its text, not its name and not its line in the index. A model on your PC or in your network still gets it.

All other pages can go to the model you use, just like your code, even if they mention a private one. The guide has [the details](GUIDE.md#second-brains).

## Settings
With a server on this PC, AutomCode needs none of these. Each one is an entry in your user settings: press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS), run **Preferences: Open User Settings (JSON)**, and paste the entry between the outer `{ }`, with a comma between entries. The guide lists [more settings](GUIDE.md#9-settings).

### LLM server and API key
Servers on this PC are found automatically: Ollama (port 11434), LM Studio (1234) and llama.cpp (9931 and 8080). For any other server, **AutomCode: Add LLM Server** checks the URL, offers the models and writes this entry for you:

```jsonc
"automcode.servers": [
  { "name": "gpu", "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
]
```

If the server needs an API key, AutomCode asks for it and keeps it in VS Code's secret storage, never in the settings. **AutomCode: Set API Key** and **AutomCode: Clear API Key** change it later. Once the list has an entry, AutomCode uses only the listed servers and stops searching this PC.

### A model per mode
Run **AutomCode: Assign Models to Modes**, for example to give Diag a large model, or name a model or one of your servers yourself:

```jsonc
"automcode.models": { "diag": "my-large-model" }
```

The other keys are `ask`, `plan`, `build` and `summary`, which writes the summaries and compares the notes of `/remember`. A mode without a key uses the default model. The chat's header always shows which server and model answer.

### Hide or remove models
**AutomCode: Manage LLMs** hides models you don't use, shows them again, and removes servers from your list. If a mode uses one of them, it asks for a replacement first. Nothing is deleted on the server. Hidden models are kept in this setting:

```jsonc
"automcode.hiddenModels": ["my-old-model"]
```

### Context size
The context is what the model can read at once: the conversation and your code. AutomCode asks Ollama for 32,768 tokens. With more, the model sees more of your code but needs more memory:

```jsonc
"automcode.contextWindow": 65536
```

Other servers set the size when they load the model. AutomCode uses the one that vLLM, LM Studio or llama.cpp reports, and this setting where a server doesn't say.

### Auto
This is the list of commands that Auto runs without asking. Your list replaces the built-in one, so keep its entries and add yours, here `npm test`:

```jsonc
"automcode.auto.safeCommands": [
  "git status", "git diff", "git log", "git show", "git branch --list", "git rev-parse",
  "dir", "ls", "Get-ChildItem", "Get-Content", "type", "Select-String",
  "node --version", "npm --version", "python --version",
  "npm test"
]
```

Commands in `automcode.auto.deniedCommands`, such as `git push` and `npm install`, always ask. To let Auto change files but ask before every command and script, set its scope:

```jsonc
"automcode.auto.scope": "edits"
```

### Look
The chat has colours of its own, light or dark like VS Code. To use those of your VS Code theme, and a serif font for the replies:

```jsonc
"automcode.appearance.theme": "vscode",
"automcode.appearance.font": "serif"
```

### Transcripts
Transcripts and handoffs go into [AutomCode's own folder](#files). To have them somewhere else, for example in your notes, name a folder:

```jsonc
"automcode.transcripts.folder": "~/Documents/AutomCode"
```

The chats for the [chat history](#chat-history) stay in AutomCode's folder.

## Files
Everything AutomCode writes for itself goes into one folder in your user profile, never into a project:

```text
%LOCALAPPDATA%\.automcode\     on macOS and Linux: ~/.local/share/.automcode
├─ skills\                     the modes, the default skills and your own
├─ projects\                   one folder per project, with its chats, transcripts and handoffs
└─ cache\                      Diag's scripts, the copies for Undo, and the problem log
```

You can delete `cache` at any time; only Undo for earlier changes and the problem log are lost. AutomCode also cleans it up by itself: each time it starts, it deletes what is older than two weeks. You can choose another time in your [user settings](#settings), in days, weeks or months, such as `10D`, `2W` or `3M`:

```jsonc
"automcode.cache.keep": "10D"
```

Your chats, transcripts and handoffs stay until you delete them. Settings and API keys aren't in the folder, because VS Code keeps them. The guide shows [every folder](GUIDE.md#where-automcode-keeps-its-files).

If you uninstall AutomCode, the folder stays. Delete it if you don't need your chats, transcripts and skills any more. Your [second brains](#second-brains) aren't in it: they stay in the folders you chose.

## Privacy
- **No telemetry.** AutomCode has no analytics, crash reporting, update checks or cloud fallback. There is no such code, so there is nothing to switch off. Its own problems are only noted in a file on this PC, and only you can [hand it on](#report-a-problem).
- **Network guard.** Every request goes through one guarded function. It lets AutomCode reach this PC, the servers you set up, the hosts you add to `automcode.network.allowedHosts`, and a link you paste, once you allow its host. Everything else is blocked. Public hosts need HTTPS, and while one is in use the header shows "Remote".
- **No cloud models.** Some local servers also offer models that run in their provider's cloud. AutomCode refuses them.
- **Secrets stay out.** `.env` files, keys and certificates reach the model only after you say yes. Values that look like keys or passwords are masked in everything the model sees, and in transcripts, handoffs and saved chats.
- **Private notes stay in your network.** Name a tag in a second brain, and [pages with this tag](#private-notes) never go to a server outside your network.
- **Other computers only after your OK.** For a computer you name in Diag, AutomCode starts your system's own `ssh` or PowerShell remoting. It never asks for a password, and shows you every script first.
- **Isolated chat view.** The chat page has no network access at all: no CDNs, web fonts or remote scripts.

AutomCode can't answer for what happens outside it. VS Code and other extensions have online features of their own, such as updates from the Marketplace, and so may your LLM server. A command you approve can do whatever your shell can.

## Report a problem
When something breaks inside AutomCode, it notes that in a file on your PC, the problem log. An entry has the place in AutomCode's code, the kind of error, the versions and the time. Nothing from your chats and files is in there, no model name and no server address. AutomCode never sends the file, so you hand it on yourself:

1. Run **AutomCode: Report a Problem**. It opens the file. Read it, and delete what you don't want to hand on.
2. Click **Report on GitHub**. AutomCode copies the text and opens a new issue in your browser, where you paste it. Everyone can see an issue. To send the file in another way, click **Show in Folder** instead.

The guide shows [what an entry looks like, and what counts as a problem](GUIDE.md#report-a-problem).

## Development
### Run it from source
1. Install Node.js 22 or later. Clone the repository, run `npm install` in it and open the folder in VS Code.
2. Press **F5** to start **Run AutomCode (mock server)**. It builds the extension, starts a small test server on `127.0.0.1:11434` and opens a second VS Code window with AutomCode in its Secondary Side Bar.
3. In that window, open a small project (**File › Open Folder**). Without a folder, only Diag has tools, and Ask and Plan while a [second brain](#second-brains) is on. In a workspace you haven't trusted, AutomCode only chats.
4. Send a message. The test server answers by itself; the words and lines below make it do something particular.

Two more configurations are in the **Run and Debug** view:
- **Run AutomCode** uses a real server, set up as described in [Settings](#settings).
- **Run AutomCode (two mock servers)** starts a second test server on port 1234 with the models `big-coder:30b` and `mock-planner:14b`. Set `"automcode.models": { "plan": "mock-planner:14b" }` in the test window's workspace settings: Plan then answers from the second server, and the header shows it.

If Ollama already runs on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm run package` builds the `.vsix` ([how to install it](GUIDE.md#build-it-yourself)).

<details>
<summary><b>What you can write to the test server</b></summary>

One of these words in a message:

| Word | What happens |
|---|---|
| `slow` | The reply streams slowly, so you can try Stop. |
| `think` | The reply starts with a hidden thinking block. |
| `fail` | The connection drops halfway through. |
| `error` | The server answers HTTP 500. |
| `flaky` | The first try fails and Retry works. |
| `stall` | One word arrives, then nothing until `automcode.timeoutSec` runs out. |

Or one instruction per line. The test server then calls the tools the way a real model would:

| Line | What the test server does |
|---|---|
| `read src/app.ts` | Reads the file. |
| `read brains/homelab/wiki/index.md` | Reads a file of a [second brain](#second-brains), here one that you connected as `homelab`. |
| `edit src/app.ts` | Reads the file, then adds a comment to its first line: try Apply, Open diff and Undo. |
| `create notes.md`, `delete notes.md` | Creates a new file, or deletes one. |
| `run npm test`, `runin web npm test` | Runs the command; with several folders open, `runin` names the one to run it in. In Auto it asks first, since it runs the project's own code; `run git push` asks too. |
| `list`, `search <text>` | Lists the files, or searches the code. |
| `ask` | Asks you a question with two options. |
| `script Get-Service Spooler` | In Diag: runs the script on this PC. The card shows what the check found; in Auto a script that only reads runs by itself. Try `script Restart-Service Spooler` and reject it. |
| `system <name>` | In Diag: asks to connect to a computer of yours, and then checks which system it runs. |
| `outside`, `secret` | Tries to read `../outside.txt`, a file next to the project, or `.env`. Create the file first to see the card. |
| `badjson`, `loop`, `announce` | Sends a broken call, repeats a call, or only promises work, to try the guards. |

There are more words and lines at the top of [mock-llm.mjs](scripts/mock-llm.mjs). Edits and deletes need Build mode. Commands run in Build, and a few that only read also in Diag (for example `run node --version`). The model `mock-notools:1b` has no tool support, so you can see how such a model gets the tools in text form.

After three messages, `/compact` summarises the first one (the test server sends a fixed summary), and `/handoff` writes and opens a handoff document. `/remember Use npm for everything` and then `/remember Use yarn, not npm` show the card for an older note.

</details>

### Test it
- `npm test` runs the unit and integration tests, the network-call scan and the colour contrast check.
- `npm run smoke -- --url http://127.0.0.1:1234 --model <name>` tries AutomCode with a model on your own server: fourteen tasks and a note for `/remember`, three times each, in a temporary project. It takes some minutes and prints how often each one worked. For a server that needs a key, put `AUTOMCODE_URL`, `AUTOMCODE_KEY` and `AUTOMCODE_MODEL` into an `.env` file outside the project and run `node --env-file=<file> scripts/smoke-llm.mjs`. The questions about this PC send that server what the checks print.

### Add a default skill
Put its folder into `examples/skills`. Nothing else has to change: the tests check it, and AutomCode copies it into the user's skills folder.

## Documents
- [GUIDE.md](GUIDE.md): installing AutomCode, a how-to for every feature, and what to do when something doesn't work.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.

## License
[MIT](LICENSE)
