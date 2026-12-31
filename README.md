# AutomCode

AutomCode is a coding agent for VS Code that works with the AI model (LLM) you choose: on your PC, on a server of your own, or behind an online API such as Claude. It answers questions about your code, plans and makes changes, runs commands, and finds faults on your PC and on other computers. It also takes screenshots, PDFs and Office documents, looks things up in your own notes, and can add to them what a chat found out.

- **You decide.** Every change, command and script of the model waits for your OK, unless you turn on [Auto](#manual-and-auto).
- **It stays private.** There is no telemetry and no cloud fallback. AutomCode contacts only your PC, the servers you set up and the hosts you allow ([more](#privacy)).
- **Any chat model works.** If a model can't call tools by itself, or has room for only a little text, AutomCode adapts to it.

![On the left, a screenshot and a PDF go with a message, and the change waits for your OK. On the right, the menu behind "/" shows the modes, commands and skills.](media/screenshot.png)

**Status:** the current version is 0.19.2, published on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=visualgate.automcode). Replies should no longer end with an offer, such as "Would you like me to fix it?". The model now suggests it as the [next step](#the-next-step) in the text field instead. In Diag, a step that only checks something stays in Diag. Version 0.19.0 brought [`/learn`](#save-what-a-chat-found-out), which saves what a chat found out as a page in a [second brain](#second-brains), a folder with your notes. With `@homelab` in a message, you ask the brain with this name. In [Auto](#manual-and-auto), many more commands and scripts that only read run without asking. More passwords are masked before the model reads them, and it can now change the code around them. If you use Auto, please update: 0.19.0 also closed gaps in the check that decides what runs without asking. The [changelog](CHANGELOG.md) lists every change.

## Index
Every feature has a line that starts with **Set up**. It says what to do before you can use it, or that there is nothing to do. The [guide](GUIDE.md) has the details.

- [**Get started**](#get-started)
  - [Install](#install): from the Marketplace, and how to update or remove it
  - [Connect a model](#connect-a-model): [on this PC](#a-model-on-this-pc), [on a server of your own](#a-server-of-your-own), [an online API](#an-online-api), or [one for each mode](#a-model-for-each-mode)
  - [Send the first message](#send-the-first-message): where the chat is, and what to do when nothing answers
- [**Work in the chat**](#work-in-the-chat)
  - [Modes and commands](#modes-and-commands): ask, plan, build or find a fault
  - [Manual and Auto](#manual-and-auto): what waits for your OK, and what may run by itself
  - [The focus](#the-focus): where AutomCode works without asking for access
  - [Attach files](#attach-files): screenshots, PDFs, Office documents and logs
  - [Web links](#web-links): the model reads a page that you paste
  - [The next step](#the-next-step): a suggestion in the empty text field
  - [Chat history](#chat-history): go on with an earlier chat
  - [Transcripts and handoffs](#transcripts-and-handoffs): each chat as a file, and a document for the next session
- [**Find faults with Diag**](#find-faults-with-diag)
  - [In your code and on this PC](#in-your-code-and-on-this-pc): services, event logs, disks and more
  - [On another computer](#on-another-computer): over SSH or PowerShell remoting
- [**Notes and skills**](#notes-and-skills)
  - [Project notes](#project-notes): what the model should always know about a project
  - [Skills](#skills): instructions for one kind of task, and how to [build your own](#build-your-own-skill)
  - [Second brains](#second-brains): folders with your notes, which every chat looks into
  - [Save what a chat found out](#save-what-a-chat-found-out): `/learn` writes a page for a second brain
  - [Private notes](#private-notes): notes that never leave your network
- [**Settings and privacy**](#settings-and-privacy)
  - [Settings](#settings): the most common changes, each with its command or setting
  - [Files](#files): where AutomCode keeps chats, skills and logs
  - [Privacy](#privacy): what goes where, and what never does
- [**Help**](#help)
  - [Report a problem](#report-a-problem): when something breaks, or an answer is wrong
  - [What has been tried](#what-has-been-tried): models, servers and systems
  - [Documents](#documents) and [license](#license)

## Get started
You need VS Code 1.106 or later on Windows, macOS or Linux, and a model: on your PC, on a server, or behind an online API.

### Install
**Set up:** open the Extensions view of VS Code (**Ctrl+Shift+X**, on macOS **Cmd+Shift+X**), search for **AutomCode** and click **Install**. Or run this in a terminal:

```sh
code --install-extension visualgate.automcode
```

- **Update:** VS Code does that by itself.
- **Uninstall:** right-click AutomCode in the Extensions view and choose **Uninstall**. [Its folder](#files) with your chats and skills stays until you delete it.
- **Build it yourself:** the code on GitHub can be ahead of the published version. To use it, you need Node.js 22 or later and git ([the steps](GUIDE.md#build-it-yourself)).

### Connect a model
AutomCode has no model of its own, it uses yours. The header at the top of the chat shows which one. Click it to pick another.

#### A model on this PC
**Set up:** start one of these, and AutomCode finds it by itself.

| Program | What to do there |
|---|---|
| [Ollama](https://ollama.com) | Install it, and get a model with `ollama pull <model>`. On Linux, run `ollama serve` if it isn't running yet |
| [LM Studio](https://lmstudio.ai) | Download a model. Then open the **Developer** tab and turn on **Start server** |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) | Run `llama-server -m <model>.gguf` |
| [Jan](https://jan.ai) | Open **Settings › Local API Server**, choose a model and click **Start Server** |
| LocalAI, vLLM or KoboldCpp | Start it with a model, on its usual port |

If you start it after VS Code, just send your message: AutomCode looks again. For another port, add the address as in the next part. Once you have added a server yourself, AutomCode uses only the ones on your list. It puts those it had found on this list too. For one that you start later, run **AutomCode: Add LLM Server**.

#### A server of your own
Any server with an OpenAI-compatible or Anthropic-compatible API, in your network or over HTTPS.

**Set up:**
1. Press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS) and run **AutomCode: Add LLM Server**.
2. Choose **Another address…** and paste the URL from the server's docs, such as `http://192.168.1.20:11434` or `https://llm.example.com/v1/chat/completions`.
3. Type the API key if AutomCode asks for one, and choose a model. If AutomCode knows another server already, it also asks which modes should use the new one.

A server on another PC has to accept connections from your network. Set `OLLAMA_HOST=0.0.0.0` for Ollama, start `llama-server` with `--host 0.0.0.0`, or turn on **Serve on Local Network** in LM Studio. Everyone in your network can use it then. A server outside your network needs an `https://` address.

#### An online API
Claude, OpenAI, Gemini, Mistral, xAI, Groq, DeepSeek, Qwen, Kimi, GLM, OpenRouter, Microsoft Foundry or AWS Bedrock. Your code then leaves your PC, and the provider charges for each message.

**Set up:**
1. Get an API key from the provider.
2. Run **AutomCode: Add LLM Server** and choose the API from the list.
3. Paste the key, and choose a model.

The guide says [what is special about some of them](GUIDE.md#online-apis), and what to do when a provider changes something.

#### A model for each mode
Each [mode](#modes-and-commands) can have a model of its own, such as a fast one for Ask and a large one for Diag.

**Set up:** connect the models as above. Then run **AutomCode: Assign Models to Modes**, choose a mode, and choose its model.

### Send the first message
**Set up:** open your project with **File › Open Folder**. The chat is in the Secondary Side Bar on the right. Write a question and press **Enter**, or type `/` to see what there is.

- **The chat is hidden?** Click the AutomCode icon in the Activity Bar, or press **Ctrl+Alt+B** (**Cmd+Alt+B** on macOS). You can also [move it to the left](GUIDE.md#where-it-lives).
- **The header says "No server"?** Start your server and send your message: AutomCode looks again. **Add server** in the empty chat adds one.
- **It doesn't read your files?** The note above the text field says why: no folder is open, or you haven't trusted the folder in VS Code.
- **Something else doesn't work?** The guide has a [list of messages and what to do](GUIDE.md#8-troubleshooting).

## Work in the chat

### Modes and commands
**Set up:** nothing to do. Type `/` in the empty text field, and a menu shows the modes, the commands and the [skills](#skills).

| Mode | What it is for | What it may do |
|---|---|---|
| `/ask` | Questions and explanations | Read and search files, read links, ask you questions |
| `/plan` | A step-by-step plan before any code. It ends with a **Build this plan** card | The same as Ask |
| `/build` | Changes | Also edit, create and delete files, and run commands |
| `/diag` | [Faults](#find-faults-with-diag) in code, on this PC or on another computer | Read files and run checks. A script that could change something always asks. It never edits a file |

`/plan add a login` switches to Plan and sends "add a login". The buttons below the text field switch the mode too.

| Command | What it does |
|---|---|
| `/brains` | Lists your [second brains](#second-brains), to connect them and to switch them on or off |
| `/compact` | Replaces older turns with a summary, to free context. AutomCode does it by itself before the context is full |
| `/handoff` | Writes a [document for the next session](#transcripts-and-handoffs) |
| `/learn` | [Saves what the chat found out](#save-what-a-chat-found-out) as a page in a second brain |
| `/new` | Starts a new chat. The old one stays in the [chat history](#chat-history) |
| `/remember` | Adds a note to the [project notes](#project-notes), and corrects the older ones |
| `/skills` | Lists the modes and skills, and opens their files |
| `/undo` | Undoes the last change |

**Enter** sends, **Shift+Enter** starts a new line, and **Esc** stops a reply but keeps what arrived. **Retry** below it asks again. While the model writes a long file, the chat shows how far it is, such as "Writing src/app.ts… 120 lines" (not with Ollama, which sends a file in one piece). The buttons in the header open the chat's transcript, write a handoff, list your earlier chats and start a new one.

### Manual and Auto
In **Manual**, each edit, delete, command and script shows a card in the chat and waits for your OK. The card of an edit shows the changed lines, with **Apply**, **Open diff** and **Reject**, and you can undo the edit later. After several changes, **Undo all** below the reply takes them back in one go. The card of a command shows it exactly as it runs, and says what it is for. What a command did can't be undone.

In **Auto**, AutomCode changes, creates and deletes files inside the [focus](#the-focus) without asking, and you can undo that too. It runs commands that only read, such as `git status` or `ls`, also several in one line. In [Diag](#find-faults-with-diag), it runs scripts that only read. On macOS and Linux these are only simple ones: a script with a variable or a loop asks.

**Set up:** nothing to do for Manual, because every new chat starts in it. For Auto, click the **Ⓐ** button next to Send. It counts for this chat only. If Auto should run more commands, such as `npm test`, add them in your [user settings](#settings):

```jsonc
"automcode.auto.safeCommands": ["read-only commands", "npm test"]
```

The entry `read-only commands` stands for AutomCode's own [list of commands that only read](GUIDE.md#let-auto-run-more-or-less). If you have a list from an earlier version, it works as before. Add this entry to it to get the new ones.

Even in Auto, it asks before:
- commands that run your project's own code, unless you added them
- `git push`, installs, network and system commands
- changes outside the focus, such as in a second brain, or in AutomCode's own folder
- changes in `.git`, `.vscode`, `node_modules` and the like, because what stands there can start a program
- commands in a folder outside the workspace
- reading a file outside the focus, in a script of Diag too
- reading a [link](#web-links) from a host that you haven't allowed yet
- connecting to another computer, and every script for it
- commands that could show [private notes](#private-notes) to a model outside your network
- replacing more than one older note after `/remember`
- saving a page with `/learn`
- reading or changing files that may hold secrets

### The focus
The focus is where AutomCode works without asking for access: every open folder, until you pin one.

**Set up:** nothing to do. To pin a folder or file, right-click it in the Explorer and choose **Add to Chat**, or drag it onto the Focus view under the chat.

- **A pinned folder** makes the focus smaller: AutomCode then works only there. You can pin several.
- **A pinned file** gives the model its text with every message. A picture, a PDF or an Office file goes with your next message instead.
- **Anything outside needs your OK,** except reading the pages of your second brains, and, in Auto, what Diag looks up about this PC, such as services, event logs and the names of files.
- **The model gets a list with the names of your files,** also of up to 20 that Git ignores, such as `.env`. What is in them isn't on this list. To keep names back, put them into a file `.automcodeignore` in the project, written like a `.gitignore`. It is no lock: when the model knows the path of such a file, it can still open it ([more](GUIDE.md#focus)).

The guide has [more about the focus](GUIDE.md#focus), also with several projects open.

### Attach files
Show the model a screenshot, or give it a log, a PDF, or a Word, Excel or PowerPoint file. It gets the text, and it can open the file again later when it needs it.

**Set up:** nothing to do for text, PDF and Office files. For pictures and [scans](GUIDE.md#scans), choose a model that sees pictures; its description often says "vision". For `llama-server`, such a model also needs its second file, the `mmproj`.

- **To attach a file,** paste it with **Ctrl+V** (**Cmd+V** on macOS), click the paper clip, or drag it onto the chat. If nothing happens when you drop it, hold **Shift**.
- **A message takes** up to 10 files, each of up to 20 MB.
- **Files with a password** and the old formats `.doc`, `.xls` and `.ppt` can't be read. Save them as `.docx`, `.xlsx`, `.pptx` or PDF first.

The guide has [more about files](GUIDE.md#attach-files), such as what the model sees of a table or a chart.

### Web links
Paste a link into your message, and the model answers from what is there: a web page, a text document or an API description (OpenAPI or Swagger JSON). AutomCode never calls an API itself.

**Set up:** nothing to do. AutomCode asks before it contacts a new host. To read a host without a question, add it to your [user settings](#settings):

```jsonc
"automcode.network.allowedHosts": ["docs.example.com"]
```

The guide has [more about links](GUIDE.md#links).

### The next step
When something clearly follows from a reply, the empty text field shows it in gray. **Tab** takes it, and **Enter** sends it. AutomCode never sends it by itself, and a change shows the same card as any other.

![On the left, the reply explains a bug, and the text field suggests the fix in gray. On the right, after Tab and Enter, Build shows the change and waits for your OK.](media/next-step.png)

**Set up:** nothing to do. To switch it off, set `automcode.suggestNextStep` to `false`.

The model writes the step at the end of its reply, so it takes no further request. Often there is none, such as after a plain fact or when the work is done ([more](GUIDE.md#the-next-step)).

### Chat history
The **clock** next to **+** lists the project's earlier chats, also after a restart of VS Code. Click one to go on with it: the conversation, the mode, the pins and **Undo** are back, and the model knows what was said.

**Set up:** nothing to do. AutomCode never deletes a chat by itself; the trash can in the list does ([more](GUIDE.md#new-chat-and-chat-history)).

### Transcripts and handoffs
Each chat is also written to a Markdown file, its transcript. A handoff is a document for the next session: the goal, what was done, and what is still open.

**Set up:** nothing to do. The buttons in the header open the transcript and write a handoff. **Use as Context** in the title bar of such a file starts a new chat with it. To keep both in a folder of your own, name it in your [user settings](#settings):

```jsonc
"automcode.transcripts.folder": "~/Documents/AutomCode"
```

## Find faults with Diag

### In your code and on this PC
Diag looks for the cause of a fault. It reads your code, and it writes short scripts that look at your system, such as its services, logs, disks or memory. Each script waits for your OK, and Diag answers from what it prints. In [Auto](#manual-and-auto), scripts that only read run by themselves. Diag never edits a file.

![On the left, Diag shows a script and what it is for, and waits for your OK. On the right, in Auto, two scripts that only read ran by themselves, and the answer names the cause and the fix.](media/diag.png)

**Set up:** nothing to do, not even an open folder. Just ask, as in the picture, or for example:

```text
/diag what uses the most memory?
```

The picture is from Windows, where the scripts are for PowerShell. On macOS and Linux, Diag writes them for `sh`. The row **System check: this PC** is a small script of AutomCode's own. It runs without asking, before the first answer of Diag in a chat, and only finds out which system this is and whether you are an administrator.

The scripts run with the rights that VS Code has. When a check needs an administrator, Diag names it as a gap ([more](GUIDE.md#diag-find-problems)).

### On another computer
Diag can do the same on another computer with Windows, Linux or macOS. It signs in as you, and never asks for a password.

**Set up,** once for each computer, one of these:
- **SSH:** `ssh web01` has to work in a terminal without a password. So put your SSH key on that computer, and connect once by hand to confirm its key.
- **PowerShell remoting,** from Windows to Windows: run `Enable-PSRemoting` on that computer, in a PowerShell that you started as administrator. Your Windows account needs the right to use it.

Then name the computer in your question, such as `/diag which services failed on web01?` A card asks how to connect, and every script for it waits for your OK, in Auto too.

## Notes and skills

### Project notes
An `AUTOMCODE.md` in the project root tells the model what it should always know, such as the build command, the code style or folders to leave alone. The model answers in English. If you want another language, say so there, for example "Reply in German."

**Set up:** send a note with `/remember`. AutomCode creates the file if there is none:

```text
/remember Use yarn, not npm
```

You can also write the file yourself. If a project has an `AGENTS.md` for other coding agents and no `AUTOMCODE.md`, AutomCode uses that file in the same way.

If an older note says the opposite, is out of date or says the same, a card shows it: **Replace** it, **Keep both**, or **Cancel**. The model only points at older notes, and nothing it writes gets into the file. It can be wrong, so read the card first. In Auto, a single older note is replaced without a card. The guide has [more about project notes](GUIDE.md#project-notes-automcodemd).

### Skills
A skill is a text file with instructions for one kind of task. Type `/`, pick the skill and write your request behind its name:

```text
/diag /windows-service-check why did the Print Spooler stop?
```

**Set up:** nothing to do for this one, because it comes with AutomCode. For others, [build your own](#build-your-own-skill).

- **Only its name calls a skill.** AutomCode never picks one by itself.
- **It runs in the mode you are in,** with that mode's tools and model. `/diag` in front chooses the mode.
- **It can't give the model any rights,** and scripts in a skill are never run.

`/skills` lists all skills. The four modes are there too, because their instructions are files of the same kind. Click a name to read or change its file; the change counts from your next message on. What a mode may do stays the same, whatever its file says.

### Build your own skill
A skill is a folder with a `SKILL.md` (the [Agent Skills](https://agentskills.io) format). It needs no code and no setting.

**Set up:**
1. Type `/skills` and click **Open the skills folder**.
2. Add a folder with the name of your skill, such as `code-review`, and put a file `SKILL.md` into it, like the one below.
3. Type `/`. Your skill is in the menu, without a reload. Use it, for example `/ask /code-review src/cart.ts`.

```markdown
---
name: code-review
description: Review a file for bugs, unclear names and missing tests. Use for code reviews.
---
# Code review
1. Read the file that the user names, and the files of the project that it uses.
2. List the bugs first, each with its line, what goes wrong and the fix.
3. Then list unclear names and missing tests, at most five in all.
4. If you find nothing, say so. Don't change any file.
```

If it isn't in the menu, `/skills` says why. These rules go wrong most often:
- `name` is exactly the name of the folder: only lowercase letters, digits and hyphens. The names of modes and commands, such as `plan` or `undo`, are taken.
- `description` is required. The menu shows it next to the name.
- Longer material goes into more files in the same folder, such as `references/api.md`. Name them in the `SKILL.md`, and the model reads them when it needs them.

[The skill that comes with AutomCode](examples/skills/windows-service-check/SKILL.md) is a longer example. The guide says how to [use a second folder with skills](GUIDE.md#skills), such as a shared one, and what an update does with files you changed.

### Second brains
A second brain is a folder with your own notes on one topic, such as your network at home or your garden. Connect one for each topic, as many as you like. Every chat then looks into them, in every mode and whatever project is open.

![On the left, a message with @homelab is answered from this second brain, and typing "@" lists all of them. On the right, /learn has written a page about what the chat found out, and it waits for your OK.](media/second-brains.png)

**Set up:**
1. Type `/brains`, choose **Add a brain…** and pick a folder, empty or with notes in it.
2. Answer three questions: a short name, one sentence about what it holds, and the tag of your [private notes](#private-notes), if you have any. AutomCode then creates what is missing, and changes no file that is there.
3. Put your notes into `wiki`, as Markdown files. Write them in VS Code, Obsidian or any other editor; links such as `[[Backup]]`, tags and properties work too.
4. Give each page a line in `index.md`, with the words you would use in a question. The search goes by words, not by meaning.

```text
homelab\
├─ BRAIN.md        its name, what it holds, and the rules for its pages
├─ inbox\          new notes and files that you haven't sorted yet
├─ raw\            sources as they came
└─ wiki\           a page for each topic; chats look only in here
   └─ index.md     a line for each page, below a heading for its topic
```

For each message, AutomCode looks for pages that share words with it, on your PC and without an extra request. The chat shows which ones, and the model reads those it needs without a card. It also gets the topics of each brain, from the headings in `index.md`, so it can find a page when your question uses other words.

- **`@homelab` in your message asks this brain,** also when it is off. For this one message, the model gets the index of the brain, which helps when you ask in other words than your notes.
- **`/brains` lists them all.** A click switches a brain on or off, or repairs a broken one. The buttons next to it open its `BRAIN.md` or disconnect it, and the folder stays as it is.
- **The folder can be in your network,** such as `\\nas\notes\homelab`. On Windows, VS Code blocks a server until you allow it, so AutomCode asks you once. While the server is off, chats go on without that brain and say so.
- **The model can write pages too.** In Build, ask for example "Add a page about the new router to brains/homelab". AutomCode shows each change and asks first, in Auto too, unless the brain's folder is open or pinned. A change that would drop another page from `index.md` is refused.

The guide has [more about second brains](GUIDE.md#second-brains).

### Save what a chat found out
`/learn` saves what a chat found out as a page in a [second brain](#second-brains), so that later chats have it. The picture above shows its card.

**Set up:** connect a second brain. A new page goes into its `inbox`, where chats don't look. Read it there, move it to `wiki`, and give it a line in `index.md`. If `/learn` should put it into `wiki` itself, with its line, open the `BRAIN.md` with the button in the list behind `/brains`, and add this line between the two lines with `---` at its top, below `name:`:

```text
learn: wiki
```

Type `/learn` when the chat has found something out, or say what to save, such as `/learn how the backup runs`. With several brains, you can name one: `/learn @homelab how the backup runs`. You see the page before it is saved, in Auto too, and **Undo** takes it back. If the brain has a page about the same thing, the new text goes to its end, or into a note in the `inbox` that links to it.

The guide has [the details](GUIDE.md#save-what-a-chat-found-out).

### Private notes
Some notes should never leave your network. Give them a tag, and AutomCode keeps them away from every model outside it.

**Set up:** name the tag when you add the brain. It stands at the top of `BRAIN.md`, where you can add or change it later:

```text
local-only: private
```

Then give the tag to a page, as `tags: [private]` at its top or as `#private` in its text. A model outside your network gets nothing of this page: not its text, not its name and not its line in the index. A model on your PC or in your network still gets it. AutomCode asks before such a chat, its transcript or its handoff goes to a server outside.

All other pages can go to the model you use, just like your code, even if they mention a private one. What `/learn` saves from a chat that had a private note gets the tag too.

## Settings and privacy

### Settings
With a server on this PC, AutomCode needs no settings.

**Set up:** press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS), and type the name of the command. For a setting, run **Preferences: Open User Settings (JSON)** in the same way, and paste the entry between the outer `{ }`, with a comma between entries.

| What you want | Command or setting |
|---|---|
| Connect another server, or an online API such as Claude | **AutomCode: Add LLM Server** |
| Change or remove an API key | **AutomCode: Set API Key** or **AutomCode: Clear API Key** |
| Give a mode a model of its own | **AutomCode: Assign Models to Modes** |
| Change or remove a server, or hide models | **AutomCode: Manage LLMs** |
| Adapt to a change of an online API | **AutomCode: Edit API Templates** |
| Give a model in Ollama more context | `automcode.contextWindow` |
| Let Auto run more commands, or none | `automcode.auto.safeCommands`, `automcode.auto.scope` |
| Read links of a host without asking | `automcode.network.allowedHosts` |
| Get answers in another language | `/remember Reply in German.` in [each project](#project-notes) |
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

### Files
Everything AutomCode writes for itself goes into one folder in your user profile, never into a project:

```text
%LOCALAPPDATA%\.automcode\     on macOS and Linux: ~/.local/share/.automcode
├─ skills\                     the modes, the default skills and your own
├─ api\                        the known APIs, which you can change
├─ projects\                   a folder per project: chats, files, transcripts and handoffs
└─ cache\                      Diag's scripts, the copies for Undo, and the logs
```

**Set up:** nothing to do. To open the folder, type `/skills`, click **Open the skills folder** and go one folder up.

- **You can delete the cache** at any time; only Undo for earlier changes and the logs are lost. AutomCode also cleans it up by itself: each time it starts, it deletes what is older than two weeks, or [older than you say](GUIDE.md#where-automcode-keeps-its-files).
- **Chats, attached files, the texts of scans, transcripts and handoffs** stay until you delete them.
- **If you uninstall AutomCode,** the folder stays. Delete it if you don't need it any more. Your second brains aren't in it: they stay in the folders you chose.

### Privacy
**Set up:** nothing to do, except for [private notes](#private-notes), which need a tag.

- **No telemetry.** AutomCode has no analytics, crash reporting, update checks or cloud fallback. There is no such code, so there is nothing to switch off. Its own problems are only noted in a file on this PC, and only you can [hand it on](#report-a-problem).
- **Network guard.** Every request goes through one guarded function. It lets AutomCode reach this PC, the servers you set up, the hosts you add to `automcode.network.allowedHosts`, and a link you paste, once you allow its host. Everything else is blocked. Public hosts need HTTPS, and while one is in use the header shows "Remote".
- **No cloud models.** Some local servers also offer models that run in their provider's cloud. AutomCode refuses them. An online API gets your code only if you add it yourself.
- **Secrets stay out.** `.env` files, keys and certificates reach the model only after you say yes, and `git diff` says only that they changed. The model does get the names of such files, unless an [`.automcodeignore`](#the-focus) keeps them back. Values that look like keys or passwords are masked in everything AutomCode reads for the model, also in tables of Excel, Word, PDF files and web pages, and in transcripts, handoffs and saved chats. The model sees `«masked»` in their place. It can still change the code around them, and your file keeps the value.
- **AutomCode can't recognize every secret.** A password without a name in front of it looks like any other word. What you type or paste into a message goes as it is. In a picture nothing can be masked, so a card asks before one goes to a server outside your network.
- **Private notes stay in your network.** Name a tag in a second brain, and [pages with this tag](#private-notes) never go to a server outside your network, unless you say yes for a chat that had one.
- **Other computers only after your OK.** For a computer you name in Diag, AutomCode starts your system's own `ssh` or PowerShell remoting. It never asks for a password, and shows you every script first.
- **Isolated chat view.** The chat page has no network access at all: no CDNs, web fonts or remote scripts.

AutomCode can't answer for what happens outside it. VS Code and other extensions have online features of their own, such as updates from the Marketplace, and so may your LLM server. A command you approve can do whatever your shell can.

## Help
When you see a message that you don't know, look it up in the guide's [list of messages and what to do](GUIDE.md#8-troubleshooting).

### Report a problem
When something breaks inside AutomCode, it notes that in a file on your PC: the place in AutomCode's code, the kind of error, the versions and the time. Nothing from your chats and files is in there, no model name and no server address. AutomCode never sends the file, so you hand it on yourself:

1. Run **AutomCode: Report a Problem**. It opens the file. Read it, and delete what you don't want to hand on.
2. Click **Report on GitHub**. AutomCode copies the text and opens a new issue in your browser, where you paste it. Everyone can see an issue. To send the file in another way, click **Show in Folder** instead.

The guide shows [what an entry looks like, and what counts as a problem](GUIDE.md#report-a-problem).

**When nothing broke, but the answer or a step was wrong,** use the [diagnostic mode](GUIDE.md#diagnostic-mode). AutomCode then writes down each step of a chat, with the place in its code. That file holds what is in your chat. It stays on your PC, and it isn't meant for a public issue.

**Set up** the diagnostic mode: set `automcode.diagnostics` to `true`, and do the same thing again in a new chat. Then run **AutomCode: Report a Problem** and choose **This chat, step by step**.

### What has been tried
- **More than 1,000 tests** cover the features above, against a test server and on Windows. On a real Mac or Linux computer, AutomCode hasn't been tried yet.
- **Few real models have been tried** so far: three over the OpenAI-compatible API, among them `google/gemma-4-e4b` in LM Studio, and Claude over Anthropic's own. The other online APIs are set up from their docs. Ollama's own API has only been tried with the test server.
- **Second brains** and `/learn` have been tried with two of the first three models, and a brain in the network only with a share on a Windows PC. The next step and attached files have been tried with one model.
- **Other computers in Diag** have been tried over SSH, with a server on the same PC. PowerShell remoting has only been tried up to the connection.

If something doesn't work for you, please [report it](#report-a-problem).

### Documents
- [GUIDE.md](GUIDE.md): installing AutomCode, a how-to for every feature, and what to do when something doesn't work.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
- [DEVELOPMENT.md](DEVELOPMENT.md): running AutomCode from source, trying it with a test server, and the tests.
- [ARCHITECTURE.md](ARCHITECTURE.md): decisions, modules, the safety rules, design tokens and the sidebar layout.
- [HISTORY.md](HISTORY.md): what was decided, tried and measured along the way.
- [RESEARCH.md](RESEARCH.md): what we learned from Claude Code, Cline, Roo Code, Kilo Code and Continue, and from the local LLM servers.

### License
[MIT](LICENSE)
