# AutomCode

AutomCode is a coding agent for VS Code that works with your own LLM server: on your PC, in your network, or one you reach over HTTPS. If you prefer, it works with an online API such as Claude too. It answers questions about your code, plans and makes changes, runs commands, and finds faults on your PC and on other computers. It also takes screenshots, PDFs and Office documents, and looks things up in your own notes.

- **You decide.** Every change, command and script waits for your OK unless you turn on [Auto](#manual-and-auto).
- **It stays private.** There is no telemetry and no cloud fallback. AutomCode contacts only your PC, the servers you set up and the hosts you allow ([more](#privacy)).
- **Any chat model works.** A model without native tool calls gets the tools in text form, and a small context gets a smaller prompt.

![On the left, a screenshot and a PDF go with a message, and the change waits for your OK. On the right, the menu behind "/" shows the modes, commands and skills.](media/screenshot.png)

**Status:** the current version is 0.16.0, published on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=visualgate.automcode).
- **New in this version:** the card of a command shows all that runs, and [Auto](#manual-and-auto) asks before it changes settings of Git and VS Code, because these can start programs. `git diff` says only that a file with secrets changed, not what is in it. AutomCode also asks before a transcript or handoff with [private notes](#private-notes) goes to a server outside your network. The [changelog](CHANGELOG.md) lists every change.
- **More than 1,000 tests** cover the features below, against a test server and mostly on Windows.
- **Few real models have been tried** so far: three over the OpenAI-compatible API, among them `google/gemma-4-e4b` in LM Studio, and Claude over Anthropic's own. The other online APIs are set up from their docs. Second brains have been tried with two of the first three, the next step and attached files with one, and a second brain in the network only with a share on a Windows PC. Ollama's own API has only been tried with the test server.

**On this page:** [What it does](#what-it-does) · [Get started](#get-started) · [Modes and commands](#modes-and-commands) · [Skills](#skills) · [Second brains](#second-brains) · [Settings](#settings) · [Files](#files) · [Privacy](#privacy) · [Report a problem](#report-a-problem) · [Documents](#documents)

## What it does
- **Answers questions and changes code.** It reads, searches, edits, creates and deletes files, and runs commands. Each edit shows a diff with **Apply**, **Open diff** and **Reject**. Each applied change can be undone, but not what a command did.
- **Plans first, if you like.** A plan ends with a **Build this plan** card.
- **Suggests the next step,** such as the fix for a bug it found. One key puts it into the text field ([how it looks](#the-next-step)).
- **Finds faults on this PC and on others.** Diag writes short scripts for your system, such as for services, event logs or disks, runs them after your OK, and answers from their output. It can do the same on [another computer](GUIDE.md#diag-find-problems) with Windows, Linux or macOS, over SSH or PowerShell remoting.
- **Looks into your notes.** Connect folders with your own notes as [second brains](#second-brains), and every chat finds the pages that fit your message.
- **Takes screenshots, PDFs and other files.** Paste a picture, or attach a log, a PDF, or a Word, Excel or PowerPoint file. The model reads the text, sees pictures and [scans](GUIDE.md#scans) if it can, and [opens them again](GUIDE.md#attach-files) when it needs them.
- **Follows your instructions.** A [skill](#skills) holds the steps for one kind of task, and [`AUTOMCODE.md` or `AGENTS.md`](#project-notes) what the model should always know about a project.
- **Uses your models.** Ollama, LM Studio, llama.cpp, vLLM and other servers with an OpenAI-compatible or Anthropic-compatible API, or an [online API](GUIDE.md#online-apis) with your own key. Each mode can have a model of its own.
- **Reads links you paste:** web pages, text documents and API descriptions (OpenAPI or Swagger JSON). It asks before it contacts a new host, and never calls an API itself.
- **Keeps your chats.** You can [go on with an earlier one](#chat-history) at any time. Each chat is also written to a Markdown transcript, and `/handoff` writes a document for the next session.

The [guide](GUIDE.md) explains each of these in detail.

## Get started
You need VS Code 1.106 or later.

1. **Install it.** In the Extensions view of VS Code, search for **AutomCode** and click **Install**. Or run `code --install-extension visualgate.automcode`. VS Code keeps it up to date ([more](GUIDE.md#2-install)).
2. **Connect a model.** Start Ollama, LM Studio, llama.cpp, LocalAI, vLLM, Jan or KoboldCpp on this PC, and AutomCode finds it by itself. In LM Studio, also switch on its server: open the **Developer** tab and turn on **Start server**. For any other server or an online API, run **AutomCode: Add LLM Server** and choose it from the list, or paste the URL from its docs. If it needs an API key, AutomCode asks for it. With an online API, your code leaves your PC.
3. **Ask something.** Open a project. The chat is in the Secondary Side Bar on the right. Write a question, or type `/` to see what there is.

- **The chat is hidden?** Click the AutomCode icon in the Activity Bar, or press **Ctrl+Alt+B** (**Cmd+Alt+B** on macOS). You can also [move it to the left](GUIDE.md#where-it-lives).
- **The header says "No server"?** Just send your message: AutomCode looks again.
- **Something else doesn't work?** The guide has a [list of messages and what to do](GUIDE.md#8-troubleshooting).

## Modes and commands
Type `/` in the empty text field. The menu has the modes, the commands and the [skills](#skills).

| Mode | What it is for | What it may do |
|---|---|---|
| `/ask` | Questions and explanations | Read and search files, read links, ask you questions |
| `/plan` | A step-by-step plan before any code | The same as Ask |
| `/build` | Changes | Also edit, create and delete files, and run commands |
| `/diag` | Faults in code, on this PC or on another computer | Read files and run checks. A script that could change something always asks. It never edits a file |

`/plan add a login` switches to Plan and sends "add a login". The buttons below the text field switch the mode too.

| Command | What it does |
|---|---|
| `/brains` | Lists your [second brains](#second-brains), to connect them and to switch them on or off |
| `/compact` | Replaces older turns with a summary, to free context. AutomCode does it by itself before the context is full |
| `/handoff` | Writes a document for the next session. **Use as Context** in its title bar starts a new chat with it |
| `/new` | Starts a new chat. The old one stays in the [chat history](#chat-history) |
| `/remember` | Adds a note to the project's `AUTOMCODE.md` or `AGENTS.md`, and corrects the older ones ([more](#project-notes)) |
| `/skills` | Lists the modes and skills, and opens their files |
| `/undo` | Undoes the last change |

**Enter** sends, **Shift+Enter** starts a new line, and **Esc** stops a reply but keeps what arrived. **Retry** below it asks again. **Ctrl+V** pastes a screenshot too, and the paper clip attaches files. Click the model in the header to pick another one. The buttons next to it open the chat's transcript, write a handoff, list your earlier chats and start a new one.

### The next step
When something clearly follows from a reply, the empty text field shows it in gray. **Tab** takes it, and **Enter** sends it. AutomCode never sends it by itself, and a change shows the same card as any other.

![On the left, the reply explains a bug, and the text field suggests the fix in gray. On the right, after Tab and Enter, Build shows the change and waits for your OK.](media/next-step.png)

The model writes the step at the end of its reply, so it takes no further request. Often there is none, such as after a plain fact or when the work is done. The guide has [the details](GUIDE.md#the-next-step), and how to switch it off.

### Manual and Auto
Every new chat starts in **Manual**: each edit, delete, command and script waits for your OK. The card of a command shows it exactly as it runs, and says what it is for. The **Ⓐ** button next to Send turns on **Auto** for this chat. AutomCode then applies changes inside the [focus](#the-focus) and runs safe commands such as `git status` by itself. In Diag on Windows, it also runs scripts that only read; on macOS and Linux every script asks.

Even in Auto, it asks before:
- commands that run your project's own code, such as `npm test`, unless you [add them to the list](GUIDE.md#let-auto-run-more-or-less)
- `git push`, installs, network and system commands
- changes outside the focus, such as in a second brain, or in AutomCode's own folder
- changes in `.git`, `.vscode` and other settings of Git and VS Code, because these can start programs
- commands in a folder outside the workspace
- reading a file outside the focus, in a script of Diag too
- connecting to another computer, and every script for it
- commands that could show [private notes](#private-notes) to a model outside your network
- replacing more than one older note after `/remember`
- reading or changing files that may hold secrets

### The focus
The focus is where AutomCode works without asking for access: every open folder, until you pin one. Drag a folder or file onto the Focus view under the chat, or use **Add to Chat** in the Explorer. Anything outside needs your OK, except reading the pages of your second brains, and what Diag looks up about this PC, such as services and event logs. A pinned file gives the model its text. A picture, a PDF or an Office file goes with your next message instead.

The guide has [more about the focus](GUIDE.md#focus), also with several projects open.

### Project notes
An `AUTOMCODE.md` in the project root tells the model what it should always know, such as the build command, the code style or folders to leave alone. `/remember` adds a note to it, and creates the file if there is none:

```text
/remember Use yarn, not npm
```

If a project has an `AGENTS.md` for other coding agents and no `AUTOMCODE.md`, AutomCode uses that file in the same way.

If an older note says the opposite, is out of date or says the same, a card shows it: **Replace** it, **Keep both**, or **Cancel**. The model only points at older notes, and nothing it writes gets into the file. It can be wrong, so read the card first. The guide has [more about project notes](GUIDE.md#project-notes-automcodemd).

### Chat history
The **clock** next to **+** lists the project's earlier chats, also after a restart of VS Code. Click one to go on with it: the conversation, the mode, the pins and **Undo** are back, and the model knows what was said. AutomCode never deletes a chat by itself; the trash can in the list does. The guide has [more about the chat history](GUIDE.md#new-chat-and-chat-history).

## Skills
A skill is a text file with instructions for one kind of task. Type `/`, pick the skill and write your request behind its name:

```text
/diag /windows-service-check why did the Print Spooler stop?
```

- **Only its name calls a skill.** AutomCode never picks one by itself.
- **It runs in the mode you are in,** with that mode's tools and model. `/diag` in front chooses the mode.
- **It can't give the model any rights,** and scripts in a skill are never run.

`/skills` lists all skills. The four modes are there too, because their instructions are files of the same kind. Click a name to read or change its file; the change counts from your next message on. What a mode may do stays the same, whatever its file says.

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

The guide says how to [use a second folder with skills](GUIDE.md#skills), such as a shared one, and what an update does with files you changed.

## Second brains
A second brain is a folder with your own notes on one topic, such as your network at home or your garden. Connect one for each topic, as many as you like. Every chat then looks into them, in every mode and whatever project is open.

![On the left, two pages of a second brain answer a question. On the right, a new page waits for your OK.](media/second-brains.png)

### Add a second brain
Type `/brains`, choose **Add a brain…** and pick a folder, empty or with notes in it. AutomCode asks for a name, for one sentence about what it holds, and for the tag of your [private notes](#private-notes). Then it creates what is missing, and changes no file that is there:

```text
homelab\
├─ BRAIN.md        its name, what it holds, and the rules for its pages
├─ inbox\          new notes and files that you haven't sorted yet
├─ raw\            sources as they came
└─ wiki\           a page for each topic; chats look only in here
   └─ index.md     a line for each page, below a heading for its topic
```

- **The pages are Markdown files** in `wiki`. Write them in VS Code, Obsidian or any other editor. AutomCode understands links such as `[[Backup]]`, tags and properties.
- **The folder can be in your network,** such as `\\nas\notes\homelab`. On Windows, VS Code blocks a server until you allow it, so AutomCode asks you once. While the server is off, chats go on without that brain and say so.
- **`/brains` lists them all.** A click switches a brain on or off. The buttons next to it open its `BRAIN.md` or disconnect it, and the folder stays as it is.
- **A broken brain can be repaired:** click it in that list. AutomCode writes the lines at the top of its `BRAIN.md` anew and keeps the rest.
- **The model can write pages too.** In Build, ask for example "Add a page about the new router to brains/homelab". AutomCode shows each change and asks first. A change that would drop another page from `index.md` is refused.

### How a chat finds a page
- **The Main Brain knows the topics.** It is built in and tells the model what each brain holds, so the model can find a page even when your question uses other words. AutomCode makes it anew for every message, from each `BRAIN.md` and the headings of each `index.md`.
- **AutomCode looks for pages that share words with your message,** on your PC and without an extra request. The chat shows which ones, and the model reads those it needs without a card.

The search goes by words, not by meaning. So give each page a line in `index.md` with the words you would use in a question.

### Private notes
Some notes should never leave your network. Give them a tag. AutomCode asks for it when you add a brain, and it stands at the top of `BRAIN.md`, where you can change it:

```text
local-only: private
```

A page with this tag, as `tags: [private]` at its top or as `#private` in its text, never goes to a model outside your network: not its text, not its name and not its line in the index. A model on your PC or in your network still gets it. AutomCode asks before such a chat, its transcript or its handoff goes to a server outside.

All other pages can go to the model you use, just like your code, even if they mention a private one. The guide has [more about second brains](GUIDE.md#second-brains).

## Settings
With a server on this PC, AutomCode needs no settings. For the most common changes there is a command: press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS) and type its name.

| What you want | Command or setting |
|---|---|
| Connect another server, or an online API such as Claude | **AutomCode: Add LLM Server** |
| Change or remove an API key | **AutomCode: Set API Key** or **AutomCode: Clear API Key** |
| Give a mode a model of its own | **AutomCode: Assign Models to Modes** |
| Change or remove a server, or hide models | **AutomCode: Manage LLMs** |
| Adapt to a change of an online API | **AutomCode: Edit API Templates** |
| Give a model in Ollama more context | `automcode.contextWindow` |
| Let Auto run more commands, or none | `automcode.auto.safeCommands`, `automcode.auto.scope` |
| Switch off the next step | `automcode.suggestNextStep` |
| Use the colours of your VS Code theme, or a serif font | `automcode.appearance.theme`, `automcode.appearance.font` |
| Add a second folder with skills | `automcode.skills.folder` |
| Put transcripts and handoffs into another folder | `automcode.transcripts.folder` |
| Keep the cache for a longer or shorter time | `automcode.cache.keep` |
| Write down what happens in a chat, to find out why something went wrong | `automcode.diagnostics` |

Your user settings then look like this, for example:

```jsonc
"automcode.servers": [
  { "name": "gpu", "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
],
"automcode.models": { "diag": "my-large-model" }
```

API keys are never in there: VS Code keeps them in its secret storage. The guide explains [all settings](GUIDE.md#9-settings), with examples to paste.

## Files
Everything AutomCode writes for itself goes into one folder in your user profile, never into a project:

```text
%LOCALAPPDATA%\.automcode\     on macOS and Linux: ~/.local/share/.automcode
├─ skills\                     the modes, the default skills and your own
├─ api\                        the known APIs, which you can change
├─ projects\                   one folder per project: chats, attached files, texts of scans, transcripts and handoffs
└─ cache\                      Diag's scripts, the copies for Undo, and the logs
```

- **You can delete the cache** at any time; only Undo for earlier changes and the logs are lost. AutomCode also cleans it up by itself: each time it starts, it deletes what is older than two weeks, or [older than you say](GUIDE.md#where-automcode-keeps-its-files).
- **Chats, attached files, the texts of scans, transcripts and handoffs** stay until you delete them.
- **If you uninstall AutomCode,** the folder stays. Delete it if you don't need it any more. Your second brains aren't in it: they stay in the folders you chose.

## Privacy
- **No telemetry.** AutomCode has no analytics, crash reporting, update checks or cloud fallback. There is no such code, so there is nothing to switch off. Its own problems are only noted in a file on this PC, and only you can [hand it on](#report-a-problem).
- **Network guard.** Every request goes through one guarded function. It lets AutomCode reach this PC, the servers you set up, the hosts you add to `automcode.network.allowedHosts`, and a link you paste, once you allow its host. Everything else is blocked. Public hosts need HTTPS, and while one is in use the header shows "Remote".
- **No cloud models.** Some local servers also offer models that run in their provider's cloud. AutomCode refuses them. An online API gets your code only if you add it yourself.
- **Secrets stay out.** `.env` files, keys and certificates reach the model only after you say yes, and `git diff` says only that they changed. Values that look like keys or passwords are masked in everything AutomCode reads for the model, and in transcripts, handoffs and saved chats. What you type or paste into a message goes as it is. In a picture nothing can be masked, so a card asks before one goes to a server outside your network.
- **Private notes stay in your network.** Name a tag in a second brain, and [pages with this tag](#private-notes) never go to a server outside your network, unless you say yes for a chat that had one.
- **Other computers only after your OK.** For a computer you name in Diag, AutomCode starts your system's own `ssh` or PowerShell remoting. It never asks for a password, and shows you every script first.
- **Isolated chat view.** The chat page has no network access at all: no CDNs, web fonts or remote scripts.

AutomCode can't answer for what happens outside it. VS Code and other extensions have online features of their own, such as updates from the Marketplace, and so may your LLM server. A command you approve can do whatever your shell can.

## Report a problem
When something breaks inside AutomCode, it notes that in a file on your PC: the place in AutomCode's code, the kind of error, the versions and the time. Nothing from your chats and files is in there, no model name and no server address. AutomCode never sends the file, so you hand it on yourself:

1. Run **AutomCode: Report a Problem**. It opens the file. Read it, and delete what you don't want to hand on.
2. Click **Report on GitHub**. AutomCode copies the text and opens a new issue in your browser, where you paste it. Everyone can see an issue. To send the file in another way, click **Show in Folder** instead.

The guide shows [what an entry looks like, and what counts as a problem](GUIDE.md#report-a-problem).

**When nothing broke, but the answer or a step was wrong,** switch on the [diagnostic mode](GUIDE.md#diagnostic-mode), `automcode.diagnostics`. AutomCode then writes down each step of a chat, with the place in its code. That file holds what is in your chat. It stays on your PC, and it isn't meant for a public issue.

## Documents
- [GUIDE.md](GUIDE.md): installing AutomCode, a how-to for every feature, and what to do when something doesn't work.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [DEVELOPMENT.md](DEVELOPMENT.md): running AutomCode from source, trying it with a test server, and the tests.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.

## License
[MIT](LICENSE)
