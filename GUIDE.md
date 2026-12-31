# AutomCode: install and usage guide

AutomCode is a coding agent for VS Code that runs against an LLM server you control: one on your PC, one on your network, or one you reach over HTTPS. This guide covers installing it, connecting a server, and how to use each feature. For how it works inside, see [ARCHITECTURE.md](ARCHITECTURE.md), and for working on AutomCode itself [DEVELOPMENT.md](DEVELOPMENT.md).

## Contents
1. [What you need](#1-what-you-need)
2. [Install](#2-install)
3. [Connect an LLM server](#3-connect-an-llm-server)
4. [The chat](#4-the-chat)
5. [Working with the agent](#5-working-with-the-agent)
6. [Records: transcripts, handoff and context](#6-records-transcripts-handoff-and-context)
7. [Privacy and safety](#7-privacy-and-safety)
8. [Troubleshooting](#8-troubleshooting)
9. [Settings](#9-settings)

## 1. What you need
- **VS Code 1.106 or later**, on Windows, macOS or Linux. AutomCode is mostly tested on Windows.
- **An LLM server.** Any of these works:
  - [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai) or llama.cpp's `llama-server` on your PC. AutomCode finds them by itself.
  - vLLM or any other server with an OpenAI-compatible API (`/v1/chat/completions`) or an Anthropic Messages API (`/v1/messages`), on your network or over HTTPS.
- **A chat model.** Any instruction-tuned model works. A model with native tool calls works best; one without them gets the tools in text form (see [Models without tool calls](#models-without-tool-calls)). For screenshots, take one that [sees pictures](#attach-files).
- **Only to [build it yourself](#build-it-yourself):** Node.js 22 or later and git.

## 2. Install
AutomCode is on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=visualgate.automcode). The current version is 0.19.2.
- **In VS Code:** open the Extensions view (**Ctrl+Shift+X**), search for **AutomCode** and click **Install**. The extension ID is `visualgate.automcode`.
- **On the command line:** `code --install-extension visualgate.automcode`

Reload VS Code if it asks. The AutomCode icon (a speech bubble with `< >`) appears in the Activity Bar, and the chat opens in the Secondary Side Bar on the right.

**Update:** VS Code does that by itself. If you still have `kjabbes.automcode` (0.5.0 or earlier), uninstall it first, then set your API keys again. Your settings stay. **Uninstall:** in the Extensions view, right-click AutomCode › **Uninstall**. AutomCode's folder with your transcripts and skills stays; delete it if you don't need them any more (see [Where AutomCode keeps its files](#where-automcode-keeps-its-files)).

### Build it yourself
The code on GitHub can be ahead of the published version. The [changelog](CHANGELOG.md) then starts with a part called "Unreleased", and this guide describes it already. To use it, build the `.vsix` package:

```sh
git clone https://github.com/kjabbes/AutomCode.git
cd AutomCode
npm install
npm run package
```

This writes `automcode-<version>.vsix` into the folder. `npm run package` fetches the packaging tool (`@vscode/vsce`, a fixed version) from the npm registry the first time.

To install it, click **…** at the top of the Extensions view, choose **Install from VSIX…** and pick the file, or run `code --install-extension automcode-<version>.vsix`. It replaces the version you have.

To update it, run `git pull` and `npm install`, then build and install it again: VS Code doesn't update an extension that comes from a file. To go back to the published version, uninstall AutomCode and install it from the Marketplace.

## 3. Connect an LLM server
The header at the top of the chat always shows the state:

| Header | Meaning |
|---|---|
| Local · *model* | Connected to a server on this PC. |
| LAN · *model* | Connected to a server on your network. |
| Remote · *host* · *model*, with a globe | Connected to a public host over HTTPS. The marker stays as long as it is in use. |
| Looking for a server… | AutomCode is probing. A message that you send now waits until it has found one. |
| No server | Nothing answered. Send a message anyway: the reply says where AutomCode looked and what to do. |

The dot before the label turns amber when something needs your attention, such as a model the settings ask for that isn't there; hover over the header to read why. A click on it picks another model.

### A server on this PC
Start Ollama, LM Studio or `llama-server`. With no server configured, AutomCode looks on `127.0.0.1` at the usual ports of Ollama (11434), LM Studio (1234), llama.cpp (9931), LocalAI (8080), vLLM (8000), Jan (1337) and KoboldCpp (5001), and connects to every server it finds. In LM Studio, the server has to be switched on first: open the **Developer** tab and turn on **Start server**. If you start the server after VS Code, just send your message or press **Retry**: AutomCode looks again by itself. **AutomCode: Find LLM Server** does the same by hand.

### Online APIs
Run **AutomCode: Add LLM Server** and choose one from the list: Claude, OpenAI, Gemini, Mistral, xAI, Groq, DeepSeek, Qwen, Kimi, GLM, OpenRouter, Microsoft Foundry or AWS Bedrock. AutomCode knows the address, and asks for your API key and the model. With Foundry and Bedrock it first asks for the name of your resource or your region.

- **Your code leaves this PC then,** and the provider charges for each message. AutomCode never adds an online API by itself.
- **Some models get the tools described in text,** because their API wants something for tools that AutomCode doesn't send. That is so for Gemini, DeepSeek and the newer models of OpenAI.
- **With Claude, long runs cost less than they look.** The whole conversation goes out with each step. AutomCode asks Claude to keep it for five minutes, and what Claude reads again within that time costs only a fraction. A single short question costs a little more that way. If you don't want it, take `cache_control` out of the template (see below).
- **A model can decline a request.** The chat then says so, with the reason if the API gives one. Put your question another way in a new chat, because the declined one stays in this chat, or choose another model.
- **Not possible:** Google's Vertex AI, whose access ends after an hour. Use Gemini with an API key instead.
- The addresses are from the providers' docs of December 2026. So far only Claude has been tried with a real key, so please report one that doesn't work.

**When a provider changes something,** you don't have to wait for a new version. **AutomCode: Edit API Templates** opens the file with all APIs, and its first lines say how it works. Save it, and the change counts from your next message. When an API refuses a message, **Edit template** next to **Retry** opens the same file. You can also put a newer copy of the file in its place, or add an API of your own:

```json
"My gateway": {
  "url": "https://llm.example.com/v1/chat/completions",
  "request": { "temperature": null },
  "models": { "big-*": { "top_p": 0.9 } }
}
```

`request` is for all models of the API, and `models` for single ones. A value adds a field to each request, and `null` leaves one out. Keys never go into this file. If a later version of AutomCode brings newer templates, yours stay next to them under a name with their date, and the APIs you added are taken over.

### Any other server
Run **AutomCode: Add LLM Server**, choose **Another address…** and paste the URL from the server's docs. It checks the server, offers its models and writes the entry into your user settings. Or add the entry yourself:

```jsonc
// settings.json (user settings)
"automcode.servers": [
  { "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
]
```

- The URL can be the full endpoint, as above, or just the server's address: AutomCode works out the API from it.
- **API key:** if the server needs one, AutomCode asks for it and keeps it in VS Code's secret storage, never in the settings. **AutomCode: Set API Key** and **Clear API Key** change it later.
- **Public hosts need HTTPS.** A host on your network (`192.168.x.x`, `*.local`, a single-label name) may use plain HTTP.
- Once the list has an entry, AutomCode uses only the listed servers and stops searching this PC. Add LLM Server copies the servers it found into the list first.
- `automcode.servers` is read from your user settings only, so a workspace you open can't add servers.

### Models
- **The default model** is the entry's `model`, else the first model the server lists that can chat. Models that turn text into vectors (embedding models such as `nomic-embed-text`) are skipped; AutomCode tells them by their name. **AutomCode: Select Model** picks another. So does a click on the header, unless the mode you are in has a model of its own: then it changes that one, and the other modes keep theirs.
- **Cloud models are refused.** Ollama can serve models that actually run on ollama.com (names ending in `-cloud`). AutomCode never picks them and never sends them your code; the model picker marks them with a cloud.
- **A model per mode:** run **AutomCode: Assign Models to Modes**, choose a mode, Default or Summaries, and then a model. **Use the default** takes it back. In `settings.json` the same looks like this: `"automcode.models": { "plan": "big-model", "build": "fast-model" }`. A value is a model name or the name of a server in `automcode.servers`. `"summary"` picks the model that writes compaction summaries.
- **Change, hide or remove:** run **AutomCode: Manage LLMs**. It lists your servers with the models in use. Choose a server to change its model or its API key, to choose which of its models AutomCode shows, or to remove it from `automcode.servers`.
  - A hidden model is in no list and is never chosen by itself, but one that your settings name still works.
  - If a mode uses what you take away, AutomCode names the mode and asks for a replacement first. It never deletes a model on the server.
- **Long lists:** of an API with more than 30 models, the lists show the ones you use. The row **All … models** opens the rest, where you can type a part of the name.
- Both commands are also at the end of the list that opens when you click the header.
- **Where a choice goes:** picking a model writes your user settings. If the workspace sets its own `automcode.model`, the choice goes there, because that value counts.
- **Context size:** the context is what the model can read at once, the conversation and your code. AutomCode asks Ollama for 32,768 tokens. With more, the model sees more of your code but needs more memory, for example with `"automcode.contextWindow": 65536`. Other servers set the size when they load the model: AutomCode uses the one that vLLM, LM Studio or llama.cpp reports, and this setting where a server doesn't say. Online APIs often take a million tokens. AutomCode uses up to 128,000 of them, because the whole conversation goes out with each message and you pay for it. For more, set `contextWindow` in the server's entry.
- **Per server:** an entry can set its own `contextWindow` and `temperature`, for a model that needs them. Summaries use that temperature too. If the [API template](#online-apis) of the server leaves the temperature out, as for Claude, none is sent.

### Models without tool calls
Some models have no native tool calls, or their server's chat template has none. AutomCode notices this from the server, or from the server's refusal, and from then on describes the tools in the system prompt. The model answers with a `tool` block, and AutomCode also reads `json` blocks, `<tool_call>` and `<function=…>` tags, and plain JSON. The call then shows as a normal tool row. Nothing needs to be set; the composer says which form a model uses.

Other model quirks AutomCode handles by itself:
- A model that refuses a setting, such as the temperature: AutomCode asks again without it, and leaves it out from then on. If the server's answer doesn't say what is wrong, it tries once more with only what a request needs. The chat shows an error only if that is refused too.
- A chat template without a system role: the instructions go into the first user message.
- A thinking model: `<think>` blocks and reasoning fields are hidden from the reply and the history.
- A server that ignores streaming: the reply is read in one piece.
- A context that is smaller than requested: AutomCode uses the size the server reports, or the size named in its error when a prompt was too long, and compacts and retries once.

## 4. The chat
### Where it lives
The chat opens in the **Secondary Side Bar** on the right, so the Explorer keeps its place on the left. **Ctrl+Alt+B** (**Cmd+Alt+B** on macOS) shows and hides it, and **AutomCode: Open Chat** brings it up from anywhere. The AutomCode icon in the Activity Bar opens it too. The side bar on the left then shows a short note with **Open Chat** and **Move Chat Here**.

To have the chat on the left, click **Move Chat Here**, click the side bar button in the chat's title bar, or run **AutomCode: Move Chat to Primary Side Bar**. The icon then opens the chat on the left, and the same title bar button moves it back. All three set `automcode.location`.

### Modes
Choose the mode in the composer's footer before you send, or type it: `/plan add a login` switches to Plan and sends "add a login". `/plan` alone only switches. Both ways do the same, and the mode's own model (**AutomCode: Assign Models to Modes**) answers either way.

| Mode | What the model may do |
|---|---|
| **Ask** | Read, list and search files, read links, ask you questions. It changes nothing. |
| **Plan** | The same as Ask. A plan ends with a **Build this plan** card. |
| **Build** | Everything: edit, create and delete files, run commands. |
| **Diag** | Find problems: security issues, overengineering, the cause of a fault on this PC or on another computer. It changes no file, and each of its scripts waits for your OK. In Auto, those that only read run by themselves (see [Diag](#diag-find-problems)). |

What a mode may do is fixed in AutomCode, and no text can change it. What the model is told in a mode is a text file: type `/skills` and click the mode to read or change it (see [Skills](#skills)).

### Composer
The footer has the modes on the left, and **Ⓐ** (Auto) and **Send** on the right.
- **Enter** sends, **Shift+Enter** starts a new line, **Esc** stops a reply.
- **Ctrl+V** pastes a screenshot or a file too, and the **paper clip** opens a dialog for files (see [Attach files](#attach-files)).
- **Tab** in the empty field takes the gray [next step](#the-next-step), if there is one.
- **/** in the empty field opens a menu with the [modes](#modes) (`/ask`, `/plan`, `/build`, `/diag`), the commands (`/brains`, `/compact`, `/handoff`, `/learn`, `/new`, `/remember`, `/skills`, `/undo`) and the [skills](#skills). Typing on filters it. The arrow keys and Enter choose, Tab completes and Esc closes it.
- **@** anywhere in your message opens the same menu with your [second brains](#second-brains). `@homelab` uses that brain for this message.
- **Stop** keeps what arrived so far. **Retry** below a stopped or failed reply sends the request again.
- **Copy** below a reply copies all of it, and the button at a code block only the code. You can also select text while the reply still arrives.

### Attach files
Show the model a screenshot, or give it a log, a table or any other file with your message:
- **Ctrl+V** pastes a screenshot, or files that you copied in your file manager. If the clipboard also holds text, as with the cells of a spreadsheet, you get the text.
- **The paper clip** in the text field opens a dialog, and so does **AutomCode: Attach Files…**.
- **Drag** files from your file manager onto the chat. If nothing happens, hold **Shift** while you drop them.

The files stand above the text field until you send, and × takes one out again. A message can have up to 10 files, each of up to 20 MB, and it needs no text.

| What is in the file | What the model gets |
|---|---|
| Text, such as code, a log, CSV or Markdown | The text. Of a long one it gets the start, and it can search the rest and read on. |
| A PDF, or a Word, Excel or PowerPoint file | The text in it, in the same way ([more](#pdf-and-office-files)). If the PDF is a scan, the model reads its pages first ([more](#scans)). |
| A picture, such as PNG, JPEG, GIF, WebP or BMP | The picture, if the model sees pictures. |
| Anything else, such as a ZIP | Only its name, type and size. In Build and Diag, the model can suggest a script that opens it, with the same checks as every script. |

What a file holds counts, not its name. When the model won't get what is in a file, a note above the text field says so before you send.

**The model can look at a file again.** Just ask about it, also days later: the model knows the files by name and opens the one it needs, without a card.
- **A file that you attach belongs to the project,** so every chat there can use it. AutomCode keeps a copy in [its own folder](#where-automcode-keeps-its-files). A file that is already in the project or in a second brain stays where it is, without a copy.
- **A picture that you paste belongs to its chat.** When you delete the chat, it goes too.
- **What you wrote with a file** helps the model to find it, so a later chat gets the start of that message too. A server outside your network doesn't: from other chats it only learns the name, the type and the date of each file.
- **The [Focus](#focus) view lists them** under **Attached files**. A click opens one. With the buttons next to it you attach it again, or move AutomCode's copy to the recycle bin. The start of your message, which AutomCode kept with it, is deleted then. Your own file stays.
- **Pictures in your project** need no attaching: name one, and the model opens it like any other file.

**About pictures:**
- **Not every model sees them.** With Ollama, LM Studio and llama.cpp, AutomCode knows it before you send. Any other server just gets the picture. If it refuses, AutomCode asks again without the picture and says so. After two refused pictures, a model that has never taken one gets only their names. **AutomCode: Find LLM Server** lets it try again.
- **Check what matters.** A model can misread a number or small text, and it doesn't tell you when it isn't sure.
- **Show only the part you need.** AutomCode makes large pictures smaller, to at most 2,000 pixels on the longer side. Small text can get unreadable that way, above all in a very long screenshot or when the model's context is small. A note says so before you send.
- **AutomCode can't mask a password in a picture.** So a card asks before the first one goes to a server outside your network, once for each server and chat.

### PDF and Office files
AutomCode turns PDF, Word, Excel and PowerPoint files into text, on your PC and without asking a model. That goes for files that you attach, and for the ones in your project or in a second brain. Ask for example "What is the total of this invoice?", "What does page 47 say?" or "What is the amount in clause 4.2?"

| File | What the model knows besides the text |
|---|---|
| PDF | The number of each page, the values in a form, and comments. |
| Word | Headings, the numbers of clauses and lists, tables, footnotes and comments. Text that was deleted with **Track Changes** is left out. |
| Excel | The name of each sheet, the letter of each column and the number of each row. Numbers look as in the sheet: an amount in thousands stays one (`1235 TCHF`), and an article number keeps its zeros (`00123`). Dates always look like `2027-02-01`. Hidden sheets, rows and columns are there too, marked as hidden. |
| PowerPoint | The number of each slide, its title, and the notes for the speaker. |

- **What can't be read:** a file with a password, the formats of old Office versions (`.doc`, `.xls`, `.ppt`), `.xlsb` and OpenDocument (`.odt`, `.ods`). Save it as `.docx`, `.xlsx`, `.pptx` or PDF, without a password.
- **Pictures, charts and the layout are missing.** For a drawing or a chart, attach a screenshot.
- **Check what matters.** A PDF only says which letters stand where, so AutomCode puts lines, columns and tables together again. In an unusual layout, a value can end up next to the wrong label.
- **For sums over a long table, use Build or Diag.** The model can suggest a script that adds up all rows; by itself it sees only a part of them, and models aren't good at sums.
- **The model can't change a document.** It can give you a new text, or write it into a text file.

### Scans
In a scan, such as a letter from the copier, the pages are pictures, and there is no text to search. If your model sees pictures, it writes down once what is on each page. After that, the scan is like any other document: every chat of the project can read and search it, also with a model that sees no pictures.

- **It starts when you send the scan.** A row in the chat shows how many pages are read, and about how long the rest takes. A large model on a server took 2 to 14 seconds for a page. A model on a laptop needs longer.
- **You don't have to wait.** Click **Answer now**, and the model answers with the pages it has by then. It reads the others when it opens them later. **Stop** keeps the pages that are read, too.
- **Scans in your project or in a second brain** need no attaching. The model reads the pages that it opens.
- **Check what matters.** AutomCode has a part of each page read twice, and leaves out the page when the two texts don't fit together. Single mistakes still get through, above all in small print, in handwriting and in a poor copy.
- **You can correct the text.** Click the file button in the row, **Open the text**, then change what is wrong and save. If you want a page read again, for example by a better model, delete it there together with the `[Page 3]` above it.
- **A server outside your network** gets the pages only after you allow it on a card, as with every picture.
- **What isn't read:** the pictures in Word and PowerPoint files, and pages that only have lines, such as a building plan. If somebody has typed more than a line or two onto a scanned form, AutomCode takes that for the text of the page. In all these cases, attach a screenshot.

### The next step
When something clearly follows from a reply, the empty text field shows it in gray. After Ask has found a bug, for example, it can be `/build Fix the loop start in src/sum.ts`.
- **Tab** puts it into the field, and so does a click on the small **Tab** button next to it. Change it if you like, and send it with **Enter**. AutomCode never sends it by itself.
- **If you don't want it,** type something else. It is gone with your next message.
- **A step that starts with `/build`** goes to Build, because the other modes change nothing. You get the same cards as for any other message. One that starts with `/diag` only checks something.
- **Often there is none:** after a plain fact, after a question to you, or when the work is done. After a plan, the **Build this plan** card is the next step.
- **It takes no further request,** because the model writes it at the end of its reply. How good it is depends on the model. To switch it off, set `automcode.suggestNextStep` to `false`.

### New chat and chat history
**+** in the header starts a new chat. The **clock** next to it lists the earlier chats of the project, the latest first, also after a restart of VS Code. Type to filter the list, and click a chat to go on with it: the conversation, the mode, the pins and **Undo** are back, the model knows what was said, and the transcript goes on. **AutomCode: Chat History** shows the same list.

- **A reply that still runs** is stopped when you start or open another chat. What arrived so far is kept.
- **Manual again.** An opened chat starts in Manual, like a new one, and asks again before it reads a link.
- **Earlier changes** can be undone as long as their copies are in the [cache](#where-automcode-keeps-its-files). **Open diff** is only there until the chat is closed.
- **The trash can** in the list moves a chat to the recycle bin, with the pictures that you pasted into it and its file from the [diagnostic mode](#diagnostic-mode), if it has one. Its transcript and the files that you attached stay. AutomCode never deletes a chat by itself.
- **Chats from before the history** are only there as transcripts. To go on from one, open it and click **Use as Context** in its title bar.

### Focus
The **focus** is where AutomCode works without asking you for access:
- **Nothing pinned:** every folder that is open in VS Code.
- **A pinned folder:** only that folder. You can pin several, also of different projects or from outside the workspace.
- **A pinned file** is no limit: the model gets its text with every message, as much as fits its context, and works in the whole project the file is in. To show it a file only once, [attach](#attach-files) it instead.

Pin with **Add to Chat** in the Explorer or an editor tab, by dropping on the **Focus** view under the chat, or with **+** in that view's title bar. Only folders and text files are pinned: a picture, a PDF or any other file [goes with your next message](#attach-files). Without an open or pinned folder, only Diag has tools, because it can examine this PC, and Ask and Plan while a [second brain](#second-brains) is on or named with `@`, or once you have attached a file that is no picture. In a workspace you haven't trusted, AutomCode only chats.

**The names of your files:** the model also gets a list of the files in these folders. It has the names of up to 20 that Git ignores too, such as `.env`, but not what is in them. To keep names out of the list and files out of a search, put a file `.automcodeignore` into the project. It is written like a `.gitignore`:

```text
customers/
*.local.json
```

This is no lock: when the model knows the path of such a file, for example from you, it can still open it.

**Outside the focus** a card asks first and shows the full path:
- **Allow once** lets this one step through.
- **Add … to focus** pins the folder the file is in.
- **Deny** keeps the model out of that folder until your next message. In another project, it keeps it out of the whole project.

**With several folders open,** the chat shows each path with its folder in front, such as `web/src/app.ts`. When the model works in more than one of them, it writes paths like that too, and AutomCode never guesses which project a path means.

**Drag and drop:**
- **Onto the Focus view**, under the chat: drop files and folders from the Explorer, from editor tabs or from your file manager. This always works. Click a pin to open it, and use × or Delete to unpin it.
- **Onto the chat:** files from your file manager go with your next message (see [Attach files](#attach-files)). To pin files or folders from the Explorer or an editor tab, hold **Shift** while you drop them. VS Code passes a drag to a chat view only while Shift is held. Since VS Code 1.140 there are reports that on Windows and Linux even that may not work, and chat views in other extensions have the same limit. If nothing happens, drop onto the Focus view instead.
- The chat pins only what is inside the workspace. To pin files from elsewhere, drop them on the Focus view or use **Add to Chat**.

### Project notes: AUTOMCODE.md
Put an `AUTOMCODE.md` in the project root or in a pinned folder to tell the model what it should always know: the build command, the code style, folders to leave alone. It answers in English, unless a line there says otherwise, such as "Reply in German." If you have changed the [file of a mode](#skills), look for a line about English in there too. AutomCode adds its first 200 lines to the system prompt of every request, masked like any other file. An `AGENTS.md`, which other coding agents read too, works in the same way in a folder without an `AUTOMCODE.md`.

**`/remember` adds a note from the chat** and corrects the older ones, for example `/remember Use yarn, not npm`:
1. If the file has notes already, the model compares them with the new one in one short request. Without older notes, no model is asked.
2. When an older note doesn't fit any more, a card shows it with the reason: **Says the opposite**, **Out of date** or **Says the same**.
3. **Replace** puts the new note in its place. **Keep both** adds the new note and leaves the older one. **Cancel** saves nothing. When the card shows several older notes, untick the ones that should stay.

When no older note is in the way, the new one is saved without a card. **Undo** takes it back in both cases.

- **Which file:** the one the model reads, so a file in a pinned folder comes before the one in the project root, and in the same folder `AUTOMCODE.md` before `AGENTS.md`. When the note goes into the latter, the row says so: "Remember in AGENTS.md: …". If there is neither, AutomCode creates an `AUTOMCODE.md` in the project root. New notes stand below the heading "Remembered".
- **Several folders open:** the project is the one you pinned first, or the first open folder. The row names it: "Remember in web: …".
- **Several notes:** write them as a list, one line each with a `-` in front. Each note gets a row of its own, with **Open diff** and **Undo**.
- **In Auto,** a single older note is replaced without a card, and the chat says which one. Several always ask.
- **The model can be wrong,** a small one more often than a large one. It only points at older notes, and nothing it writes gets into the file.
- **Which model:** the one for `summary` in `automcode.models`, else the one of your latest message.
- **Without a model** the note is saved too, and the chat says that it wasn't compared.
- **Files that are gone:** the chat also lists the notes that name a file or folder that isn't there. It leaves them as they are.
- **What isn't saved:** a note that looks like a password or key, because the model gets the file with every message. In a workspace you haven't trusted, or without a folder, nothing is saved.

### Second brains
A second brain is a folder with your own notes on one topic, such as your network at home, your garden or a hobby. You can connect several. Every chat looks into the ones that are on, in every mode and whatever project is open.

**To add one,** type `/brains`, choose **Add a brain…** and pick a folder, empty or with notes in it. AutomCode asks for a name, for one sentence about what it holds, and for the tag of the notes that must not leave your network. If your notes have a tag such as `private` already, AutomCode suggests it and says how many pages have it. You can also leave it empty. Then AutomCode creates what is missing, and changes no file that is there:

```text
homelab\
├─ BRAIN.md        its name, what it holds, and the rules for its pages
├─ inbox\          new notes and files that you haven't sorted yet
├─ raw\            sources as they came
└─ wiki\           a page for each topic; chats look only in here
   └─ index.md     a line for each page, below a heading for its topic
```

The pages are ordinary Markdown files. Write them in VS Code, Obsidian or any other editor; a change counts from your next message on. AutomCode understands links such as `[[Backup]]`, tags and properties. Put notes that you already have into `wiki`. A page can link to a [PDF or Office file](#pdf-and-office-files) in `raw`, and the model can open it.

**The folder can be on a NAS or another server in your network,** such as `\\nas\notes\homelab`:
- **AutomCode asks once for each server.** On Windows, VS Code blocks the files on a server until you allow it, because Windows signs in there with your account. So allow only a server you trust. Your yes goes into the VS Code setting `security.allowedUNCHosts`, which counts for all extensions.
- **Editors need a restart.** AutomCode uses the folder at once. To open one of its files in an editor, close all windows of VS Code and start it again first.
- **While the server is off,** chats go on without the brain after about three seconds, and say so. That also holds when it goes off during a reply. AutomCode looks for it again with each message.
- **A drive letter** for the share, such as `N:\homelab`, works without the question.
- **The full path of a page works too,** for example when you paste `\\nas\notes\homelab\wiki\Backup.md` into your message. Every other network path stays closed to the model, unless your project is on one.

**What happens in a chat:**
1. The built-in **Main Brain** tells the model which brains there are and what they are about: the description in `BRAIN.md`, and as topics the headings of `wiki/index.md` that have a page below them. AutomCode makes it anew for every message, so you never have to update it.
2. For each message, AutomCode looks for pages that share words with it, on this PC and without asking a model. It puts a line for each in front of your message, eight at most. The chat says so, for example "2 pages of your brains share words with this message.", and **Show the pages** lists them with these words.
3. The model reads the pages it needs, without a card. Each one is a step in the chat, as for any other file.

**To ask one brain,** write its name with an `@` anywhere in your message, such as `@homelab how do I restart the proxy?` Typing `@` lists your brains.
- **The model gets the whole index of this brain** instead of the pages that share words with your message. That helps when you ask in other words than your notes. If the index is too long for the model, it gets the start, and AutomCode still looks for the other pages by their words.
- **It counts for this message only,** and for a brain that is off too. Your next message is as before, but **Build this plan** takes the brain along. In Build, this needs an open folder, like all the tools there.
- **The chat says it:** "Brains for this message: homelab". You can name several.
- **Other words with an `@`** stay ordinary text, such as `@types/node` or an e-mail address, and so does a name in a code block or in quotes.

**The list behind `/brains`,** or **AutomCode: Second Brains**, shows all of them. A click switches one on or off. The buttons on the right open its `BRAIN.md` and disconnect it, which leaves the folder and its files as they are. If a brain isn't used, the list says why.

**To repair a brain,** click it in this list. It works when its `BRAIN.md` is missing, is saved as UTF-16, or doesn't start with a header that AutomCode can read:

```text
---
name: homelab
description: "My servers and network at home"
local-only: private
---
```

AutomCode asks for the three answers again. What it can still read in the file is filled in. Then it writes the header anew and keeps all other text. **Add a brain…** offers the same with **Repair…** when you pick such a folder.

- **A good index helps most.** The search goes by words, not by meaning. So give each page a line in `wiki/index.md` with the words you would use in a question. `/brains` says how many pages have none.
- **New pages:** write them yourself, [let `/learn` save what a chat found out](#save-what-a-chat-found-out), or ask for one in Build, for example "Add a page about the new router to brains/homelab". AutomCode shows each change and asks before it writes it. In Auto it asks too, unless the brain's folder is open or pinned. Read a page before you apply it: small models add details that nobody told them.
- **Your rules for the pages** are in `BRAIN.md`. In Build the model reads them before it writes. So put in there what matters to you, for example "All pages are in German" or "The index is a table". A brain from before 0.14.0 also has a rule for `wiki/log.md` there. If you don't need the log, take that sentence out.
- **AutomCode checks where a model writes.** A new page has to go into `wiki`, because chats look only in there. The model is told when the new page has no line in `index.md`. If it leaves the line out all the same, the list behind `/brains` shows how many pages are not in the index. And no change may take out the line of another page that is still there. If you want such a line gone, delete it yourself.
- **While a brain is off,** the model can't open or change its pages, unless your message names it with an `@`. It tells you so when you ask for one.

**Notes that must not leave your network** get a tag. AutomCode asks for it when you add a brain. It stands in `BRAIN.md`, in the lines at the top, and you can change it there:

```text
local-only: private
```

A note with this tag, as `tags: [private]` at its top or as `#private` in its text, then never goes to a model outside your network: not its text, not its name, and not its line in the index with what is indented below it. Outside is every server for which the header of the chat says **Remote**. The chat tells you how many pages stayed in your network.
- **A model on this PC or in your network** still gets these notes. When such a chat would go to a server outside, because you switch to another mode or model, a card asks first. The same goes for its transcript and its handoff, which name these notes in a line at the top: a card asks before you go on with one on a server outside, and a model there can't open it by itself, also not with a command that names it. Git can still print one that you have committed, as `git log -p`, `git diff` and `git show` do. Files that AutomCode 0.15.0 or older wrote don't have this line.
- **It counts for every brain in the list,** also for one that is off, and also when its folder is open or pinned.
- **In `index.md`** the tag works for a single line, for a heading with all that stands below it, and at the top of the file for the whole index.
- **Commands** in or around such a brain ask, even in Auto, when the model is outside. The card says that they can print such notes. Git shows all of its repository, wherever you run it. So when the brain is a folder in the same repository as your project, each command of Git asks, also when only the project's folder is open, or another working tree of the repository (`git worktree`).
- **A copy of the notes is no brain,** such as the one that Git puts into another working tree. Its files are read like all others, until you add it to the list too.
- **The file of the [diagnostic mode](#diagnostic-mode)** is there to be handed on. So from a chat with such notes it has only the steps, and none of the texts.
- **Only the tag counts.** If a page without it tells what a private note says, that goes out. So do the name and the description of the brain. In a file that isn't Markdown, such as a PDF in `raw`, the tag keeps back the text, but not the name.

#### Save what a chat found out
`/learn` saves what a chat found out as a page in a second brain, so that later chats have it. Type it alone, or say what to save, such as `/learn how the backup runs`. It works in every mode, with the model of that mode:
1. The model writes the page from this chat, and from what it reads for it. If nothing is worth a page, it should say so. Small models often offer one all the same: then click **Reject**.
2. A card shows the whole page and where it goes. It comes in Auto too.
3. **Create** saves the page, and **Apply** adds to one that is there. **Undo** takes it back, together with its line in the index.

AutomCode does what models forget: the name of the file, the title with one sentence below it and, for a page in `wiki`, its line in `index.md`. The last line of a page says where it comes from: the date, and the files, pages and links that the model names, but only those that this chat has really read or got from you. Values that look like passwords or keys are masked.

**At first, a page goes into `inbox`,** as a note with the date in its name. Chats don't look in there, and the card says so. The model only hears how many notes wait there, so that it can tell you. Read it, move it to `wiki`, and give it a line in the index. If `/learn` should do all that, add this line to `BRAIN.md`, between the two lines with `---` at its top, below `name:`:

```text
learn: wiki
```

- **Your rules for the pages,** such as "All pages are in German", stand in `BRAIN.md`. The model gets the first 1,500 characters of what you have added there.
- **In a brain with other rules,** a page always goes into `inbox`, because AutomCode can't know what it needs. That is a brain without AutomCode's own rules for the title and for the line in the index in its `BRAIN.md`, or one with a `CLAUDE.md` or an `AGENTS.md`.
- **With several brains,** the model takes the one that fits best by its description, and the card shows which. To choose it yourself, name it with an `@`: `/learn @homelab how the backup runs`. That also works for a brain that is off. If it can't take the page, nothing is saved, and no other brain gets it. If no brain has the name that you typed, the card or the chat says so.
- **If that brain has a page about the same thing,** the new text goes to its end, below a heading. What is there stays as it is, so correct by hand what isn't right any more. As long as `/learn` only writes into `inbox`, it doesn't touch a page in `wiki`: you get a note with a link to that page.
- **A page is as private as its chat.** If the chat can hold [notes that must not leave your network](#second-brains), the page gets their tag. If no brain for it has such a tag, nothing is saved, and the chat says how to give it one.
- **Read the page before you save it.** A model can leave something out or get it wrong, a small one more often than a large one.

## 5. Working with the agent
### Plan, then build
1. Choose **Plan** and describe what you want. The model reads the code and writes a plan.
2. The plan ends with a card: **Build this plan** switches to Build and starts, **Keep planning** lets you refine it.
3. In Build, each change shows as a diff card (see [Changes and Undo](#changes-and-undo)).

### Diag: find problems
Choose **Diag** and name what to look at: a file, a folder, or a fault ("the login fails after a restart", "which automatic services are stopped, and why?"). Diag reads the code, looks for security issues, overengineering and the cause of the fault, and lists what it found with the evidence and the fix as text. It never edits a file.

**First, which system is this?** Before its first answer in a chat, Diag runs a small script of its own. It finds out the system and its version, the shell, and whether you are an administrator, and shows as **System check: this PC**. With your question, the model gets commands that fit, one for each kind of task: PowerShell on Windows, `sh` on macOS and Linux. You can change them: type `/skills`, click `diag` and edit **Commands for this PC**.

**Checks on this PC.** Diag examines the PC itself, also without an open folder. The model writes a script, AutomCode runs it, and the model answers from its output or writes the next one.
1. The card shows what the script is for, the whole script, and what the check found in it: commands that change something, and parts that AutomCode doesn't know.
2. **Run** starts it on this PC with the rights VS Code has. AutomCode never asks for more, so a check that needs an administrator is named as a gap. **Reject** ends the answer, and nothing runs.
3. The row then holds the script and its output. The model gets the output with secrets masked, and a long one shortened to fit its context. All of it is in a file next to the script.

**Scripts in Auto.** A script runs without a card only when the check rates it as reading only:
- The check takes the script apart with PowerShell's own parser and compares every part with a fixed list of harmless commands, such as `Get-Service`, `Get-WinEvent`, `Get-CimInstance`, `Where-Object` and `Format-List`.
- Some programs that only show something are on it too, such as `ipconfig /all`, `whoami`, `netstat -ano`, `netsh wlan show interfaces`, `sc.exe qc`, `docker ps` and `git log`. Each is listed with what may stand behind its name, so `ipconfig /release` asks.
- Everything else asks: commands that change something, other programs, network commands, other computers, network paths such as `\\nas\notes`, most .NET calls, files that may hold secrets.
- **Folders of Windows, loops and pipes:** the check follows `$env:USERPROFILE`, the variable of a loop and what `Get-ChildItem` finds, and looks at each path. When only running the script would tell a path, it asks.
- **What can hold a password or a key asks:** every key of the registry that the check doesn't know, and every environment variable that Windows doesn't set itself. It knows the keys for installed programs, for what starts with Windows, and a few more.
- **Files outside the focus:** a script can look up their names, sizes and dates, as it can with services, event logs and disks. Before it reads what is in one, it asks, and the card names the file. In a chat without a folder, that goes for every file.
- **All files of a folder:** a script that reads each file it finds asks, also when it only counts lines or looks for duplicates. In a cloud folder such as OneDrive, it would download each one that isn't on this PC.
- After you denied access to a folder, every script asks until your next message, because it could read that folder too.
- On macOS and Linux there is no such parser for `sh`. So there, a script may only have commands from [AutomCode's list](#let-auto-run-more-or-less) and for the system, one after another or in a pipe, such as `df -h; ps -eo pid,comm | head`. With a variable, a loop or `$(…)` it asks.
- With `automcode.auto.scope` set to `edits` every script asks.
- **The check can miss something.** It judges the text of a script and can't know what a command does in every case. Where that matters, stay in Manual and read the script before you run it.

**Names that don't exist.** Models invent commands, such as `Get-WinService`, parameters and properties, or read a variable that nothing set. PowerShell shows such a property or variable as empty, without an error. On Windows, AutomCode looks these names up before you get a card. A script with a wrong one goes back to the model with the names that do exist, and nothing runs.

**Single commands** that only read, such as `git status`, `Get-Process`, `ipconfig /all` or `df -h`, need no script. They ask in Manual and run by themselves in Auto, unless they read outside the focus.

**Where the scripts are.** Each chat keeps its scripts and their outputs in a folder of its own, in `cache\scripts` of [AutomCode's folder](#where-automcode-keeps-its-files). They run there, and AutomCode deletes them after two weeks, or [when you say](#where-automcode-keeps-its-files).

**Other computers.** Name one in your question: "which services failed on web01, and why?"
1. A card asks how to connect: with **SSH**, or from Windows also with **PowerShell remoting**. Nothing is contacted before you choose.
2. AutomCode signs in as you, with your SSH key or your Windows account. It never asks for a password, so `ssh web01` has to work in a terminal without one.
3. The system check runs there too, and the model writes its script for that system: Windows, Linux or macOS.
4. Every script for another computer asks first, in Auto too. It leaves no file there. The script and its output are kept on this PC, like all others.

If you choose **Don't connect**, or the connection fails, the model writes a script for you to run there, and you paste the output back into the chat. After a **Don't connect**, AutomCode doesn't ask about that computer again before your next message.

### Skills
A skill holds instructions for one kind of task. Type **/**, pick the skill and write your request behind its name: `/windows-service-check why did the Print Spooler stop?` A notice names the skill that was used.

- **Only its name calls a skill.** AutomCode never picks one by itself.
- **It applies to the message that starts with its name.** Its text stays in the chat, so follow-up questions still build on it. The name alone works too: the model then does what the skill says.
- **It runs in the mode you are in,** with that mode's tools and model. `/diag /windows-service-check …` chooses both at once. A skill can't give the model any rights or approve anything.

**Default skills** need no setup:

| Skill | What it does |
|---|---|
| `/windows-service-check` | Finds out why a Windows service stopped or doesn't start. Without a name it looks at all services that should be running. Use it in Diag, which can run the checks. |

**Your own skills** are folders with a `SKILL.md` file (the [Agent Skills](https://agentskills.io) layout):
1. Type `/skills` and click **Open the skills folder**. It is `%LOCALAPPDATA%\.automcode\skills`, and the default skills and the modes are in it too.
2. Add a folder for your skill, with a `SKILL.md` that starts with frontmatter:
   ```markdown
   ---
   name: pdf-helper
   description: Merge, split and read PDF files. Use when the user works with PDFs.
   ---
   # Steps
   …
   ```
   The `name` must match the folder name: lowercase letters, digits and hyphens. A complete example is in the [README](README.md#build-your-own-skill).
3. Type **/**. Your skill stands in the menu, without a reload.

**To read or change one,** type `/skills` and click its name. The `SKILL.md` opens in the editor, of a default skill and a mode too, and a change counts from your next message on.
- **A mode** has two texts in its file: one for a model with tools, one for when it can't use any. The file of Diag also has the commands for this PC. What the mode may do stays as it is, whatever you write.
- **An update** renews the default files you didn't change, and leaves the ones you did.
- **To get an original back,** delete its folder. AutomCode writes it again.

**If a skill isn't offered,** `/skills` also shows what AutomCode skipped, with the reason. The usual ones: the `name` isn't the folder's name, the `description` is missing, or the skill has the name of a mode or a command, such as `plan` or `compact`.

**A second folder,** for example one you share with others, goes into your user settings: `"automcode.skills.folder": "C:\\skills"`. It is an absolute path, or one that starts with `~`. Of two skills with the same name, the one in this folder counts. A change counts from your next message on, and you can ask in the chat where your skills come from. If the folder is on a network share that doesn't answer, messages go on without it after a second. Only a chat that uses a skill waits until your system gives up, which can take half a minute, because the skill can be in that folder. On Windows, VS Code blocks a network server until you allow it: add its name, such as `["nas"]`, to the VS Code setting `security.allowedUNCHosts`.

The model can read a skill's other files (for example `references/api.md`) with `read_skill`, but never files that may hold secrets, and it never runs a skill's scripts. With a small context, the text of a skill is shortened to fit.

### Manual and Auto
Every new chat starts in **Manual**: each edit, delete, command and script waits for you in a card. If the card is out of view, **Waiting for you ↓** at the lower edge of the chat leads to it. The icon of the chat and the one in the Activity Bar show a 1 as long as a card waits, also while another view covers the chat.

**Auto**, the **Ⓐ** button next to Send, lets AutomCode change, create and delete files inside the focus and run commands that only read, such as `git status` or `ls`, without asking. Build and test commands such as `npm test` ask in Auto too, because they run the project's own code; you can [let Auto run them](#let-auto-run-more-or-less). If a card is open when you switch Auto on, and Auto needs none for that step, the step runs right away. If you have made the focus smaller in the meantime, the card waits for you. In Diag, Auto also runs scripts that only read (see [Diag](#diag-find-problems)). These always ask, even in Auto:
- `git push`, `git reset`, installs, network and system commands, and commands that delete something, such as `rm` (`automcode.auto.deniedCommands`)
- several commands in one line, unless all of them only read, all of them are [entries of yours](#let-auto-run-more-or-less), or one of those has filters behind it
- commands that write to a file, show the files that a wildcard matches, because one can hold secrets, or have quotes in unusual places. What a Git command has in quotes is only text, so `git log --format="%h | %an"` needs no card
- changes outside the focus, and every command in a folder outside the workspace
- changes of the settings that Git and VS Code read in a project: all of `.git` and `.vscode`, `.gitattributes`, `.gitconfig` and workspace files. They can name a program, and the next `git status` would start it. For the same reason, changes in `node_modules` and in a folder of the project that is in `PATH` ask
- commands of Git in a repository without `.git`, such as one from `git init --bare`, because its settings are ordinary files
- a [link](#links) from a host that you haven't allowed yet
- changes of a file that you have edited and not saved yet: a card offers to save it first
- connecting to another computer, and every script for it
- commands in or around a second brain with [notes that must not leave your network](#second-brains), when the model is outside it
- more than one older note that `/remember` would replace
- a page that `/learn` saves
- files that may hold secrets, and AutomCode's own folder with its instructions

#### Let Auto run more, or less
The setting `automcode.auto.safeCommands` lists what Auto runs by itself. The entry `read-only commands` stands for AutomCode's own list of commands that only read. Every other entry is yours, and allows each command that starts with its words. Here, `npm test` also allows `npm test -- --watch`:

```jsonc
"automcode.auto.safeCommands": ["read-only commands", "npm test"]
```

These are on AutomCode's own list, each in the forms that only read. So `git branch -a` runs and `git branch new` asks. What only shows names, sizes and counts may look at every file of the project, and what shows content has to name its files. So on macOS and Linux, `ls *.md`, `du -sh ./*`, `grep -rl TODO src` and `find src -type f | xargs wc -l` run, and `cat *.md` and `grep -r TODO src` ask.

| System | Commands |
|---|---|
| All | `git status`, `git diff`, `git log`, `git show`, `git blame`, `git branch`, `git tag`, `git remote`, `git reflog`, `git stash list`, `git stash show`, `git ls-files`, `git describe`, `git shortlog`, `git rev-list`, `git rev-parse`, `git for-each-ref`, `git check-ignore`, `git config user.name`, `git config user.email`, `git --version`, `node --version`, `node -v`, `node --check`, `python --version`, `python -V`, `python3 --version`, `python3 -V`, `dir`, `ls`, `type` |
| Windows | `Get-ChildItem`, `Get-Content`, `Select-String`, and what the [check of scripts](#diag-find-problems) knows, such as `cat`, `Test-Path`, `Sort-Object`, `whoami` and `where.exe` |
| macOS and Linux | `cat`, `head`, `tail`, `wc`, `grep`, `sort`, `uniq`, `find`, `file`, `stat`, `du`, `xargs wc`, `xargs -0 wc`, `pwd`, `echo`, `which`, `command -v`, `whoami`, `hostname`, `uname` |

- **Several of them in one line** run too, such as `git status; git diff`, `git log --oneline | head` or, on Windows, `git log --oneline | Select-Object -First 10`.
- **Your own entries** can stand one after another (`npm run build; npm test`), or one of them with filters behind it (`npm test 2>&1 | tail -40`, on Windows `npm test 2>&1 | Select-Object -Last 40`). For that, `read-only commands` has to be on the list too. Any other line with one asks, such as `npm test; git diff`.
- **A `cd` to the folder where the command runs anyway** is left out, because models like to put one in front. Any other `cd` asks.
- **A list that you already have** works as before, and its entries count only alone. Add `read-only commands` to it, and take out what this entry covers.
- **On Windows, a line with a loop runs too** when it only counts or shows names and sizes, such as `Get-ChildItem src -Recurse -File | ForEach-Object { "$($_.Name): $((Get-Content $_.FullName).Count)" }`.

Commands in `automcode.auto.deniedCommands`, such as `git push` and `npm install`, always ask. What you add to this list asks in Diag too. `docker` also stands for `docker.exe`, and `Get-Content` for its short names `gc`, `cat` and `type`. Of the entries it comes with, Diag runs the forms that only read, such as `sc.exe query`.

To let Auto change files but ask before every command and script, set its scope:

```jsonc
"automcode.auto.scope": "edits"
```

### Changes and Undo
An edit shows a diff card with **Apply**, **Open diff** and **Reject**. **Open diff** shows it in VS Code's diff editor; saving there never applies anything. If a file changes on disk while its card is open, AutomCode doesn't write over it: the model reads the file again.

You can take back what was applied:
- **One change:** click **Undo** in its row. `/undo` and **AutomCode: Undo Last Change** take back the latest one. The file is then as it was before that change. If it changed again since, that is lost too, so AutomCode asks first.
- **All changes of a request:** click **Undo all** below the reply. It is there from two changes on, and puts the files back the way they were before your latest message. AutomCode asks once before, and names the files that you or another program changed in the meantime.

Undo covers AutomCode's file changes, not what a command did. **Undo all** leaves your [notes](#project-notes-automcodemd) alone: each has its own **Undo**.

### Commands
Commands run in PowerShell on Windows (`automcode.exec.shell`) and `/bin/sh` elsewhere. They start in the project's root folder, even if you pinned only a part of the project. With several projects in the focus, that is the one you pinned first, or the first open folder, unless the model names another. The card and the row say which.

The card shows the command exactly as it runs, also a password in it, and says in one sentence what it is for. After your answer, a click on the row shows that again, with the output, and with the whole command if the row had to cut or mask it.

**Git and files with secrets.** Of a file such as `.env`, `git status`, `git diff`, `git log`, `git show`, `git reflog` and `git stash show` say only that it changed. They also run no hooks. Two things of your own come before that rule: a diff program in your Git settings (`diff.external`), and a `.gitattributes` in the project that says `diff` for the file. Git commands that could show what is in such a file ask:
- **With some options:** `-a`, `--text`, `--binary`, `--submodule=diff`, and `-L` in `git log`. The same goes for `--word-diff`, because AutomCode can't recognize a password in what it prints. `--word-diff=color` runs.
- **When nobody can see which file it is:** `git show` and `git diff` with the ID of its content, such as `git show 1a2b3c4`, and with `--all` or `--tags`. With the ID of a commit they run by themselves.
- **For the folders `.aws`, `.docker` and `.kube`:** `git diff` with one of them, and all of these commands in a repository that is such a folder itself.

**Stop** ends a command and the processes it started. A command that asks for input gets none, so it needs its answers as arguments.

### Links
Paste a link to a web page, a Markdown or text file, or an API description (an OpenAPI or Swagger JSON file). AutomCode asks once for each new host, reads the link with one GET request, and the model then answers from it. It never calls an API itself. PDFs, images and YAML files aren't read, and pages built with JavaScript show little. To show the model a picture from the web, copy it and [paste](#attach-files) it into the chat.

- **Read once** reads this one link. **Allow for this chat** lets AutomCode read more from the same host without a card, until you start or open another chat.
- **An address that the model put together** asks each time, and the card says so. It could carry words from your project to that host, for example behind a `?`. Yours are the addresses that you wrote, and the links on a page that was read in this chat.
- **Hosts in your settings** (`automcode.network.allowedHosts` and your servers) never ask, whoever chose the address.

## 6. Records: transcripts, handoff and context
- **Transcripts.** Each chat is written to a Markdown file as it goes: the conversation, every tool step, your decisions, a table of the changes and the errors. They go to the project's folder in [AutomCode's own](#where-automcode-keeps-its-files), or to a folder you name, for example in your notes: `"automcode.transcripts.folder": "~/Documents/AutomCode"`. The chats for the [chat history](#new-chat-and-chat-history) stay in AutomCode's folder. The transcript button in the header opens the current one.
- **Handoff.** The Handoff button or `/handoff` writes a document for the next session: goal, plan, what was done, decisions, open points and next steps. **Use as Context** in its title bar starts a new chat with it pinned.
- **Context line.** The thin line above the composer shows how full the model's context is. From 70 % a **Compact** link appears; from 85 % AutomCode compacts by itself. Compacting replaces older turns with a summary for the model; the chat and the transcript keep everything. Your latest two messages stay as they are, or only the latest one if both don't fit in together. A single long request can't be summarised, so there the older tool results shrink to one line each, and the latest two get shorter only as far as needed. When a long message still leaves no room for the pinned files and the project notes, the model gets less of them.

### Where AutomCode keeps its files
All its files are in one folder, and none are in your projects. On Windows it is `%LOCALAPPDATA%\.automcode`, that is `C:\Users\<you>\AppData\Local\.automcode`; on macOS and Linux `~/.local/share/.automcode`. To get there, type `/skills`, click **Open the skills folder** and go one folder up.

```text
.automcode\
├─ skills\                    for all projects
│  ├─ ask\ plan\ build\ diag\  the instructions of the modes
│  ├─ windows-service-check\   a default skill
│  └─ …                        your own skills
├─ api\                       the known APIs, which you can change (section 3)
├─ projects\                  one folder per project
│  └─ web-3f9a1c\             its name, and a code for its path
│     ├─ attached\            the files that you attached
│     ├─ scans\               what a model wrote down from scanned pages
│     ├─ chats\               for the chat history, with the pictures that you pasted
│     ├─ transcripts\
│     └─ handoff\
└─ cache\                     you can delete it at any time
   ├─ scripts\                Diag's scripts and what they printed
   ├─ checkpoints\            copies of changed files, for Undo
   ├─ logs\                  what broke inside AutomCode, and the files of the diagnostic mode
   └─ gitattributes          the names of files whose content Git doesn't show
```

- **The cache** can go whenever you like: only Undo for earlier changes and the logs are lost. AutomCode cleans it up by itself too: each time it starts, it deletes what is older than two weeks. For another time, set `automcode.cache.keep` in your user settings to a number of days, weeks or months, such as `10D`, `2W` or `3M`. Two limits stay the same: the copies for Undo are only kept for the 20 latest chats, and the problem log holds 200 problems.
- **Chats, attached files, the texts of scans, transcripts and handoffs** stay until you delete them.
- **Settings and API keys** are not in there. VS Code keeps them.
- **Transcripts from before** stay where they are, in `.automcode/` in the project, or in VS Code's storage for chats without a folder. AutomCode doesn't look there any more: delete the folder, or move its content into the project's new one.

## 7. Privacy and safety
- **No telemetry.** AutomCode has no analytics, crash reporting, update checks or cloud fallback. There is no such code, so there is nothing to switch off. Its own problems are only noted in a file on this PC, which you can read and [report](#report-a-problem) yourself.
- **Network guard.** AutomCode connects only to `localhost`, to the servers you set up, to hosts in `automcode.network.allowedHosts`, and to a link you pass on in the chat after you allow its host. Redirects to another host are refused. Everything else is blocked.
- **Other computers.** In Diag, AutomCode can start your system's own `ssh` or PowerShell remoting, only for a computer that you allowed on a card in this chat, and every script for it asks first.
- **Secrets.** `.env` files, keys, certificates and credential files reach the model only after you say yes, also when they are named another way, such as by a Windows short name. [Git](#commands) says only that they changed. Values that look like keys or passwords are masked in everything AutomCode reads for the model, also in the tables of Excel, Word, PDF files and web pages, and in transcripts, handoff documents and saved chats. AutomCode can't recognize every one: a password without a name in front of it looks like any other word, and so does a plain word such as `sunshine`, or several words, in a column of passwords. What you type or paste into a message goes as it is. In a picture nothing can be masked, so a card asks before one goes to a server outside your network. That goes for the pages of a scan too.
- **Names of files** in the [focus](#focus) go to the model without a card, also of up to 20 that Git ignores. A file `.automcodeignore` keeps them back.
- **Private notes.** In a [second brain](#second-brains), notes with a tag that you choose never go to a server outside your network.
- **Folders on a network server.** Your system opens them, and signs in there with your account. AutomCode reads one only where you chose it, such as for a second brain, and on Windows only after you have allowed the server. If the model names a network path itself, its file tools refuse it, unless it leads into a second brain that is on, or your project is on one.
- **The chat view** loads nothing from the internet: no fonts, scripts or images.
- **VS Code itself** has online features of its own, such as its telemetry (`telemetry.telemetryLevel`) and the settings tagged `@tag:usesOnlineServices`. AutomCode doesn't change them.

## 8. Troubleshooting
The **AutomCode** output channel (**View › Output**, then AutomCode) logs each server probe, the models found and every failure.

| What you see | What to do |
|---|---|
| "No LLM server answered on 127.0.0.1:11434, …" | Start the server, then press **Retry** or send again. LM Studio alone isn't enough: its server is switched on in the **Developer** tab. If it runs on another port, add it to `automcode.servers`. |
| "Couldn't connect to *host*. Is the server running?" | Check that the server runs and the URL in `automcode.servers` is right. |
| "*host* needs an API key" or "refused the API key" | Run **AutomCode: Set API Key**, then **Retry**. |
| "public hosts need https" | Use the server's `https://` address. |
| "This server only offers cloud models" | Pull or load a model that runs locally. |
| "… looks like an embedding model, which can't chat" | Load a chat model, or name one in `automcode.model`. |
| A reply stops with "No reply from *host* for …" | A large model can take a while to load. Raise `automcode.timeoutSec`; the first piece may take three times as long. After five minutes of silence the connection ends in any case, so load the model on the server first if it needs longer. |
| The model forgets the start of a long file or chat | The context is too small. Raise `automcode.contextWindow` (sent to Ollama as `num_ctx`) or the context in your server's settings, or use `/compact`. |
| "The server answered 400: …" from an online API | The API refuses something in the request, and AutomCode has already tried again with less. The text says what is wrong, for example that your credit is used up. If it names a field, click **Edit template**, set that field to `null` for the API ([how](#online-apis)), save, and press **Retry**. |
| "The server answered 429: … AutomCode asks again in 5 s.", also with 503 or 529 | Nothing to do: the server is busy, for example because of a limit per minute or because it is still loading the model. AutomCode waits as long as the server says, or else a little longer each time, and asks up to four more times. **Stop** ends the wait. If the server wants a pause of more than a minute, or stays busy, the reply ends with its message: press **Retry** later. |
| "The model declined this request. …" | Nothing is broken: the model, or a filter in front of it, doesn't answer what the chat holds. Put your question another way in a new chat, or choose another model. |
| "The file with the API templates can't be used …" | There is a mistake in it, and the message says where. **AutomCode: Edit API Templates** opens it. If you delete the file, AutomCode writes a new one. |
| "*model* has no native tool support, so it calls the tools in text form" | Nothing to do. If the model gets the text form wrong often, pick a model with tool calls. |
| "Not run: your reply hit the output limit …" | The model wrote more than the server lets it in one reply, or the context was full. It usually retries with less; a larger output limit or context in the server's settings helps. |
| "The model listed values without end, so AutomCode ended the reply." | Nothing to do. Small models sometimes write a filter such as `1001,1002,1003,…`, or the same few filters again and again, and can't stop. AutomCode ends such a script early and tells the model to leave the filter out. |
| "The model repeated itself without end, so AutomCode ended the reply." | Small models sometimes say the same lines over and over, and can't stop. The chat keeps the reply up to the first repetition. Ask in other words, or for a smaller part of the task. If it happens often, choose a larger model. |
| "*model* can't see pictures: it gets only the name of …" | Choose a model that sees pictures; its description then often says "vision". `llama-server` also needs the model's second file, the `mmproj`. |
| "The server refused the request with the picture, so AutomCode asks again without it." | Click **Show the server's answer**. Often the model can't see pictures. If the answer is 413 or says "too large", a proxy in front of the server allows only small requests. |
| "The server refused the request with … pictures, so AutomCode asks again with the last one only." | Some servers take only one picture in a request. Attach the pictures one by one, or raise the limit in the server's settings. |
| "The server refused two different pictures, so from now on *model* gets only the names of pictures." | Choose a model that sees pictures. If you have changed something on the server, run **AutomCode: Find LLM Server**, and the next picture goes there again. |
| "The model gets … much smaller …: small text in it may be unreadable." | Show only the part that matters, and a long page in several pictures. If the note says that the context is small, a larger one in your server's settings helps too. |
| "AutomCode can't read what is in …" | It can't open this type of file. Save it as PDF, copy the text into the chat, or attach a screenshot of the page. In Build and Diag you can also ask for a script that reads the file. |
| "Pages … have pictures instead of text, as in a scan …" | If your model sees pictures, nothing: it [reads them first](#scans). If the note says that it can't, choose a model that can for this one message. Or let a program with text recognition (OCR) make a PDF with text of it. |
| "… couldn't be read: what *model* wrote doesn't fit the picture" | The page may be too faint or its print too small, or the model made something up. Ask about the page again, and the model tries once more. If that doesn't help, choose a larger model, or attach a sharper picture of the page. |
| "*model* doesn't read the pictures it gets …" | Choose another model that sees pictures. If you know that this one does, the server makes the pictures too small for it: look for a setting for the size of pictures there. |
| "It has a password." | Save a copy without the password, and attach that. |
| "No text can be read in it …" | The PDF doesn't say which letters its fonts show. Attach a screenshot of the page, if your model sees pictures. |
| "Not attached: …" | The reason is in the message. A folder can't be attached: drop it on the Focus view to pin it. |
| "The regular expression took longer than 2 s on one file" | The model searched with a pattern that backtracks without end. It usually retries with a simpler one. |
| "… ends in a dot or a space, which Windows drops" | Windows would open a different file than the name says, so AutomCode refuses the path. The model retries with the plain name. |
| "The skills folder … doesn't exist", "… can't be read" or "… has no usable skill" | This is the second folder, from `automcode.skills.folder`. Correct the setting or empty it; the skills in AutomCode's own folder work without it. |
| "AutomCode uses the skill in its own folder instead of yours, …" | The skill of that name in the second folder can't be used, for the reason in the message. Repair its `SKILL.md`, and it counts again. |
| "The instructions of … in your skills folder can't be used" | The file of that mode is broken, for the reason in the message, so AutomCode takes its own text. Type `/skills` and click the mode to repair it, or delete the file to get the original back. |
| "Saved, but not compared with the older notes. …" | The model couldn't be asked, for the reason in the message. The note is saved all the same. To compare it later, undo it and send it again. |
| `/remember` shows an older note that is still right | Click **Keep both**, or untick that note. If it happens often, try a larger model for `summary` in `automcode.models`. |
| "The brain in … isn't used: …" | The reason is in the message. Type `/brains` and click the brain: AutomCode then [repairs its `BRAIN.md`](#second-brains), or allows its server if VS Code blocks it. The button on the right opens the file. |
| "UNC host '…' access is not allowed", or VS Code blocks the server of a skills folder | VS Code uses files on a network server only once you allow it. For a second brain, AutomCode asks you. For any other folder, add the server's name to the VS Code setting `security.allowedUNCHosts`, such as `["nas"]`. |
| "VS Code opens files on … in an editor only after you restart it" | Close all windows of VS Code and start it again; **Reload Window** isn't enough. AutomCode reads and changes the files there without that. |
| The model doesn't find a page of a second brain | Use a word that is on the page, or give the page a line in `wiki/index.md` with the words you use, below a heading for its topic. The page has to be in `wiki`. |
| "No page was saved." after `/learn` | The model has only answered, or it didn't say which brain gets the page. Say what the page should hold and where it goes, such as `/learn @homelab how the backup runs`, or choose a larger model for this message. |
| "No page was saved: this chat can hold notes that stay in your network, …" | Add `local-only: private` to the lines at the top of the brain's `BRAIN.md`, and send `/learn` again. The page then has this tag, so it stays in your network too. |
| Lines from a second brain that have nothing to do with the question | Nothing to do: the model ignores them. If it happens often, switch the brain off with `/brains` while you work on something else. |
| "Couldn't undo the change to …: its copy from before the change is gone" | The cache was deleted since. Git or VS Code's Timeline may still have the earlier version. |
| "… changed in the meantime, so nothing was written" | The file changed on disk while its card was open. The model reads it again and makes the change anew. |
| "Windows didn't run the script: a policy on this PC allows only signed scripts" | The administrator of this PC allows only signed scripts, and AutomCode doesn't work around that. Single commands such as `Get-Service` still work in Diag. |
| "AutomCode couldn't connect to …" | The message says why. With SSH, `ssh <name>` has to work in a terminal without a password, and you have to confirm the key of a new server there once. PowerShell remoting has to be turned on there (`Enable-PSRemoting`). |
| A row says "read twice already" | An output is longer than the model can keep, so it read the parts in turns. AutomCode tells it to search instead. A larger context in your server's settings helps most. |
| "AutomCode couldn't check the script" | It holds characters that don't show, or loads code from elsewhere, or it is very long, or the check took too long. On macOS and Linux also: it has a variable, a loop or something else that only `sh` itself can follow. Read it before you run it, or ask for a simpler one. |
| A Diag answer doesn't fit what you see | Open the script's row. Does the script measure what you asked, and does the answer fit the output? Small models get both wrong at times: ask for one thing at a time, or give Diag a larger model. |
| The chat doesn't pin a file you drop on it | Hold **Shift** while you drop, or drop it on the Focus view instead. |
| "Something went wrong: …" | Something broke inside AutomCode. The chat can go on: send the message again. Please [report it](#report-a-problem). |

### Report a problem
When something breaks inside AutomCode, it notes that in a file, the problem log. An entry looks like this:

```text
2026-12-26 08:19 UTC · tool · replace_in_file · build · AutomCode 0.10.0 · VS Code 1.151.1 · win32 10.0.26100 x64
TypeError: Cannot read properties of undefined
  at writeChange (extension.js:8347:45)
  at async applyChange (extension.js:8377:19)
```

1. Run **AutomCode: Report a Problem**. It opens the file. Read it, and delete what you don't want to hand on.
2. Click **Report on GitHub** in the message at the bottom right. AutomCode copies the text and opens a new issue in your browser. Paste the text there, and answer the two questions at its top. Everyone can see an issue. To send the file in another way, click **Show in Folder** instead.

The message goes away after a few seconds. The button at the top right of the file brings it back.

- **What is in the file:** the place in AutomCode's own code, the kind of error, the tool, the mode and the kind of server (such as `ollama`), the versions of AutomCode, VS Code and the system, and the time.
- **What isn't:** your messages and the replies, your files and their names, commands, keys, the name of a model and the address of a server. What an error says can quote such things, so only its fixed part counts, such as "Cannot read properties of undefined".
- **What counts as a problem:** an error in AutomCode's code, a request that your server calls malformed, an answer that AutomCode can't read, and a file in AutomCode's folder that it can't open or save. A server that is off, a wrong key or a wrong call of the model doesn't count.
- **It stays on this PC.** AutomCode never sends the file. It holds the latest 200 problems, each one once, with the last time it happened. One that doesn't happen again goes after two weeks, like everything in [the cache](#where-automcode-keeps-its-files).

### Diagnostic mode
The problem log only knows what broke. When nothing broke, but an answer was wrong, a card came for no reason, or a step took long, the diagnostic mode shows why. It has nothing to do with the mode Diag.

1. Switch on **Diagnostics** in AutomCode's settings (`automcode.diagnostics`).
2. Do the same thing again in a new chat.
3. Run **AutomCode: Report a Problem** and choose **This chat, step by step**. If you have opened a new chat or restarted VS Code since, pick the chat from the list below it. AutomCode opens the file. Read it before you hand it on.
4. Click **Copy Path**, and give the path to a chat that works on AutomCode's code. Say what you expected and what happened instead.

Each chat has one file. For every step it has the time and the functions in AutomCode's code that led to it, the nearest first:

```text
## 08:56:16.231 May this command run without a card?

Code: src/tools/run.ts · runCommandTool ← src/chat/session.ts · ChatSession.runRow ← src/chat/session.ts · ChatSession.runTool

No. Auto is on, automcode.auto.scope is editsAndSafeCommands. Needs your OK: "git push" always asks.
```

- **What is in it:** your message, the model and why it was chosen, everything that goes to the model, its raw reply with its thinking, how AutomCode understood each tool call, what a tool gave back, each card with your answer, and how long things took. What AutomCode notes in the problem log or the output channel during the chat is in there too, so this one file is enough.
- **What isn't:** keys and passwords that AutomCode recognises, your user name in paths, pictures, and the address of a server outside this PC. The name of the model is in it.
- **It holds what is in your chat,** also parts of your files. So AutomCode never offers it for GitHub, and never sends it.
- **With notes that must not leave your network,** the ones with a [`local-only` tag](#second-brains), it is different. As soon as such a note is in the chat, the file keeps only the steps, with their times and places in the code. AutomCode takes out all texts, the earlier ones too, and the top of the file says so.
- **It costs some disk space,** and no further requests. Switch it off when you are done. A file goes when you delete its chat, or after two weeks, like everything in [the cache](#where-automcode-keeps-its-files).

The **AutomCode** output channel is something else: it helps you with your own setup, and it names your server, your models and your files. Read it before you show it to anyone.

## 9. Settings
Each setting is an entry in your user settings. Press **Ctrl+Shift+P** (**Cmd+Shift+P** on macOS), run **Preferences: Open User Settings (JSON)**, and paste the entry between the outer `{ }`, with a comma between entries. These two, for example, give the chat the colours of your VS Code theme, and the replies a serif font:

```jsonc
"automcode.appearance.theme": "vscode",
"automcode.appearance.font": "serif"
```

All settings start with `automcode.`. VS Code's Settings editor shows them in the same groups as here, under **Extensions > AutomCode**.

### LLM servers
| Setting | Default | What it does |
|---|---|---|
| `servers` | `[]` | Your LLM servers, in order. The first one's model is the default. |
| `model` | (empty) | The default model for every mode, or the name of a server. |
| `models` | `{}` | A model per mode (`ask`, `plan`, `build`, `diag`), and `summary` for summaries and for comparing the notes of `/remember`. |
| `hiddenModels` | `[]` | Models you don't use: no list offers them, and AutomCode never picks one by itself. |
| `contextWindow` | `32768` | Context size to request, in tokens. |
| `temperature` | `0.2` | Sampling temperature. |
| `timeoutSec` | `120` | Seconds to wait for the next piece of a reply; the first may take three times as long. Values above 300 change nothing. |
| `network.allowedHosts` | `[]` | More hosts AutomCode may contact. |
| `server.url` | (empty) | The older way to set one server. It counts only while `servers` is empty. |
| `server.apiStyle` | `auto` | The API that the server in `server.url` speaks. |

### Chat
| Setting | Default | What it does |
|---|---|---|
| `location` | `secondarySideBar` | Where the chat lives. |
| `appearance.theme` | `claude` | The chat's look; `vscode` follows your VS Code theme. |
| `appearance.font` | `sans` | The font for replies; `serif` is the other choice. |
| `suggestNextStep` | `true` | Shows the [next step](#the-next-step) that follows from a reply in gray in the empty text field. |

### Auto and shell
| Setting | Default | What it does |
|---|---|---|
| `auto.scope` | `editsAndSafeCommands` | What Auto may do without asking. |
| `auto.safeCommands` | `read-only commands` | Commands Auto runs by itself. This entry stands for [AutomCode's own list](#let-auto-run-more-or-less). Build and test commands are not on it; add them if Auto should run them. |
| `auto.deniedCommands` | `git push`, `npm install`, … | Commands that always ask. |
| `agent.maxIterations` | `25` | Model calls per request before AutomCode asks whether to go on. |
| `exec.shell` | `powershell` | The shell for commands on Windows. |

### Skills and brains
| Setting | Default | What it does |
|---|---|---|
| `skills.folder` | (empty) | A second folder with skills, one folder per skill. An absolute path, or one that starts with `~`. |
| `brains` | `{}` | Your [second brains](#second-brains), each with `true` for on or `false` for off. `/brains` fills it. A folder in your network looks like `//nas/notes/homelab`. |

### Files and logs
| Setting | Default | What it does |
|---|---|---|
| `transcripts.folder` | (empty) | Another folder for transcripts and handoff documents. |
| `cache.keep` | `2W` | How long AutomCode keeps its logs, Diag's scripts and the copies for Undo: a number and `D`, `W` or `M` for days, weeks or months. |
| `diagnostics` | `false` | The [diagnostic mode](#diagnostic-mode): writes down what happens in each chat, to find out why something went wrong. |
