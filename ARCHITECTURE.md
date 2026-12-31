# Architecture

AutomCode is a VS Code coding agent that talks only to an LLM server you control. This document is the build plan: the decisions, the modules, the safety rules, the design system and the sidebar layout. The evidence behind it is in [RESEARCH.md](RESEARCH.md), and what was built, tried and measured along the way in [HISTORY.md](HISTORY.md).

## 1. Goals and non-goals
**Goals**
- A calm, minimal sidebar that a new user understands without reading docs.
- A workflow modelled on Claude Code: plan first, then build; every change reviewed in a real diff; undo per step or for a whole request; a transcript of everything.
- Zero calls to third parties by default, enforced in code and covered by a test.
- Robustness with small local models: a short prompt, few tools, strict validation, and loop guards.

**Non-goals**
- Inline code completion.
- Several agents at once, orchestration, subtasks.
- Browser automation and MCP (possible later).
- Codebase indexing or embeddings: tree first, then targeted reads. Only the second brains have a search by words, in memory (section 14.2).
- Translations: the UI is English only.

## 2. Decision log
| Topic | Decision | Why |
|---|---|---|
| Language | UI and docs in English only, without a translation layer. Replies in English, unless the project notes ask for another language. | One string set to test; the project is public. |
| LLM server | Any server, reached over HTTP. The API style is detected: Ollama native, OpenAI-compatible or Anthropic Messages. An optional API key is kept in VS Code SecretStorage. | The target server isn't fixed. Each of the three styles covers several servers. |
| Several LLMs | From Phase 3b: several servers in `automcode.servers`, and a model per mode (Ask, Plan, Build, Diag) with `model` as the default. One model answers at a time. From Phase 4, `models.summary` can name the model for summaries, the handoff paragraph and comparing notes. | Modes differ: a large model can plan while a fast one builds, and local, LAN and remote servers can be mixed. |
| Adding a server | One entry: the URL as the server's docs give it, plus the model. The API, the path prefix and a short name are worked out from the URL, and a configured server needs no separate allowlist entry. | Setting up a server should take one change. The server list is machine-scoped like the allowlist, so naming a server there is the explicit step. |
| API templates | One JSON file, `api/templates.json` in AutomCode's folder, holds the address of each known API and what its models want otherwise in a request. The three API styles stay code (section 8). | Providers change such things often. A change is an edit or a new copy of the file, not a new version of AutomCode, and the code stays the same for every API. |
| Network | localhost always. LAN hosts only when allowlisted. Public hosts only when allowlisted, over HTTPS, and with a permanent "Remote" marker. | Local by default, while still allowing your own server elsewhere, but never silently. |
| Look | Claude-inspired look with Sans, light or dark following VS Code. Serif replies and "Follow VS Code theme" are settings. High-contrast themes always use VS Code colours. | Sans reads best in a narrow panel full of code; high-contrast users need their theme. |
| Auto scope | Auto applies file edits inside the focus and runs allowlisted safe commands. Deletes outside the focus, `git push`, installs, network and system commands always ask. Auto resets to Manual for each new chat. | The small steps go fast, with a hard floor of safety. Build and test commands run by themselves only when the user lists them, because they run the project's own code (0.6.0). |
| Commands without a card | One entry of `auto.safeCommands`, `read-only commands`, stands for a list in the code. For each command it says which words may follow. Every other entry is the user's own and counts as the beginning of a command (section 12). | `git branch` shows branches or makes one, so a list of beginnings can't hold it. The list grows with AutomCode, not in the user's settings, and Diag goes by the same one. |
| Where a chat works | Pinned folders set the limit, pinned files are context, and without pins every open folder counts. One module decides it for the tools, the commands, the cards and the notes. With several projects, paths start with the folder's name (section 14). | As in Claude Code: a chat works in its folders, knows where that is, and asks for the rest. Before, each part had a rule of its own, so with several folders open AutomCode looked in the wrong one. |
| Files | Everything AutomCode writes is in one folder in the user's profile, `%LOCALAPPDATA%\.automcode`: `skills`, `projects/<project>` and `cache` (section 16). | One place to look, to back up and to clean, and no files in a project, trusted or not. |
| Transcripts | `transcripts/YYYY-MM-DD_HHmm_<slug>.md` and `handoff/` in the folder of the project the chat works in. A fixed folder in settings overrides this. | They stay with the project, and out of its repository. |
| Chat history | Each chat is saved in `chats/` in the folder of the project and opens again from a list in VS Code's Quick Pick, behind a clock next to New chat (section 16). | A transcript is for reading: it can't bring back what the model knew, the pins or Undo. The Quick Pick filters, works with the keyboard and takes no room in the sidebar. |
| UI technology | Vanilla TypeScript and CSS in the webview, no framework. | A chat list needs no virtual DOM; less code to audit; easy to keep CSP-strict. |
| Chat location | The chat and the Focus view sit in the Secondary Side Bar by default. `automcode.location`, or one button in the chat's title bar, moves both to the Primary Side Bar. The AutomCode icon stays in the Activity Bar either way and opens the chat where it is. Needs VS Code 1.106. | The chat stays next to the code and the Explorer keeps its place, as with other chat tools in VS Code. An installed extension is expected to show its icon. |
| Drag and drop | A native Focus view under the chat takes drops from the Explorer, editor tabs and the file manager. The chat itself takes drops from the Explorer and editor tabs where VS Code passes them on (with Shift), and pins only what is inside the workspace. Files from the file manager go with the next message. | VS Code blocks drags into webviews, while tree views get every dragged item through the stable API (section 14). |
| Diag mode | Finds problems in code, on this PC and on other computers, and has no tool that changes a file. It first finds out which system a computer runs, and then writes scripts for that system: the card shows the whole script, and it runs after Run. In Auto, a script on this PC runs by itself when the check finds only commands that read. Another computer is reached over SSH or PowerShell remoting as the user, after a card, and every script for it asks. | A model can only write text, so running a check is the extension's job. The right commands depend on the system, which the model can't know. The user sees every script that could do more than read before it runs, and decides about every connection. |
| Links | A link the user passes on is read after a card for each new host: one GET through the guard, no cookies or keys, https for public hosts, redirects only on the same host. A web page becomes text (headings, lists, links, code, tables). An OpenAPI or Swagger JSON becomes an overview, with details by operation, schema or filter; other JSON gets its shape. The copy stays in the chat. An address that the model put together asks each time. | Passing a link is the user's act, and the card shows the full link, so it is the consent. An address of the model's own can carry words of the project to the host. A copy in the chat means no request per question, and the model gets short, masked parts. (Section 14.1.) |
| Modes and skills | One `/` menu for both. What a mode may do and its model are code and settings; its instructions, like a skill, are a `SKILL.md` in AutomCode's folder. A skill is used when the user calls it by name. | The user can read and change everything the model is told. No switch, no extra request, and no text file that could widen what the model may do. |
| Project notes | The project's `AUTOMCODE.md` goes with every message, and `AGENTS.md` where a folder has none. `/remember` adds a note to it. The model only says which older notes the new one corrects, and code changes the file. Replacing one asks, in Auto only when there are several (section 14). | The notes stay a file that the user can read, edit and commit. Other coding agents read `AGENTS.md` too, so a project needs only one file. A wrong answer can flag a note, but never write into the file. |
| Second brains | Folders with the user's own notes in Markdown, one for each topic. The system prompt names them with their topics (the Main Brain). Code finds the pages that share words with a message and puts a line for each in front of it. An `@` and a brain's name in a message bring its whole index instead. Notes with a tag that the user chose never go to a server outside the network (section 14.2). | The notes stay files that the user can read and edit anywhere. Finding a page takes no request, so it works with small models too. |
| Pages from a chat | `/learn` gives the model one more tool for this one message, `save_page`. The model writes the text, and code does the rest: the file, the title, the line in the index and where the page comes from. There is always a card, in Auto too, and one Undo (section 14.2). | In tests, models wrote good pages, but forgot or doubled their lines in the index. A tool that is always there would be one more to choose from, and a model would save what nobody asked it to. |
| Attached files | Any file can go with a message. What it holds decides what the model gets: text as text, of a PDF or an Office file its text, a picture as a picture, and of anything else the name, the type and the size. A file stays with the project and a pasted picture with its chat, in AutomCode's folder, and the model opens them again by name (section 14.4). | Which files are of use depends on the model, so a list of allowed types would be wrong sooner or later. A picture goes along for one turn and is only named after that, which keeps the requests small. Code writes the list of names, so finding a file again takes no request and no embeddings. |
| PDF and Office files | Plain code turns them into text: PDF.js for a PDF, and small readers of our own for Word, Excel and PowerPoint. Each document is read in a thread of its own that has no network functions (section 14.5). | The same file always gives the same text, in seconds, and also for a model that sees no pictures. An Office file is XML in a ZIP, and one library for each format would be more code than the readers. A document can come from anywhere, so it is opened away from the rest. |
| Problem log | AutomCode notes its own problems in `cache/logs/problems.log`, in words from its own code only. The user reads the file and hands it on, with a command ([HISTORY.md](HISTORY.md#the-problem-log-0100)). | A defect on another PC has to reach the developer. The output channel names servers, models and files, so nobody can hand it on, and a report that sends itself would be telemetry. |
| Next step | When a step clearly follows from a reply, the model ends it with one line, `Next: …`. Code takes the line off and checks it, and the empty text field shows it in gray. Tab takes it, Enter sends it (section 9). | It takes no further request, so it suits a slow model on a PC too. The user sees every step before it is sent, and a change goes through Build and its cards. |
| Checkpoints | Pre-images of touched files in AutomCode's cache, no shadow git. | Fast on any repo size, no nested-repo problems, no `reset --hard`. |
| License | MIT. | Permissive; matches the dependencies. |

## 3. Principles
1. **No telemetry code.** Nothing to switch off, because nothing exists.
2. **One door to the network.** Every request goes through `net/guard.ts`, and a test fails the build if any other file opens a connection.
3. **Deterministic first.** Slugs, handoff sections, command safety, the search in the second brains, trimming of old tool output: all plain code. The LLM is used only where language is the job (chat, compaction, the handoff summary paragraph, comparing notes).
4. **Small surface for small models.** 13 tools, at most 10 of them in one mode, 4 modes, one compact system prompt per mode.
5. **Honest UI.** Show what is local and what is remote, what was masked, and what undo can't restore (shell side effects).
6. **Flat and small.** One extension package, flat modules, 4 runtime dependencies.

## 4. Stack and dependencies
| Part | Choice | License | Notes |
|---|---|---|---|
| Language | TypeScript (strict) | Apache-2.0 | Type check with `tsc --noEmit` |
| Bundler | esbuild | MIT | Four bundles: `dist/extension.js` (cjs, node, `vscode` external), `dist/documents.js` (cjs, node; the thread that reads documents), `dist/webview.js` (iife, browser) and `dist/webview.css`. `dist/licenses.txt` holds the licenses of the libraries in them. With `--tests` it bundles the tests into `out/test/`. Only the stylesheet is minified, so that the problem log can name functions and lines. |
| Markdown | `marked` | MIT | Raw HTML in model output is escaped, never rendered |
| Highlighting | `highlight.js` core plus about 15 languages | BSD-3-Clause | ts/js/json/css/html/md/bash/powershell/python/csharp/java/go/rust/sql/yaml/diff |
| Ignore rules | `ignore` | MIT | `.gitignore` semantics for the file walker |
| PDF | `unpdf`: Mozilla's PDF.js without its viewer | MIT, PDF.js Apache-2.0 | Text, forms and comments of a PDF (section 14.5), and the pictures of a scan (section 14.6). It has no dependencies of its own, and is loaded only while a document is read. The package has 1.2 MB with it, and 330 KB without. The decoders for fax, JBIG2 and JPEG 2000, which only scans need, are 330 KB of that |
| Tests | `node:test` (built in) | — | No test framework dependency |
| Packaging | `npx @vscode/vsce` at a fixed version (`npm run package`) | MIT | Dev-time only, not a project dependency |

Dev dependencies are `typescript`, `esbuild`, `@types/vscode` and `@types/node`, all pinned through `package-lock.json`.

## 5. Repository layout
```
AutomCode/
├─ src/
│  ├─ extension.ts            activation, commands, the pin picker, editor hooks (diagnostics, unsaved files)
│  ├─ settings.ts, keys.ts    settings with clamping; API keys in SecretStorage
│  ├─ home.ts                 AutomCode's own folder, and what goes where in it (section 16)
│  ├─ problems.ts             which errors count, what an entry holds, and the file (HISTORY.md, "The problem log")
│  ├─ diagnostics.ts          what happened in a chat, with the place in the code (HISTORY.md, "The diagnostic mode")
│  ├─ net/guard.ts            the only network door
│  ├─ providers/              types.ts, servers.ts (server list, names, model per mode), discovery.ts, http.ts,
│  │                          stream.ts (NDJSON/SSE), ollama.ts, openai.ts, anthropic.ts, templates.json (the known
│  │                          APIs) and templates.ts (reads the user's copy of it)
│  ├─ chat/                   session.ts (the conversation: history, pins, Auto, approvals, checkpoints and Undo),
│  │                          models.ts (the servers, the model of each mode, and what is known about a model),
│  │                          chat.ts (all the data of one chat), turn.ts (what one turn finds out),
│  │                          saved.ts (chats on disk, to open them again)
│  ├─ agent/                  loop.ts, prompts.ts, tools.ts, validate.ts, toolText.ts
│  ├─ tools/                  execute.ts (which tool a call starts, and the tools that read), change.ts (those that
│  │                          change a file) and run.ts (commands and the scripts of Diag), each with its cards,
│  │                          env.ts (what every tool gets and gives back, and the check of a path),
│  │                          remember.ts (a note of /remember: the comparison, the card, the change), learn.ts (a
│  │                          page of /learn: its text, its line in the index, the card),
│  │                          lineMatch.ts (regex search in a worker thread, 2 s per file)
│  ├─ link/, api/, page/      links pasted in the chat: what a link is, API descriptions, web pages (section 14.1)
│  ├─ edits/                  text.ts (EOL, BOM, placeholders), matcher.ts, diff.ts, checkpoints.ts
│  ├─ exec/                   policy.ts (which commands are safe), reads.ts (the list of those that only read), sh.ts
│  │                          (the commands of a script for sh), git.ts (what Git starts and shows on top of a
│  │                          command), run.ts (the only place that starts a process), remote.ts (a script on
│  │                          another computer, over SSH or PowerShell remoting)
│  ├─ diag/                   system.ts (which system a computer runs, and commands that fit it), folder.ts (a chat's
│  │                          folder in the cache), parse.ts (a script as PowerShell's own parser reads it), rate.ts
│  │                          (what a script would do), values.ts (what an expression in a script can stand for),
│  │                          lookup.ts (names in a script that don't exist), output.ts (the padding, errors and gaps
│  │                          in what PowerShell prints)
│  ├─ context/                place.ts (where a chat works, and what a path means there), paths.ts (path checks, `~`
│  │                          in folder settings), tree.ts (ignore-aware walker), tokens.ts (estimate and
│  │                          calibration), compact.ts (what is summarised, and how, and what gives way in the turns
│  │                          that stay), notes.ts (the project notes: which ones a new note corrects, and the
│  │                          changed file), share.ts (folders on a network server that is blocked or doesn't answer)
│  │                          (section 14.3), kinds.ts (what a file is, by what it holds) and attached.ts (the files of
│  │                          a message, and where they stay) (section 14.4), scans.ts (what a model writes down of a
│  │                          scanned page: the checks, and where it stays) (section 14.6)
│  ├─ documents/              the text of PDF and Office files (section 14.5): reader.ts (starts the thread, and keeps
│  │                          what was read), worker.ts (the thread), read.ts (one document), pdf.ts, layout.ts (the
│  │                          lines and columns of a PDF page), word.ts, excel.ts, powerpoint.ts, office.ts (parts and
│  │                          links), zip.ts, xml.ts, text.ts (limits, and what all of them share); for scans images.ts
│  │                          (the pictures on a PDF page) and scan.ts (such a page as pictures for a model)
│  ├─ secrets/                files.ts (which files hold secrets, by name), filter.ts (masks the secrets in a text)
│  ├─ skills/                 skills.ts (reads and checks a folder of skills and a mode's file, bounds their text),
│  │                          library.ts (the sources skills come from, and which one wins a name), defaults.ts (puts
│  │                          the modes and the default skills into the user's folder)
│  │                          (HISTORY.md, "One folder, with the modes and default skills in it")
│  ├─ brains/                 second brains (section 14.2): brain.ts (reads their pages, index and tags), search.ts (the
│  │                          pages that share words with a message), gate.ts (what a model gets of them), connect.ts
│  │                          (the folders and files of a new one, and the rules that the user has added)
│  ├─ host/profile.ts         the OS, the shell and the common tools on PATH, for the system prompt
│  ├─ shared/                 used by both sides: protocol.ts (the messages between them, and what they are made of),
│  │                          think.ts (<think> handling, the next step at the end of a reply),
│  │                          dropData.ts (reading a drop), slash.ts (what a "/" means: modes, commands, skill calls;
│  │                          which words behind an "@" name a second brain; the rows of the menu for both), text.ts
│  │                          ("1 file", "3 files", and other small things)
│  ├─ transcript/             record.ts (what a chat keeps, the transcript), handoff.ts, writer.ts (atomic,
│  │                          debounced), location.ts (where), slug.ts (names)
│  └─ ui/                     view.ts (WebviewViewProvider for both chat views), diffDocs.ts, html.ts,
│                             serverCommands.ts (model picker, Assign Models, Manage LLMs, Add LLM Server, API keys,
│                             Edit API Templates),
│                             modelSettings.ts (what a choice writes into which settings file),
│                             history.ts (the list of earlier chats), brains.ts (the list of second brains),
│                             report.ts (hands the problem log on),
│                             share.ts (asks for a network server, and opens files in an editor),
│                             focusView.ts (the Focus tree: pins, attached files, drops), drops.ts (checks dropped
│                             paths, and the files that the page hands over)
├─ webview/
│  ├─ main.ts                 entry, message router, state
│  ├─ components/             header.ts, thread.ts (messages, tool rows, cards), composer.ts (chips, modes, Auto,
│  │                          slash menu), welcome.ts, contextLine.ts, dropZone.ts (the drop overlay), fileCard.ts
│  │                          (an attached file)
│  ├─ pictures.ts             makes a picture smaller, or a PNG or JPEG of it, and draws the small ones (section 14.4)
│  ├─ markdown.ts, icons.ts, dom.ts
│  └─ styles/                 tokens.css, base.css, components.css
├─ test/                      unit and session tests (*.test.ts); fake/vscode.ts stands in for the editor's API, and
│                             chat-page.ts runs in a browser, in front of the chat page (section 21)
├─ scripts/                   mock-llm.mjs, smoke-llm.mjs (tries AutomCode with a real model), contrast.mjs,
│                             check-package.mjs (looks into the finished .vsix),
│                             check-network.mjs with lib/network-scan.mjs, icon.mjs (draws media/icon.png) with
│                             lib/png.mjs, which also makes the pictures for the tests, lib/dot-print.mjs (scanned
│                             pages in letters of dots, and a reader for them, for the mock and the tests)
├─ examples/skills/           the default skills, one folder each; the only part of examples/ in the .vsix
├─ media/                     automcode.svg (Activity Bar and Secondary Side Bar), icon.png (the extension icon,
│                             256 px, white on #524932 like the Marketplace header; vsce rejects SVG icons),
│                             screenshot.png, next-step.png, second-brains.png and diag.png (the README's
│                             pictures; not in the .vsix)
└─ .vscode/                   launch.json (F5), tasks.json (watch)
```

## 6. Runtime overview
```
┌──────────── Webview (sidebar) ────────────┐        ┌──────────── Extension host ─────────────┐
│ header · messages · cards · composer      │ post-  │ view.ts ── session.ts ── agent/loop.ts  │
│ no network (CSP without connect-src)      │◄──────►│              │            │            │
│ state via setState                        │ Message│        transcript/    tools/ ── edits/   │
└───────────────────────────────────────────┘        │              │            exec/  context/│
                                                     │              ▼                           │
                                                     │        providers/ ──► net/guard.ts ──────┼──► LLM server
                                                     └──────────────────────────────────────────┘    (localhost / allowlisted)
```
**One Build turn:**
1. The user sends a message.
2. `session` adds it to the history and the transcript, stores and reads the files attached to it (section 14.4), and puts the pages of the second brains that share words with it in front of it, and the index of a brain that it names (section 14.2).
3. `loop` builds the request: system prompt for the mode, where the chat works, focus summary, project memory, history.
4. The provider streams. Text deltas go straight to the webview; tool calls are collected.
5. Each tool call is validated, checked for repetition, checked against the policy (auto or ask), executed, secret-filtered and truncated. The result goes back into the history.
6. The loop repeats until the model answers without tool calls, the user stops it, or a guard trips.

**Where a new feature keeps its data:** what ends with a chat is a field of `Chat` (`chat/chat.ts`), and what ends with a turn is one of `Turn` (`chat/turn.ts`). New chat and each turn start with a new object, so nothing has to be set back.

## 7. Network guard (`net/guard.ts`)
`guardedFetch(url, init)` is the only function that opens connections. It checks every request against these rules:

| Target | Rule |
|---|---|
| `localhost`, `127.0.0.0/8`, `::1` | Always allowed, http or https |
| LAN: `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `fc00::/7`, `fe80::/10`, `*.local`, single-label names | Allowed only for a configured server or a host listed in `automcode.network.allowedHosts`; http is fine |
| Anything else | Allowed only when configured or listed, **and** over https. The header shows "Remote · host" with a globe in the warn colour while it is in use, and the transcript header records it. |

- **Configured servers count as allowed.** The servers in `automcode.servers` (or `server.url` while that list is empty) are added to the allowlist, each with its exact host and port. Both settings are machine-scoped like the allowlist, so naming a server there is the explicit step, and a workspace can add none. The https rule for public hosts still applies.
- **An entry in `network.allowedHosts`** is a host, a host with a port, or a full URL. A host alone allows every port of it, `host:80` only port 80, and a URL without a port the default port of its protocol.
- **Redirects** are not followed automatically (`redirect: 'manual'`). The target of a redirect is checked again. A redirect that leaves the host and port of the address given is refused, for LLM servers and for links alike, so the API key and the prompt never reach another host. The user has to give that host's address instead. From http to https on the default ports counts as the same host; from https back to http is refused, because the request would then travel without encryption. At most 3 redirects are followed.
- **Discovery** probes loopback only. It never scans the LAN.
- **Refused requests** show a clear message naming the host and the settings that would allow it: "`<host>` isn't a configured server or in automcode.network.allowedHosts, so AutomCode won't contact it."
- **Add LLM Server** checks the typed URL against the same rules before it sends anything, so a public host over http is refused without a request.
- **API keys** are stored per server base URL in SecretStorage and sent only to that server.
- **Links the user passes on** (section 14.1) are the other way in. Each new host asks first, once per chat or once per link; an address that the user didn't give asks each time; the request is one GET; a host the settings allow needs no card. This is the one place where a host can be allowed without the settings, and only for a link the user chose to read.
- **The test** `scripts/check-network.mjs` (run in `npm test`) reads every source file in `src/` and `webview/` (`.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`) as tokens, with `scripts/lib/network-scan.mjs`: comments, strings, template expressions, regular expressions and every line-end form are read the way JavaScript reads them. It fails if a file other than `src/net/guard.ts` uses a connecting module (`http`, `https`, `net`, `tls`, `dns`, `undici`, `dgram`, `http2`, `inspector`), a connecting global (`fetch`, `WebSocket`, `EventSource`, `XMLHttpRequest`, `sendBeacon`), or a loader around the checks (`createRequire`, `getBuiltinModule`, `process.binding`, `dlopen`), or calls `require` or `import` with a name built at run time. A child process (`child_process`, `cluster`) may only start in `src/exec/run.ts` (0.6.0): it runs outside the network guard and the approval policy. A static check can't catch a name built from pieces at run time, so the structure is the real guarantee: `guard.ts` is the only place that connects and `run.ts` the only place that starts a process. Tests and the mock server are development tools, and they are not scanned.
- **The thread that reads documents** (section 14.5) needs no network, so it deletes `fetch`, `Request`, `WebSocket`, `EventSource` and `XMLHttpRequest` before it opens a file (`closeNetwork()`). The scan above only covers AutomCode's own code, and the library for PDFs has functions that load a file from an address. AutomCode never gives it one, only the bytes of the file. A test checks that nothing in this bundle loads one of Node.js's network modules.
- **What the guard can't cover**, stated in the README:
  - VS Code itself and other extensions.
  - The LLM server's own behaviour, such as Ollama cloud models or LM Studio LM Link (see section 8).
  - Commands you approve, which can do anything your shell can.

## 8. LLM providers and discovery
```ts
interface Provider {
  readonly endpoint: Endpoint;                   // baseUrl, style, flavor, apiPrefix
  listModels(signal?): Promise<ModelInfo[]>;     // id, remote (cloud), detail
  abilities(model, signal?): Promise<{ tools?: boolean; vision?: boolean }>;   // left out: the server doesn't say here
  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent>;
  loadedInfo?(model, signal?): Promise<{ contextLength?: number; partialOffload: boolean } | undefined>; // Ollama, LM Studio
}
type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }        // id, name, args
  | { type: 'usage'; input?: number; output?: number }
  | { type: 'waiting'; message?: string }        // the server is busy: why, and when it is asked again
  | { type: 'done'; reason: 'stop' | 'length' | 'tool_calls' | 'aborted' | 'error'; message?: string; code?: ProviderErrorCode };
```
- **What a server sends is checked field by field (Phase 5).** The stream parsers read every field through small helpers (`textOf`, `countOf`, `objectOf`, `listOf`, `streamError` in `providers/types.ts`): a number where text belongs, `null` as a line or a list that isn't one counts as missing. A line in an NDJSON stream that isn't JSON, such as a proxy's HTML page, ends the reply with "The server sent a line that isn't JSON: …". A seeded fuzz test holds every provider to this (section 21).
- **`code` on an error** says why it happened; `unreachable` (connection refused, host not found, connection reset) makes the session look for the server again (below).
- **Who knows what.** `providers/` talks to one server and remembers nothing. `chat/models.ts` has the servers of the window, chooses the model of each mode, and keeps one record per model with all that the server's answers taught about it: tools, pictures, system role, context size. Something new to know about a model is one more field there, and a new kind of refusal one more rule in `learnFrom()`. What a chat does with it is in `chat/session.ts`.

### Discovery
- **When it runs:** at startup, when a server or network setting changes, after an API key is set or cleared, and when the user clicks the status while no server is found. With a server connected, the status opens the model picker instead. A search that starts while another runs replaces it, and Stop ends the wait for one. Each of these searches also forgets what was learned about the models (tool support, whether they see pictures, a missing system role, the context size) and learns it again.
- **Looking again (Phase 5):** before each message, the session waits for a search that is still running, and searches again when the mode has no model, or when a server is down and the last search is more than 30 s ago. What was learned about the models stays, except for a server that comes back. A reply that fails with `unreachable` starts a search right after the turn, so the header shows the server as gone before the next message. Send stays on while no server answers; the reply then names what was probed, or the server's own problem, and says to press Retry once the server runs.
- **Configured servers:** if `automcode.servers` is set (or, while it is empty, `server.url`), only those servers are probed, in parallel: 1.5 s each on loopback, 5 s elsewhere.
- **Otherwise:** the loopback addresses in the API templates (ports 11434, 1234, 9931, 8080, 8000, 1337 and 5001) are probed in parallel, with a 1.5 s timeout each. Every server that answers with a model list is kept. LiteLLM isn't searched for, because it can pass the code on to an online API: the user has to add it.
- **Style detection, in this order** (`<prefix>` is `/v1` unless the URL says otherwise, see below):
  1. `GET /api/tags` → Ollama. Skipped when the entry sets another `apiStyle`.
  2. `GET /api/v1/models` → LM Studio (served through the OpenAI style). Only when the URL names no API.
  3. `GET /props` → llama.cpp (OpenAI style). Only when the URL names no API.
  4. `GET <prefix>/models` → generic OpenAI-compatible. When the URL or the entry names the OpenAI API (`…/chat/completions`, `apiStyle: openai`), a server without a model list is accepted too.
- **401 or 403** from the model list (or from `/api/tags` for an entry with `apiStyle: ollama`) means the server needs an API key, or refused the stored one. The UI then offers to set the key.
- **Anthropic Messages** has no reliable probe, so it is used only when an entry sets `apiStyle` to it or its URL ends in `/messages`.

### Per style
- **Ollama:**
  - **Request:** native `/api/chat` with `options.num_ctx` = `contextWindow` on every request.
  - **Context check:** after the first reply, `/api/ps` gives the real `context_length`. It is asked again in each new chat, because the server may have loaded the model anew. The UI warns if it is smaller than requested, or if `size_vram < size` (partial GPU offload, which is slow).
  - **Cloud models are refused:** any model with `remote_host` or `remote_model`, or a name ending in `-cloud` / `:cloud`, is never chosen, and a request to it is refused. The model picker lists it with "Runs in the cloud, so AutomCode won't use it." The onboarding note recommends `OLLAMA_NO_CLOUD=1`. The name rule applies to the model lists of the other two styles as well.
- **OpenAI-compatible (LM Studio, llama.cpp, vLLM, …):**
  - **Request:** `<prefix>/chat/completions` with SSE; tool-call deltas are assembled by index.
  - **Context size:** read from vLLM's `max_model_len`, LM Studio's `loaded_instances[].config.context_length` or llama.cpp's `/props` (`default_generation_settings.n_ctx`, the context of one slot). It can't be set per request, so the UI shows the real value. The lists of online APIs name what the model can take (`context_length`, `context_window`, `max_context_length`, `max_input_tokens`). Of that AutomCode uses at most 128,000 tokens, because the whole chat goes out with every message and each token costs money there. An entry's `contextWindow` can set more.
  - **LM Link:** the docs mention that LM Studio's LM Link can route `localhost:1234` to another device.
  - **Broken arguments** of an earlier call go back as valid JSON (`argsObject`). LM Studio answers 500 to a request with such a call in it, so one cut-off call would end the chat.
- **Anthropic Messages:** `<prefix>/messages` with SSE, plus `x-api-key` when a key is set.
- **Refused requests (0.13.0):** a request has fields that not every model takes: Claude refuses a `temperature`, other servers `stream_options`. `learnFrom()` in `chat/models.ts` reads the refusal, and the request goes again.
  - **The server names the field** (HTTP 400 or 422, `refusedField`): the request goes without it. A `max_tokens` that is too large becomes 4,096, because the Messages API can't do without one.
  - **Any other words:** the request goes once more with only what it needs: the model, the messages, and the tools as text (section 9). That gets around servers that want something for tools that AutomCode doesn't send, such as the signatures of Gemini's calls. If it is refused too, the chat shows the server's answer, and nothing is remembered.
  - **Remembered per server and model,** in memory only: "Find server" and a restart start over, so a wrong conclusion doesn't last.
- **Declined requests** (0.17.0): a model, or a filter in front of it, can decline what a chat holds. The server then answers HTTP 200, with `stop_reason: "refusal"` and an explanation in `stop_details` (Messages API) or `finish_reason: "content_filter"` (OpenAI style). `declined()` in `providers/types.ts` makes an error with that reason out of it. An empty reply would be asked for once more (section 9), and that costs a second request with the same end. What a model says itself when it declines comes in `refusal` in OpenAI style, and shows as its reply.
- **Busy servers** (0.18.0): 429 (a limit), 503 (full, or llama-server while it loads the model) and 529 (Anthropic is overloaded) say that the same request can work in a moment. `finish()` in `providers/http.ts`, which every request of a chat goes through, then waits and asks again.
  - **How long:** as long as `Retry-After` says, else 2, 5, 15 and 30 s. Together that is almost a minute, the span that most limits count by. After that, or when the server wants more than 60 s or says `x-should-retry: false`, the reply ends with the server's message as before. A `Retry-After` of 0, or with a date that is over, counts as none: all four tries would be over in a moment.
  - **In a stream,** Anthropic reports an overload as an `overloaded_error` event after a status of 200, and OpenRouter sends the status as `code`. That counts too, as long as nothing of the reply has arrived. After that, a second try would write the reply twice, so it ends as an error with Retry.
  - **What the user sees:** the event `waiting` becomes the `note` of the reply, and goes away when the request goes out again. A pause without a word would look like a slow model.
  - **Requests beside the chat,** such as for a summary, a note, a handoff or a page of a scan, have no reply that could hold the note. There `request()` in `chat/session.ts` adds a notice line that is `passing`, and takes it away after the pause or a Stop. The page reads it out to a screen reader at once, and a saved chat opens without it.
  - **500, 502 and 504 aren't tried again:** a crashed model or a request that took too long tends to end the same way, and on a local server each try takes minutes.
- **Half an emoji** (0.19.0): a text that is cut to its length can end in the middle of one, such as the output of a command or a part of a web page. In JSON that half is `\ud83d` alone, and llama.cpp refuses the whole request for it (400), as LM Studio does. The text stays in the chat, so every later request failed too. `jsonOf` in `providers/http.ts`, which every request of a chat goes through, sends "�" instead.
- **Replies without end:** at times a small model can't stop, and only the output limit would end its reply, minutes later. AutomCode closes the connection before, and the reply ends as `length` with a `message`.
  - **The same text over and over** (0.19.0): `finish()` looks for it in the reply and in the thinking, also when that comes in a field of its own (`thought`). Three rounds that are the same to the letter count, with 30,000 characters in all: a page with the same card 50 times is shorter, and so is the board of a game in HTML ([HISTORY.md](HISTORY.md#replies-without-end-0190)). `loopIn` in `shared/text.ts` says where the first round ends, and the chat keeps the text up to there (`keep`). With more of it in the chat, the model would go on like that in its next reply. Where the context is small, the server's own limit comes first. Then 2,000 characters count, because the reply is over anyway.
  - **Lists** (0.8.0): `endlessList` finds 50 values that differ in nothing but a number, as in `-in 1001,1002,1003,…`, or five rounds of the same filters. It looks only at scripts and commands, because a file may hold such a list.
  - **In a tool call,** `endlessCall` does both while the arguments arrive, and the call counts as cut off (section 9). Ollama and some other servers send a call in one piece, so there nothing can be seen before.
- **Longest reply:** only the Messages API wants a number. It gets what the model list says, else what has room beside the prompt, and at most 16,000 tokens.
- **Tool support:** detected through Ollama `/api/show` `capabilities` containing `tools`, or by a server that refuses a request with tools. Without it, the model gets the text tool format (section 9).
- **Pictures** (section 14.4):
  - **In the request:** in `images` for Ollama, as an `image_url` part with a data URL for OpenAI-compatible servers, and as an `image` block for Anthropic style. They are always PNG or JPEG, because every server reads these two.
  - **Whether the model sees them:** Ollama's `capabilities` contain `vision`, LM Studio's `/api/v1/models` has `capabilities.vision`, and llama.cpp's `/props` has `modalities.vision`. Other servers don't say, so there the first picture shows it.
- **Stop:** `AbortController.abort()` closes the socket, which is what actually stops generation on Ollama. The UI shows "Stopped" and keeps the partial text.
- **Timeouts:** connect timeout 10 s. `timeoutSec` (default 120) is the idle timeout between stream chunks, not a total limit. The first chunk may take three times as long, because the server may still be loading the model. Node's `fetch` ends any connection after five minutes of silence, so a longer wait isn't possible, and the message then says so.

### API templates (`providers/templates.ts`, 0.13.0)
```jsonc
"Claude": { "url": "https://api.anthropic.com/v1/messages", "request": { "temperature": null, "cache_control": { "type": "ephemeral" } } },
"OpenAI": { "url": "https://api.openai.com/v1/chat/completions", "models": { "gpt-6*": { "temperature": null, "tools": null } } }
```
- **What it is for:** Add LLM Server offers the APIs in the file, the search on this PC looks at its loopback addresses, and each request gets what the file says for the API and the model. A value adds or replaces a field, and `null` leaves it out. `"tools": null` describes the tools in text. It can't change the model, the messages, the system prompt or `stream`.
- **Claude's cache** (0.17.0): `cache_control` asks the API to keep the request for five minutes. A later one that starts with the same words then pays a fraction for them, and the writing costs a quarter more. Each step of a turn sends the whole chat again and only adds to its end, so it suits an agent. It is in the templates of Claude, of Claude at Microsoft Foundry and AWS Bedrock, and for `*anthropic/*` at OpenRouter. Most of the other online APIs do the same without being asked. The code has nothing to do with it: `promptTokens()` counts all parts of a prompt anyway, and a server that refuses the field gets the request without it.
- **Which template a server gets:** by the host and the API of its address, so a server set up before has one too. A name in braces, such as `{region}`, fits any part of a host name. Of several with the same host, the one with the same path counts.
- **Template and refusals:** what a server refused counts more than the template. A model that no template names still works, because `learnFrom()` finds out. The template only saves those refused requests.
- **Where it is:** `api/templates.json` in AutomCode's folder, read before each message. A changed file forgets what was learned, and counts from that message on. When it can't be read, AutomCode's own copy counts, and the chat says so once.
- **From the chat:** when a server refuses what a request holds (HTTP 400 or 422, but not a prompt that is too long), the failed reply shows **Edit template** next to Retry. It opens the file; after a change, Retry sends the request in its new form.
- **New versions:** the file has a date. When AutomCode comes with a newer one, it takes the place of the user's, which is kept as `templates.<date>.json`. APIs that only the user's file has are taken over. AutomCode never downloads the file.
- **What it can't do:** servers that are set up keep their address and key in VS Code, so another file can't send a chat somewhere else. A tool's change to it always asks, like everything in AutomCode's folder.

### Several servers and a model per mode (Phase 3b)
Phase 3b connects several servers at once and lets each mode use its own model. It sits above the providers: the `Provider` interface, the adapters and the neutral message history are unchanged. One model answers at a time; this is not a step towards parallel agents (section 1).

**One server is one entry.** The URL is the one the server's docs show, so a hosted endpoint takes one change in the user settings:
```jsonc
"automcode.servers": [
  { "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
]
```
If the server wants an API key, the sidebar says so and offers **Set API key**. The command **AutomCode: Add LLM Server** writes the same entry:
1. It asks which API to add: one from the templates, with a question for each name in braces, or another address, whose URL the user types. Then it probes the server.
2. It asks for the key when the server answers 401 or 403, and for a template of an online API before the first request.
3. It offers the server's models. A name that isn't in the list can be typed.
4. When other servers exist, it asks which modes should use the new one.

Nothing is written before the last step. The key is stored right before the entry, so an Esc on the way leaves nothing behind, and a key the server refused is never stored. A server that doesn't answer can still be added with **Add Anyway**. A model or a model per mode is written where it counts: into the workspace settings when the workspace sets its own value, else into the user settings.

**Two servers, Plan on the larger one:**
```jsonc
"automcode.servers": [
  { "url": "http://127.0.0.1:11434", "model": "small-coder:7b" },
  { "url": "http://192.168.1.20:8000/v1", "name": "gpu", "model": "big-coder:30b", "contextWindow": 65536 }
],
"automcode.models": { "plan": "gpu" }
```

- **Entries** (`automcode.servers`, machine-scoped): `url` is required; `model`, `name`, `apiStyle`, `contextWindow` and `temperature` are optional. The first entry's model is the default. A broken entry is skipped and named in the sidebar, and the others still work.
- **What the URL tells AutomCode** (`parseServerUrl` in `providers/servers.ts`):

  | The URL's path ends in | API | Requests go to |
  |---|---|---|
  | `/v1/chat/completions` | OpenAI-compatible | `…/v1/chat/completions`, `…/v1/models` |
  | `/chat/completions` without `/v1`, e.g. `/api/chat/completions` | OpenAI-compatible | the same path, without `/v1` |
  | `/v1/messages` | Anthropic Messages | `…/v1/messages` |
  | `/api/chat`, `/api/tags` or another Ollama path | Ollama | `…/api/chat` |
  | `/v1`, `/v1/models`, or no API path | detected by the probe | `…/v1/…` |

  - **Base URL:** everything in front of the matched part stays in it, so a gateway under a path keeps that path (`https://example.org/llm/v1/chat/completions`).
  - **Dropped or refused:** a query string is dropped. A user name or password in the URL is refused, because keys belong in SecretStorage.
  - **No `apiPrefix` setting:** the URL carries the prefix.
- **Names:**
  - An entry's `name` comes first. Otherwise the name comes from the host: `local` for this computer, the address for an IP, else the first DNS label (`llm` for `llm.example.com`).
  - A second server with the same name gets its port (`local-1234`), or `-2`, `-3`.
  - A name set in the settings is never taken by a derived one. When two entries set the same name, the second is renamed and the sidebar says so.
  - Names appear in the header, the model picker and `automcode.models`.
- **Network:** a configured server needs no `network.allowedHosts` entry (section 7). Public hosts still need https.
- **Compatibility:**
  - While `servers` is empty, `server.url` and `server.apiStyle` work as before, as one server.
  - With neither set, discovery keeps every loopback server it finds. They are named by flavor (`ollama`, `lmstudio`, `llamacpp`, `openai`), plus the port when two share one.
  - **Add LLM Server** first copies that setup into the list (the old `server.url`, or the servers discovery found), so adding a second server loses nothing.
- **Which model answers:**
  - `automcode.model` is the default: a model name, or a server name, which means that server's model. Empty means the first connected server's model: its entry's `model`, else the first local model it lists that can chat.
  - **Embedding models (Phase 5)** can't chat. A model counts as one by its name (`embed`, `rerank`, `minilm`, `sentence-transformers`, or `bge-`, `gte-`, `e5-` after a separator) or by an Ollama family such as `bert` or `nomic-bert`; it gets `chat: false` and "embedding model" in the picker. The default then goes to the first server whose model can chat. With only embedding models left, AutomCode still uses one, because the guess may be wrong, and its note says why replies may fail. A model the settings or an entry name is never second-guessed.
  - **Hidden models (0.7.0):** AutomCode never chooses a model on `automcode.hiddenModels` by itself, whatever server has it, and no list offers it. A mode whose setting names it still gets it.
  - `automcode.models` can set another for `ask`, `plan`, `build` and `diag`, in the same way. It is window-scoped, so a project can plan with another model, but it can only choose among the servers in the machine-scoped list.
  - A model name means the first connected server whose entry names it, then the first that lists it, then a server that couldn't list its models (a gateway without `/models`). Model IDs can contain `/` and `:`, so the server is never encoded in the name. When two servers offer the same model, the server's name chooses one.
  - The model is resolved once per user turn, so a Build loop never switches models.
- **Fallback:** a mode whose model or server isn't available uses the default.
  - The status dot turns to the warn colour, and its tooltip says why.
  - The next reply in that mode starts with a notice row, once until the routes change.
  - Without any usable model, the "No model to use" or "No LLM server found" card appears (section 20.2).
- **Per server:** `contextWindow` and `temperature` override the global settings. Tool support is detected and cached per server and model. The tool format (native, text or none) and the "no tools" note follow the mode's model.
- **API keys:** stored per base URL in SecretStorage, so renaming a server keeps its key. **Set API Key** asks which server when there are several.
- **Interface changes:**
  - `Endpoint` gained `apiPrefix`.
  - `Provider` gained the optional `loadedInfo?(model)`. Ollama answers it from `/api/ps`, and the other two styles from LM Studio's `/api/v1/models` (0.6.0). It replaced the `instanceof OllamaProvider` check in the session.
  - `chat()` is unchanged.
- **UI** (section 20):
  - The header shows the current mode's server and model.
  - The model picker groups models by server and tags the default and each mode's model.
  - Of a server with more than 30 models, the pickers show those in use, and one row that opens the whole list: an online API can have hundreds.
  - Assign Models to Modes and Manage LLMs (0.7.0) set `model`, `models`, `hiddenModels` and `servers` without `settings.json` ([HISTORY.md](HISTORY.md#models-and-servers-without-settingsjson-070)).
  - Manage LLMs starts with the servers, the models in use on them and why one isn't connected. A server leads to its model, its key, the models that are shown, and its removal.
  - A reply from a mode's own model names the model and server in its meta line.
- **Cloud models** are refused on every server. A gateway that forwards requests to a cloud API is the server's own behaviour, which the guard can't see (section 7).
- **Not in Phase 3b:**
  - A summary model, which came with compaction in Phase 4 (section 14).
  - Several models answering in parallel.
  - Routing by task.
  - Failover between servers for one mode.

## 9. Agent loop (`agent/loop.ts`)
- **Iterations:** at most `agent.maxIterations` (default 25) model calls per user turn. At the limit, a pause card offers "Continue" or "Stop".
- **Validation:**
  - Every tool call is checked against its schema.
  - Lenient repairs come first: strip code fences, parse stringified `arguments`, drop trailing commas and escape raw line breaks inside strings (a comma inside a string stays), and map common aliases for tool names (`readfile` → `read_file`) and keys (`file_path` → `path`, `old_string` → `search`). When a model fills in two names of one argument, the one with a value counts, because an empty `replace` deletes.
  - Anything still invalid is sent back as an error tool result.
- **Failures:** the model sees each error and can correct itself. After **3 failed tries in a row** (invalid calls, failed edits, tool errors) a pause card shows the last problem and offers "Continue" or "Stop". The failed calls of one reply count as one try, because the model sees their errors together. A successful call, or Continue, resets the count.
- **Repetition:** 3 identical calls in a row (same name and same arguments, however the model writes them) show the pause card.
- **Looking for too long:** a model that has the answer often goes on to details, and each further script can be a card for the user. So from the third check of a turn in Diag on, its output ends with the hint to answer now if the outputs are enough, and after two checks in a row that found nothing too.
- **Reading in circles:** in a small context, two parts of a long output push each other out, and a model reads them in turns without end. So the third identical read since the last other step isn't run. The model is told to search instead, or to answer with what it has.
- **A call that was cut off** at the output limit isn't run. The answer says what to do instead, in words that suit the tool: write a large file in parts, or a much shorter script. If the model repeated itself without end (section 8), the answer says so. A script that listed values without end is answered with the start of that list, because the model doesn't see its own broken call, and with the commands of Diag that fit (section 11).
- **Checks that find nothing (Diag):** from the second one in a row, the result says that the model should answer if the outputs above are enough. Small models go on looking after they have found the cause, until that output has to give way.
- **A long call:** nothing of a call shows before its end, and a whole file can take minutes. So the reply says once a second what the model writes, such as "Writing src/app.ts… 120 lines" (`progressOf`). Ollama sends a call in one piece, so nothing shows there.
- **An empty reply,** such as one with only a thought in it, gets the one nudge of the request too, also without tools.
- **Prose without a tool call** gets one nudge per request, then the turn goes back to the user. In Build and Diag it is sent when the last sentence announces work ("I will now…"), and in Build also when the reply shows code and no tool has run yet. Up to six lines for a shell aren't such code: the user has asked what to type (`showsCode`). A new page of a second brain without its line in the index gets it too, whatever the reply says, and so does a reply to `/learn` that saved nothing (section 14.2). An offer or a wait ("If you want, I'll…", "I'll wait for your OK") gets no nudge, and neither does a reply that the output limit ended, because the next one would be as long again.
- **Code can be the whole answer,** as to "How would I call this from another file?". So the nudge behind code is a quiet one: it asks whether something is to be changed too, and nothing of the reply shows unless a tool call comes. Without one, the nudge and its answer leave the conversation again, and the chat ends with the first reply. If the server fails, or the output limit cuts a call off, that shows, because a change may be missing.
- **A script in a code block (Diag, 0.7.0)** stands for a call of `run_diag_script`, because many local models show a script instead of calling the tool. It counts when the reply has no tool call and exactly one block in the script language of this PC (`powershell`, `pwsh` or `ps1`; `sh` or `bash` elsewhere), and it takes the same way as a call, with the same check and the same card. It stays text when it starts with `# Remote:`, when it changes something (then it is probably the suggested fix), when it has a syntax error (a fix with a placeholder such as `<name>`), and when it already ran in this chat. After a check of another computer, the block is meant for that one: it goes there if that runs Windows, and stays text otherwise, because only PowerShell can be checked.
- **Stop** works at any point of a turn: while a server search runs, while the model answers, between two steps and at a card. The chat then shows "Stopped", and nothing more is written.
- **Rejections end the turn:** when you reject an edit, a delete, a command or a script, the model isn't called again. The other calls of the same reply are answered with "Not run: …", so the history stays valid. Denying access outside the focus or to a sensitive file only fails that call, and the loop goes on. A denied folder stays denied until the next message (section 14), and each further try there counts as a failed one. A page that `/learn` has saved ends the turn too, because nothing is left to do.
- **Thinking:** `<think>` blocks are stripped from the visible answer and from the history. Reasoning that a server sends in a field of its own (`thinking`, `reasoning_content`, `reasoning`, an Anthropic thinking block) isn't kept either: the chat only shows that the model thinks. In a chat, AutomCode sets no think option, so the model or its server decides whether it thinks. Only the comparison of notes (section 14) and the pages of a scan (section 14.6) ask for an answer without thinking. For that, OpenAI style sends `reasoning_effort: "none"`, Ollama gets `think: false`, and Anthropic style sends nothing. When an OpenAI-style server refuses the field with HTTP 400 or 422, the request goes out again without it, and so do later ones to that model.
- **The next step** (`automcode.suggestNextStep`):
  - **The rule** (`nextRule()` in `prompts.ts`) is the last part of the system prompt. When one step clearly follows from the final answer, the model writes it as the last line: `Next: <the message the user would send>`. If the project notes ask for an ending of their own, such as "Sure: 80 %", the line goes below it. It replaces an offer in the text, such as "Would you like me to fix it?", because a model that ended with one left the line out. In a mode that can't change files, a change starts with `/build`, and a further check with `/diag`. Where Build has no tools either, such as in Diag without a folder, the rule allows further checks only.
  - **No rule in Plan,** where the plan card is the next step, and none without tools, because nothing could be carried out.
  - **The line leaves the reply** as soon as the reply is finished (`splitNext()` in `shared/think.ts`), in every mode, because a model can copy it from earlier replies in Plan too. While a reply streams, the chat hides a last line that may become one.
  - **Checked by code:** one line of at most 160 characters, without hidden characters. It has to be a message from the user, so not what the model says for itself ("Let me know…"), and no question. A `/` only counts with one of the four modes or `learn`, and a text behind it, so a line that comes from a file or a web page can't offer a command such as `/undo`. What it offers still has its cards. What doesn't pass stays in the reply as text. "Next: none" goes without a trace.
  - **Only a finished reply** without a tool call has one, not one that was stopped or cut off.
  - **The conversation keeps the line,** so the model knows what a "yes" is about. The thread, the transcript and the nudges have the reply without it.
- **System message:** exactly one, always first. Where the chat works, the focus summary and the project memory are part of it.
- **A picture that the model opens** with `read_file` stands in a user message of its own behind the results of that step, because in the OpenAI style a result can only hold text. The message says `This is what you opened with read_file. Go on with my request.`, because a small model would take a bare picture for a new request.
- **User and model take turns.** Some chat templates, such as the ones of Mistral's models, refuse a user message right behind the result of a tool. That happens with a picture that the model has opened, and with the next message after Stop or after a rejected edit. So the request then has a short answer in between, "OK." (`takeTurns` in `providers/types.ts`). It isn't added to the conversation itself.
- **Tool support** is read from the server (Ollama `/api/show` capabilities) and cached per server and model. A server that answers a request with tools with HTTP 400 "does not support tools" marks the model, and the request is repeated without native tools. vLLM's answer when it runs without tool parsing ("auto" tool choice requires `--enable-auto-tool-choice` …) counts the same way.
- **Without native tools** the model gets the text format below; the composer says so. AutomCode only chats, without tools, in an untrusted workspace, and mostly also without an open or pinned folder (section 17).
- **Text tool format** (`toolText.ts`), for every model without native tools:
  - **Prompt:** the tools are described in the system prompt.
  - **Call format:** the model answers with one fenced block, ```` ```tool {"name": "...", "arguments": {...}} ``` ````.
  - **Results** go back as user messages that start with `[Result of NAME]`.
  - **Parsing:** after the stream ends. The first ```` ```tool ```` or ```` ```json ```` block counts (a ```` ```json ```` block only when it is a call to a known tool), then `<function=…>` with a tag for each argument, then `<tool_call>` tags, then a bare JSON object; the names `name`/`tool`/`function.name` and `arguments`/`args`/`parameters` are all read. A model with native tools that writes such a block anyway is parsed the same way. `<function=…>` is the form of Qwen and others, which a server passes on as text when it can't read it, at times without its beginning: `=read_file>` counts too when it goes on like a call, and a reply that only ends like one goes back to the model. Without its end, or with a part that belongs to no argument, it goes back to the model, so half a file is never written. In a code block it is an example. A block ends at the first fence outside the strings of its JSON, so a README in one doesn't cut it, and each block is read once.

## 10. Tools
| Tool | Ask, Plan | Diag | Build | Manual | Auto |
|---|---|---|---|---|---|
| `read_file(path, offset?, limit?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `list_files(path?, depth? 1–4, default 2)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `search_code(query, path?, regex?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `ask_user(question, options[], recommended?)` | ✓ | ✓ | ✓ | question card | question card |
| `read_link(url?, operation?, schema?, filter?, part?, section?, find?)` | ✓ | ✓ | ✓ | card for each new host, then the copy in the chat | same |
| `read_skill(name, path?)`, only once a skill was called ([HISTORY.md](HISTORY.md#modes-and-skills-in-one-menu-070)) | ✓ | ✓ | ✓ | no prompt | no prompt |
| `replace_in_file(path, edits[{search, replace}])` | – | – | ✓ | diff card | applied, with checkpoint |
| `write_file(path, content)` | – | – | ✓ | diff card | applied, with checkpoint |
| `delete_file(path)` | – | – | ✓ | confirm card | applied, with checkpoint |
| `run_command(purpose, command, folder?)` | – | its own list, and pipes that only read (section 11) | ✓ | command card | runs if safe and `auto.scope` includes commands (section 12), otherwise card |
| `save_page(title, summary, content, topic?, sources?, brain?)`, only for a message with `/learn` (section 14.2) | ✓ | ✓ | ✓ | card with the whole page | same |
| `check_system(computer)` | – | ✓ | – | this PC: no prompt; another computer: connect card, once per chat | same |
| `run_diag_script(purpose, script, computer?)` | – | ✓ | – | script card | on this PC, runs if the check finds only commands that read and `auto.scope` includes commands (section 12); otherwise, and always for another computer, card |

- **Outside the focus:** every access outside the focus asks first, in every mode (section 14). In Diag, scripts look at the whole PC, but not at what is in its files (section 12), and the chat's own folder with the scripts and their output is readable without a card (section 11). So are the pages of the second brains and the attached files, in every mode (sections 14.2 and 14.4). To change a page of a second brain, the card of the change is enough. The same goes for a file that the chat has written itself, as long as that change isn't undone, and reading it needs no card.
- **What isn't there** is an error at once, without a card, unless the call creates it. The error names the folder that was searched, so a model that looks in the wrong one can tell. The price: outside the focus, a model can learn whether a file exists, but nothing that is in it.
- **No path** in `list_files` and `search_code`, or `.`, means every folder the chat works in, and for a search also the files attached in this chat. Without a folder, it means the attached files, and with them what the scripts of the chat printed (Diag) or the brains. The path `brains` means the pages of all second brains, and `attached` all attached files. `folder` in `run_command` is offered only while there are several projects.
- **Links:** a new host always asks, in Auto too (section 14.1). A link already read in the chat never asks again.
- **Always a card, even in Auto:** a page of `/learn`, writes and deletes outside the focus, on sensitive files (section 15), on the settings of Git and VS Code or in AutomCode's own folder (section 12), a connection to another computer, and every script for one. A file with unsaved changes in an editor first gets the unsaved card (section 13).
- **Read limits:**
  - `read_file` returns at most 400 lines per call, and less when the budget ends earlier, with a note on how to read more. Files over 20 MB are refused, for `replace_in_file` too. It reads UTF-8, UTF-16 and Windows-1252, while the tools that change a file take UTF-8 only. A picture is shown to a model that can see (section 14.4), and a PDF or Office file gives its text (section 14.5). Of a file that holds no text, the answer names the type.
  - `search_code` returns at most 50 hits. Its answer says what it left out: more hits (counted up to 1,000), files over 1 MB (20 MB for an attached file, or a single one that the model names), PDF and Office files in the project that it doesn't name, files that may hold secrets, what comes after the first 20,000 files and folders, and what it hadn't read after 15 seconds. With `regex: true` the pattern runs in a worker thread (`tools/lineMatch.ts`), 2 s per file: a pattern such as `(a+)+$` that backtracks without end stops the search with an error that asks for a simpler one, and the extension host keeps running. A plain query is escaped and matched in place.
  - `run_command` returns the end of the output, about as much as a quarter of the model's context holds and at most 48,000 characters, and is stopped after 10 minutes.
  - `run_diag_script` is stopped after 10 minutes too. The model gets the start of the output, about as much as a quarter of its context holds. When there is more, the result names the file with all of it (up to 1 MB), so the model can read on or search in it.
  - `check_system` is stopped after 30 seconds on this PC, and after 60 on another computer.

## 11. Modes
- **In every mode:**
  - After a change of the mode, the next message tells the model which one it is now and which it was. Without that, it went by its earlier replies, and in Build it said that it can't run commands.
  - The prompt names the four modes, `/brains`, `/learn` and `/remember`, and says that the model doesn't know more of AutomCode's own features. Without that, it made some up, such as an "Agent mode" or a way to keep a note private.
- **Ask:**
  - Answers questions about the code using the read tools.
  - Never edits. When only a command can answer, it names Diag.
- **Plan:**
  - Reads and asks questions, then writes a plan as Markdown: goal, steps, files, risks.
  - A reply that looks like a plan (numbered steps or a "Steps" heading) ends in a **plan card** with "Build this plan" and "Keep planning". The prompt names the first one, because models offered to go on in a mode that doesn't exist. Build switches the composer to Build and sends "Build the plan above.", so the plan is the latest thing in the conversation. A brain that the user named for the plan is named there again, as in "Build the plan above. @homelab", because a name only counts for one message (section 14.2). A newer plan closes the card of the older one. While a reply runs, only "Keep planning" can be chosen.
- **Build:**
  - All tools.
  - The system prompt requires `ask_user` whenever the goal, the target files or the expected behaviour is unclear. It should not build on guesses.
  - The model starts from the tree of each pinned folder in the system prompt (section 14), so it doesn't need a `list_files` call to find its way.
- **Diag** (Phase 4; on this PC from 0.7.0, on other computers from 0.8.0):
  - Finds problems in code, on this PC or on another computer. For code: harmful security issues first, then overengineering, each with the best practice behind it. For the PC: a fault such as a stopped service, and its cause.
  - Looks before it asks. It asks only for what it can't find out, such as when a problem started or what changed.
  - Works without an open or pinned folder: the tools stay on, and relative paths and commands start in the chat's own folder (below). In an untrusted workspace every tool is off, here too.
  - **The system check** (`check_system`, `diag/system.ts`): the right commands depend on the system, so this comes before the first answer of every Diag chat.
    1. A script of AutomCode's own, which only reads, finds out the system and its version, the shell and the user's rights, and outside Windows which of the usual tools are there. It takes about a second, without a card and without a request to the model.
    2. The result goes into `<local_environment>` and is kept for the chat. When the check fails, Diag goes on without it.
    3. The model gets one command for each kind of task (`COMMANDS`). For the system AutomCode runs on, they are a part of Diag's file (section 16), so the user can change them, and they stand in front of the latest question (`withCommands`), not in the system prompt: small models follow best what is right in front of their next step. For another computer, they come with its check, and only those that were found there.
  - **Scripts** (`run_diag_script`): the model writes a PowerShell script (`sh` outside Windows) and says what it finds out.
    1. The check rates it (section 12). A script with a syntax error can't run, so it goes back to the model with PowerShell's message, the place and the commands that fit, without a card. So does one with a name that doesn't exist, with the names that do. A script that comes as the text of a second PowerShell (`powershell -Command "…"`) is taken out of it first, or the check would see only a text.
    2. The card shows the purpose, the whole script, and what the check found. **Run** starts it, and **Reject** ends the turn. In Auto, a script that only reads runs without a card.
    3. The script goes into the chat's folder, `cache/scripts/<chat id>/` in AutomCode's own (section 16), as `01-<purpose>.ps1` (UTF-8 with a BOM, or Windows PowerShell 5.1 breaks umlauts), and runs there. A script that was turned down leaves no file.
    4. The output goes next to it as `01-<purpose>.out.txt`, masked, and the model gets as much of it as fits (section 10). It can then answer, or write the next script. An error is shortened to its message and the line, because the other five lines of PowerShell say nothing new. When the output shows objects in place of values, such as `System.String[]`, the result says so and how to read them: models fill such a gap with values they make up.
  - **The chat's folder** is created when it is first needed. The read tools reach it without a card, in Diag only, and no tool writes there. Outside Windows it is open to the user only. A folder that is a link or belongs to someone else isn't used. Old folders are deleted when AutomCode starts (section 16); links in them are not followed.
  - **Single commands** (`run_command`) come from AutomCode's own list (`exec/reads.ts`, section 12), with more for the system on top. Outside Windows these are the commands that Diag suggests (`COMMANDS` in `diag/system.ts`) in their usual forms, such as `df -h`, `ps -eo pid,comm`, `ss -tuln` and `systemctl --failed`. On Windows they are 55 commands such as `Get-Service`, `Get-WinEvent`, `Get-NetTCPConnection`, `Get-Volume`, `Get-ScheduledTask`, `Get-Printer` and `Get-LocalUser` (`DIAG_SYSTEM_COMMANDS`). Parameters that reach another computer or sign in as someone else (`-ComputerName`, `-CimSession`, `-Credential` and their short forms) are refused, and so is `git diff --output`. Models often send a pipe, several commands or a program such as `ipconfig /all` here. When the check of scripts finds that they only read, they go the way of a script, but run in the folder of a command (section 12), and the card names it. One with a path outside the focus asks in Auto too, as in Build. Without an open or pinned folder, and for `run_diag_script`, only what is in a file asks (section 12), because both are about the whole PC. Everything else outside the list is refused with no card, in Manual and Auto alike. The refusal names the part that isn't allowed, and points to `run_diag_script`. The list is fixed in code, so `automcode.auto.safeCommands` can't widen it.
  - **Other computers** (the argument `computer`, `exec/remote.ts`):
    1. The first use of a name shows the connect card: SSH, PowerShell remoting (only from Windows, and not for a name with a user in front), or Don't connect. The answer counts for the chat.
    2. The system check runs there. A script that came before it waits: the model gets the system and its commands, and writes it again.
    3. Every script there asks, in Auto too. AutomCode can't know which commands, aliases and profiles another computer has.
    4. When the user declines or the connection fails, the model hears why. It then writes a read-only script in a code block that starts with `# Remote: <host>`; the user runs it there and pastes the output back. A no counts for the whole turn, because small models ask for the same computer again and again.
  - The answer starts with the result. A table with at most 10 rows follows when there are several items, then the cause and the fix.
  - Never asks for administrator rights. A check that needs them is named as a gap.
  - Lists its findings, most severe first, each with where, evidence, why it matters and the fix as text. It applies no fix.
- **Question cards:**
  - 2–4 options, one optionally marked "Recommended".
  - A free-text line ("Something else…").
  - They wait indefinitely: there is no auto-answer timeout.

## 12. Approvals, Auto and command policy
- **Manual (default):** every edit, delete, command and script waits for a card action.
- **Auto:**
  - **Where:** set by the Ⓐ button next to Send. While it is on, the button and the composer's border take the accent colour.
  - **Edits:** file edits and deletes inside the focus are applied directly. Each one gets a checkpoint and an Undo link. A change in AutomCode's own folder always asks, also when that folder is in the focus: the instructions of the modes are there, and a page the model reads must not get into them unseen. So does a change of what Git and VS Code read as settings in a project (`isToolSetting` in `exec/git.ts`), because they can name a program that then starts without a question: `.git`, `.vscode`, `.gitattributes`, `.gitconfig`, `*.code-workspace`, and what makes a folder a repository without `.git` (rule 11). A name with characters that don't show counts too, because a Mac can leave them out. The same goes for a folder of the project that is in `PATH`, also when a link such as `~/bin` leads there: where a project's own Python is in `PATH`, a new `git.cmd` next to it would run in place of Git. And for `node_modules`, because `npx tsc` starts what is in there, and Git shows nobody that it changed.
  - **Notes** (`/remember`, section 14): one older note inside the focus is replaced without a card, and the chat says which. Several always ask, because the model can be wrong about them.
  - **Commands** run without asking only if `auto.scope` is `editsAndSafeCommands` and `policy.ts` classifies them as safe, which requires all of:
    1. **Shape:** none of `;` `|` `<` `>` `` ` `` `&` `$` `{` `}` `(` `)` `,`, `@(` or a line break. This covers chaining, pipes, redirection, the call operator, variables, subexpressions, script blocks, and grouping. Parentheses and commas count too (0.6.0): `dir (rm -r src)` would otherwise hide `rm` inside one token, where the denylist can't see it. Any character outside plain ASCII asks too (0.6.0): PowerShell reads curly quotes and dashes as quotes and parameter prefixes (`type “.env”`, `type –Path:…`), which the word split and the path checks don't see.
       - **In the quotes of a Git command,** `;` `|` `<` `>` `&` `(` `)` and `,` are only text (`withoutText`), because models write formats such as `--pretty=format:"%h | %an <%ae>"` all the time. `$` and `` ` `` ask there too, because double quotes leave them their meaning. So do `{`, `}` and an `@` that starts a word: a Git from MSYS2 or Cygwin takes `{a,b}` and `@file` apart itself. Two things pass: a name such as `"stash@{0}"`, and the range in `git blame -L 3,5 a.ts`, also without quotes, because it stays one word for PowerShell.
       - **Outside Windows,** the commands on AutomCode's own list take what is in quotes for a text, whatever signs it has, as in `grep -E "a|b" x`. Only a `$`, a `` ` `` and an escape count in double quotes (`pipesIn` in `exec/sh.ts`).
       - **Every other command** asks for such a sign in quotes as well. A program can be a batch file (rule 2), and what PowerShell's own commands make of such a text hasn't been looked at.
    2. **Words:** the command is split like a shell would split it. Quotes group text inside a word, so `--format="%h %s"` is one word. On Windows, what would run by these rules still asks if PowerShell or the program can read other words than these (`otherWords`, 0.18.0):
       - **PowerShell** ends a word at the closing quote it began with, so `'-1'--output=x` is two. It ends one with a single dash at the first dot, so `-Path.env` is `-Path .env`. And two quotes in a row stand for one in the text. So a word has to be bare, in quotes, or with its end in quotes.
       - **`--%`** makes PowerShell hand on the rest of the line as it is, with the value of a variable for each `%NAME%`. It goes by the text of the word, not by how it is written: `--"%"` does the same, and up to 0.18.0 it ran without a card.
       - **A program** gets all its words as one line and splits it again. There, a `"` in a word, or a `\` at the end of one with a space, moves the ends of the words. The commands of PowerShell itself get them as they are.
       - **A batch file,** such as npm, gets its words through `cmd.exe`. That puts in the value of a variable for `%NAME%`, takes each `^` away and reads `&`, `|`, `<` and `>` as its own: with `"%h&calc"` it starts the calculator. `git` can be one too, because some tools for developers put a `git.bat` in PATH, such as Chromium's depot_tools. So `startsScript` looks up what PowerShell would start, and with a batch file these signs ask.
       - **How it was tried:** every combination of 19 characters up to four in a row that these rules let through had the same words in PowerShell 5.1's own parser, and as the arguments of a program. So did 24,000 random commands in two shells that stand for `/bin/sh`. The signs in quotes got the same test, with up to seven characters in a row. Of these, 2,400 commands ran for real, 1,200 went through a `git.bat`, and 11,600 ran in a repository with secret files and showed none of them. The parser of PowerShell 7.7 finds the same words as the one of 5.1 in about 775,000 commands that pass.
    3. **Allowlist:** the command is on AutomCode's own list (below), if `auto.safeCommands` has the entry `read-only commands`. Or it starts with another entry there, matched on whole words and case-insensitively.
    4. **Denylist:** no entry in `auto.deniedCommands` appears anywhere in the command as whole words. Options may stand between the words, so `git -C . push` is a `git push`. A program counts with and without its `.exe` or `.cmd` (`withoutEnding`), and the name of a PowerShell command for its short names too. A deny match wins, unless a longer allowlist entry covers it: `npx` is denied, but `npx tsc --noEmit` runs for a user who lists it in `auto.safeCommands`. In Diag, only the entries count that the user has added (`diagPolicyOf`), in commands and in scripts: the ones it comes with would also stop what only reads there, such as `sc.exe query` or `journalctl -u ssh`.
    5. **Arguments:** every argument that looks like a path, including the value in `--out=x` or `-Path:x`, must stay inside the focus. URLs, `~`, wildcards (except in `sh` where only names, sizes and counts show), sensitive files (section 15) and PowerShell drives or providers (`Env:`, `HKLM:`, `Cert:`, `Microsoft.PowerShell.Core\Registry::…`) always ask. For the commands of Git that show something, a colon behind a word is no drive: `git show HEAD:src/a.ts` names a file in a commit, and `--pretty=format:%h` says what to print. A name such as `HEAD:.env` still asks. So does one on either side of a range (`HEAD:.env..HEAD:a.ts`), one that Git tidies first (`HEAD:./.kube/./config`), and one behind a word in brackets (`:(top).env`): `filesIn` gives all the files that a word can name. A word with more than 100 `:` or `)` asks, because looking at 20,000 names took half a minute. So does a line or a script with more than 2,000 words or 20,000 characters, or with `git` in it more than 20 times, without a closer look (`notToCheck`): each word can be a file to look up, each command of Git takes 50 ms, and VS Code stands still meanwhile. Small models that repeat themselves write such lines. What the commands of Git with a format get as `--format=`, `--pretty=`, `--date=` or `--sort=` names no file, so this rule leaves it out (`canNameFiles`): the `*` and `[` in `"* %s [%h]"` are no wildcards. Behind a `--` it does count, because there Git takes no word for an option: `git log -p -- --format=x/../.env` shows `.env`. For `grep` and the others on the list for `sh`, a URL, a colon and a wildcard in quotes are only text.
    6. **On disk (Phase 5):** an argument that names an existing file or folder is also judged by its real path (`fs.realpathSync.native`, one lookup per argument). An 8.3 short name such as `CREDEN~1.JSO` for `credentials.json`, or a link to a sensitive file, asks; so does a link or junction that leads out of the focus. A word that is no file, such as `HEAD~1`, is unaffected. From 0.6.0 the real path decides for every argument that names an existing file, bare names such as `README.md` included: outside a narrower focus it asks, with or without a link. The lookup reads a name as the system does. Windows leaves out a dot or a blank at its end, so `link.\a.txt` is a file behind `link`. Elsewhere, `link/..` is the folder above the one that `link` leads to. With `git -C <folder>`, both rules count each word from that folder too (`gitFolder`).
    7. **Output files (0.6.0):** `--output` asks for every command, Auto included. `git diff --output=x` writes a file without a checkpoint, so the check is the same as in Diag.
    8. **Version checks (0.6.0):** an entry such as `node --version` matches only as the whole command. `node --version --run script` would run a package script. `npm --version` isn't on the list (0.17.0): on Windows, npm starts the copy of itself that `prefix` in the project's `.npmrc` names.
    9. **Build and test commands (0.6.0)** are not in the default allowlist: they run the project's own scripts and code with the full environment. A user who lists them in `automcode.auto.safeCommands` lets Auto run them.
    10. **Notes that stay in the network** (section 14.2): when the model's server is outside, a command asks if the folder it runs in, or one in the focus, is in or around a second brain with such notes. A script that looks there asks too. Git shows all of its repository, in whatever folder of it a command runs. So when Git is in the line, its whole repository counts as the place (`workingTrees`), also when only a folder next to the notes is open or pinned. So do the other working trees that `git worktree` has made of it, because all of them have the same commits: `.git` is a small file in such a tree, which says where the repository is, and the repository has a list of them. Behind a link, the repository around the link counts as well: Git 2.20 on Windows takes that one, and versions from 2.25 on take the one around the real folder.
    11. **Git** (`gitAsks` in `exec/git.ts`): some of its options ask, and two kinds of repositories.
       - **In any place,** `--help` opens the manual in another program.
       - **Before its own command** these are `-c`, `--config-env` and `--exec-path`, which can name a program to run, and `--git-dir`, because another repository has settings of its own.
       - **Behind it,** `-O<file>` reads an order file, and `--no-list` lets `git branch` change branches.
       - **Behind `--default` or `--end-of-options`,** Git takes a word that begins with a dash for a name, and `--stdin` reads names from a pipe, so the other rules wouldn't see them.
       - **Behind a command that shows changes** (`gitShows`: `git status`, `diff`, `log`, `show`, `reflog`, `stash list` and `stash show`), `-a`, `--text`, `--binary` and `--submodule=diff` show what is in files with secrets. So does `-L` in older versions of Git, such as 2.39: it follows a renamed file back to the time when it was called `.env`. A letter counts between others too, as in `-wa`. Elsewhere these letters mean something else, as in `git branch -a` and `git blame -L`.
       - **Behind the same commands** (without `git status`), `--word-diff`, `--line-prefix` and `--output-indicator-new` ask too: `password=[-old-]{+new+}` is no line of a file, so the content rules (section 15) don't know it. `--word-diff=color` runs, because what is left without its colours is one long value.
       - **In a repository without `.git`,** every command of Git asks, and in Diag it is refused: Git takes any folder with `HEAD` and `objects`, or with `HEAD` and `commondir`, and its settings are ordinary files there.
       - **In a repository that is itself `.aws`, `.docker` or `.kube`,** the same commands ask. For Git, `.kube/config` is only `config` there, and that isn't on the list of files with secrets (section 15).
    12. **What a word of Git stands for** (`namelessContent` in `exec/git.ts`): Git keeps each committed file under the ID of its content and shows it for that ID alone. The list of files with secrets (section 15) goes by names, so `git show 1a2b3c4` showed the `.env` of an old commit, and a tag can stand for the same.
       - **Git itself is asked** what each word is (`git cat-file --batch-check`, one start for all words). A commit passes, or a tag on one, and so does what Git doesn't know, such as the name of a file. The content of a file asks, and so does a folder, except the empty one (`4b825dc…`): a diff with that shows every file with its whole name.
       - **What it costs:** about 50 ms for each command of Git, also for one in a line with others or in a script. VS Code stands still meanwhile, so the question reaches no server and ends after 3 seconds. Without an answer the command asks, the card says why, and for ten seconds Git isn't asked again.
       - **What a word can hide:** each side of a range (`a..b`), what stands in front of a colon, and the ID in a name that `git describe` writes (`v1-2-g1a2b3c4`) are asked about too. Behind a `--`, the commands of `gitShows` have only paths, so nobody asks about them.
       - **A clone that isn't complete** gets what is missing when a command needs it. So a whole ID that Git doesn't know asks as well. What is missing behind a commit still comes without a card, from the server that the clone is from, as always with Git.
       - **Options can stand for many things at once:** `--all`, `--tags`, `--glob` and the like bring in what tags are on, and `--indexed-objects` the content of every file. So with these, `git show` and `git diff` ask.
       - **A folder can lose its name:** a diff of two folders puts the names of the files together by itself. Of `HEAD:.kube` it shows only `config`, and of `server\.kube` it shows `server\.kube/config`, and neither is on the list. So `git diff` asks for `.aws`, `.docker` and `.kube` in every spelling, and for a link to one (`isSecretFolder`). The other commands know the whole names.
       - **A diff of a folder and a file** compares the file with the one that has its name in the folder. For `.kube/cache` and `..\config` that is `.kube/config`. So a name with `..\`, one that ends with `/..`, and a short one such as `CONFIG~1` ask in `git diff`.
       - **No question** for `git log`, `status`, `branch` and `rev-parse`, which show nothing of a file they don't name, and none in a folder outside the workspace, where no program starts before the OK.
       - **How it was tried:** see [HISTORY.md](HISTORY.md#git-and-files-with-secrets-0190).
  - **Several commands in one line** ask by rule 1. But when the list has the entry `read-only commands`, the check of scripts below looks at such a command as well, and it runs when each part only reads, such as `git status; git diff`. On Windows it also knows commands that aren't on the list, such as `Test-Path`.
    - **The user's lists count here too:** a denied entry asks in every part, under each name of a command.
    - **Entries of the user's own** (`besideOwn` in `policy.ts`) count one after another (`npm run build; npm test`), or one with filters behind it (`npm test 2>&1 | tail -40`). For Linux, a model wrote 12 of 20 commands for tests and builds like the last one, so without this rule the entry hardly helped. The check of scripts gets only the filters, with `hostname` in front, which prints text as every other program does. The line runs as the entry does alone, with the whole environment, and for that reason one with Git in it asks: without the settings of `exec/git.ts`, `git diff` would show what is in a `.env`. Everything else asks too:
      - **A quote that goes on behind the sign:** in `npm test "; npm test " ../x`, `sh` runs one command, so each part has to close its quotes.
      - **What is piped into an entry** could be a script for it.
      - **A `cd`,** also when the user's list has it, because behind it a name stands for another file. Behind entries such as `ln` that can happen too, so a filter with a `/` or a `\` in it asks as well.
    - **In Build, what looks at the PC asks,** such as `Get-Process` (`FOR_THE_SYSTEM`). A command there gets all environment variables, and `Get-Process | ConvertTo-Json` would show them. For the same reason, an entry of the user's own for it counts only alone, without a filter.
    - **A syntax error** goes back to the model at once, because PowerShell would refuse the command too.
    - **What it costs:** up to half a second for a command that isn't on the list, because PowerShell has to start for its parser. So the commands that a model sends most are on the list, also those that the check of scripts knows.
  - **Scripts (Diag, 0.7.0)** run without asking only if `auto.scope` is `editsAndSafeCommands` and the check below rates them as reading only. After a Deny (section 14) every script asks until the next message, because it can reach that folder in more ways than the check sees.
  - **Reset:** Auto is reset to Manual for each new chat and after a window reload.
  - **Scope of the settings:** `auto.scope`, `auto.safeCommands`, `auto.deniedCommands` and `exec.shell` are machine-scoped, so a workspace can't widen what runs by itself.
- **AutomCode's own list of commands that only read** (`exec/reads.ts`). GUIDE.md names them, and `docs.test.ts` compares the two.
  - **One entry stands for it:** the default of `auto.safeCommands` is `["read-only commands"]`. Up to 0.18.1 the setting held the commands themselves, as beginnings. A list like that in a user's settings works as before: it gets none of the new commands, and several in one line ask.
  - **Each command has a pattern for the words behind it** (`Forms`), like the programs in the check of scripts. Many read in one form and change something in another: `git branch -a` and `git branch new`, `sort x` and `sort -o y x`, `uniq` and `uniq x y`. The card names the word that doesn't fit. Where no word can do harm, every word fits (`ANY`).
  - **A pattern leaves out** what writes, deletes or starts something, reaches the network (`git remote show`), shows what is in files that it doesn't name (`grep -r`, `find -exec cat`, `wc --files0-from`), shows the environment or how programs were started, with a password in it or not (`ps e`, `ps aux`), and what never ends (`tail -f`, `Get-Content -Wait`, `vm_stat 5`).
  - **Each shell has its own names.** `cat` is a command of PowerShell on Windows and a program elsewhere, and `sort` a program with other options. Only Git, Node and Python are the same everywhere. Case counts in `sh`, and in options on every system.
  - **On macOS and Linux** the tools of GNU, BSD and busybox differ, so a pattern has only what is harmless in all of them.
  - **Names, sizes and counts may come from every file of the project,** and what shows content has to name its files. An overview is the first thing somebody asks for, and with only named files, each of 11 commands that a model sent for one asked. Now 5 of them do. For `sh`:
    - **A wildcard** (`takesAnyFile`) is fine for `ls`, `dir` and `stat`, and for `grep` with `-l`, `-L`, `-c` or `-q`. Elsewhere it asks, because `sh` puts in names that nobody sees on the card.
    - **`wc`, `du` and `file`** need something in front of it, as in `./*`. A file can be called `--files0-from=.env` or `-f.env`, and then `wc *` and `file *` show what is in `.env`.
    - **Where it leads counts too** (`behindWildcard`). Of `docs/*`, the check looks at the folder `docs` and at each link in it that begins and ends as the pattern does: one can lead out of the focus, or to notes that stay in the network. On Windows, the check of scripts does the same for the folder in front of the first wildcard. What a later one finds behind a link, or `-Recurse` in PowerShell 5.1, can be a name from outside the focus or of such a note, but not what is in the file. `.*` asks, because it also stands for the folder above. So does `*/x`, where `x` can be a link again, and a wildcard with quotes in the same word.
    - **`grep -rl`** counts only when the `r` stands in one word with such a letter, and no letter with a value comes before that (`COUNTS`): `-rel` looks for an "l" and shows the lines.
    - **`xargs wc`** needs a `find` in front that prints whole paths, with nothing between them but `sort` and `head` with options (`rateSh`). These paths begin with the folder, so none is an option. With `-printf`, `git ls-files` or a file in front, a word can be one. A file name with a blank becomes two words, and `wc` refuses such an option next to a file. One can stand alone only when `xargs` has to start `wc` twice, and then the error of `wc` shows lines of that file. That takes a project made for it, and a model counts mostly in this form, so the gap stays.
    - **`find -exec`** may start `wc` and `ls` for `{}`, and every other program asks.
  - **For the system, only Diag has more** (section 11). Four commands that it suggests outside Windows ask all the same: `systemctl status`, `launchctl print` and `ps -A` show how programs were started, and `docker logs` what they wrote.
  - **Left out on purpose:** `npm --version` (rule 8). `git grep`, `git archive` and `git cat-file`, because they show files without their names. `awk` and `sed`, because their text is a program. `cd`, because the names behind it mean other files then; `run_command` has `folder` for that. Only one to the folder where the command runs anyway is left out before the check (`withoutCd`), on every system. And what a model hardly sends, such as `tr`, `cut` or `git fsck`.
  - **How it was chosen and tried:** see [HISTORY.md](HISTORY.md#more-commands-without-a-card-0190).
- **Always ask (default deny list):**
  - git: `git push`, `git reset`, `git clean`, `git checkout --`, `git rebase`, `git branch -d/-D`.
  - Deleting: `rm`, `del`, `erase`, `rd`, `rmdir`, `Remove-Item`, `ri`.
  - Package managers: `npm install`, `npm i`, `npm ci`, `npm uninstall`, `npm publish`, `npx` (unless a listed entry covers the command), `pip`, `winget`, `choco`, `scoop`.
  - Network: `curl`, `wget`, `Invoke-WebRequest`, `Invoke-RestMethod`, `iwr`, `irm`, `ssh`, `scp`.
  - System changes: `Set-ExecutionPolicy`, `reg`, `sc`, `net`, `netsh`, `schtasks`, `Start-Process`, `saps`, `runas`, `shutdown`, `Restart-Computer`, `Stop-Computer`, `format`, `diskpart`, `icacls`, `takeown`.
  - Running arbitrary text: `Invoke-Expression`, `iex`.
- **Switching Auto on while a card is open** answers it if Auto needs no card for that step: `ask()` gets the choice that Auto would make (`inAuto`), and `setAuto()` takes it. Without such a choice the card stays. It also stays when the focus got smaller since the card came up: that choice goes by the focus of that moment, and what was inside then can be outside by now. The transcript marks the decision with "Auto switched on".
- **What a command is for:** the model gives a `purpose` with `run_command`, and the card shows it above the command, as for scripts. It is one line of at most 200 characters, so that the command and the buttons stay in view. Once the card is answered, the opened row shows it, with the whole command if the title had to cut it, and the transcript has it at the end of the step. These are the model's words: they decide nothing, and a call without them still works.
- **The card shows the command exactly as it runs,** with its secrets, as for scripts. A part that looks like a password could be the one that does harm. When the command has a character that doesn't show, or one that turns the reading direction, the card says so (`notToCheck`). Everywhere else it is masked (section 15).
- **Caveat (0.6.0):** build and test commands are not on the default list, so Auto asks for them. A user who lists `npm test` or `npm run build` accepts that the project's own scripts run, and the list is only as safe as those scripts.
- **The check of a Diag script (0.7.0)** (`diag/parse.ts`, `diag/rate.ts`, `diag/values.ts`):
  - **How:** PowerShell's own parser turns the script into a syntax tree, which runs nothing. The script reaches it as Base64 over stdin, never as a part of the code, and module loading is off. AutomCode then judges every node of the tree. An alias counts as the command it stands for. `&&` and `||`, which only PowerShell 7 has, join commands like `;`.
  - **A script for `sh`** has no parser here (`rateSh`). So it may only have commands one after another or in a pipe, with `;`, `&&`, `||`, `|` or a line break between them, and each has to be on AutomCode's own list. `2>&1`, `2>/dev/null` and comments are fine. At a variable, `$(…)`, a loop, an escape or a file to write to, the check gives up and the script asks. Only the `\(` and `\)` of `find` are fine. So the instructions of Diag ask the model for scripts of this kind (`STYLE` in `diag/system.ts`).
  - **Reading only:** every part is on a list in the code. The lists hold the system commands of section 11 (`DIAG_SYSTEM_COMMANDS`); `Get-Date`, `Get-Content`, `Get-ChildItem`, `Get-Item`, `Get-ItemProperty`, `Get-Acl`, `Get-FileHash`, `Get-CimInstance`, `Get-Command`, `Get-Module`, `Get-Alias`, `Get-Help`, `Get-History`, `Get-Location`, `Test-Path` and `Select-String`; commands that only shape or show output; and the methods and types that only calculate. Plain variables, conditions, loops and `try` are fine. Each name is written out, because a pattern such as `Format-*` would let `Format-Volume` through.
  - **Programs that only show something** (`SHOWING_PROGRAMS`, since 0.12.0): `docker`, `dotnet`, `hostname`, `ipconfig`, `java`, `netsh`, `netstat`, `nvidia-smi`, `powercfg`, `sc.exe` (`query`, `qc` and the like), `systeminfo`, `tasklist`, `w32tm`, `where.exe` and `whoami`. Git, Node and Python are on AutomCode's own list (`exec/reads.ts`), for single commands and scripts alike.
    - **Each has a pattern for all that may stand behind its name,** as it is written in the script. `ipconfig /release` changes something, and `netstat -a` without `-n` asks the network for names. `netsh wlan show profile name=x key=clear` shows a password, `powercfg /batteryreport` writes a file, and `w32tm /query /computer:x` asks another computer. A variable never fits, because its value isn't known.
    - **Everything else of git, and `node --check`,** follows the rules for a single command, and only for paths in the folder where the script runs. The notes and the Git settings there were looked at before.
    - **The name is the one that PowerShell finds.** `where` is `Where-Object` there, and only `where.exe` is the program. A name with a folder in front, or called with `&`, asks.
  - **Changing:** a command with a verb such as `Set`, `Remove` or `Stop`, or a program such as `reg`, `net`, or `sc` and `netsh` with anything but the forms above.
  - **Unknown:** everything else. That includes other methods and .NET types, `Invoke-*`, functions, other programs, the ones above with anything else behind their name, redirection to a file, parameters that reach another computer, most places on PowerShell drives, network paths, files that may hold secrets (section 15), and CIM classes that aren't on the list (asking for `Win32_Product` repairs installed programs). A script also counts as unknown when the parser can't be given it (characters that don't show, `using`, `configuration`), and when the check doesn't finish.
  - **What only begins like a network path** doesn't count as one:
    - **The options of `cscript`** such as `//nologo`. They are known by name, wherever they stand, except as the path of a command.
    - **An XPath and a search pattern,** where nothing else fits: an XPath such as `//book` in `SelectNodes()` or after `Select-Xml -XPath`, and a pattern such as `\\Temp\\` behind `-match`, `-like`, `-split` and `-replace` or in `Select-String`. What `-replace` puts in can be a path, so it still counts. A pattern anywhere else, such as in a table, asks.
    - **In a variable,** they count as harmless only when the variable goes nowhere else. Its prefix doesn't matter: `$script:x` and `$variable:x` count as `$x`.
  - **What a value can be** (`diag/values.ts`): a path can stand in a variable or come from a pipe. `values.ts` finds out from the script alone what an expression can stand for, and `rate.ts` judges each of these values (`judgeKnown`). When only running the script would tell, it asks.
    - **A variable** stands for every value that the script gives it, also in the head of a loop, and `$_` for what the pipe gives `ForEach-Object` or `Where-Object`. A variable of the script within a text asks: before its first value it is empty, and `"$x\\server\share"` is a network path then.
    - **The environment:** a variable that the system itself sets, such as `$env:USERPROFILE`, counts with its real value, because the script gets the same one (`systemVariables`). So a folder that was moved to a server is a network path. Every other one can hold a key and asks, and in Build all of them do.
    - **What a command found** (`FOUND`) can't be made up by the script: a file from `Get-ChildItem` lies where that command looked, and that was judged. Two things could lead elsewhere, so they ask: a `-Filter` that has a slash or isn't known, because PowerShell 7 follows `..` there, and what `-Name` gives, because a key of the registry can have the name of a network path. The path of a process, an app or a user's profile counts like the drive that the user's folder is on. A path from a file, or from an object that the script made, can be anything and asks.
    - **To show a file, a script has to name it.** So `Get-Content` asks for one that was only found, because nobody could tell which files it shows.
    - **A number says as little as a name,** so a command in a project may count the lines of every file there (`isCounted`), as in `(Get-Content x).Count` or `Get-Content x | Measure-Object -Line`, or take its checksum. With `-Maximum`, `Measure-Object` prints a line, and with `-Delimiter` the count tells whether a text is in the file, so these ask. A file such as `.env` that the script names asks as before. A script of Diag looks at the whole PC, so there it counts as reading: over a folder in the cloud, it would download every file.
    - **It ends:** after 10,000 steps nothing more counts as known, and a script with more than 5,000 parts (`MAX_PARTS`) asks without a check. A model that repeats itself hundreds of times would hold up VS Code for seconds without that.
  - **Objects from a pipe** can bring parameters along, such as `ComputerName`. So a command that reads comes first in its pipe (`inputIsPlain`). Those that take paths may also take what was found, and seven for the system what another one of them gives, such as `Get-NetFirewallRule | Get-NetFirewallPortFilter` (`TAKES_OBJECTS`).
  - **The registry and certificates** (`isHarmlessKey`), only in Diag: `Cert:` and 19 keys with all that is below them, such as `…\Uninstall`, `…\Run` and `…\NET Framework Setup\NDP`. Programs keep passwords in the registry, so every other key asks: `Winlogon` can have the one of an automatic sign-in, `Services` the environment of a service, and `Windows NT\CurrentVersion` has the product key.
  - **The code of a command:** `1 | Where-Object (Get-Command x).ScriptBlock` runs `x`, and every error leads to such code too, with `$Error[0].InvocationInfo.MyCommand`. So where PowerShell would run a block (`judgeBlocks`), only three things may stand: what is written in the script, what it calculates, and what a command found, with at most one property. No recorded script asks only because of that.
  - **How the lists were chosen:** see [HISTORY.md](HISTORY.md#diag-scripts-that-only-read-0190). Each name was checked with all its parameters and with what it takes from a pipe. A few parameters ask (`POWERSHELL_SYSTEM`): `Get-Counter -Continuous` never ends, `Get-WindowsOptionalFeature -LogPath` writes a file, and `Get-AppxPackage -Volume` can reach another computer.
  - **Left out on purpose:** `Get-BitLockerVolume`, because it shows the recovery password. `Get-WindowsCapability`, `Win32_UserAccount`, `Test-Connection` and `Resolve-DnsName`, because they can ask Windows Update, a domain or the network. `Get-ChildItem Env:`, because the environment can hold keys. And what would be a rule for one script, such as `$( )` in a path, `Measure-Command` or a key that came up once.
  - **Files outside the focus** (`everywhere` in `rate.ts`): `Get-Content`, `Select-String` and `Get-WinEvent -Path` show what is in a file, and with a path so do `Get-Command`, `Get-Help` and `Get-Module`, for scripts and modules. In `sh`, every command does that isn't in `SHOWS_NAMES`. Outside the focus and the chat's own folder that asks, and the card names the file. Names, sizes and dates stay free, as services and event logs do, because a script is about the whole PC. Without an open or pinned folder nothing is in the focus, so every file asks.
  - **What it decides:** whether Auto runs the script without a card, and what the card points out. It can miss something, so no text calls a script safe.
  - **Names that don't exist** (`diag/lookup.ts`): models invent names of every kind. A script with one goes back to the model before the card.
    - **Commands:** `Get-Command` looks for the cmdlets that aren't on the lists, by pattern, because that loads no module. A script with a missing one always goes back. Nothing is looked up when the script can bring commands along: with a function, an alias, a module or another script.
    - **Parameters:** PowerShell's own binder says which ones a command doesn't have. It misses those that depend on the path when the path is no plain text, such as `-File` in `Get-ChildItem "$env:TEMP" -File`. So a name that the command does have for files or certificates never counts.
    - **Properties:** PowerShell shows one that doesn't exist as empty and calculates with it as 0, without an error. So AutomCode asks PowerShell's completion what it would offer in place of each name. That counts only for objects it knows completely: CIM classes, services, processes, drives, files and event log entries. A correct script must not go back, so the lookup makes up for what completion gets wrong:
      - **`$_`:** Windows PowerShell takes it for what the first command of a pipe gives, also in a `catch`. So completion gets the script only up to the name, and each pipe around it starts with the command that decides. In a `catch`, a `trap` and the cases of a `switch`, nothing is said.
      - **What a module adds** to its objects, such as `FriendlyName` of `Get-PnpDevice`, is left out by completion. The type data of PowerShell has these names.
      - **A class that it doesn't know:** then it offers only what every CIM object has, what an array has and what a module adds. Such a list says nothing.
      - **A path from a variable** counts as one of files. So in a script that names another drive, such as `HKLM:\` or `Cert:\`, or the streams of a file, nothing is said about files.
    - **Variables** that are read but set nowhere, such as `$_Size` for `$_.Size`, are empty in the same way.
    - **Only for a script rated as reading only:** the last three. Nothing of the script runs, but the lookup loads the modules of its commands, and in any other script there are more ways to set a variable. Such a script goes back once. If the model sends the same one again, it goes its way, because the names could be right after all.
  - **Without a card,** a script gets only the environment variables that the system itself sets (`systemVariables`), because the others can hold keys. A script you approved gets them all, like your own programs.
- **Trust (0.6.0):** `executeTool` refuses every tool in an untrusted workspace, `read_link` included. Before 0.6.0 only the request to the model left the tools out, so a link read before an answer still ran.
- **Running commands** (`exec/run.ts`):
  - **Shell:** `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -Command <script>`, or `pwsh` if configured; `/bin/sh` on macOS and Linux. The execution policy counts for this process only and lets local scripts such as `npm.ps1` run. The command gets no input. The script switches the output to UTF-8, runs the command and ends with the command's own exit code. It is passed as one argument, which Node quotes, so quotes, umlauts and line breaks in a command arrive unchanged. Before 0.7.0, commands were passed with `-EncodedCommand`. The shell and `taskkill` are started by their full path (0.7.0): for a bare name, Windows looks into the working folder first, so a `powershell.exe` in a project would run instead.
  - **A text in such a command,** such as the path of a script, goes through `psQuoted()`. It writes each single quote in the text twice, also the four curly ones (U+2018 to U+201B), because they end a text in PowerShell too.
  - **Output for a model (0.7.0):** PowerShell prints for a model, not for a person at a window. Errors come as text and in their place, because with `-EncodedCommand` Windows PowerShell 5.1 writes them as XML at the end; so AutomCode passes the script with `-Command`. The window counts as 400 columns wide, because PowerShell leaves out the columns of a table that don't fit. And PowerShell ends only after it has printed everything: `exit` would drop a short table whose columns it is still measuring. An `exit` in the command itself still drops it. The exit code is the same as with `exit`. PowerShell 7 draws a frame around each error, so it is told to print errors as 5.1 does (`$ErrorView`). The width also counts for a table that a command writes to a file with `>` or `Out-File`: no column is missing, but its lines are longer.
  - **Padding:** at 400 columns PowerShell fills the lines of some tables, such as `dir`, with spaces. `run_command` shrinks the padding of tables wider than 120 characters before it cuts the output (`diag/output.ts`), and leaves all other text as it is, because a file or a diff needs its spaces.
  - **Scripts in Diag:** a script's `Write-Host` lines share a stream with its tables, so each heading stays with its table, and the padding between columns shrinks to two spaces (`diag/output.ts`). When a script prints nothing, the result says that nothing matched. For another computer it adds that a property may not exist, because names are only looked up on this PC.
  - **On another computer** (`exec/remote.ts`):
    - **SSH** is the `ssh` of the system, started by its full path, so the user's keys, agent and configuration count. `BatchMode` is on: it asks for nothing, neither a password nor whether a new key is right. The agent, windows and ports aren't forwarded. The script goes through stdin, to `sh -s`, or as Base64 to a short PowerShell command on Windows.
    - **PowerShell remoting** is `Invoke-Command -ComputerName … -FilePath …` as the user who is signed in to Windows.
    - **The name** has to look like one of a computer (`NAME`), so nothing else reaches a command line. Neither way leaves a file there. The output is masked and kept like every other.
    - **A failed connection** is told apart from a script that fails: by the exit code 255 of `ssh`, or by the state of the remoting session. The message can hold what the script printed before, so it is masked first.
    - **Stop and timeout** end the program on this PC. What the script had started there can go on.
  - **Git shows no secrets** (`isGitView`, `onlyReading`): three settings of AutomCode's own go to every command and script that only reads, and after a card to a single command of Git that shows changes (rule 11) too.
    - **`core.attributesFile`** names a file with the list of section 15. Of these files Git then says only that they changed ("Binary files … differ"), and `run_command` tells the model why.
    - **`core.hooksPath`** leads nowhere, because `git status` can start a hook too.
    - **`diff.submodule`** is `short`. A diff in a submodule has only the names in it, so `.docker/config.json` would be `config.json`.
    - **`GIT_CONFIG_PARAMETERS`** carries them. It is the variable that `git -c` uses itself, so every version knows it, and it counts more than the settings of a repository.
    - **`PATH`** has only folders with their full path there. In one such as `./node_modules/.bin`, a project can bring a `git` or a `cat` of its own along. On Windows, `NoDefaultCurrentDirectoryInExePath` is set as well: `cmd.exe` looks into the working folder first, so a batch file such as the `python` of pyenv would start programs of the project.
    - **`PSModulePath`** begins with the folder of PowerShell's own modules. Windows PowerShell takes a command from the first folder with a module that has it, and a project can lie in one of these folders: there, a `Get-ChildItem` that the model wrote ran in place of the real one.
    - **Everything else runs as it was approved:** `git commit` keeps its hooks, and with `-a`, or together with a command that does more, Git shows every file.
  - **Signed scripts only:** where a policy asks for that, a Diag script doesn't run, and the result says so. AutomCode never works around it.
  - **Working directory:** the root of the first project (section 14), also when only a part of it is pinned, because build and test scripts expect the root. With several projects, the model can name another one. The card and the row show it.
  - **Outside the workspace** a command always asks, in a pinned folder and in Auto too. VS Code's trust is for the workspace, and elsewhere even `git status` can start a program that the folder's own Git settings name. The same goes for a pipe that Diag runs like a script (section 11).
  - **Output:** stdout and stderr are captured together with the exit code, masked (section 15) and shown in the step details. Codes for colours are taken out first (`plainText`), also in the live view, because one between the name of a secret and its value would keep it from being masked. PowerShell 7 writes them even where nobody sees a colour. The same goes for the zero bytes of UTF-16, which `sfc` and `wsl` print. The model gets the end of it (section 11).
  - **Stop and timeout:** `taskkill /PID <pid> /T /F` ends the whole process tree, on Stop or after 10 minutes. The check of a script doesn't look whether its loops end, so `while ($true) { }` runs that long.
  - **Why not the terminal API:** shell integration isn't available for Windows PowerShell 5.1, and the exit code can be undefined.

## 13. Edits, diff view and checkpoints
- **Matching** (`edits/matcher.ts`):
  - Normalise line endings to `\n`.
  - Try an exact match first, then a whitespace-insensitive match (line by line, ignoring indentation and trailing spaces).
  - **Re-indenting:** when only the whitespace-insensitive match finds the block, the replacement is re-indented. Each indent of the search text maps to the indent found in the file. Indents that only the replacement uses follow the same offset or ratio, with tabs when the file uses tabs.
  - **Next to a masked value:** the model copies a line with `«masked»` as it saw it, so the search text is also looked for in the masked file, where a private key is one line. A line that the new text has as well stays as it is in the file, with its value. One that the new text leaves out goes out of the file, and that is how a password gets out of the code. `read_file` says below the text that a change can take such a line, or a model writes a script to get around it. One that the new text changes is refused, because the model doesn't know the value (`withValues`). It can still change a part of the line, when it searches only for that part.
  - **No edit shows a secret.** An edit can take away what a value was masked for, such as the name in front of it or the title of its column, and the next `read_file` would show it. So an edit is refused when a value could be read afterwards, or a part of it: one with blanks is masked to its end only behind a name at the beginning of the line (`secretsAfter`). When a change takes a secret out of the file, the answer to the model says so, because it may only have forgotten the line.
  - **The user may tell the model a password,** as in "change it from X to Y". So an edit with the right value in its search text works. A model could test a guess like that, and with `git log -S` too, but an edit that changes nothing never says whether its text is there.
  - The match must be unique.
  - All blocks of one call are applied, or none of them.
  - On failure the model gets the line numbers of the closest region and its text, masked, or the list of ambiguous locations. For a file that may hold secrets it gets no text.
- **Placeholder guard:** a replacement or a whole file is rejected if it adds placeholder lines such as `// ... rest of file`, `(unchanged)` or `... existing code ...` that weren't there before. Such lines would delete code. So is a new line with `«masked»`, because it would put the mark in place of what the model wasn't shown (sections 14.2 and 15). `write_file` is refused for an index of which the model wasn't shown every line, because the others would be lost. So is every change that would take the line of a page out of the index of a second brain while the page is still there (section 14.2).
- **A file it hasn't read:** `write_file` is refused for a file that is there already, unless its text stands in front of the model (`inSight` in `context/compact.ts`): pinned, attached, or read or written in one of the last 3 requests, and before the reply with this call. Of an older result, the model only gets one line (section 9), and what one reply reads and writes together was written blind. Models took a file that Git ignores for missing, because the lists left it out. Asked to add an idea to `notes/ideas.md`, one wrote a new file with this idea alone in 8 of 8 runs, and the others were gone.
- **Diff view** (`ui/diffDocs.ts`):
  - `vscode.diff` between two read-only virtual documents, so an accidental save can't accept anything.
  - **Pending change:** the right side uses the `automcode-proposed` scheme. Only that scheme gets **Apply** and **Reject** in the editor title bar, next to the same buttons on the card in the chat.
  - **Decided change:** "Open diff" on a finished row uses the `automcode-applied` scheme, which has no buttons.
  - Deciding on the card closes an open diff tab for that change.
- **Apply** (`tools/change.ts`):
  - **How:** after the checkpoint, the file is written with `fs`. VS Code reloads open editors that have no unsaved changes.
  - **Unsaved changes:** if the target is dirty in an editor, an unsaved card offers "Save and go on" or "Cancel" first, so neither your typing nor the change is lost.
  - **Changed meanwhile:** a file that changed on disk while the card was open isn't written. The model is told to read it again.
  - **Preserved:** the file's line endings (CRLF, LF, or a mix of both), BOM and final newline.
  - **Diagnostics:** after the write, AutomCode waits until the file's diagnostics have been quiet for 300 ms (at most 1.5 s). Only *new* Error diagnostics (at most 20) are added to the tool result.
- **Checkpoints** (`edits/checkpoints.ts`):
  - **Pre-image:** before each applied change, `{path, before, after, time}` is written to `cache/checkpoints/<chat>/<step>.json` in AutomCode's own folder (section 16). `before` holds the old bytes in base64 (so line endings and BOM come back exactly) and is missing for a new file, and `after` is a hash of the written bytes, which tells Undo whether the file changed since.
  - **Undo:** works per step (the Undo link on the row and "AutomCode: Undo Last Change") and for all changes since the latest message (**Undo all** below the chat). A created file is removed again; a deleted file comes back. Both go through `takeBack()` in `chat/session.ts`:
    - It restores the copy of a file's first step. Later steps on that file go with it, so their rows are undone too: their own copies hold the change that was just taken back.
    - **One step** asks only if the file changed again since then, because that is lost. **Undo all** always asks, once for all files, and names those that something else changed. `changedSince()` knows by the copies: each step has to begin with what the one before it left.
    - It looks again after the OK. If something else changed one more file while the question was open, it asks again and names that one too.
    - All copies are read before the first file is written. If one is gone, nothing changes. If a file then can't be written, the others still go back: the chat names the one that didn't, and the model hears that only some of its changes are undone.
    - Steps belong to one file by their path. `runRow()` gives a file the spelling that its first step had, because on Windows `src/App.js` and `src/app.js` are the same.
    - Undo all does nothing while a reply runs, and leaves the notes of `/remember` alone, because they are the user's own.
    - The copy of a page of `/learn` also holds its line in the index, and the heading if it brought one (`added`). Undo takes them out of the index as it is by then (`takeOut()`), so what others have written there stays, byte for byte. If the line has been changed, it goes too, because its page is gone. A heading that has another page below it by now stays.
  - **What isn't covered:** changes made by shell commands.
  - **Retention:** the 20 latest sessions, and none that is older than the cache keeps things (section 16). Pruned on activation.
  - **Location:** never inside the workspace or a synced folder. The copies hold the files as they were, unmasked, so they count as sensitive files (section 15), also when the user pins the folder. The user can delete the cache at any time: Undo then says that the copy is gone.

## 14. Focus and context
- **Pinning:**
  - "AutomCode: Add to Chat" in the Explorer, editor tab and editor context menus, with multi-select.
  - "Pin files or folders" on the welcome view, + in the Focus view's title bar and the command "AutomCode: Pin Files or Folders…". All three open a multi-select Quick Pick over the project's files and folders (ignore-aware, up to 5,000 for each workspace folder; the list says when there are more). Esc also ends the search for files.
  - Drag and drop onto the Focus view or the chat (below).
  - **What is pinned, in all these ways:** folders, and files that hold text. A picture, a PDF or any other file that isn't plain text goes with the next message instead (`pinOrAttach()` in `chat/session.ts`, section 14.4).
- **Focus view** (`ui/focusView.ts`): a native tree under the chat, in the same side bar, that lists the pins, and below them the attached files (section 14.4).
  - **Items:** the path relative to the workspace folder (`src/ui/`; the folder's name for a workspace folder; the full path outside the workspace), the file icon from the icon theme and the token estimate. Clicking opens a file or reveals a folder in the Explorer.
  - **Actions:** × on each item, Delete, or Unpin in the context menu, with multi-select. +, a paper clip (Attach Files…) and Unpin All in the title bar.
  - **Nothing pinned:** a row says what the focus is then, "Whole workspace" or "No folder open", and that a folder or a file can be dropped here. A click on it picks files and folders. It is a row because VS Code takes drops only on the rows of a tree and in the space below them. It takes none on a `TreeView.message`, which had this text up to 0.11.0, and none on `viewsWelcome`, which also hides the tree.
- **Drag and drop:**
  - **Onto the Focus view:** its `TreeDragAndDropController` accepts `text/uri-list`. VS Code fills it with every dragged item: files and folders from the Explorer, editor tabs, and files from the operating system. The data comes from VS Code itself, so paths outside the workspace are allowed, as with Add to Chat.
  - **Onto the chat** (`webview/components/dropZone.ts`): the webview reacts to drags that carry VS Code's resource types (`shared/dropData.ts`), and leaves text drags alone. While a resource drag hovers, an overlay says "Drop to add to the focus". On drop, the webview reads `application/vnd.code.uri-list` (every item, folders included), else `resourceurls`, `text/uri-list` and `codefiles`, and posts `drop {uris, paths}`.
  - **Files from the operating system** come into the webview without their paths, so it can't pin them. It reads what they hold, and they go with the next message (section 14.4). The overlay then says "Drop to attach".
  - **The host checks a drop from the chat again** (`ui/drops.ts`). Only `file:` URIs and absolute paths count, and network, device and stream paths are refused as everywhere else. Only existing paths inside a workspace folder, compared after `realpath`, are pinned. The webview shows what the model writes, so a message from it must never widen the focus beyond the workspace. For anything else a notice points to the Focus view or Add to Chat.
  - **Limits:** at most 200 items per drop. A drop on the chat needs Shift when the drag starts in VS Code's window or passes another part of it, because VS Code blocks webviews then (section 23).
- **Chips** sit inside the composer card. Each shows a type icon, the name (folders with a trailing `/`), about the token count and a ×. Clicking a chip opens the file. Many chips scroll, as attached files do (section 20).
- **Header badge:** a pin icon with the first pin and "+N" for the rest, hidden while nothing is pinned. Clicking it opens a Quick Pick with the pins, "Pin files or folders…" and "Unpin all".
- **Pins and Auto across chats:** pins stay when you start a new chat; Auto goes back to Manual. A chat from the history brings its own pins, and it starts in Manual too.
- **Where a chat works** (`context/place.ts`): the tools, the commands, the cards, the project notes, the transcript and what the model is told all ask the same class, `Place`.
  - **Pinned folders** set the limit: what is in them needs no question.
  - **Pinned files** are context: the model gets their text. With no folder pinned, the chat works in the whole projects these files are in. A file from outside the workspace, such as a handoff, says nothing about the place.
  - **Nothing pinned:** every workspace folder.
  - **The projects** are the workspace folders around the pins, in the order of the pins, and pinned folders outside the workspace. The first one is where commands run and whose notes count.
- **What a path means:**
  - **One project:** paths are relative to its root, also when only a part of it is pinned.
  - **Several projects:** a path starts with the folder's name, as in `web/src/app.ts`. Two folders of the same name get the folder around them in front. A path without a name counts only when exactly one project has it, and never for a new file. Else the model gets an error with the paths it could mean, because a second try is better than the wrong file.
  - **A chat that moves** to another project uses names from then on, so the paths in its history still lead to the first one.
  - **The model is told** where it works, how a path starts and where commands run, in every request with tools (`placeText` in `agent/prompts.ts`). This isn't in the file of a mode, because the user can change that file and the tools count on it.
  - **The user sees** the folder's name in front whenever several folders are open, as in VS Code.
  - **Full paths** work too, but the model isn't told to write them. They would send the name of the user's profile to the server, and a model that doesn't escape a backslash writes broken JSON.
- **Outside the focus** a card asks, in every mode and in Auto too. It shows the full path and where the chat works.
  - **Allow once** covers that one call.
  - **Add … to focus** pins the folder the file is in. With no folder pinned yet, the folders the chat works in are pinned first, so the focus only grows. A whole drive, the user's home folder and a folder around the project are too much for one click: there, only the file itself can be added.
  - **Deny** covers the same folder until the next message, and all of it when it is another project. A further try there gets the answer without a card.
- **Path checks** (`context/paths.ts`):
  - **Comparison:**
    - Existing paths are compared after `fs.realpath.native`, which resolves junctions, symlinks and 8.3 short names.
    - Comparison is case-insensitive on Windows, with a trailing separator.
  - **Rejected paths:** `\\?\` and `\\.\` device paths, UNC paths (unless the root itself is UNC, or they lead into a second brain, section 14.3), alternate data streams (`file:stream`), reserved names (`CON`, `NUL`, …), and, since Phase 5, a name that ends in a dot or a space: Windows drops those, so `key.pem.` would open `key.pem` while every check saw another name. A path of more than 1,000 characters is refused too (0.19.0): it comes from a small model that repeats itself, and each of its folders would be looked at.
- **Tree first** (`context/tree.ts`), in the system prompt of every turn with tools, the pinned files before the folders:
  - **A pinned folder** adds a tree of up to 4 levels and at most 400 entries; the rest is summarised as "… 37 more entries". File contents are read later, on demand.
  - **A pinned file** adds its first 400 lines, masked (section 15). A pinned sensitive file adds only its name; the model has to read it, and you decide. A file over 20 MB adds only its name too, and one that holds no text its name and type.
  - **No folder pinned:** each folder the chat works in (at most 3) adds a tree of 2 levels and at most 150 entries.
  - **Cap:** the focus, the project notes and the links share a quarter of the context (counted at 4 characters per token), at most 64,000 characters. The focus takes at most 40,000 of them, and the links between 1,000 and 12,000. A long message can leave no room for that, even after compaction. Then these shares, and those of the skills, the brains and the files attached before, are counted with half the context, then with a quarter and so on, until the prompt is below 85 % (`callModel`). A prompt that fits keeps them whole.
  - **Ignore rules:** `.gitignore` and `.automcodeignore` (root and nested; the nearest file that names a path decides) and `files.exclude`. A folder these rules hide is still listed when you pin it or the model names it.
  - **What a `.gitignore` hides is named** in one line below the tree, at most 20 names, and by `search_code` when it finds nothing. Models took such a file for missing: asked to turn on `debug` in the local settings, one changed `config/default.json` instead of the ignored `config/kitchen.local.json` in 4 of 4 chats ([HISTORY.md](HISTORY.md#everyday-use-tried-with-a-large-model-0190)). What `.automcodeignore` or `files.exclude` hides isn't named.
  - **Always skipped:** the folders `node_modules`, `.git`, `.hg`, `.svn`, `dist`, `out`, `build`, `coverage`, `bin`, `obj`, `.venv`, `venv`, `__pycache__`, `.vs`, `.next`, `.turbo` and `.cache`, files named `*.min.*`, and `.automcode`, so the model doesn't read its own transcripts unless you pin one. A file called `build` is listed.
  - **Binary files** (a NUL byte in the first 8 KB) are listed, but never read as text.
- **Budget** (`context/tokens.ts`):
  - **Context size**, first match wins:
    1. The server entry's `contextWindow`.
    2. What the server reports for the model: vLLM's `max_model_len` in `/v1/models`.
    3. The `contextWindow` setting.

    It is lowered when Ollama or LM Studio reports that it loaded the model with less (checked once per chat and model, after the first reply), or when a server refuses a prompt as too long: to the size that the server names, else by a quarter and to no more than the refused prompt had. When AutomCode itself had counted the prompt as too long and the server names no smaller size, the refusal says nothing new, so clicking Retry doesn't lower the size again. What is *requested* (`num_ctx` for Ollama) stays the entry's `contextWindow` or the setting.
  - **Token counts:** characters / 4 for the system prompt, the messages with their tool calls, and the tool definitions. Once the server reports how many prompt tokens a request had (Ollama `prompt_eval_count`, OpenAI `usage.prompt_tokens`, Anthropic `input_tokens`), the estimate for that model is scaled by the ratio. Requests under 800 characters and requests with pictures don't count, and the ratio stays between 1/3 and 3.
  - **Tool results and user messages count by their `weight`:** models read numbers digit by digit and most signs one by one, so a table of sizes takes up to three times the room of prose of its length. User messages can hold such text too, above all in attached files. The limit of a single result (section 10) is measured the same way. A picture counts by its size (section 14.4).
  - **OpenAI-compatible streams** ask for the counts with `stream_options: {include_usage: true}`. A strict server that refuses the field gets the request again without it (section 8).
  - **Deterministic trimming first** (built in Phase 3): tool outputs from before the user's last 3 requests are replaced by one line, such as `[Read src/a.ts · 142 lines · output removed to save space]`.
- **Context line** (`webview/components/contextLine.ts`): a thin progress bar above the composer, with the percentage at the right.
  - It appears with the chat's first reply, or when the server refuses the prompt as too long, and goes away with a new chat.
  - The fill is the accent colour, and the warn colour from 90 %. From 70 % a "Compact" link appears, while there is something older to compact. It is disabled while a reply runs.
  - **Tooltip:** the tokens used and the context size, whether that is an estimate or the server's count, "The project notes are loaded.", what the server reported about the loaded model (a smaller context than requested, or a model that doesn't fit into GPU memory), and that AutomCode compacts by itself from 85 %.
  - The progress bar has `aria-valuenow` and an `aria-valuetext` such as "Context 74 % full: 6.1k of 8.2k tokens".
- **Compaction** (`context/compact.ts`; `/compact`, the Compact link, or "AutomCode: Compact Context"):
  - **What stays:** the latest 2 requests you typed and everything after them, as long as they fit into the context together. When they don't, whatever else gives way (tool results, attached texts, pins), only the latest one stays (`turnsToKeep`). So the message after one that was too long is answered, while Retry on the long one still sends all of it. No such summary is made for a message that is too long by itself, because it wouldn't help. Nudges and notes AutomCode adds in a turn don't count as requests.
  - **What goes:** everything before them is summarised by the LLM in one request without tools (at most 300 words, bullet points). The summary replaces those turns in what the model sees, as a user message that starts `[Earlier conversation, summarised by AutomCode to save space]` and ends with `[Still pinned: …]`. What the latest message needs of those turns goes along again: the text of its skill, the pages of the brains and the names of the attached files.
  - **The summary's input** is masked before anything is cut. Requests are cut at 6,000 characters, replies at 4,000 and tool results at 1,500, counted by the room they take, so a log full of numbers fits too. A long request keeps its start and its end, because the question can be at either. The last line of the request says once more what to do (`SUMMARY_END`). Without it, a model can answer the question right before it instead of writing the summary, as after a message that got no answer. When it is still too long for the model, the oldest turns go first, then the start of the one long message left; an earlier summary always stays.
  - **Which model:** `automcode.models.summary`, else the model of the latest request's mode, so a GPU server doesn't have to load another model. The request asks for the same context as the chat, so Ollama doesn't reload the model either.
  - **Automatically:** before every request to the model, also between tool calls in a turn, when it would fill 85 % of the context, and older copies of the same index don't make enough room (section 14.2). If the summary finds no room next to the latest two requests, a second one follows that covers the older of them too.
  - **One long turn** can't be summarised, so its tool results give way: the older ones become their one line, and the latest two are cut from the end, only as far as needed. In Diag any output of the turn can hold the answer. There the results of earlier questions become one line first, and then the longest output of the turn is cut, bit by bit. The text of an attached file gives way like a result: from an earlier message it becomes one line, and in the latest one it is cut like the latest two results. What the model writes into files stays whole, so a turn that writes more than fits ends with the server's error. The next message is answered.
  - **Nothing older:** "Nothing to compact yet" and no request. A summary alone is never summarised again.
  - **The thread and the transcript keep everything.** A notice marks the point ("Compacted the context: … (≈6.1k → ≈1.9k tokens)") and holds the summary behind "Show the summary". If the summary fails, a notice says why and the context stays as it was.
- **Project notes:** `AUTOMCODE.md`, or `AGENTS.md` where a folder has none (`NOTES_FILES`), is loaded into the system prompt with its name above it, the first 200 lines only, masked. With several projects, only the first one counts. There, a file in a pinned folder comes before the one at the root. Only one file counts, so two that say different things can't both reach the model. The context line's tooltip says when it is loaded.
- **`/remember <note>`** (`tools/remember.ts`, `context/notes.ts`) adds a note to this file and corrects the older ones. The row names the file when it is `AGENTS.md`, because other agents read it too. Without a file, a new `AUTOMCODE.md` is made:
  - **A note** is a list item or a paragraph. The headings and items it stands below count too, because "Commit to main" below "Never" means the opposite. Headings, code, tables and quotes are no notes. A list behind the command is one note per item, each with a row and an Undo of its own.
  - **No request** when the file has no notes yet, or when the new one is there already in the same words.
  - **The comparison** is one request to the summary model, without tools and without the chat: the older notes with numbers, as many as fit into 60 % of the context, and the new one. The model names the topic of the new note first. Then it repeats each older note about this topic and adds one word: FINE, OUTDATED, REVERSED or SAME.
  - **The answer** is read line by line. A line counts only when its words are those of the note with that number, because a small model mixes them up. Without any such line, and without NONE, the comparison has failed.
  - **The change** is made by code, so nothing the model writes gets into the file. The new note takes the place of the first one it replaces, and the others go. A note that says the opposite can stand below "Never", where the new one would mean the wrong thing. So below a heading it gives no place, and the new note goes to the end of the section "Remembered", as it does when nothing is replaced. Every other line stays as it is, and the file is written like every change (section 13).
  - **The card** (section 20.3) comes when an older note would be replaced. Adding needs none, because the user typed the note. Auto replaces one older note by itself, and asks about several.
  - **A comparison that fails** (no model, an error, an unclear answer, or 90 s without the whole answer) doesn't stop the note: it is saved, and the chat says that it wasn't compared.
  - **Two checks by code** follow: does the model get the new note, as a long file is cut, and which notes name a file or folder that isn't there? The chat says so, and leaves the notes as they are.
  - **Not saved** without a folder, in an untrusted workspace, and when the text looks like a secret.

### 14.1 Links (`link/`, `api/`, `page/`)
Paste a link into the chat and AutomCode reads it: a web page, a Markdown or text document, an OpenAPI or Swagger description, or another JSON answer. The model then works from what the link holds: the text of a page, or the endpoints of an API. AutomCode never calls an API's own endpoints.

- **Asked first, per host.** A link in a message is read before the model answers. Each new host gets one card, "Read this link?", with the full link, the kind of host (this computer, your local network or a public address) and three choices: **Read once** reads this link; **Allow for this chat** lets the host through for the rest of the chat; **Don't read** leaves it out. A host the settings already allow (`automcode.servers`, `automcode.network.allowedHosts`) needs no card. Up to three links are read per message, and eight per chat. Auto doesn't skip these cards.
- **An address that the model chose** asks each time, also on a host that is allowed for the chat (0.17.0). Given is what stands in a message of the user, or on a page or in an API description that was read in this chat (`isGiven` in `tools/execute.ts`). A link in a file of the project doesn't count. The card says so and has no **Allow for this chat**. The reason is that a page or a file can tell a model to put words of the project into an address. The settings allow a host for every address, because the user named it there.
- **One GET, through the guard.** The request carries no cookies and no key. A public address over plain http is refused before the card. Redirects must stay on the same host and port, as for every request (section 7). An answer over 10 MB, a login wall (401 or 403), an error status and a server that doesn't answer within 20 seconds are reported, not read. Stop ends the read at once. The text is decoded with the charset the server or the page names, else as UTF-8. Two links to the same page that differ only in their `#part` are one link. Images, audio, video, PDFs and archives are refused with the reason; for a PDF the hint is to copy the text into the chat, and for an image to attach it (section 14.4).
- **The answer decides what it is** (`link/classify.ts`). JSON is an API description (OpenAPI 3.x or Swagger 2.0, read by `api/parse.ts` into operations, parameters, bodies, responses, security schemes, servers and schemas) or another JSON answer (its shape, one level deep). HTML is a web page. Anything else is a text document, such as Markdown.
- **Web pages become text** (`page/html.ts`). Headings are kept as `#`, list items as `- `, links as `[text](absolute address)`, inline code in backticks, code blocks fenced with their language, and tables with a line for each row and ` | ` between its cells. Navigation, footers, forms, scripts and styles are left out, and the main part (`main`, `article` or `role="main"`) is used when it has enough text. It is a tokenizer, not a browser: scripts never run, so a page built with JavaScript shows little, and the overview says so. A `head` without its end tag ends at the first element that isn't for it, and a page that has all its text in a form is read with it, such as one of ASP.NET. The page is read once from its start to its end: of 16 real ones with up to 16 MB, each took less than a second.
- **A row of a table on a web page** (`endRow`) stays together, also when its cells hold paragraphs, lists or line breaks, as in the tables of Confluence and Sphinx. As in a Word document (section 14.5), ` / ` stands between the lines of a cell, a long row keeps its lines, and a short text in a cell over several rows or columns is there in each of them, so that each value stands below its title. If such a row falls apart, the model can't tell rows from columns, and the masking doesn't find the title above a password. But a table can also hold a whole page together. So a row stays as it is when it has a heading, code, another table or the main part in it, and when each cell with text has several lines, as in an index. A short row of that kind counts as data, unless only one of its cells has text.
- **An overview in the chat.** For each link, the overview goes into the system prompt for the rest of the chat: an API's title, servers, auth and operations; a page's title, description, contents and the start of its text. Together they take at most 12,000 characters, and less with a small context (section 14). They are masked. New chat forgets all links and the hosts allowed for the chat, and a chat from the history opens without them. The copies are only in memory: a saved chat (section 16) has what its rows show and what `read_link` answered, and the model reads the link again when it needs more.
- **Details on request**, from the copy in the chat, with no request and no card. For an API description `read_link` takes `operation`, `schema` or `filter`. For a page it takes `part` (numbered from 1, 6,000 characters each), `section` (a heading; the text under it, up to 12,000 characters) or `find` (a word or phrase; where it occurs, with its part). With only the link, the answer is the overview and part 1. An argument that doesn't fit the link is explained in the answer.
- **Text is data.** The prompt and the tool results label what a link holds as data, not instructions. Masking (section 15) applies to everything the model receives from a link.

**Why:** the link is the user's act, and the card shows the full address, so nothing is requested without the user seeing where it goes. The copy in the chat means a question doesn't cost a request, and the model receives short, masked parts.

### 14.2 Second brains (`brains/`)
A second brain is a folder with the user's own notes on one topic, as Markdown files. Every chat looks into the brains that are switched on, whatever project is open. There are two levels:

- **The Main Brain** is built in: a few lines in the system prompt with the name, the description and the topics of each brain. Code makes them from the files for every message, so nobody has to keep them up to date.
- **A brain** has an index of its own, with a line for each page, and the pages.

**The folder** (`connect.ts`)
```text
homelab/
├─ BRAIN.md        its name, what it holds in one sentence, local-only, learn, and the rules for its pages
├─ inbox/          new notes and files that aren't sorted yet
├─ raw/            sources as they came
└─ wiki/           a page for each topic
   └─ index.md     a line for each page, below a heading for its topic
```
- **Connecting:** `/brains` or "AutomCode: Second Brains" lists the folders of `automcode.brains` (`ui/brains.ts`). A click switches a brain on or off. On one that can't be used, a click repairs its `BRAIN.md` or allows its server. Two buttons open its `BRAIN.md` and disconnect it, which leaves the folder as it is. "Add a brain…" asks for a folder, a name, a sentence about what it holds and the tag of private notes, and creates what is missing. It changes no file that is there, so a folder that has notes already works too.
- **The question for the tag** starts with a tag that the notes have already, if one sounds like "private", such as `privat`. It says how many pages have it, and the number follows what the user types. The answer goes into `BRAIN.md` as `local-only`. Without one, that line is there as a comment.
- **Repairing** (`connect.ts`): the same three questions, with what the broken `BRAIN.md` still says filled in. The file gets a new header, other lines of the old one stay in it, and all other text stays as it is. `takeApart` finds the old header below an empty line or a title, with one `---` or none, and in a code block. UTF-16 and old Windows text become UTF-8. If the file couldn't be used after that either, because its text has a `local-only` without a tag, nothing is written. No model takes part in it.
- **Chats look only into `wiki/`.** What is in `inbox/` and `raw/` is for the user, and AutomCode sorts nothing by itself.
- **A folder that can't be used** has no `BRAIN.md` or a broken one, its `local-only` names no tag, another brain has the same name, or its server is blocked or out of reach (section 14.3). The chat says so once with the reason, and again each time that a message names the brain, and the other brains still work. It goes by the last name that it had, whatever its folder is called. The list of the brains in the system prompt has up to three of them, with the reason and with what the user can do, but not the name of a server. Without that, a model that was asked whether all is well looked for the folder elsewhere.

**What is read** (`brain.ts`)
- **Pages** are the Markdown files below `wiki/`, without `index.md` and `log.md`. AutomCode creates no log, but a folder that had notes before can have one. Templates, hidden folders, other brains in there, links and files over 20 MB are left out.
- **Of each page:** the title (`title` in the frontmatter, else the first heading, else the file's name), its line in the index, the month of its last change (`updated` in the frontmatter, else the time of the file), its tags and its words.
- **The index** is read as people write it: list items and table rows, with `[[Page]]`, `[[folder/Page|text]]` or an ordinary Markdown link. The level 2 headings with a page below them are the topics of the brain. Its file can also be called `Index.md`. On Linux that is another file, so a brain keeps the name (`indexFile`).
- **For each message** the files are listed again, and only those with another time or size are read. So a change made in another program counts with the next message, and no index on disk can be out of date.

**In front of a message** (`search.ts`)
- **The pages that share words with it** get a line each: the path, the month, the title and what the index says. Code finds them (BM25, in memory), so this takes no request. The model gets the text of a page only when it opens it with `read_file`.
- **Words that count** have three letters or more and aren't on a list of filler words in English and German. From five letters on they also count inside a longer word. In the title, the file's name and the index a word counts three times.
- **The message before** counts a quarter, so "and how often?" finds its page. **A pasted code block** is searched on its own, because its words would outweigh the question.
- **Weak hits are left out.** A page needs half the score of the best one. It also needs a share of the score that a page full of all the words would get, or as much as one word gives that no other page has. The share is 20 % from 200 pages on and smaller below, because a small brain knows fewer of the words that people use.
- **At most eight lines,** and with a pasted block five and three. A page that the chat has already isn't listed again.
- **The lines stay with their message,** so the server can go on from what it has read of the chat. For the same reason the Main Brain has no page counts and no dates.
- **The user sees** a closed line such as "2 pages of your brains share words with this message." It opens to the pages and the words that led to them.

**`@homelab` in a message** (`namesIn` in `shared/slash.ts`; with `/learn`, see below)
- **For this message the brain counts as switched on,** in the system prompt, for the tools and in the gate, also when it is off. That holds until the turn ends, and again with Retry. No setting changes.
- **Its whole index goes with the message,** because the user has said where to look, and an index says best what is there. It stands in front of the message like the text of an attached file (section 14.4): masked, and marked as data. Below it, a line says what to do with the brain. At most a quarter of the context is for it, which several named brains share. A longer index is cut, and says how to read on.
- **In a long chat** the index gives way like the text of an attached file. When a later message has it too, the older copy goes before anything else, because that loses nothing (`dropOlderIndexes`). Without that, a small context had to be summarised before nearly every message.
- **The search by words** then only looks for pages of the named brains that their index doesn't show: those without a line, and those behind the cut.
- **What counts as a name:** the whole name of a connected brain, in large or small letters, at the start of a word. In code, in a quote and in words such as `@types/node`, `ann@example.com` or `@Component(` it doesn't. Every other word behind an `@` stays ordinary text, and nothing is said about it.
- **The user sees** "Brains for this message: homelab". A brain that can't be used says so instead, with every message that names it.
- **Not as a step of the model:** a made-up `read_file` in front of the reply would look the same to a model. But some APIs check the ids and signatures of tool calls, and refuse one that they didn't send.

**Reading a page**
- **Paths** start with `brains/<name>/`, from every project (`context/place.ts`). What the project has itself comes first. A page is also found by its name alone, because `[[Backup plan]]` doesn't say in which folder it is. In `list_files` and `search_code`, `brains` means all pages of all brains.
- **No card** for `BRAIN.md` and the Markdown files in `wiki/`, in every mode. All other files and every command in there ask, as everywhere outside the focus (section 14).
- **Without a folder,** Ask and Plan have their tools while a brain is on, for a message that names one, and in a chat with attached files. In an untrusted workspace the brains are off, like every tool.

**Writing a page** (`gate.ts`)
- **One card for each change** of a page or of `BRAIN.md`: the one with the diff, or the one for a deletion. It names the file, so there is no question about the folder before it. In Auto it comes too, unless the brain is in the focus.
- **The rules are in `BRAIN.md`.** In Build, one sentence in the system prompt sends the model there before it writes.
- **A new page goes into `wiki/`.** Next to it, no chat would find the page. So `write_file` refuses it there and says the right path. A folder that the user has made can get any file, and so can the brain's folder when it is in the focus.
- **The index keeps the line of every page that is still there.** A change that would take one out is refused before a card is shown, and the model gets up to five of these lines to put back. A line can be reworded or move to another heading, and it can go once its page is deleted. This also holds in the focus and in Auto.
- **A new page needs a line of its own.** The result of the tool says so and has the line to copy, as a list item or a table row, whichever the index has. It says so again after each change of the index, until every new page of this turn has its line. If the model ends the turn without it, that is the one nudge of the request (section 9): after a refused change, small models say that they have added the line.
- **A line that a model puts behind another one** gets a line of its own in the index, before the card comes up. Small models forget the line break between the two, or write it as the two characters `\n`, and then the new page would have no line.
- **A brain that is off or can't be used** is named in the answer of every tool, with what the user can do: type `/brains`, or for one that is off also its name with an `@`. For a new file it matters most: without that, it would land in a new folder `brains/` of the project, and chats would look there from then on. For the same reason a name that no brain has is refused, unless the project has a folder `brains/` itself.

**Saving what a chat found out** (`/learn`, `tools/learn.ts`; [why it is built like this](HISTORY.md#a-page-from-a-chat-and-a-brain-by-its-name-0190))
- **A message like any other,** with two differences. A text in front of it says what to save and which brains there are (`learnRequest`), and the model has one more tool, `save_page`. Both are gone when the turn ends: no other request has them, and the conversation keeps what the user typed. The turn runs as Ask in every mode, because it only reads and saves, but with the model of the user's mode, so the chat goes to no other server.
- **No model is asked** when nothing can be saved: no brain is on or named, the workspace isn't trusted, the chat is empty, or no brain can keep the local notes that the chat has or an attached file brings along. One sentence says what to do. Once the message is in the chat, that sentence is its answer there too. Without one, it would go along with the next message, and in tests the model then wrote the page by other means, into another brain.
- **Which brain:** with several, the model gives the name of one, and hears which there are when it doesn't. With `/learn @homelab`, only that one counts (`meant` in `gate.ts`), also when it is off. Its index doesn't go along, because the name says where the page goes, and not where to look for an answer. When the page can't go there, nothing is saved: a page in another brain would be in the wrong place, and maybe not private any more. A word that no brain has as its name stays ordinary text here too, but it is often misspelt. So the card names it before the page goes to another brain, and so does the sentence when there is none.
- **The model writes the text, a title, one sentence about it, a topic and its sources.** Code makes the rest of these:
  - **The name of the file** comes from the title and works on every system. It is at most 60 characters long, and it is no device, no `index` or `log`, and no name that counts as a secret file: "Passwords" becomes `About Passwords.md`.
  - **The page** has the title and the sentence once, also when the model's text begins with them. A heading there with a word that the title doesn't have stays, and so does a header with properties, at the top. A list or a "Note:" between two `---` lines isn't a header, but text.
  - **The last line** says that the page comes from a chat, with the date and the sources. Only files, pages and links that this chat has read or got count, because models make up others.
  - **The line in the index** (`withEntry`) goes below the heading of its topic, in the form of the lines there: a list item or a row of the table. A new topic gets a heading at the end. No other character of the file changes.
- **Where it goes:** into `inbox/`, as a note with the date in its name, until the header of `BRAIN.md` has `learn: wiki`. Chats don't look into `inbox/`, and the card, the chat and the answer to the model say so. Later chats hear how many notes wait there, a number without names. So the model says that the page can still be in the inbox, and not that there is none. The search could look there too. But then every chat would get what nobody has read yet, and a file of any kind can lie in there.
- **Rules:** AutomCode knows what a page needs only where its own rules are. So a brain whose `BRAIN.md` doesn't have them, or with a `CLAUDE.md` or `AGENTS.md` next to it, only gets notes in `inbox/`. What the user has added to `BRAIN.md`, wherever it stands, goes into the request, up to 1,500 characters (`rulesOf`). A server outside the network only gets it when the whole file has no tag of local notes.
- **A page like it in the same brain** goes back to the model once, with its text. If the model then takes the same title, the new text goes to the end of that page, below a heading with the date. Small models like to write the page once more and to go on below it. So what the end of the page and the beginning of the text have in common isn't added twice, and the rest goes on there without a heading (`commonPart`). Everything else counts as new, because the same words can be about something else in another part of the page. If the page stands in `wiki/` and the brain only gets notes, it becomes a note that links to the page. With another title it gets a page of its own. Two titles are alike when they share more than half of the words of the shorter one (`likeness`). Nothing that stands in a page changes, so no `/learn` can lose anything. In `inbox/`, only a note that `/learn` has written goes back, because `read_file` would ask about any other.
- **One card,** in Auto too, with all of the page and with what else happens: the line in the index, the tag, masked values. Switching Auto on doesn't answer it. After the answer the turn ends, and a second page in the same reply isn't saved.
- **After the card** code looks again. The brain has to be in reach, an index with unsaved changes is saved first, and the line goes into the index as it is by then. If that fails, the index gets its old text back, and the page goes too, because no chat would find it.
- **Private notes:** when the chat can hold local notes, the page gets the tag of its brain, and so does a new topic in the index. A brain without such a tag isn't offered, and if no other is on, nothing is saved. A model outside the network doesn't hear of a local page that is like the new one. It only hears that the name of the file is taken, when it is the same.
- **A wish afterwards:** the tool is gone when the turn ends, so its last result tells the model what the user can send, such as `/learn` with what should be different. Without that, models offered to save the page in Ask.
- **When the model saves nothing,** it is asked once more, unless it says "Nothing to save". If there is still no page, the chat says so, because small models say that they have saved it.

**Notes that stay in the network** (`gate.ts`)
- **`local-only`** in `BRAIN.md` names one or more tags, such as `private`. A note with such a tag, in its frontmatter or as `#private` in its text, never goes to a server outside the user's network. This PC and the hosts that section 7 counts as LAN are inside. The keys `tags` and `local-only` count in every way to write them in YAML, JSON and TOML (`keyIn` in `brain.ts`).
- **One gate.** Everything that goes from a brain to a model passes `BrainGate`: the Main Brain, the lines in front of a message, the index of a brain that it names, what `/learn` says about the brains, `read_file`, `list_files`, `search_code`, the tools that change a file, pinned files and the tree of a folder. So the tag also holds for a brain in the focus.
- **What a model outside gets:** neither the text of such a note nor its name, also when the note isn't in `wiki/`. For that, `visible` reads the Markdown files that a listing has from the other folders of a brain. The listing says that such notes are missing (`held`), or the model tells the user that there is none. In the index, a mark stands in place of its line and of what is indented below it, and no tool overwrites these lines (section 13). A topic with nothing but such notes isn't named. The log stays in the network as a whole, and so does the folder `.obsidian`: it names the notes that were opened last.
- **The index can have the tag too:** on a line, on a heading for its whole section, or in the frontmatter for all of it.
- **Every connected brain counts,** also one that is switched off, because its folder can be in the focus. Of a brain inside another one, the tags of both count.
- **When in doubt, it stays:** a file that can't be read (`readNoteText` knows the same encodings as `read_file`, so the tag of a note in UTF-16 counts), a line of the index that names a page that isn't there, and everything in a brain whose `BRAIN.md` can't be used, because nobody knows its tags.
- **Commands and scripts** can print a note in more ways than a check can see. So they ask, in Auto too, when they run in or around a brain with such a tag or name a place there. The same goes for one that names the transcript or handoff of a chat with such notes (`heldInFile`), because the user can keep those in the project. The card says why. What counts is where a word leads on the disk (`placeOfWord`, as in rule 6 of section 12).
- **The user sees** how many pages stayed in the network, and which. The transcript has only the number, because the next chat that gets it can be with a server outside.
- **A chat can hold such notes,** or a listing with their names, because its model is in the network. AutomCode keeps a list of them, also in the saved chat (section 16). Before that chat goes to a server outside, a card names them and asks, once for each server. A model for summaries that is outside isn't used for it. Its diagnostic file has no texts ([HISTORY.md](HISTORY.md#the-diagnostic-mode-0120)).
- **A transcript or a handoff** of such a chat names the notes in a line at its top (`heldLine`), and whoever goes on with it brings them along (`heldIn`). Pinned or attached, it gets the same card before it goes to a server outside, also in a chat that has had a yes, if it brings other notes. When a model outside opens one itself, it hears that the file stays in the network. This works without any brain, because the file can come from another PC.
- **Masking** (section 15) applies to brains as to every other file.

**Why:** the model finds pages in two ways. The search leads to a page that uses the words of the message, before the first reply and without a request. The Main Brain leads to one that doesn't, such as notes in another language. [HISTORY.md](HISTORY.md#second-brains-090) has the measurements.

### 14.3 Folders on a network server (`context/share.ts`, `ui/share.ts`)
A second brain or the second skills folder can be on a NAS or a file server, such as `\\nas\notes\homelab`. Two things are different there.

**VS Code blocks the server** until the user allows it. Windows signs in to a server as soon as a program opens a path there, and [a hostile server can use that](https://www.github.com/microsoft/vscode/security/advisories/GHSA-mmfh-4pv3-39hr). So the Node.js in VS Code throws `ERR_UNC_HOST_NOT_ALLOWED` for each file there, and `existsSync` just says no. Each process of VS Code has the list of allowed servers in `process.uncHostAllowlist`. It is filled from the user setting `security.allowedUNCHosts`, but only when VS Code starts.
- **AutomCode asks** (`canReach`) when the user adds such a brain, clicks one in the list, or opens a file there. A yes adds the server to that setting. It is the only setting of VS Code itself that AutomCode writes, and the question says that it counts for all extensions. A message never asks: it goes on without the brain and says why.
- **AutomCode can use the server at once.** `useAllowedServers` puts the servers of the user setting on the list of its own process, at the start and after each change. Without the first, they would be blocked again after a window reload.
- **Editors can't,** because they get their files from another process. `showFile`, which opens every file that the user clicks, then says that VS Code needs a restart.
- **The model gets no way in.** A network path that it names is refused, unless the project itself is on one (section 14) or it leads into a brain that is on. That one means the same as `brains/<name>/`, with the same rules and cards (`onShare` in `brains/gate.ts`). Only its spelling counts, and the file is opened by the path that the settings have. So every other address is refused before anything looks for it, also another name of the same server.

**The server can be out of reach.** Windows then takes up to 32 s to give up, and until then each call holds one of the four threads that Node.js has for files.
- **One look before anything is read** (`outOfReach`), for each brain, with each message and before each step of the model (`look` in `brains/gate.ts`). A server has three seconds to answer, and one second while it stays away. If it goes away during a reply, its brains count as ones that can't be used until the next message, so only one step waits. The look goes on in the background, and whoever needs that server meanwhile joins it (`readOnce`), so it holds one thread at most. On macOS and Linux, a share is a folder like any other, such as `/Volumes/notes`. There, brains in the same folder share one look, and the others don't wait for it.
- **A command or a script that names a place there asks,** and nothing else looks at that place. The checks look at files at once (`realpathSync`), and such a look would stop all extensions of the window until Windows gives up. Whether private notes are near is then judged by the name. Before that, two places are asked at a time (`placesAway`), and after two that don't answer, the rest counts as out of reach. On macOS and Linux each folder counts as a place of its own there, because nobody knows which of them are shares.
- **A missing folder isn't out of reach:** its server has answered. So a deleted file and a server that is off get different messages.
- **What was read of the brain before still counts:** no page is offered, but its local notes stay local. A brain that was never read counts as local as a whole (section 14.2).
- **A second skills folder** has its own limit of a second. AutomCode's own one is on this PC, so it is waited for ([HISTORY.md](HISTORY.md#where-the-skills-are-0100)).

### 14.4 Attached files (`context/attached.ts`, `context/kinds.ts`)
Any file can go with a message: a screenshot from the clipboard, a log, a PDF. The model gets what AutomCode can read of it, and opens it again later by its name. An attached file says nothing about where the chat works. It isn't a pin either: the text of a pinned file is in the system prompt of every message (section 14).

**Ways in**
- **Ctrl+V** in the chat takes pictures and files from the clipboard. If the clipboard also holds text, as with the cells of a spreadsheet, the text goes into the field instead. The names of the files, which macOS adds, don't count.
- **The paper clip** in the text field, and "AutomCode: Attach Files…", open a dialog.
- **A drop on the chat** from the file manager.
- **All that pins** (section 14), such as a drop on the Focus view and "Add to Chat", attaches a file that isn't plain text.
- **Limits:** 10 files for each message, and 20 MB for each file. The chat names each file that can't go with the message, with the reason.

**What the model gets** depends on what the file holds (`kindOf`), because a name can be wrong or say nothing. No type is refused:

| The file holds | In the message |
|---|---|
| Text in UTF-8, UTF-16 or Windows-1252 | The text, masked (section 15) |
| A picture | The picture, if the model sees pictures, else its name, type and size |
| A PDF, or a Word, Excel or PowerPoint file | Its text, masked too (section 14.5). The model first writes down the pages of a scan (section 14.6) |
| Text, under a name of section 15, such as `.env` | Its name. `read_file` opens it after a card, like every such file |
| Anything else, such as a ZIP | Its name, type and size. In Build and Diag also its path, so that the model can suggest a script that opens it, with the same checks as for every script (section 12) |

- **The texts of a message share half the context.** Short ones go in whole. Of a longer one, the model gets the start, up to the end of a line, and is told how to go on: `read_file` from the next line, or `search_code` with this path. In Build and Diag it hears the path of such a file too, because only a script can add up a long table.
- **What a file holds is data.** A line above the files says so. Each one is in a block, `<attached path="attached/backup.log">`, and a file that holds such a tag can't end its block with it.
- **The user knows before sending** when the model won't get all of a file (`filesNote`). The note above the composer names the files that can't be read, what is missing in the text of a document, the pages that are scans, the files that may hold secrets, the pictures for a model that sees none, and the pictures that would get too small to read. It is made for each mode, because each can have its own model.
- **Retry** reads the files again, because another model may see, or have more room. In another mode, or after an Undo, a line behind what the chat has so far tells the model of it, as the next message would.

**Pictures**
- **Whether the model sees** is known from Ollama, LM Studio and llama.cpp (section 8). Any other server simply gets the picture. If it refuses the request, AutomCode asks again without the picture and shows the server's answer.
  - **When the answer says that the model can't see** (`isNoPicturesError`), no later message has a picture.
  - **Any other answer can have many reasons,** so the next picture goes to the server again. The refused one doesn't, unless the user attaches it again, and the model hears that the server doesn't take it.
  - **After a second refused picture** the model counts as one that sees none (`judgeRefusal`), if it has never seen one and its server doesn't say that it can. That needs two different pictures, each alone in its request, and the same request without the picture has to work. One that was too large (HTTP 413) doesn't count.
  - **Several pictures at once** can be too many for a server, so the last one gets a try of its own first.
  - **Find LLM Server** forgets all of this.
- **The chat page converts them** (`webview/pictures.ts`): Node.js can't open a picture, but a browser can, such as PNG, JPEG, GIF, WebP, BMP, ICO and AVIF. The model gets a PNG, or a JPEG where the PNG would be too large. TIFF and HEIC stay unread, and an SVG is text. A PNG or JPEG that is small enough goes out as it is, also while the chat isn't in view.
- **The size:** at most 2,000 pixels on a side, and 700 KB, so that a request stays below the 1 MB that many proxies in front of a server allow. The pictures of a turn take at most half the context, counted as one token for 28×28 pixels. When too little is left of a screenshot, because the context is small or the picture very long, a model can't read the text and makes something up ([HISTORY.md](HISTORY.md#attached-files-0120)). So the note says it before the picture is sent (`tooSmallToRead`).
- **Sent for one turn.** The picture goes along with each request of the turn it came with. After that, only its name and type stay in the message. When the model needs it again, it calls `read_file` and sees the picture with its next request (section 9). Without tools it can't do that, so there it goes on seeing the pictures of the latest three requests.
- **Nothing can be masked in a picture.** So a server outside the user's network gets one only after a card, once for each server and chat. Stop there ends the turn.

**Where they stay** (section 16)
- **A file stays with the project,** in `projects/<project>/attached`, for all its chats. **A pasted picture stays with its chat,** in a folder next to it, and goes when the user deletes the chat.
- **A file of the project itself or of a second brain** stays where it is, and the message names it by its path there.
- **The same file again** stays one file. Another one with its name gets `-2`, as in `report-2.pdf`. Files with the same content and different names are different files, in the message field too. Only a picture from the clipboard goes by its content there, because it has no name.
- **Paths** start with `attached/` (`context/place.ts`), in every mode. Reading there needs no card. A change always asks, because the folder is AutomCode's own (section 12). What the project has in a folder of that name comes first.

**Finding them again**
- **The system prompt lists them** (`attachedIndex`), the latest first, in at most a tenth of the context: `- attached/error.png (PNG picture, 1920×1080, 2026-12-26), attached with: "Why does the login fail?"`. The words of the message are in there because a name such as `picture-1.png` says nothing.
- **A server outside the network gets the list without the words of other chats,** because they can come from one with a model on this PC. The name, the type and the date stay, so that the model can open a file when the user asks for it.
- **Code writes this list,** from the folders and the notes in `attached.json` next to them. A file without a note is listed too. When AutomCode's copy of a file goes, its note goes with it, because the note has words from the user's message. The notes of files that were deleted by hand go the next time (`noteFiles`). There is no request, no embeddings, and nothing to build again.
- **It stays the same during a chat,** as long as the model stays in the network or outside, because a local server reads the whole chat again when the system prompt changes. The files of the chat itself are named in their messages.
- **In a long file,** `search_code` finds the words, and `read_file` reads on from there.
- **The Focus view has the same list.** A click opens a file. The buttons put it into the next message again, or move AutomCode's copy to the recycle bin.

### 14.5 PDF and Office files (`documents/`)
The model gets the text of a PDF, Word, Excel or PowerPoint file. Plain code makes it, without a model. That goes for attached files, and for `read_file` and `search_code` on files in the project and in the second brains.

**How a document is read**
- **In a thread of its own** (`reader.ts` starts `worker.ts`), one document after the other, so that a large or damaged one can't hold up VS Code. The thread has no network functions (section 7) and none of the system's environment variables, where keys can be. It ends after 60 seconds, or when it needs more than 1.5 GB of memory.
- **Once.** The texts of the latest documents stay in memory, up to 20 million characters, each under the hash of its file. Nothing of them is written to disk.
- **While the user is still writing** (`readAhead`). The file above the text field then says "48 pages", and the note what the model won't get.
- **With limits:** 5 million characters or 45 seconds for a document, a million cells for a sheet, 300 MB for what a ZIP unpacks to. The text says what is left out.

**What the text looks like**

| File | Its text |
|---|---|
| PDF | `[Page 4 of 48]` above each page. The values in a form stand where their fields are, and the comments below the page. |
| Word | Headings with `#`, and the numbers of headings and lists, which aren't in the file: code counts them as Word does. Footnotes and comments stand where they belong, headers and footers at the end. Of tracked changes, the text has the latest state. |
| Excel | `[Sheet "Costs"]`, a line with the letters of the columns, and each row with its number. What the user doesn't see in Excel is marked: `[Sheet "Costs", hidden]`, `C (hidden)` in the line of the columns, and `12 (hidden)` in front of a row, also of one that a filter hides. Amounts, percentages and times look as in the sheet, but without separators for thousands, and dates always as `2027-02-01`. A formula is there only when the file has no result for it. |
| PowerPoint | `[Slide 3 of 12]`, the title as a heading, then the texts from top to bottom, and the notes for the speaker. |

- **A table** has a line for each row and ` | ` between its cells. The lines of a cell have ` / ` between them, except in a long row, as in a table that only holds a page together. That takes fewer tokens than Markdown or HTML ([RESEARCH.md](RESEARCH.md), section 14). A heading over several columns stands above each of them, so that every value has its headings.
- **The number of a cell** (`excel.ts`): the file holds 1234567, and only its format says that the sheet shows `1'235 TCHF`. Code reads the format with all its parts: the commas behind the last digit, each of which divides by a thousand, the part for negative numbers, conditions such as `[>=1000000]`, and the places of a number such as `00123` or `044 123 45 67`. A separator for thousands stays out, also when it is a text in the format, as in `# ##0`: Excel then shows `1234 567`, which a model could take for two numbers. So the model gets the amount that the user sees. Fractions, powers of ten and formats that hide a number are the exceptions: there it gets the plain number.
- **The lines of a PDF** (`layout.ts`): a PDF only says which letters stand where. The labels of an invoice can come first in the file, and all their values later. So what stands at the same height is a line, with ` | ` at each wide gap. Where longer texts stand side by side, as in columns, the order of the file counts. Text that runs up, down or from right to left is turned first, and a word divided at the end of a line is put together again.
- **Pictures** in a Word document or a presentation are `[Picture: …]` with their description, if they have one.

**What the model does with it**
- **In the message** a line above the text says what it is, and what is missing: "PDF document, 48 pages. This is its text, without pictures and layout. Page 12 has no text."
- **Each part says where it is from.** `search_code` names the page, slide, sheet or heading of a hit. What `read_file` returns begins with it, and in a sheet with the letters of the columns and the first row, or nobody knows what the numbers are.
- **Without a path, `search_code` leaves out the documents of a project,** because reading all of them can take minutes. When it finds nothing, it names them.
- **It can't change a document.** The text isn't what is in the file, so `replace_in_file` and `write_file` refuse one.

**What can't be read:** a file with a password, a damaged one, OpenDocument, and the formats of old Office versions (`.doc`, `.xls`, `.ppt`). The user hears it before sending, with the reason, and the model gets only the name. Where the reader itself fails at something that it should know, the problem log gets the place in the code ([HISTORY.md](HISTORY.md#the-problem-log-0100)).

### 14.6 Scans (`documents/scan.ts`, `context/scans.ts`)
The pages of a scan are pictures, so there is no text to take out. A model that sees pictures writes down once what is on each page. From then on that is the text of the page: every chat of the project can read and search it, with any model.

**Which pages these are** (`documents/pdf.ts`)
- A page with fewer than 100 letters counts as a scan when pictures cover at least a tenth of it. So the line that a fax prints on top doesn't matter, and the title page of a book isn't one.
- To know that, the thread opens the pictures. After three such pages in a row, or five seconds in one file, it takes the next page like that for a scan without a look.

**When they are read**
- **In an attached file,** before the answer. A row in the chat shows how many pages are read, and the time that is left. **Answer now** goes on with the pages that are there by then, and this turn reads no more of them. The button takes one click, like those on a card.
- **In any other file,** such as one of the project or of a second brain, `read_file` has the pages read in the part that it opens, until that part is full.
- **One page for each request,** and its text is stored at once, so **Stop** loses nothing. The model gets no tools for it and nothing of the chat, and its reasoning is switched off where the server allows that.

**The picture of a page**
- **PDF.js takes the pictures out of the file** (`images.ts`), and `scan.ts` puts them together as the page shows them: turned, in strips, with masks, and without the layers that are switched off. A canvas could do that too, but in Node.js it is a library of its own for each system and processor.
- **In grey, with white paper and black ink,** and at most as large as any other picture (section 14.4). Color made nothing better, and takes more room.
- **An empty page** isn't sent.

**How the text is checked** (`readPage`). A model that can't read a picture makes something up and doesn't say so. The checks need no knowledge of the model, so they are the same for all:
1. **A number stands below each picture,** and the model has to write it down as well. If it is missing, the model hasn't seen the picture, or the server has made it too small.
2. **A part of the page is read twice.** The eighth of the page with the most text goes out first, as a picture of its own. At least 30 % of what the model reads there has to be in the text of the page.
3. **If that fails, the page goes out in two halves,** which show small print larger. Their text has to fit the first reading too, or the page counts as not read.
4. **A reply that repeats itself** without an end is cut off, after 2,000 characters already: a page has no board of a game.

- **What doesn't pass isn't kept.** In its place, the text says that the page couldn't be read. The next message can try again.
- **After three pages in a row that can't be read,** or when the model doesn't see the first one at all, AutomCode asks it for no more in this turn, and the row says why.

**Where the text stays**
- **In one file for each document,** `projects/<project>/scans/<name>-<id>.txt`. The `<id>` comes from what the document holds. So its text is found under every name, and when it is attached again.
- **The user can correct it.** A button in the row opens the file, and AutomCode reads it anew each time. A page that is deleted there is read again.
- **It goes with the copy:** the button that moves AutomCode's copy of a file to the recycle bin moves this text too.

**What the model is told**
- The mark of such a page is `[Page 3 of 12, read from a picture: may have mistakes]`.
- Pages that aren't read yet are named, and how `read_file` gets at them. A model that sees no pictures hears that instead, so that it can say so.

**What else holds for the pages**
- **A server outside the user's network** gets them only after the card for pictures (section 14.4), once for each server and chat.
- **Secrets** are masked in the text, as in any other. In the picture they can't be.
- **In a second brain,** a page is a picture until it is read, so a tag in it can't keep it at home (section 14.2). Once its text is there, it counts.

## 15. Secret protection (`secrets/`)
- **Sensitive files by name.** There is one list, `SECRET_FILES` in `files.ts`. Git gets the same one (`secretFilesForGit`, section 12).
  - `.env*`, except names that end in `.example`, `.sample`, `.template` or `.dist`.
  - `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*key*.p8` (a game for PICO-8 is a `.p8` too), `*.kdbx`, `*.keystore`, `*.jks`, `*.ppk`, and `id_rsa*`, `id_ed25519*`, `id_ecdsa*`, `id_dsa*`.
  - `credentials`, `credentials*.json`, `credentials.toml`, `secret.*`, `secrets.*`, `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials`, `.pypirc`, `.my.cnf`, `.dockercfg`, `.aws/credentials`, `.aws/config`, `.kube/config` and `.docker/config.json`.
  - `*htpasswd`, `.vault?pass*` and `*vault?pass*.txt` (Ansible), `.vault-token` and `rclone.conf`.
  - `wp-config.php` (WordPress) and `*.tfstate*` (Terraform): some of the secrets in them have a form that the content rules don't know.
  - On Windows also `_netrc` and `pgpass.conf`, as `.netrc` and `.pgpass` are called there, and `unattend.xml` and `autounattend.xml`, the answers for the setup of a PC with its first passwords.
  - AutomCode's own copies for Undo, `.automcode/cache/checkpoints/` (section 13).
- **The name Windows opens (Phase 5):** a name also counts without a trailing dot or space and without a `:stream`, so `key.pem.` and `.env::$DATA` are sensitive. Reads, edits, deletes and a search in one named file check the real name on disk too, so an 8.3 short name or a link gets the same card. The walker for listings and searches never follows links, and `readdir` gives long names.
- **Reading a sensitive file:** a card asks "Share .env with the model?" with "Share" and "Skip". Values that look like secrets are masked either way. "Skip" tells the model that you chose not to share the file.
- **Writing, deleting or naming one:** edits and deletes of sensitive files always get a card, even in Auto, and a command that names one is never safe (section 12).
- **Pictures can't be masked.** A server outside the user's network gets one only after a card (section 14.4).
- **Content rules** (`RULES` in `filter.ts`, each with an example) apply to everything the model reads, and to transcripts, handoffs and saved chats. What the user types goes to the model as it is.
  - **Secrets with a shape of their own:** private keys, also those of age and OpenVPN, in base64, or when the start or the end is cut off. The tokens of AWS, GitHub, GitLab, OpenAI, Anthropic, Google, Slack, Discord, Stripe, npm, PyPI, Vault, Hugging Face and some others, and JWTs. A login in an address, in `Authorization:` or behind `curl -u`, and the hash of a password behind its user. In an address, a user without a password is masked too when the name has 20 characters or more and a digit: that is a token, and `git remote -v` shows it.
  - **Names:** a name is secret when it ends in a secret word (`SECRET_WORD`), such as `apiKey`, `DB_PASS` or `API_KEYS[0]`. So `token_type` and `pass_threshold` are not. The words of German, French and Spanish count too: `Kennwort`, `mot de passe`, `contraseña`. At the beginning of a line, `_KEY` at the end is enough. The short `PW` counts only when the value looks like a secret, because `pw = hash(x)` is code.
  - **Behind a sign** (`password: x`, `'password' => 'x'`, `KEY=x`), any value is masked that is no code, type or fill-in (`isCode`, `harmless`), also a plain word. A name with dots is code (`config.token`), unless one part of it is long and has digits between its letters, as in the tokens of Vault. It may hold any character: in quotes it goes up to its own closing quote, and in `KEY=value` to the end of the line. A `# comment` stays.
  - **Without a sign** (`--password x`, a cell of a table, a sentence), ordinary text looks the same. So the value has to look like a secret, with a digit or a special character in it, and not be a path, a name such as `AUTH0_CLIENT_SECRET`, a number behind `token` (`looksSecret`), or what many tables have: a date, an amount, a version, a column such as `varchar(255)` (`ORDINARY`). In quotes (`--password "x"`, `WITH PASSWORD 'x'`), any value is masked there too.
  - **Name and value apart:** the name can stand in the field above or below (`- name: DB_PASSWORD` and `value: …`), or be the title of a column. In the tables that AutomCode makes of Excel, Word, PDF and web pages (`maskCells`), it can also stand in the next filled cell on the left, with a value for each stage behind it, or in the cell itself (`SAP | Passwort: x`). The titles there count until a text of its own ends the table. A row with a name adds a title and takes none away, because it can also be a remark (`no password`), a heading with a date beside it or the first row of another table. The price: when a table without passwords follows on the same sheet, its serial numbers can be masked.
  - **Strong values** (`isStrong`) have eight characters and among them a small letter, a capital, a digit and a sign. They are masked below such a title whatever sign they begin with, also among other words (`anna, x (old)`), and in a sentence behind `Passwort`. A longer name (`Passwort Admin`) or a task (`Reset password`) counts only with such a value or one that comes close, because `Password policy | ISO-27001` and `Reset password | KB0010234` are no secrets. Below `Tokens`, a short value is a limit or a price (`8k/min`).
  - **What a tool adds** doesn't matter: `app.yaml:12:`, the author in `git blame`, the marks of a diff or the sign of a comment (`FRONT`). A name can stand on the line above its value. So lines with such a front are looked at without it first, and a diff once as its old file and once as its new one (`maskBehind`).
  - **Codes for colours in a log** don't matter either. The model then gets the text without them, and an edit leaves them in the file.
  - **A file is masked as a whole,** before `read_file` takes its part and `search_code` looks in it. The name can stand above the part, and a query can't probe a secret.
- **Code stays readable.** A comparison, a call, a type, an SQL parameter or a variable named for what it holds (`password = req.body.password`) is no secret. What the model can do with a masked line is limited (section 13), so a rule that hits ordinary code does harm. Before a rule changes, compare both versions on a lot of public code and read each line that differs, [as was done for 0.19.0](HISTORY.md#masking-measured-on-public-code-0190).
- **Masked first, changed later:** what a cut leaves of a secret looks like none, and many rules match from the start of a line. So a text is masked before it is cut, put on one line (`maskedLine`) or gets something in front: a title, an error, a quote in a handoff, the `path:line:` of a search hit. Of an output that is too long, the end is kept, and it starts with a whole line.
- **Not every secret is found.** One without a name and without a shape of its own looks like any other text. So does one whose name isn't in the output of a command: a single row of a CSV file, or the same file with titles that the command made up. In a table with one column, a value below its name isn't found either, and neither is a password without a digit or a sign in a table, one with blanks in it, or a value below its name in the diff of a merge (`@@@`). A PDF has no cells, so where one is empty, the password can stand below another title and stay readable. A first row with a sign of code in it (`Name=`, `Since: May`) has no titles, and in Word a title of two lines above two columns counts for the first one only.
- **Masking:** the key or prefix is kept and the value is replaced, for example `API_KEY=«masked»` or `ghp_«masked»`.
- **Visibility:** the tool row shows "2 secrets masked". Transcripts and the output files of Diag scripts are always masked, with no exception. The cards of commands and scripts, and what their rows open to, show them as they are, because the user approves exactly what runs. The title of a row is masked.

## 16. AutomCode's folder, transcripts and handoff
**One folder for everything** (`home.ts`): `%LOCALAPPDATA%\.automcode`, and `~/.local/share/.automcode` on macOS and Linux.
```text
.automcode/
├─ skills/                    for all projects (HISTORY.md, "One folder, with the modes and default skills in it")
│  ├─ <mode>/SKILL.md         the instructions of ask, plan, build and diag
│  ├─ <skill>/SKILL.md        the default skills and the user's own
│  └─ .defaults.json          hashes of the default files as AutomCode wrote them
├─ api/templates.json         the known APIs (section 8), and older versions of the file with their date
├─ projects/
│  └─ <name>-<id>/            one per project: the name of its folder, and 6 hex digits from its path
│     ├─ attached/            the files the user attached (section 14.4)
│     ├─ attached.json        when, with which words, and what each of them is
│     ├─ scans/               the text of scanned pages, in a file for each document (section 14.6)
│     ├─ chats/               a file for each chat, and a folder for the pictures pasted into it
│     ├─ transcripts/
│     └─ handoff/
└─ cache/                     can be deleted at any time
   ├─ scripts/<chat id>/      Diag's scripts and their output (section 11)
   ├─ checkpoints/<chat id>/  the copies for Undo, of the 20 latest chats (section 13)
   ├─ logs/                   problems.log, AutomCode's own problems, and chat-<chat id>.md (HISTORY.md, "The diagnostic mode")
   └─ gitattributes           the names of section 15 for Git (section 12), written again when it is missing
```
- **Where something new goes:** into `cache/<kind>` when it can be deleted at any time, into `projects/<project>/<kind>` when it belongs to a project, and else into a folder of its own next to `skills`.
- **Cleanup:** each time AutomCode starts, it deletes what is in `cache/` and older than `cache.keep` says, two weeks by default. Two windows can do that at the same moment (`deleteOld`). When that setting can't be read, it deletes nothing. What is in `projects/` belongs to the user: AutomCode never deletes any of it by itself.
- **Projects** with the same name don't share a folder, because of the digits. A project that is moved starts a new one. A window without a folder uses `projects/no-project`.
- **Nothing is written into a project,** trusted or not, except what the user asks for. Outside Windows, new folders are open to the user only.
- **Not in there:** settings and API keys, which VS Code keeps, and the log in the output channel.
- **From before:** before 0.7.0, transcripts were in `.automcode/` of the project, checkpoints in VS Code's storage and scripts in the temp folder. AutomCode leaves the first alone and cleans up the other two on activation by the same rules as the cache.

**Transcripts and handoff documents**
- **When:** a chat's first message starts its transcript. Slash commands don't count, so an empty chat has none. Notes of `/remember` from before that message are in the transcript once it starts.
- **Location** (`transcript/location.ts`), first match wins, fixed for the chat at its first message:
  1. `automcode.transcripts.folder`, if set: an absolute path, or one that starts with `~`. It is machine-scoped, so a workspace can't send transcripts elsewhere.
  2. The folder of the project in AutomCode's own. That is the first workspace folder the chat works in (section 14), else the first one that is open: the history of a window lists only the chats of its own folders.

  If the folder from the settings can't be written, the transcript goes to the second place and the log says so.
- **Names** (`transcript/slug.ts`):
  - Transcripts: `transcripts/YYYY-MM-DD_HHmm_<slug>.md`, in local time.
  - Handoff documents: `handoff/YYYY-MM-DD_HHmm_<slug>-handoff.md`, under the same folder as the transcript.
  - A taken name gets `-2`, `-3` and so on. Files are created exclusively, so two windows never write to the same one.
- **Slug**, built from the first prompt:
  1. Mask secrets, so a pasted key never ends up in a file name.
  2. Lower-case it, transliterate `ä→ae ö→oe ü→ue ß→ss` (and `æ œ ø ł đ ð þ`), and strip other diacritics.
  3. Turn everything that isn't an ASCII letter or digit into `-`.
  4. Keep at most 5 words and 40 characters. The fallback is `session`.
- **Writing** (`transcript/writer.ts`): the whole file is rendered again from the chat and rewritten after each step, into a temporary file next to it and then renamed (written in place if the rename fails). Bursts such as a streaming reply are collected for 400 ms. It is also written at the end of each turn, before a new chat, before a handoff or Open Transcript, and when VS Code shuts down. The whole text is masked before it is written.
- **What a chat keeps for it** (`transcript/record.ts`), next to the thread items: when each item appeared, your decision on every card (changes, deletes, commands, scripts, access, shared files, questions, plan and pause cards, Undo), problems, the size of each proposed change, its checkpoint number, and whether Auto applied it. A script that ran without a card is marked "ran in Auto".
- **Format:**
  ```markdown
  # AutomCode session · 2026-12-23 14:30 · fix-login-redirect
  Focus: src/auth/ · Model: qwen3.5:9b · Endpoint: Local (127.0.0.1:11434) · Started in: Plan

  _Written by AutomCode as the chat goes on. Values that look like secrets are masked._

  ## Conversation

  ### 14:30 · You · Plan

  Fix the login redirect after sign-in.

  ### 14:31 · AutomCode

  The redirect target is read before the session is stored…

  - Plan card: Build this plan

  ### 14:32 · You · Build

  Build the plan above.

  ### 14:32 · AutomCode

  - Read src/auth/login.ts · 142 lines
  - Edit src/auth/login.ts · +12 −4 · Applied (checkpoint 1)
  - Edit src/auth/routes.ts · failed
  - Run npm test · exit 0

  > Compacted the context: everything before the latest two requests is now a summary (≈6.1k → ≈1.9k tokens). The chat and the transcript keep it all.
  >
  > - The user wants the redirect to happen after the session is stored.

  ## Decisions

  - 14:32 Plan → Build this plan
  - 14:33 Change src/auth/login.ts (+12 −4) → Apply
  - 14:35 Question "Keep the old route?" → No (recommended)

  ## Changes

  | File | Change | Status | Checkpoint |
  |---|---|---|---|
  | src/auth/login.ts | +12 −4 | Applied | 1 |

  ## Errors

  - 14:33 Edit src/auth/routes.ts: The search text wasn't found in src/auth/routes.ts.
  ```
  - **With private notes in the chat,** a second line at the top names them (section 14.2).
  - **Replies** name their model when their mode has its own (`### 14:31 · AutomCode · big-planner:32b on gpu`), and say when they were stopped or failed. The next step that a reply suggested stands below it. Thinking is left out, and a code block cut off mid-reply is closed.
  - **Attached files** stand below their message, with the name and what they are: `_Attached:_ error.png (PNG picture, 1920×1080)`. In a handoff they are among the key files. What they hold isn't in there.
  - **Notices** are plain text in the chat. The transcript is Markdown, so it escapes them there, such as the backslashes of a path. Their secrets are masked first, because the filter wouldn't find one with a backslash in it.
  - **Change statuses:** Applied, Applied in Auto, Undone, Rejected (turned down after the diff was shown), Kept (a delete turned down).
- **Handoff** (`transcript/handoff.ts`; the Handoff button, `/handoff` or "AutomCode: Create Handoff"):
  - **Built in code from the record:** the goal (the first request, quoted), the approved plan, the focus and the key files (changed and read), what was done (the Changes table and the commands that ran), the decisions, the open points (the steps of a plan that wasn't built, a request without a complete answer, rejected, kept and undone changes, errors) and numbered next steps. It links the transcript with a relative path.
  - **The one LLM call** writes the "Architecture and approach" paragraph: 3 to 6 sentences, from the conversation only. Its input is masked and fills at most half the context, and never more than 60,000 characters; when longer, it keeps the start and the latest part. It uses the summary model (section 14), has no tools, and shows a progress notice that can be cancelled.
  - **Without an answer** the paragraph is a marked placeholder: "_Not written: the model didn't answer (…). Write it yourself, or create the handoff again once the model answers._"
  - **Afterwards** the document opens, and a message offers [Use as Context].
- **Use as Context** ("AutomCode: Use as Context", also in the editor title bar of files named like a transcript or a handoff): saves the file if it has unsaved changes, starts a new chat and pins the file. The focus stays as it was, because a file is only context (section 14). It waits while a reply runs.
- **Header actions:**
  - **Transcript** opens this chat's transcript as a preview. It is disabled until the file exists.
  - **Handoff** creates the handoff document. It is disabled until the transcript exists, and while a reply runs.
  - Both are hidden while the chat is empty.
- **Welcome view:** offers "Open last transcript" when there is one: the chat before this one, else the newest file in the transcripts folder. "AutomCode: Open Transcript" in an empty chat opens the same file.

**Saved chats** (`chat/saved.ts`; the list is `ui/history.ts`)
- **Where:** `chats/<uuid>.json` in the folder of the project, from the first message on. `automcode.transcripts.folder` doesn't move them, because only AutomCode reads them.
- **Content:** two lines of JSON. The first has the chat's id, the title (the first message, at most 100 characters), the mode and the time of the last change; the list reads no more than that. The second has the chat: the thread, the conversation as the model gets it, the attached files by their paths and with a small picture of each picture, the pins, the projects it worked in, what the transcript needs, the called skills, the scripts that ran, the names of the notes in it that stay in the network (section 14.2) and the ids of the copies for Undo.
- **Later versions** have to open it. `test/fixtures/` has a chat that 0.8.1 itself wrote, and one of 0.9.0 with a private note of a second brain. They never change. If the format does, a chat of that version is added next to them.
- **Writing:** with the same writer as the transcript, but at most every 2 s while a turn runs. Each text is masked by itself: in the JSON as a whole, a rule that takes the rest of a line would take the rest of the chat. Ids and paths stay as they are.
- **The list** (the clock in the header, or "AutomCode: Chat History") has the chats of all workspace folders, the latest first, without the open one. A file that is no chat, or has another version of the format, is left out. The trash can moves a chat to the recycle bin, with the pictures that were pasted into it and its diagnostic file. The transcript and the attached files of the project stay. AutomCode never deletes a chat by itself.
- **Opening** ends the open chat like New chat. The thread, the mode, the pins, Undo and an open plan card are back, and the same transcript goes on. Auto is off, and hosts, links and a server for notes that stay in the network have to be allowed again. There is no Open diff for earlier changes, because both versions of a file are only in memory.
- **A turn that was cut off,** by New chat or because VS Code closed, opens as stopped, with the part of the reply that had arrived. A tool call without a result gets one that says so, because servers refuse a call without.
- **Two windows:** opening a chat gives its file a new name. A window that still has the chat open writes a file of its own again with its next change, so nothing is lost and both are in the list. They share the transcript, which has what was written last.

## 17. Settings (`automcode.*`)
| Setting | Default | Meaning |
|---|---|---|
| `servers` | `[]` | The servers to use, in order: `{url, model?, name?, apiStyle?, contextWindow?, temperature?}` (section 8). Empty = `server.url`, else discovery on loopback |
| `server.url` | `""` | One server, used only while `servers` is empty |
| `server.apiStyle` | `auto` | `auto`, `ollama`, `openai` or `anthropic`, for `server.url` |
| `model` | `""` | The default for every mode: a model name or a server name. Empty = the first server's model (its entry's `model`, else the first local model it lists that can chat) |
| `models` | `{}` | A model name or server name per mode: `ask`, `plan`, `build`, `diag` (section 8); and `summary`, for compaction summaries, the handoff paragraph and comparing notes (section 14). Without `summary`, the model of the chat's latest request does this |
| `hiddenModels` | `[]` | Names of models that no list offers and that AutomCode never chooses by itself (section 8). AutomCode: Manage LLMs fills it |
| `contextWindow` | `32768` | Requested context (sent as `num_ctx` to Ollama), and the size the context line uses unless the server reports one (section 14). A server entry can set its own |
| `temperature` | `0.2` | A server entry can set its own |
| `timeoutSec` | `120` | Idle timeout between stream chunks; the first chunk may take three times as long. Values above 300 change nothing (section 8) |
| `network.allowedHosts` | `[]` | More LAN or remote hosts, e.g. `192.168.1.20:11434`, `llm.example.com`. Configured servers need no entry |
| `location` | `secondarySideBar` | `secondarySideBar` or `primarySideBar`: where the chat and the Focus view live |
| `appearance.theme` | `claude` | `claude` or `vscode` |
| `appearance.font` | `sans` | `sans` or `serif` (assistant prose only) |
| `auto.scope` | `editsAndSafeCommands` | or `edits` |
| `auto.safeCommands` | `["read-only commands"]` | This entry stands for AutomCode's own list (section 12), and every other one for the commands that begin with it |
| `auto.deniedCommands` | see section 12 | Always ask; wins over the allowlist |
| `exec.shell` | `powershell` | `powershell` or `pwsh` |
| `transcripts.folder` | `""` | A fixed folder for transcripts and handoff documents: an absolute path, or one that starts with `~`. Empty = AutomCode's own folder (section 16) |
| `agent.maxIterations` | `25` | Model calls per user turn |
| `suggestNextStep` | `true` | A reply may end with the next step, which the empty text field then shows in gray (section 9) |
| `skills.folder` | `""` | A second folder with skills, one folder per skill, next to AutomCode's own: an absolute path, or one that starts with `~` ([HISTORY.md](HISTORY.md#where-the-skills-are-0100)) |
| `brains` | `{}` | The second brains: each folder, as an absolute path or one that starts with `~`, and whether chats look into it, such as `{"D:/Brains/homelab": true, "//nas/notes/garden": true}` (section 14.2). AutomCode: Second Brains fills it |
| `diagnostics` | `false` | The diagnostic mode: a file for each chat that says what AutomCode did and why ([HISTORY.md](HISTORY.md#the-diagnostic-mode-0120)) |
| `cache.keep` | `2W` | How long `cache/` keeps things: a number and `D`, `W` or `M` for days, weeks or months of 30 days (section 16) |

**Groups** (0.18.0): `package.json` lists the settings in five groups, and VS Code's Settings editor shows each one under its title. The titles are short, because the column with them cuts longer ones. A new setting goes into one of them, and into the table of the same group in GUIDE.md: `docs.test.ts` compares the two. `order` puts the most used ones first, and VS Code sorts the others behind them by name.

**Machine scope:** `servers`, `server.url`, `server.apiStyle`, `hiddenModels`, `network.allowedHosts`, `auto.scope`, `auto.safeCommands`, `auto.deniedCommands`, `exec.shell`, `transcripts.folder`, `skills.folder`, `brains`, `diagnostics` and `cache.keep` are declared with `"scope": "machine"`, so only user settings count. A workspace's `.vscode/settings.json` can't point AutomCode at another server, widen the allowlist, make more commands run by themselves, send the transcripts elsewhere, bring its own skills, open a folder as a second brain or delete what other projects still need. `model` and `models` may differ per workspace, but they can only choose among the servers in the user settings.

**Untrusted workspaces:** AutomCode chats, but the tools stay off until you trust the workspace. When no folder is open or pinned, they are off too, except in Diag, which can still examine this PC (section 11), and in Ask and Plan while a second brain is on, the message names one (section 14.2), or the chat has an attached file that the model may want to read on in (section 14.4).

**Commands:**
- AutomCode: Open Chat
- AutomCode: Move Chat to Secondary Side Bar / Move Chat to Primary Side Bar (also a button in the chat's title bar; the palette shows only the one that applies)
- AutomCode: New Chat
- AutomCode: Chat History (the earlier chats of the project, to go on with one)
- AutomCode: Add to Chat (Explorer, editor tab and editor context menus)
- AutomCode: Pin Files or Folders… / Unpin All (also in the Focus view's title bar). Unpin works on Focus view items: ×, the context menu, or Delete.
- AutomCode: Attach Files… (also the paper clip in the text field and in the Focus view's title bar). Attach to Next Message and Remove Attached File work on the attached files in the Focus view.
- AutomCode: Undo Last Change
- AutomCode: Apply Change / Reject Change (title bar of a pending diff)
- AutomCode: Select Model
- AutomCode: Assign Models to Modes
- AutomCode: Manage LLMs
- AutomCode: Edit API Templates
- AutomCode: Second Brains (connects them, and switches them on or off)
- AutomCode: Find LLM Server
- AutomCode: Add LLM Server
- AutomCode: Set API Key / Clear API Key
- AutomCode: Open Transcript (this chat's; the last one while the chat is empty)
- AutomCode: Create Handoff
- AutomCode: Compact Context
- AutomCode: Use as Context (also in the editor title bar of a transcript or handoff document)
- AutomCode: Report a Problem (also in the editor title bar of the problem log)

**Slash commands in the composer:** the modes `/ask`, `/plan`, `/build` and `/diag`, and the commands `/brains`, `/compact`, `/handoff`, `/learn`, `/new`, `/remember`, `/skills` and `/undo`. Typing `/` into the empty composer lists them with the skills ([HISTORY.md](HISTORY.md#modes-and-skills-in-one-menu-070)): the arrow keys choose, Enter switches the mode, runs a command or puts a skill's name or `/remember` into the field, Tab completes and Escape closes the list. A text behind a mode's name is sent in that mode, as if its button had been clicked first. Only `/remember` (section 14) and `/learn` (section 14.2) take a text. A mode's name alone and the commands work without a model, and are never sent to it or written to the transcript as a message. A skill and `/learn` need a model, and their message goes there as typed. `src/shared/slash.ts` decides for both sides what a text that starts with `/` is.

## 18. Webview
- **CSP:** `default-src 'none'; script-src 'nonce-<random>'; style-src ${webview.cspSource}; font-src 'none'`
  - There is no `connect-src` and no `img-src`, so the webview can't reach any network or load an image. Attached pictures are drawn on a canvas, from bytes that are in the page already.
  - Styles come only from bundled CSS files. Dynamic values are set through CSSOM (`el.style.setProperty`), which CSP allows.
  - The script has `crossorigin="anonymous"`. It comes from another origin than the page, and without this the browser hides the text and the lines of its errors from the page ([the problem log](HISTORY.md#the-problem-log-0100)).
- **Local resources:** `localResourceRoots` = `[dist]`. Assets are local only: no CDN, no web fonts, no remote images.
- **State:**
  - **Persistence:** `vscode.setState` keeps only the mode and the draft. `retainContextWhenHidden` is not used.
  - **Source of truth:** the extension host holds the session: the thread, the pins, the files for the next message, Auto and every open card. On `ready` it sends a full snapshot to the view that asked, so hiding, showing or moving the view loses nothing.
  - **Two chat views:** one provider serves `automcode.chat` (Primary Side Bar) and `automcode.chatSecondary` (Secondary Side Bar). `automcode.location` shows one of them, and session events go to every view that is alive.
- **Markdown:**
  - `marked` with HTML tokens escaped, and `highlight.js` for code blocks.
  - An earlier chat comes whole (`chat {items}`, 0.18.0), and the page looks for its end once. For the height of a chat the browser has to lay it out: with one message per item, a chat with 1,000 items took over two seconds.
  - A reply that grows is rendered anew with each piece, but only what differs gets into the page (`patch()` in `thread.ts`). What stays the same keeps its nodes, so a selection there stays, and a click isn't lost.
  - Every code block has a Copy button; copying goes through the host's clipboard API.
  - Links render as text buttons. Opening one goes through the host, and external URLs need confirmation.
- **Messages** are typed in `src/shared/protocol.ts`, which both sides import:
  - **Webview to host:** `ready`, `send {text, mode}`, `stop`, `retry {mode}`, `newChat`, `showHistory`, `decide {id, choice, text?}`, `undo {id}`, `undoAll`, `openDiff {id}`, `openFile {path}`, `setAuto`, `listSkills`, `listBrains`, `openSkillsFolder`, `openInstructions {name}`, `pickFiles`, `unpin {path}`, `showFocus`, `drop {uris, paths}`, `attach {files, pasted}`, `pickAttachments`, `detach {id}`, `converted {id, picture?}`, `selectModel {mode}`, `findServer`, `addServer`, `setApiKey`, `openSettings`, `editTemplates`, `copy {text}`, `openLink {url}`, `openTranscript`, `createHandoff`, `compact`, `problem {error}` (an error in the page's own code).
  - **Host to webview:** `snapshot`, `status` (with each mode's server and model), `appearance` (the look, the font, and whether the next step may show), `itemAdd`, `itemUpdate`, `itemDelta`, `itemRemove`, `busy`, `chat {items}` (another chat is open: an earlier one comes whole, a new one is empty), `pins`, `auto`, `skills` (their names and descriptions), `brains` (the same of the second brains), `mode`, `toolsNotes` (one note per mode), `context` (the context line: tokens used, size, estimated or counted, whether there are project notes, the server's notes, whether there is something to compact; missing until the first reply), `records` (whether this chat's transcript and an earlier one exist), `attachments` (the files for the next message) and `convert {id, data, limits}` (a picture that the page makes smaller, or a PNG or JPEG of it).
  - **Thread items:** user messages with their files, replies (each with the next step it suggests, if there is one), tool rows (with the card they wait for), plan and pause cards, and notice lines, which can hold more text (the summary of a compaction), the list of `/skills` with a button per mode and skill, and a button that opens the skills folder. One that is `passing` goes away again by itself (section 8).
- **Decisions are checked on the host:** `decide` must name an open card and one of the choices that card offers (`CHOICES` in `protocol.ts`). Anything else is ignored, and Stop answers every open card with "stop". When a card lists several older notes, `text` has the places of the ticked ones, such as `0,2`. `openFile` only opens a path that a tool row, a pin or a message with files shows, and `openInstructions` takes a name, never a path: only a mode or a skill that is there opens. `drop` must be two arrays of strings, at most 200 entries in all, and pins only paths inside the workspace (section 14). What `attach` and `converted` bring is checked field by field too (`asFiles` and `asPicture` in `ui/drops.ts`), and the host finds out itself what a file is.

## 19. Design system
### 19.1 Tokens (`webview/styles/tokens.css`)
These values are AutomCode's own, inspired by a warm, editorial look. The contrast ratios are measured with the WCAG 2 formula, and `scripts/contrast.mjs` checks them again in every `npm test` run:
- Body text: at least 7:1 on every surface, hover included.
- Muted text: at least 4.5:1 on every text surface, hover included.
- Status text (`--success`, `--danger`, `--warn`): at least 4.5:1 on every surface, hover included (0.6.0; checked on surface-2 and hover too, and `--success`, `--danger` and `--warn` were darkened or lightened slightly to pass).
- `--text-faint` is the meta colour at 3:1. That is below the 4.5:1 WCAG asks for small text, and it is used as text in about 15 places. It stays an open point (section 23).
- **With "Follow VS Code theme"** small text has the colour that VS Code has for it, `descriptionForeground`. Until 0.17.0 it was `disabledForeground`, with 2.1:1 in Light Modern. The script checks the text colours with four themes of VS Code (Light and Dark Modern, Light and Dark 2026), where all small text reaches 4.5:1. Every other theme has its own colours: of those that come with VS Code, Solarized Light is the palest, with 3.4:1.
- `--text-placeholder` is for the hint in an empty field, and for Send while there is nothing to send. With "Follow VS Code theme" it is the colour of the hints in VS Code's own fields. Some themes make that paler than 3:1, but with the colour of small text the hint would look like typed text in Light Modern.
- **Type names in code** have, with "Follow VS Code theme", the colour of changed files in the explorer (`gitDecoration.modifiedResourceForeground`). VS Code gives the chat no colour for type names. The one of its class icons, used until 0.17.1, had only 2.5 to 3.1:1 in the light themes. This one is made for text and has at least 5:1 in all 19 themes that come with VS Code. It belongs to VS Code's Git extension. Without that extension, type names have the colour of normal text.
- **Numbers and built-in names in code** have, with "Follow VS Code theme", the colour that VS Code has for numbers in its debug views (`debugTokenExpression.number`). In the six light themes that come with VS Code it has only 3.8 to 4.4:1. So in light themes they have the colour of renamed files in the explorer (`gitDecoration.renamedResourceForeground`), which is green too and has at least 5:1 in those six. It also belongs to the Git extension.
- Accent and status colours: at least 3:1 everywhere they appear as icons or lines.

These are the tokens for the layout and the main colours. The file also holds the colours of the mode switch (`--seg-*`) and of highlighted code (`--syn-*`). A test compares the values below with the file.

```css
:root {
  /* spacing: 8-px grid with a 4-px half step */
  --space-1: 4px;  --space-2: 8px;  --space-3: 12px;
  --space-4: 16px; --space-5: 24px; --space-6: 32px;
  /* radius */
  --radius-sm: 6px; --radius-md: 8px; --radius-lg: 12px; --radius-pill: 999px;
  /* fonts: local system fonts only */
  --font-sans:  "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
  --font-serif: "Sitka Text", Georgia, Cambria, "Times New Roman", serif;
  --font-mono:  var(--vscode-editor-font-family, "Cascadia Code", "Cascadia Mono", Consolas, monospace);
  --font-reading: var(--font-sans);            /* --font-serif when appearance.font = serif */
  /* type scale */
  --text-small: 12px;  --text-ui: 13px;   --lh-ui: 1.4;
  --text-body: 13.5px; --lh-body: 1.6;
  --text-code: 12.5px; --lh-code: 1.5;
  --text-title: 18px;                         /* welcome greeting only */
  /* motion */
  --dur-fast: 120ms; --dur: 200ms; --ease: cubic-bezier(0.2, 0, 0, 1);
  --pulse: 1.4s;
  /* icons */
  --icon-size: 16px;
}

/* Claude-inspired look, dark */
body.vscode-dark[data-look="claude"] {
  --bg: #1F1E1C;            /* warm matte anthracite, never #000 */
  --surface-1: #2A2926;     /* user message, cards, code blocks */
  --surface-2: #302F2B;     /* composer (raised) */
  --surface-hover: #393833;
  --border: rgba(240, 234, 222, 0.08);
  --border-strong: rgba(240, 234, 222, 0.14);
  --text: #ECE8DF;          /* soft off-white */
  --text-muted: #A8A397;
  --text-faint: #8A867C;    /* meta only: timestamps, counts */
  --accent: #CF7A56;        /* muted terracotta: send, active, focus, context fill */
  --accent-hover: #D98A68;
  --on-accent: #1F1E1C;
  --accent-text: #E39A78;   /* links */
  --accent-soft: rgba(207, 122, 86, 0.16);
  --success: #8FA889;       /* sage */
  --danger: #E6917F;        /* muted brick */
  --warn: #C9A15B;
  --diff-add-bg: rgba(143, 168, 137, 0.12);
  --diff-del-bg: rgba(213, 123, 108, 0.12);
  --shadow-raised: 0 1px 2px rgba(0, 0, 0, 0.25), 0 6px 20px rgba(0, 0, 0, 0.18);
  --focus-ring: 0 0 0 2px var(--accent);
}

/* Claude-inspired look, light */
body[data-look="claude"] {
  --bg: #F6F3EC;            /* warm parchment, never #FFF */
  --surface-1: #EEE9DE;     /* sand */
  --surface-2: #FBFAF6;     /* composer (raised) */
  --surface-hover: #E6E0D2;
  --border: rgba(40, 35, 25, 0.10);
  --border-strong: rgba(40, 35, 25, 0.16);
  --text: #2B2A27;          /* deep anthracite */
  --text-muted: #625E56;
  --text-faint: #7F7A70;
  --text-placeholder: var(--text-faint);   /* the hint in an empty field, and Send with nothing to send */
  --accent: #B05A3B;
  --accent-hover: #9E5034;
  --on-accent: #FFFFFF;
  --accent-text: #97492D;
  --accent-soft: rgba(176, 90, 59, 0.12);
  --success: #4B6446;
  --danger: #9C4236;
  --warn: #765819;
  --diff-add-bg: rgba(82, 109, 76, 0.10);
  --diff-del-bg: rgba(164, 72, 59, 0.10);
  --shadow-raised: 0 1px 2px rgba(40, 35, 25, 0.06), 0 6px 20px rgba(40, 35, 25, 0.06);
  --focus-ring: 0 0 0 2px var(--accent);
}

/* Follow the VS Code theme; always used for high-contrast themes */
body[data-look="vscode"],
body.vscode-high-contrast[data-look],
body.vscode-high-contrast-light[data-look] {
  --bg: var(--vscode-sideBar-background);
  --surface-1: var(--vscode-editorWidget-background);
  --surface-2: var(--vscode-input-background);
  --surface-hover: var(--vscode-list-hoverBackground);
  --border: var(--vscode-widget-border, var(--vscode-panel-border));
  --border-strong: var(--vscode-contrastBorder, var(--vscode-widget-border, var(--vscode-panel-border)));
  --text: var(--vscode-foreground);
  --text-muted: var(--vscode-descriptionForeground);
  --text-faint: var(--vscode-descriptionForeground);
  --text-placeholder: var(--vscode-input-placeholderForeground);
  --accent: var(--vscode-button-background);
  --accent-hover: var(--vscode-button-hoverBackground);
  --on-accent: var(--vscode-button-foreground);
  --accent-text: var(--vscode-textLink-foreground);
  --accent-soft: var(--vscode-toolbar-hoverBackground);
  --success: var(--vscode-testing-iconPassed);
  --danger: var(--vscode-errorForeground);
  --warn: var(--vscode-editorWarning-foreground);
  --diff-add-bg: var(--vscode-diffEditor-insertedTextBackground);
  --diff-del-bg: var(--vscode-diffEditor-removedTextBackground);
  --shadow-raised: none;
  --focus-ring: 0 0 0 1px var(--vscode-focusBorder);
}
```
**Measured contrast** (text colour against background / surface-1 / surface-2):

| Pair | Dark | Light |
|---|---|---|
| `--text` | 13.6 / 11.9 / 11.0 | 13.0 / 11.9 / 13.7 |
| `--text-muted` | 6.6 / 5.8 / 5.3 | 5.8 / 5.3 / 6.2 |
| `--text-faint` (meta only) | 4.6 / 4.0 / 3.7 | 3.9 / 3.5 / 4.1 |
| `--accent-text` (links) | 7.3 / 6.3 / 5.8 | 5.7 / 5.3 / 6.1 |
| `--accent` (icons, lines, button fill) | 5.2 / 4.6 / 4.2 | 4.3 / 4.0 / 4.6 |
| `--on-accent` on `--accent` | 5.2 | 4.8 |
| `--success` / `--danger` / `--warn`, the lowest of the three (0.6.0) | 6.4 / 5.6 / 5.2 | 5.8 / 5.3 / 6.2 |

**Rules for using the tokens:**
- **One accent.** The accent appears only on Send, the active state, the focus ring, the context fill and the Auto marker.
- **Status colours** are muted and never fill large areas.
- **Borders** are 1 px, low opacity, and only where they separate things.

### 19.2 Typography
- **UI and controls:** Sans, 13 px / 1.4.
- **Chat prose:** `--font-reading`, 13.5 px / 1.6. Paragraph spacing is 8 px, and lists are indented 16 px.
- **Code blocks, diffs and commands:** mono, 12.5 px / 1.5.
- **Headings in replies** are at most 15 px, semibold. They never reach title sizes in a sidebar.

### 19.3 Icons (`webview/icons.ts`)
- **Format:** inline SVG, 24×24 viewBox shown at 16 px, `stroke="currentColor"`, `stroke-width="1.5"`, round caps and joins, no fills except Stop. The elements are built with `createElementNS` from path data, so there are no markup strings.
- **Set:** `arrowUp` (send), `stop`, `auto` (an A in a circle), `plus` (new chat), `history` (a clock: the earlier chats), `pin`, `clip` (a paper clip: attach files), `file`, `picture`, `folder`, `lock`, `key`, `globe` (remote), `model`, `settings`, `refresh`, `help`, `info`, `alert`, `list`, `code`, `search`, `terminal`, `edit`, `trash`, `diff`, `undo`, `check`, `close`, `chevronRight`, `chevronDown`, `transcript`, `handoff`, `compact`, `book` (a skill), `bookmark` (a note of `/remember`), `library` (the second brains), `computer` (the system check), `send` (your own answer in a question card).

### 19.4 Accessibility
- **Keyboard:** everything is reachable by keyboard, and focus is always visible (`--focus-ring` on `:focus-visible`).
- **Composer keys:** Enter sends, Shift+Enter adds a new line, Esc stops, `/` opens the menu of commands and skills. Tab takes the next step while the empty field shows one. That doesn't trap the focus: the field isn't empty any more, so the next Tab moves on, and Shift+Tab always does.
- **Screen readers:** each finished reply is announced once through `aria-live="polite"`, with the next step it suggests and the key that takes it; streaming isn't read word by word.
- **Reduced motion:** with `prefers-reduced-motion`, the streaming dot is static and transitions are off.
- **High contrast:** high-contrast themes always use the VS Code mapping, with two exceptions (0.17.0). The dark one has no colour for buttons and selected rows, so there the colour of the keyboard focus takes their place. And code has the text colour of what is around it: VS Code gives `code` in a page a colour of its own, which is white in the light theme, on the white of a card.

## 20. Sidebar layout
**Where:**
- **Container:** the chat and the Focus view share one view container. By default it is the Secondary Side Bar on the right, which Ctrl+Alt+B (Cmd+Alt+B on macOS) shows and hides. With `automcode.location` set to `primarySideBar` it is the Primary Side Bar.
- **Views:** each container has its own pair of views. The `when` clauses on `config.automcode.location` show one pair.
- **Activity Bar icon:**
  - **The problem:** VS Code hides an extension's container, and its icon with it, once none of its views shows.
  - **The launcher view:** while the chat is on the right, the Activity Bar container shows a third view, `automcode.launcher`. It is an empty tree. Its welcome content says where the chat is and offers Open Chat and Move Chat Here.
  - **One click:** when the launcher becomes visible, the extension opens the chat on the right.
- **Sizes:** the chat starts with five sixths of the height and the Focus view with one sixth (`initialSize` 5 and 1). Both can be resized and collapsed, and the Focus view can be hidden.

### 20.1 Main view
```
┌──────────────────────────────────────────────┐
│ ● Local · qwen3.5:9b          ◎ src/ +1      │  header: status, focus badge
│                          ▤   ⇢   ◷   ＋      │  Transcript · Handoff · Chat history · New chat
├──────────────────────────────────────────────┤
│                                              │
│   ╭──────────────────────────────────────╮   │
│   │ Fix the login redirect after sign-in │   │  user: soft rounded surface
│   ╰──────────────────────────────────────╯   │
│                                              │
│ The redirect target is read before the       │  assistant: plain text on the
│ session is stored. I'll move the read.       │  background, no bubble
│                                              │
│ ▸ Read  src/auth/login.ts · 142 lines        │  tool rows: one line, collapsed
│ ▸ Searched "redirect" · 6 hits               │
│ ● Edit  src/auth/login.ts · +12 −4           │  accent dot = waiting for you
│ ╭──────────────────────────────────────╮     │
│ │ src/auth/login.ts           +12  −4  │     │  diff card
│ │ − const target = req.query.next      │     │
│ │ + const target = safeNext(req)       │     │
│ │ [ Apply ]   Open diff   Reject       │     │
│ ╰──────────────────────────────────────╯     │
│ •                                            │  streaming: one pulsing dot
│ ━━━━━━━━━━━━━━━━━━━━━━━━━━──── Compact  74 % │  context line: bar, Compact from 70 %
│ ╭──────────────────────────────────────────╮ │
│ │ ▢ login.ts ~1.2k ×   ▣ src/auth/ ~0.4k × │ │  pinned chips inside the composer
│ │ ┌────┬───────────────────────────┐       │ │
│ │ │ ▨  │ error.png                 │       │ │  attached: goes with the next message
│ │ │    │ PNG picture, 1920×1080  × │       │ │
│ │ └────┴───────────────────────────┘       │ │
│ │ Describe what to build…                ⊃ │ │  growing text field, paper clip (⊃)
│ │                                          │ │
│ │ Ask·Plan·Build·Diag                Ⓐ  ⬆ │ │  footer: the modes; Auto (Ⓐ), Send
│ ╰──────────────────────────────────────────╯ │
└──────────────────────────────────────────────┘
```
- **Header:**
  - About 36 px high.
  - **Status:** the server and model of the current mode, so it changes with the mode.
    - The label is `Local · model` or `LAN · model`.
    - With several servers it adds the server's name (`LAN · gpu · big-coder:30b`), unless the name only repeats the kind (`local`).
    - A public host shows a globe instead of the dot, and `Remote · host · model` in the warn colour.
  - **Status dot:** success when the mode's model is ready. Warn when the mode fell back to the default or no model is usable. Faint when disconnected.
  - **Tooltip:** names the mode, model, server and flavor, and says why a fallback happened.
  - **Model picker:** clicking the status opens it.
    - The models are grouped by server, under `name · host` or `name · Remote · host`, and tagged `default`, `Plan`, and so on.
    - Picking one sets `automcode.model`, or the entry of the current mode in `automcode.models` when there is one: the header shows the model that answers, so that is the one a click there changes. The list says which of the two it is. The command Select Model always sets the default.
    - What is written is the model name, or the server's name when another server comes first with the same model.
    - A server that isn't connected shows why, or offers to set its API key.
    - The last rows are Assign models to modes…, Manage LLMs…, Add LLM server…, Find LLM servers again and Open AutomCode settings.
  - The actions are icon buttons with tooltips and aria-labels.
  - **Transcript and Handoff** are hidden while the chat is empty, and disabled until the transcript exists; Handoff also while a reply runs (section 16).
  - **Narrow sidebar:** under about 370 px the focus badge shows only its pin (its tooltip names the pins) and the buttons get narrower, so the model name keeps its room.
- **Context line** (section 14): a 2 px bar above the composer, the Compact link and the percentage in tabular figures.
- **Slash menu:** typing `/` into the empty composer opens a list above the composer card, in three groups. Typing on filters all of them.
  - **Modes:** `/ask`, `/plan`, `/build` and `/diag`, with the text of the footer buttons' tooltips.
  - **Commands:** `/brains`, `/compact`, `/handoff`, `/learn`, `/new`, `/remember`, `/skills` and `/undo`, each with an icon and a hint.
  - **Skills:** each skill with its description.
  - The hints end in "…" in a narrow sidebar. A long list scrolls, and the row the keyboard chose stays in view; a mouse that only rests on the list chooses nothing.
  - It is a listbox with labelled groups, and the text field points to it with `aria-controls` and `aria-activedescendant`.
  - **Behind an `@`,** anywhere in the text, the same menu lists the second brains (section 14.2), with what they hold, and which are off or can't be used. Of each only `BRAIN.md` is read for it, anew with every `@`. The chosen name takes the place of the word. When the only name that fits is there in full, the menu closes, so that Enter sends the message. The same happens when the cursor leaves the word.
  - **Esc closes it** until another `/` or `@` is typed: this one can be plain text.
  - **A choice goes in as if it was typed,** so Ctrl+Z takes it back and leaves the rest of the message. So do the next step and the text of a quick action.
- **Attached files** (section 14.4) stand above the text field, each with a small picture or an icon, its name, what it is ("text file, 340 lines") and a ×. After sending, they stand above the message in the same way, without the ×, and a click opens one. Files alone are a message too. The paper clip is at the right end of the text field, and what the model won't get stands in the note above the composer.
  - **Many files or pins scroll,** each list in at most 158 px, or 30 % of the height when that is less, so that the chat keeps its room in a narrow sidebar. The fourth file shows a part of itself, and so that there are more. A new one comes last and into view; after a removal the list keeps its place.
- **The message field takes its room from the chat.** When files, pins or a long text make it taller, a chat that was at its end stays there (`main.ts`), so that a notice such as "6 files aren't attached." can be seen. A chat that the user has scrolled up stays where it is, and the start page stays at its top.
- **The next step** (section 9) stands in the empty text field in place of the mode's hint, in italics and in `--text-muted`, which is meant for reading. A small button "Tab" to its right names the key and works for the mouse.
  - Only the latest entry of the thread can offer one, and only while no reply runs. An earlier chat still offers it when it is opened again. The setting counts at once, for such a chat too.
  - Typing hides it, and it is back when the field is empty again. Sending a message ends it. A mode's name alone, such as `/build`, doesn't.
  - Tab or the button puts the text into the field as if it had been typed. Only Enter and Send send, and `/build …` switches the mode as always (section 17).
- **Notices with more text:** a compaction has a "Show the summary" toggle that opens the summary as Markdown, with a line on its left. The line about the second brains has "Show the pages" (section 14.2). `/skills` lists the modes and the skills under their headings; each name is a button that opens its `SKILL.md`. Below stand the folder they are in and what was skipped in it, with the reason, and a button that opens the folder. The command behind it (`revealFileInOS`) shows the folder around a path, so it gets `ask` in the skills folder: a new skill belongs next to it, not one level higher.
- **Reply meta:** a reply from a mode's own model (`automcode.models`) names the model and server in its meta line, e.g. `big-coder:30b · gpu`.
- **Below a reply:** **Copy** takes all of it, as Markdown. It isn't there while the reply arrives, and not below what the model says before a step. **Retry** stands below a stopped or failed reply, as long as it is the last entry of the chat.
- **Below the chat** (0.18.0): after a request with two or more changes, a quiet line counts them ("3 changes in 2 files"), with **Undo all** at its right end (section 13). It isn't there while a reply runs, and a single change has its Undo in its row. `latestChanges()` in `protocol.ts` says for both sides which changes count.
- **A card out of view** (0.17.0): **Waiting for you ↓** sticks to the lower edge of the chat while a card stops the turn and the user has scrolled up. It leads to the end of the chat, where such a card always is. The chat never moves by itself while the user reads. `isWaiting()` in `protocol.ts` says for both sides which cards count: a finished plan doesn't, because it can wait.
- **The badge:** for the same cards, the icon of the chat and the one in the Activity Bar show a 1, because another view can cover the chat. Without a card the chat's badge is a 0, which VS Code doesn't show: 1.106 has no other way to take one away.
- **Tool rows:** a chevron (only when there are details), the tool's icon, the title and a quiet meta, with row actions on the right (Open file, Open diff, Undo).
  - Running: the icon pulses in the accent colour; a running command also says "running…".
  - Waiting for you: an accent icon, "waiting for you" in accent text, and the card below the row.
  - Done: a muted icon.
  - Failed: a danger icon and meta.
  - Rejected, stopped and undone: a muted title; undone is also struck through.
  - Masked secrets: a lock and "2 secrets masked".
  - Clicking a row opens its details (output or error in mono, at most 240 px high with scroll). Above them stands what a command is for (section 12), but not while its card says the same.
  - **Narrow sidebar:** the meta gives way first and ends in "…", with the full text in its tooltip, so the title stays readable. Then the folders of a path are cut, and the name of the file stays (0.19.0). For that the title has three parts, so the button has the whole text as its label: a screen reader would put blanks between them.
- **Auto:** Ⓐ, a circled A, is muted for Manual. With Auto on it gets the accent colour on `--accent-soft`, and the composer's border takes the accent.
- **Send ↔ Stop:** a round 28 px accent button with an up-arrow, which becomes a square icon while a reply runs.

### 20.2 Welcome view (empty chat)
```
┌──────────────────────────────────────────────┐
│ ● Local · qwen3.5:9b                ◷   ＋   │
├──────────────────────────────────────────────┤
│                                              │
│   Good afternoon.                            │  reading font, 18 px
│   What are we working on?                    │  muted
│                                              │
│   ◎  Pin files or folders                    │  quiet rows,
│   ?  Explain code                            │  hover = surface-hover
│   ☰  Plan a feature                          │
│   ‹› Write code                              │
│   ⌕  Find problems                           │
│   ▤  Open last transcript                    │  only when there is one
│                                              │
├──────────────────────────────────────────────┤
│ ╭──────────────────────────────────────────╮ │
│ │ Ask about your code…                     │ │
│ │ Ask·Plan·Build·Diag                Ⓐ  ⬆ │ │
│ ╰──────────────────────────────────────────╯ │
└──────────────────────────────────────────────┘
```
**When no server is found,** the quick actions are replaced by a short card.
- **Text:** one line per configured server with its problem, or the loopback addresses that were probed.
- **Buttons:** "Search again", "Add server" (the Add LLM Server command) and "Settings".
- **Hint:** one line about `OLLAMA_NO_CLOUD=1`.
- **When a server asked for an API key,** the card is headed "The server needs an API key" and "Set API key" comes first.

**When some servers work and others don't,** the quick actions stay. Below them, a warning line names each failed server or broken entry, with a "Set the API key for …" link when one asked for a key.

**When the server has no usable model,** a "No model to use" card offers "Choose model" and "Search again". If the server offers cloud models, a quiet line under the quick actions says how many can't be used.

**The quick actions** are Explain code (Ask), Plan a feature (Plan), Write code (Build) and Find problems (Diag). Each prefills the composer and selects its mode. "Pin files or folders" is the first row, and "Open last transcript" the last one while an earlier transcript exists (section 16); when a card replaces the quick actions, the row stays below the card.

### 20.3 Cards
```
Question card                                Command card
╭──────────────────────────────────────╮     ╭──────────────────────────────────────╮
│ Keep the old /login?next= route?     │     │ Run this command?                    │
│ [ No, redirect it      Recommended ] │     │ Checks that the login tests pass     │
│ [ Yes, keep both                   ] │     │ npm test                             │
│ Something else…                   →  │     │ In my-app. Needs your OK: "npm"      │
│                                      │     │ isn't on the list of safe commands.  │
│                                      │     │ [ Run ]   Reject                     │
╰──────────────────────────────────────╯     ╰──────────────────────────────────────╯

Plan card, under the plan                    Script card (Diag)
╭──────────────────────────────────────╮     ╭──────────────────────────────────────╮
│ Ready to build this plan?            │     │ Run this script on this PC?  2 lines │
│ [ Build this plan ]   Keep planning  │     │ Finds the stopped services           │
╰──────────────────────────────────────╯     │ Get-Service |                        │
                                             │   Where-Object Status -eq 'Stopped'  │
Applied change (the row stays, without       │ The check found only commands that   │
its card)                                    │ read. It can miss something, so read │
✎ Edit src/auth/login.ts · +12 −4  ▯▯  Undo  │ the script.                          │
                                             │ It runs on this PC with your rights. │
                                             │ [ Run ]   Reject                     │
                                             ╰──────────────────────────────────────╯
```
- **Cards:** `--surface-1`, a 1 px `--border` and `--radius-lg`.
- **Buttons:** the primary action uses the accent fill; secondary actions are text buttons.
- **Width:** never more than 3 buttons per row, and labels never wrap. In a narrow sidebar the buttons move to a second line.
- **Command card:** what the command is for, then all of it as it runs, the folder, and why it asks.
- **Script card (0.7.0):** the whole script, never shortened; a long one scrolls inside the card. Below it, the check names what changes something ("Changes something"), what it doesn't know ("AutomCode doesn't know what this does"), and the files it reads outside the focus ("Outside the focus").
- **Outside card:** "Allow access outside the focus?", the full path, where the chat works and what Deny covers. Buttons: Allow once, Add blog/ to focus, Deny. A long folder name is cut in the button, and its tooltip has all of it.
- **Notes card (`/remember`):** the older notes below the reason ("Says the opposite", "Out of date", "Says the same"), then the new one. Buttons: Replace, Keep both, Cancel. Several older notes have a box each, all ticked; Replace takes the ticked ones and is off when none is. The diff opens from the row above.
- **Card for a page (`/learn`):** the edit card with all of the page, where other edits show the first lines. Its long lines wrap, because it is a text to read. Below it stands what else happens.
- **Connect card:** names the computer and says what happens next: AutomCode signs in as you and runs a check that only reads. It has a button for each way, **SSH** and **PowerShell remoting**, and **Don't connect**. A script card for another computer names it in the title and below the script.
- **All cards:** edit (with a diff preview), delete, command, script, connect, older notes, outside the focus, sensitive file, unsaved file, link, question, plan and pause. An applied change keeps its row with Open diff and Undo, instead of a separate "Applied" line. A decided plan card shrinks to one quiet line.
- **Each kind of card has a case in `approvalCard()`,** and its choices are in `CHOICES`. The compiler finds a kind without a case, and the test of the chat page a button without a choice, or a choice without a button.

### 20.4 Focus view and drop overlay
```
Focus view, under the chat
┌──────────────────────────────────────┐
│ ▾ FOCUS                    ＋  ⊃  ⊗  │  title bar: Pin Files or Folders…, Attach Files…, Unpin All
│   ▣ src/ui/       ≈3,200 tokens   ×  │  click: reveal in the Explorer
│   ▢ package.json     ≈410 tokens  ×  │  click: open the file
│ ▾ Attached files                     │  only when there are some
│   ▢ report.pdf  goes with your …  ×  │  in the message field
│   ▢ error.png  PNG picture, …  ⊃  ×  │  click: open; ⊃: attach it again; ×: recycle bin
└──────────────────────────────────────┘
Nothing pinned: the row "Whole workspace · drop a folder or a file here" stands in place of the pins.

Drop overlay over the chat
┌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┐
╎      ╭──────────────────────────╮      ╎  dashed accent border, soft accent tint
╎      │            ⊥             │      ╎  pin icon in the accent
╎      │ Drop to add to the focus │      ╎
╎      │  Files and folders from  │      ╎
╎      │      this workspace      │      ╎
╎      ╰──────────────────────────╯      ╎
└╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┘
```
- **Focus view:** a native tree, so it follows the VS Code theme rather than the chat's look. The title bar has Pin Files or Folders… (＋), Attach Files… (a paper clip) and, while something is pinned, Unpin All. Each item has its buttons on hover.
- **Overlay:**
  - **Look:** `--accent-soft` over the whole view, with a 1.5 px dashed `--accent` border 8 px from the edges, and a `--surface-2` card in the middle with the pin icon in the accent. For files from the file manager it has the paper clip and says "Drop to attach" and "The files go with your next message".
  - **Behaviour:** it never takes pointer events and fades in over 120 ms, with no fade under reduced motion. It hides 300 ms after the last `dragover`, when the drag leaves the view, or on drop.

## 21. Testing
- **Unit tests** (`node:test`, no VS Code needed):
  - Network: guard classification and redirects, plus the source scan for network calls.
  - Commands: the policy (shape checks, quoting, allow/deny, paths, URLs, PowerShell drives, options of Git), with a regression test for every bypass found so far, and the runner (exit codes, UTF-8 output, texts in quotes, Stop). AutomCode's own list (`reads.test.ts`): each entry has examples that run and some that ask, by the rules of both shells, so whoever adds an entry adds these too.
  - Edits: the matcher (exact, whitespace, ambiguous, CRLF files, re-indenting with spaces and tabs), the placeholder guard, EOL and BOM, and checkpoints.
  - Secrets: the filter, with true and false positives, and the list of files against what the real Git makes of it.
  - Paths, Windows cases: case, junctions, UNC, ADS, `..`, reserved names.
  - Where a chat works (`place.test.ts`): the projects and folders for each kind of pin, what a path means with one and with several projects, names that are taken twice, what the card adds and denies, and what the model is told. A path that is shown always leads back to the same file.
  - Parsing: NDJSON and SSE with split chunks, tool calls in each API style, and tool-call repair and validation.
  - The next step (`agent.test.ts`): the rule in each mode, the line in every form that models give it, what counts as none, what stays in the reply, and what shows while it streams. `manifest.test.ts` checks that nothing but Enter and Send sends it.
  - Context: the walker with ignore rules, tree rendering and history trimming.
    - The token estimate (Phase 4): characters per message and per request, calibration from the server's counts, and the percentage of the context.
    - Compaction (Phase 4): where the cut falls (the last two requests stay, or only the last one; nudges don't count as requests), the summary's input (clipped by the room it takes, masked, both ends of a long request and an earlier summary kept), the message that replaces the older turns, and what gives way in the others.
    - The project notes (`notes.test.ts`): what is a note, the question to the model and what its answer flags, where a new note goes, that every other line stays, and which paths aren't there.
    - The second brains (`brains.test.ts`): pages, tags and links in every form people write them; that only changed files are read again; what the search finds and leaves out; what a server inside and one outside the network gets, also of a brain that is off or broken; what goes along of a brain that a message names; the tag for private notes, however it is written; which changes of an index are refused, where a new page can go, and when the model hears that its line is missing; and that a new brain changes no file that is there.
    - A page of `/learn` (`learn.test.ts`): names that every system can have, the title, the sentence and the source once, the line in an index of every form, and Undo byte for byte, also after others have written there; a page like it, in the wiki and in the inbox; which brain, the tag, what a model outside hears, and secrets; an index that changes while the card is open, that has unsaved changes or can't be written, and a brain that is out of reach.
    - Attached files (`attached.test.ts`): what a file is by its content, texts in the encodings that programs write, names that every system can have and that hide nothing, that a file can't end its own block, the start of a long text, when a picture has to be made smaller and when it gets too small, and the list for the model, also with a damaged note, and without the files that are gone.
    - PDF and Office files (`documents.test.ts`; `documents.ts` makes them, so there is no document of anyone in the repository): the lines, tables and columns of a page, turned pages, forms and comments; the numbers of headings and lists as the real Word counts them, merged cells, notes, and what was deleted; numbers and dates as Excel shows them, and what it hides; the slides in the order of the show; why a document can't be read, and one that is too long. The thread: one document after the other and each only once, Stop, one that hangs, crashes or fills the memory, and no way into a network.
    - Scans (`scans.test.ts`): which pages count as one, also with a line of text on top or an empty page between them; pictures that are turned, cut into strips, painted, masked, in a form, a stamp or a layer that is switched off; the formats that a scanner writes; the size of what goes out, the number below it, and empty paper; the checks of what comes back, with a model that sees nothing, sees half, makes a page up or never stops; and the file with the text, also after the user has changed it. `lib/dot-print.mjs` prints the pages in letters of dots and reads them again, so these tests need no model.
    - Folders on a network server (`share.test.ts`): which paths have a server, what counts as blocked, out of reach or only missing, how long a server that doesn't answer holds up, that it is asked once at a time, and that it takes no other folder along. `network-share.ts` blocks servers as VS Code does, which plain Node.js doesn't, and turns a folder into a network path through the administrator's share of this PC. Five tests need that share and are skipped without it. Two of them are about the paths that a model writes: into a brain, a network path has the same results and cards as `brains/<name>/`, and every other one is refused before anything looks for it.
  - Manifest: settings defaults equal the code's defaults, security settings are machine-scoped, every command is registered with the right `when` clauses, and the server entry schema lists every field the code reads.
    - Both locations show one chat and one Focus view, with `when` clauses that match `automcode.location` and the IDs in the code.
    - Each move command shows only where it applies, and the Focus views have no welcome content.
    - The Activity Bar container has a visible view for either location. The launcher's welcome content links to Open Chat and Move Chat Here.
    - `engines.vscode` is at least 1.106, and `@types/vscode` isn't newer.
  - Drops:
    - Reading a drop: VS Code's own list first, then the fallbacks. Comments, duplicates and the cap are handled, and text drags are ignored.
    - The host checks, under Windows and POSIX rules: file URIs, other schemes, UNC, device and stream paths, reserved names, case-insensitive duplicates.
    - The workspace check with a junction that points outside, the check of the webview's messages, also of the files and pictures in them, and the Focus view's labels.
  - Records (Phase 4):
    - Names: the slug (umlauts, accents, the length limits, the fallback, a masked secret), the time stamp, and file collisions, also when two writers claim a name at once.
    - Places: the order of section 16, and `~` in `automcode.transcripts.folder`.
    - Writing: the atomic write, the debounce, `flush()` and a name that can't be claimed.
    - The transcript: header, tool lines, notices, the changes table, errors, masking, thinking left out, open code fences closed, an undone checkpoint.
    - The handoff: an unbuilt plan, an open request, the placeholder, and the paragraph from the model.
  - Saved chats (`saved.test.ts`): a chat comes back as it was, each text is masked and the title before it is cut, a turn that was cut off is settled, and the list leaves out what is no chat.
  - Servers (Phase 3b):
    - Reading the URL: full endpoint URLs, prefixes, refused URLs.
    - Names and duplicates, broken entries and the `server.url` compatibility.
    - The implicit allowlist, with https for public hosts.
    - Resolving the default and each mode's model, with the fallback notes.
  - Providers (Phase 3b): probes of full endpoint URLs, a `/api` prefix, a server that needs a key and one without a model list, and loopback discovery with several servers.
  - Providers (Phase 4): the token counts in each API style, `include_usage` sent to OpenAI-style servers, `max_model_len` read as the context size, and an answer without thinking.
  - Providers (0.8.0): broken arguments go back as valid JSON, and a list without end is found with its beginning, in a script or a command but not in a file.
  - Providers (0.19.0): in each API style, a reply, thinking or a file that only repeats itself ends early, and the connection closes. A table and a long list in a file go on. One that the server's own limit ended keeps its first round too.
  - Providers (since 0.12.0): a picture in each API style, which servers say whether a model sees, the refusals of the servers, and the short answer between the result of a tool and a user message.
  - Hardening (Phase 5):
    - Fuzz (`fuzz.test.ts`, seeded): random streams in each API style, with odd field types, broken JSON, broken UTF-8 and chunks cut anywhere. Each ends with exactly one `done`, every event has the right types, and an error never shows a raw JavaScript message. Random arguments for `validateCall` and random text for the tool-block parser never throw, and a valid call always has arguments of the right types. 6,000 damaged Office files and a few PDFs are read as far as they go, or get a reason that AutomCode knows.
    - The regex worker (`lineMatch.test.ts`): the lines that match, a new worker after a timeout, `(a+)+$` ended at its limit while the event loop keeps running, and Stop.
    - The slash menu (`slash.test.ts`): what a text that starts with `/` is, the rows of the three groups, and which row is selected. For the second brains: which words behind an `@` count, and what the menu offers there.
    - Windows names: `key.pem.`, `credentials.json ` and `x.pem::$DATA` count as secret files, and a path segment that ends in a dot or a space is refused.
    - The walker: a folder with more files than the count limit stops early (`capped`), and a junction is never followed.
    - Embedding models: names and Ollama families, and the default model skips them while a model that can chat is there.
- **Session tests** drive the real session, agent loop and tools against the mock LLM in a temporary project. They cover the Phase 3 acceptance flows: an edit waits for Apply, keeps CRLF and is undone; a rejected edit leaves the file untouched; Auto runs a command the user listed but asks for `git push`, and for `npm test` while it isn't listed. They also cover outside access, sensitive files, unsaved editors, questions, the plan card, the guards, every tool format and the pin listeners that feed the Focus view. The Phase 3b flows run against several mock servers:
  - Plan on its own server while Build keeps the default.
  - A mode whose server is down falls back and says so once.
  - One entry with an endpoint URL and a model.
  - A server that needs a key.
  - A gateway without a model list.
  - Discovery of several loopback servers.
  - `model` naming a server.
  - Context size and temperature per server.
- **Session tests (Phase 4):**
  - The first message creates the transcript, with a secret masked. New chat starts the next one, and until then Transcript opens the last one.
  - The places: the project of the first pin comes before the first one, the folder setting moves the files, and a folder that can't be written to falls back.
  - A chat with an edit, Undo, a skill and a handoff leaves nothing in the project, trusted or not.
  - Changes with their decisions and checkpoints in the transcript's table.
  - Undo all: one question for all files, the ones that something else changed, a copy that is gone, a request before the latest one, a note of `/remember`, and a reply that runs; a file that is saved while the question is open, one that can't be written, and one that is spelled in two ways. Undo of a step with later ones on the same file.
  - `/compact`, `/compact` with nothing older to summarise, automatic compaction at 85 %, the message after one that was too long, and the summary model from `automcode.models.summary` on a second server.
  - The context line: counted from what the server reports, in Ollama and OpenAI style, with the server's context size unless the entry sets one, and gone in a new chat.
  - The handoff: with the model's paragraph, with the placeholder once the server is gone, and refused for an empty chat.
  - Use as Context: a new chat with only the file pinned, and the focus as it was.
- **Session tests (Phase 5):**
  - Server off: a message says where AutomCode looked; Retry finds a server started afterwards. With a configured server, its own problem comes first.
  - A reply that fails because its server went away starts a new search at once, and Retry works once the server is back.
  - A secret file named by its 8.3 short name still gets the card, and `search_code` on it skips it (Windows only; skipped where the volume has no short names).
  - `search_code` with `(a+)+$` ends with an error after 2 s, and the event loop keeps running meanwhile.
- **Session tests (0.6.0 and later):**
  - Modes chosen with `/`: the text behind the name goes out in that mode and with its model, nothing of the mode before is left in the request, and the name alone needs no server.
  - Skills without rights: a `SKILL.md` that asks for tools, a mode or Auto changes nothing but the text of the message.
  - Default skills: used without a setting, replaced by one of the same name in the second folder, and named when that one can't be used.
  - A mode's file: what the user writes in it reaches the model from the next message on and gives no tool and no approval, a deleted one is the original again, and a broken one keeps the original and says so once per chat.
  - AutomCode's own folder: Auto asks before a change in it, and Undo says so when the cache was deleted.
  - The next step: with native tools and in the text format, in the conversation and the transcript, in an earlier chat, and sent on to Build. Not asked for in Plan and without tools, and none next to a tool call, after a reply that was cut off, or with the setting off.
  - Skills called with `/name`: used only in the message that names them, also without further text, and without an extra request. Any other text with a `/` stays an ordinary message, a skipped skill is named with its reason, and `read_skill` reaches only what was called.
  - `/skills` without a server and with a second folder that is missing or empty, and the file behind each name.
  - `/remember`: a new file, the card and its answers, one and several older notes in Auto, a note that is there already, a comparison that fails, Stop and New chat meanwhile, a list, a secret, line endings and an unsaved editor, the right file with pins and with several folders open, and the two checks by code.
  - Second brains: the lines in front of a message, which stay there, and what the user sees of them; a message that names a brain, also with Retry, in a small context and for a server outside; Ask and Plan without a folder; a new page in Build; a brain that can't be used or is off, or whose server goes silent during a reply; a private note that never reaches a server outside the network, whatever the model or the user tries; the card before a chat with such a note goes there, also by its transcript or handoff; and its summaries, which stay in the network.
  - `/learn`: only that request has the tool and the text in front, in every mode, in Auto and with the tools in text form, and no model can call the tool without it; Retry, Stop and an earlier chat; two pages in one reply; a model that saves nothing; a brain that the message names, also one that is off or can't be used; the server that gets it; the rules that the user has added; and a private note.
  - Attached files (`attached-chat.test.ts`): a picture in the whole turn of its message and never again by itself, `read_file` on it, several of them, one that is damaged or can't be converted; a model that sees none, a server that says so only when it refuses, one that doesn't say why, and one that takes a single picture; models without tools; files with the same content; short, long and secret texts, and a full context; PDF and Office files, what the note says about them, and Stop while one is read; scans, read before the answer or page by page with `read_file`, once for all chats, with **Answer now**, Stop, a page that can't be read, a model that sees none and a server that fails; the card for a server outside the network, and a no; Retry, Stop, New chat and a message meanwhile; where files stay with several projects, in an earlier chat and in a deleted one; and that the project gets none of it.
  - Several folders open: files, commands, notes and the transcript follow the pin and not the first folder; two pinned projects; nothing pinned; a folder pinned from outside the workspace; Add to focus and Deny; a pinned file as context.
  - Two things at once: New chat during a reply, with an open card or during a compaction; an earlier chat opened during the compaction of another one; Stop while a server is searched for; two messages sent together; quick model changes; a double click on Undo.
  - What is learned about a model is learned again after a search, for a server that comes back and in a new chat.
  - The history: an earlier chat with its thread, the request the model gets, its transcript, pins, Undo, an open plan and the called skills; a reply or a step cut off by New chat or by closing VS Code; a chat that is open in two windows; chats of other projects; a chat that can't be saved; and the ones that 0.8.1 and 0.9.0 saved, the latter with a private note that still asks before it leaves the network.
- **Tests with a stand-in for VS Code** (`test/fake/vscode.ts`, which replaces the `vscode` module in the test build):
  - The extension (`extension.test.ts`): activation registers every command, the chat page gets the state, a settings change searches again, only chooses the models anew or reaches the page at once, the picker for pins, the default files after the start, the files and the folder that `/skills` opens, the list of earlier chats with its trash can, the list of second brains with a new one and the tag for its private notes, the question for a network server, the dialog and the messages for attached files, their rows in the Focus view, a file that can't be opened, and what a start cleans up. It works in a folder of its own, never in the user's.
  - The server commands (`serverCommands.test.ts`): Add LLM Server up to its last step and left before it, Add Anyway, a refused key, Set API Key, the model picker, and which settings file a choice is written to. From 0.7.0 also Assign Models to Modes, hiding a model, and removing a server, with the question for a replacement. From 0.13.0 also the list of servers, another model for a server and what follows it, and an API with hundreds of models.
  - The settings (`settings.test.ts`): a fresh install reads the defaults of `package.json`, and values out of range never reach the session.
- **Refused requests** (`refusals.test.ts`): in the words of real servers, what goes out again and what is remembered. What a model declines goes out once.
- **The chat page** (`chat-page.test.ts`, 0.17.0): the real page with its own script, styles and CSP, in Edge, Chrome or Chromium without a window. `chat-page.ts` runs in front of it and plays the extension: it sends what the extension sends, clicks, types, and notes what the page answers.
  - **What it covers:** every kind of card with what it has to show and what each of its buttons answers, once also with a double click; that the buttons offer all of `CHOICES` and nothing else; that a reply looks the same after every character as one that came whole; that no code has the colours VS Code gives it; a selection while a reply grows; Copy, Retry, the sign for a waiting card, the line with Undo all, Send, the model picker, the next step, Esc, the menu behind an `@`, and what Ctrl+Z takes back.
  - **How it gets the result:** the page can't reach the network, so it hands its notes over by sending a form to the test's own server on this PC. The browser gets a new profile in the temp folder and no way to any other computer. It takes a second or two.
  - **Without such a browser** the test is skipped and says so. `CHROME_PATH` names one in an unusual place.
- **Long texts** (`patterns.test.ts`): the same character or the same block again and again. They kept a search pattern or a function busy for seconds or longer, and each takes less than a second of processor time now (`cpu.ts`), so that a busy PC doesn't fail them. Two searches brought most of them to light (0.19.0), and each found what the other had missed: some 110 functions got every pair of characters repeated, once 3,000 and once 12,000 characters long, and a checker for search patterns (`recheck`) built its own worst texts.
  - **Doubled time:** in a pattern such as `(x*y+)*`, each further character doubles it. The analysis of all 640 patterns with `recheck`, with up to two minutes for one, found four like that, all for the slashes in front of a path.
  - **The square of the length:** many other patterns take that, and so does a function that reads the whole text again for each of its blocks. It counts only for whole texts: the output of a program, a page, a reply.
- **API templates** (`templates.test.ts`): the file that comes with AutomCode, which server gets which template, a missing, broken, changed and older file, and a change that counts from the next message.
- **The problem log** (`problems.test.ts`): what an entry looks like, which lines of a stack are AutomCode's own, which errors count, and the file: each problem once, the latest 200, two windows, the log of an earlier version, a file that the user changed or deleted, and one that can't be written. 3,000 random errors with private text in every field leave none of it in an entry. The session tests collect what is noted too: with servers that are off or fail, wrong keys, stopped replies and wrong calls of the model, that has to be nothing.
- **The diagnostic mode** (`diagnostics.test.ts`): nothing is written without the setting, a turn is there from the message to the end, each step names a function in a file that exists, and secrets, the user's name in every spelling of a path, server addresses and notes that stay in the network stay out.
- **Tools** (`tools.test.ts`): one call at a time, without a session: a file that changed while its card was open, Stop before a write, Undo of a delete, what a search leaves out, a command that names a server that is off, and a secret in the live output of a command. For second brains: the paths that models write, what needs no card and what has one, where a new page goes, the lines of the index, a brain that is off or isn't there, and what is held back. With the real shell: several commands in one line, one with a syntax error, and a program of the project in a folder of `PATH`. With the real Git: a secret file that changed, one shown by its ID, a tag or its folder, the other commands that only read, a repository that is `.docker` itself, a submodule, a clone that isn't complete, a Git that gives no answer, hooks, a repository without `.git`, and the settings that always ask.
- **Diag** (`diag.test.ts`, `diag-run.test.ts`, `diag-output.test.ts`; 0.7.0). `diag-chat.ts` holds what they share: they start PowerShell many times, so they are several files that run at the same time.
  - The check: scripts of every kind with the verdict each must get, among them every way around it that was found while it was built.
  - In a chat, with real PowerShell: card, run and answer with native calls, in the text format and from a code block; Auto with a script that reads, one that changes something, and one it doesn't know; `auto.scope` `edits`; Reject, Stop and a syntax error; umlauts, and a folder with a space and an apostrophe; masking; the environment of a script without a card; long, wide and short output.
  - A pipe that comes as a single command: the way of a script when it only reads, else refused. It runs in the pinned project. In Auto it asks outside the workspace, and before it reads outside the focus. After a Deny, every script asks.
  - Files outside the focus: a script that reads one asks, with a project and without, and one that looks up names doesn't.
  - The chat's folder: what may read it, links, and the cleanup of old ones. The tests that need PowerShell run only on Windows.
- **The system check and the lookup** (`system.test.ts`): what a check prints, the examples that fit a computer, once per chat, and a check that fails. Commands, parameters, properties and variables that don't exist, the example commands and other correct scripts that must get through, and that a script comes back only once.
- **Other computers** (`remote.test.ts`): `test/fake/ssh.mjs` stands in for `ssh` and plays Linux, macOS and Windows computers with real shells on this PC. It covers the connect card and its answers, a script that waits for the check, every script asking in Auto, failed connections, Stop, names that aren't one, and the command for PowerShell remoting.
- **A real model** (`npm run smoke`, `scripts/smoke-llm.mjs`, 0.7.0): 25 tasks, a note for `/remember` and four chats with `/learn`, three times each, to a model on your own server, with the settings of a fresh install, in a temporary project. One of them pins the second of two open folders that have the same files. Four are about made-up second brains: one uses the words of its page, for one only the topics lead there, one names a brain that is off with `@`, and in one a brain can't be used, which the answer has to say. One asks where the user's skills come from. Nine are about attached files: a number in a picture, the same picture one message later, one line of a long log, two values of an invoice as a PDF, one line of a PDF with 60 pages, asked for by its words and by its page, a cell of an Excel workbook, a clause of a Word document by its number, and the rent in a scanned lease. Two are about the next step: a bug has to bring the one that fixes it, and a plain fact none. An answer counts only when it holds a fact the model can't know without the tools, such as a stopped service of this PC. For the note, the right line of `AUTOMCODE.md` has to change, and no other. `/learn` has to bring one page with the facts of the chat and one line in the index of the right brain, add to that page the second time, and save nothing after small talk. Cards get fixed answers: Run only for a script the check rates as reading only, Apply and Replace only inside the temporary folder. The other computer in another one only prints prepared answers. It isn't part of `npm test`, because a real model answers differently each time.
- **Mock LLM** (`scripts/mock-llm.mjs`):
  - Speaks Ollama native, OpenAI SSE and Anthropic Messages SSE on loopback (`npm run mock`, port 11434).
  - A word in the last user message picks the scenario. Phase 2 has: `slow` (for the Stop test), `stall` (idle timeout), `fail` (connection dropped), `error` (HTTP 500), `flaky` (fails once, then works on Retry) and `think` (a `<think>` block). The model list includes a cloud model, which must be refused.
  - **Phase 3 agent script:** each line of the last user message is one directive, and the mock answers with the matching tool call in the style of the request (native in each of the three API styles, or a ```` ```tool ```` block in the text format): `read`, `edit`, `create`, `delete`, `run <command>`, `list`, `search`, `ask`, `outside`, `secret`, `badjson`, `loop`, `announce` and `sneaky`; Phase 5 adds `regex <pattern>` and `searchfile <path> <text>`, and 0.7.0 `script {…}` (a call of `run_diag_script`) and `block {…}` (a script in a code block). `system <name>` (a call of `check_system`), `cut script` or `cut command` (a list without end), `runin <folder> <command>` (a command in one of the folders) and `next <message>` (an answer with a next step) came after that, and then `save` and `nothing` for `/learn`. The table is in the file's header comment.
  - **A model without tools:** `mock-notools:1b` has no `tools` capability, and a request with tools for it gets HTTP 400 "does not support tools", as real servers answer.
  - **A model that sees:** `mock-vision:4b`, or any other with `vision` in its name, says how many pictures came and how large they are. The others refuse a request with a picture, in the words of real servers. Of a scanned page in letters of dots it writes down the text, and of any other two lines that are always the same.
  - **Several servers (Phase 3b):** options and flags set the models (`--models`), the APIs (`--apis`), the path prefix (`--prefix`), a required API key (`--key`) and a missing model list (`--no-model-list`). Tests can then run differently shaped servers side by side on their own ports (`--port`).
  - **Records and tokens (Phase 4):**
    - A summary or handoff request is recognised by its system prompt and answered with fixed text (`MOCK_SUMMARY`, `MOCK_APPROACH`), whatever the last message says. A comparison of notes is recognised the same way and answered by a few simple rules, which are in the file's header comment.
    - Every reply reports its prompt tokens as characters / 4, in the field of each API style. OpenAI style sends them in a usage chunk when the request asks with `stream_options`.
    - Options for the tests: `tokenRatio` scales the counts, `contextLength` reports `max_model_len` in the model list as vLLM does, `listed` adds fields to each model in that list, and `refuses` is a function that refuses a request with HTTP 400, in the words it returns.
    - `tokenDelayMs: 0` streams without timers, so the session tests stay fast on Windows, where short timers wait about 15 ms.
  - The tests run against it, and so does the F5 window with "Run AutomCode (mock server)".
- **Types:** `npm test` starts with the type check of both sides. esbuild only takes the types away, so without it a type error passes every test.
- **The package:** `npm run check-package` looks into the finished `.vsix` ([DEVELOPMENT.md](DEVELOPMENT.md)). Every file that belongs in it is named there or stands in `examples/skills`, so a new one, or one that is missing, shows.
- **Contrast:** `scripts/contrast.mjs` checks every token pair against the targets in section 19.1, and the text colours, type names and numbers of "Follow VS Code theme" with four themes of VS Code.
- **Network scan:** `scripts/check-network.mjs` fails if any file in `src/` or `webview/` other than `net/guard.ts` opens a connection, or any other than `exec/run.ts` starts a process.
- **Documents:** `manifest.test.ts` compares the design tokens in section 19.1 with `tokens.css`. `home.test.ts` checks the layout of section 16, how the default files are written, renewed, kept and restored, and that a mode's file holds word for word what is sent. `docs.test.ts` loads every default skill and the one the README shows, and checks that the default ones get into the `.vsix`, that the README's index has every section, that each feature there has a line **Set up**, that every setting, command and snippet in the README, the guide and [DEVELOPMENT.md](DEVELOPMENT.md) exists and works, that every link between the documents leads to a file and a heading that exist, that every entry of [HISTORY.md](HISTORY.md) that a comment names is there, that the README's pictures stay out of the `.vsix`, and that the README, the guide, the changelog and the lock file name the version of `package.json`.
- **F5:** `.vscode/launch.json` has three configurations, and all of them disable other extensions in the test window:
  - "Run AutomCode (mock server)" starts the esbuild watch and the mock LLM first.
  - "Run AutomCode (two mock servers)" also starts a second mock on port 1234 (OpenAI style, models `big-coder:30b` and `mock-planner:14b`), so discovery finds two servers.
  - "Run AutomCode" is for a real server.
- **Manual acceptance:** a checklist per phase, run in the F5 window, in light and dark, on a small test project.

## 22. Phases and acceptance
What was decided, built, tried and measured along the way is in [HISTORY.md](HISTORY.md). A new entry goes to the end of it. How something works now, and why, belongs in its section here.

## 23. Risks and open points
- **Few real models have been tried:** first `google/gemma-4-e4b`, then another small one, both in LM Studio, and a large one on a server with a key, all of them over the OpenAI-compatible API. Then Claude over Anthropic's own API, in a chat only. The templates of the other online APIs come from their docs. The next step, attached files and scans have only been tried with the large one, and the second brains with that one and with `google/gemma-4-e4b`. Ollama's API style and long chats have been tested against the mock server only. `npm run smoke` tries any model on your own server.
- **The comparison of `/remember` can be wrong:** it can flag a note that is still right, or miss one. The card, the line in the chat and Undo show what was replaced and bring it back. It has been measured with one small model.
- **A next step can be weak or missing.** The model writes it, and a small one may follow the rule less well. The user reads each step before it is sent, and `automcode.suggestNextStep` switches it off.
- **A model can misread a picture,** above all small text, and doesn't say so. The note above the composer only knows how large a picture is, not how large the text in it is. So what matters should be checked, or attached as text.
- **The text of a PDF can be wrong.** It is put together from the places of the letters. In an unusual layout, a value can end up next to the wrong label. Some old fonts don't say which letters they show, and many older Chinese, Japanese and Korean files rely on tables that AutomCode doesn't have. When nothing can be read, the note above the composer says so.
- **The text of a scan can be wrong.** The checks find a page that the model hasn't seen or has made up, but not a single wrong digit. When a server makes the pictures much smaller, more than one wrong value in small print can pass them. So the model hears that the text may have mistakes, and the user can correct it.
- **Some pages with pictures aren't read as scans:** a scanned form on which somebody has typed more than 100 letters, a page that is drawn with lines only, such as a plan, and pictures in Word and PowerPoint files. A screenshot of the page helps there.
- **A model can't add up a long table.** It sees only a part of it, and it isn't good at sums. In Build and Diag it can suggest a script, which needs something on the PC that opens such a file.
- **A server can take less than AutomCode sends.** A proxy that allows less than 1 MB refuses a large picture. Then the answer comes without it, and the chat shows what the server said.
- **The search in the second brains finds words, not meanings.** For a question in other words or in another language, only the topics lead the model to a page, or the whole index when the user names the brain with an `@`. The same goes for the smaller part of a question about two things. So the headings and the lines of `index.md` matter.
- **What a model writes in a second brain can be wrong.** AutomCode checks where a page goes and that the index keeps its lines, not what the page says. The small model that was tried named no source, didn't mark its own suggestions and made up details ([HISTORY.md](HISTORY.md#writing-in-second-brains-0140)). The card shows the text before it is written.
- **`/learn` has been tried with two models,** the large one and `google/gemma-4-e4b`. Their pages held what the chat had found out. When a chat had nothing to save, the small one always offered a page all the same, and the large one sometimes did. The card shows it before anything is saved. A page that is like another one only in its content, not in its title, becomes a second page.
- **Folders in the network have only been tried with a share of the same PC,** not with a NAS. `process.uncHostAllowlist` isn't part of VS Code's API for extensions. If it goes away, a server that the user allows counts only after a restart, and AutomCode says so.
- **`local-only` knows tags, not content.** What an open page says about a private note goes out, and so do the name and the description of a brain. Of a file that isn't Markdown, the name shows in a listing, also when its text has the tag, though not the text. A transcript or handoff is known by the line at its top: one from 0.15.0 or older has none, and one from 0.18.1 or older can name pages that a server outside didn't get. What a model in the network wrote into a file of the project isn't known at all. A transcript in the project is known when a command names it, but not when Git shows it out of a commit, as in `git log -p`.
- **Git goes by the names of files.** A secret in a file with an ordinary name shows in a diff, masked as far as section 15 knows it. On Windows, `git diff --no-index` with two folders also reads what a junction in them leads to, which can be outside the focus, or be notes that stay in the network. A diff program of the user's own (`diff.external`) gets every file, and a `.gitattributes` in the project that says `diff` for a secret file counts more than AutomCode's list. The user's own file for all repositories doesn't count for these commands.
- **Counting looks at every file of a project.** In a cloud folder such as OneDrive, the sizes are known, but `wc` and `grep -l` download each file that isn't on this PC yet. And `Get-ChildItem -Recurse` of Windows PowerShell 5.1 goes through a link in the project, so it also shows the names behind it.
- **The settings of a repository that is there are trusted,** as in VS Code's own source control. A project that was copied with its `.git` folder, such as from a ZIP file, brings them along. A script in the project that they already name, such as a filter, is an ordinary file, so Auto can change it.
- **The saving with Claude's cache is calculated,** and how an API declines a request, or says that it is busy, comes from its docs. None of it has been seen with a real key.
- **The test of the chat page isn't VS Code.** It shows that the page draws and answers as it should. How it looks in a theme, and what VS Code does around it, still takes a look in the real window.
- **Embedding models are recognised by name.** One with an unusual name, on a server that doesn't report a family, can still become the default. `automcode.model` fixes that, and the model picker shows "embedding model" where the guess works.
- **Commands see names, not files.** Rule 6 of section 12 looks up each argument on disk, but a command can still reach a file by a name it builds at run time, for example through a script it runs. Such commands are not on the safe list, so they ask.
- **The README's pictures** are loaded from GitHub when someone opens AutomCode's page in the Extensions view. VS Code does that, not AutomCode; the chat view itself loads nothing.
- **Small models** may still struggle with tool calling. The mitigations are in section 9; the text fallback is the escape hatch.
- **Switching models** (Phase 3b) throws away the server's prompt cache. On a single GPU the server may also unload one model to load the other, which takes a while for large models. The model therefore changes only with the mode, never inside a Build loop, and two modes on one GPU work best with models that fit into memory together.
- **Drops on the chat depend on VS Code.**
  - **The block:** VS Code 1.151 turns off pointer events on every webview while a drag from its own window is in progress. Only a `drag` or `dragover` event with Shift held turns them back on.
  - **From another program,** files reach the chat without Shift when they come straight onto it. When the drag passes another part of VS Code's window first, it needs Shift too.
  - **Reports:** since VS Code 1.140, users on Windows and Linux report that such drops don't arrive even with Shift.
  - **Fallback:** the Focus view doesn't depend on this, so it is the dependable drop target. The overlay on the chat helps where drops do arrive.
- **The Secondary Side Bar can be closed.** Then the chat isn't visible until you click the AutomCode icon, press Ctrl+Alt+B or run Open Chat. The README says so.
- **Unix syntax from small models:** a command reaches PowerShell unchanged (section 12), and a model may still write `&&`, `export` or `rm -rf`. Windows PowerShell 5.1 doesn't know `&&`, so the command goes back to the model with the syntax error, and in PowerShell 7 each side is judged on its own. The other two are no commands that only read, so they ask.
- **The check of a Diag script can miss something.** It reads the text of the script, not what every command does inside. The lists are short and closed, nothing unknown runs by itself, and `automcode.auto.scope` set to `edits` makes every script ask. In Auto, a script may look up the names of all files on this PC and read the ones in the focus. On Windows it may also list the programs that run, with their command lines. Some programs get a password there, and then the output is only masked (section 15). A script for `sh` runs by itself only on macOS and Linux, and only when it is made of simple commands that read (section 12). One for another computer always asks, so the user should read it.
- **Another computer does what the user approves,** with the rights the user has there. AutomCode can't undo anything on it, and a script that was stopped here can go on there.
- **The lookup of properties leans on PowerShell's completion.** It has been compared with the real objects of 88 commands and with 129 scripts that a model wrote, in Windows PowerShell 5.1 and in PowerShell 7. A wrong list costs one round trip, because a script comes back only once.
- **Linux and macOS have only been tried with stand-ins.** The check of the system ran in a real `sh`, but on Windows, with stand-ins for programs such as `uname` and `systemctl`. The commands for these two systems have not run on a real computer yet.
- **PowerShell remoting has only been tried up to the connection,** and the command for it with a stand-in. SSH was tried with the real `ssh` of Windows against a server on the same PC, for both kinds of systems.
- **`npm run …` as a safe command** is only as safe as the project's scripts.
- **Token counts are estimates until the server counts.** Four characters per token is rough, for code and for languages other than English. The first counted reply calibrates the estimate for its model, within a third and three times. A server that sends no counts stays on the estimate, so automatic compaction may start earlier or later than at 85 %.
- **A summary can lose details.** What a compaction's summary leaves out is gone for the model, though not from the chat or the transcript. Automatic compaction doesn't ask first; its notice says that it happened and holds the summary.
- **Transcripts and saved chats hold the project's code and command output.** Masking catches the patterns in section 15, not every secret. A transcript should be read before it is shared.
- **Saved chats and attached files add up.** They stay until the user deletes them, in the list of chats, in the Focus view or in the folder. Most chats are well under 1 MB, but an attached file can have 20 MB.
- **A mode's file can make a mode worse.** A user who drops the rules about tools gets a model that uses them badly, and a changed file doesn't get the improvements of an update. Deleting it brings the current original back.
- **The problem log doesn't see everything.** Some parts handle an error on their own, such as a search that skips a file it can't read, and that isn't noted. If AutomCode doesn't start at all, only VS Code says so. Two windows that write at the same moment can lose an entry. And without the text of an error, an entry shows where something broke, but not always why.
- **Marketplace:** AutomCode is on the VS Code Marketplace: 0.6.0, 0.7.0 (the state of f0f147b), 0.8.0 (319b944), 0.8.1 (ec7f697), 0.9.0 (171eb08), 0.9.1 (357db9c), 0.10.0 (47a624b), 0.11.0 (8510cb8), 0.12.0 (bf17bfe), 0.13.0 (a509567), 0.14.0 (8a02a02), 0.15.0 (dec3b49), 0.16.0 (d088122), 0.17.0 (62652ad), 0.17.1 (d65078f), 0.17.2 (e73265a), 0.17.3 (e053982), 0.18.0 (90b058a), 0.18.1 (5c66544), 0.19.0 (188a306), 0.19.1 (4e77185) and 0.19.2. It takes a number only once. So what comes after a release goes under "Unreleased" in the changelog, and the next release needs a new number in `package.json`. The Marketplace shows the README of the package, so the README has to be right before the package is built, also what its Status says about features that aren't published yet. Open VSX is still open.
- **Pages, descriptions and attached files can try to steer the model.** Their text is labelled as data in the system prompt, in messages and in tool results, but a model can still be influenced by what it reads, also in a picture. Take them from sources you trust, and keep Auto off for that chat if you don't.
- **Hosts are classified by name.** The guard looks at the host name, not at the address it resolves to, so a public-looking name that resolves to a LAN address counts as public. This applies to every connection AutomCode makes, and it was true before links were added.
- **Pages are read as text, not as a browser.** Scripts never run, so a page built with JavaScript shows little. Masking catches the patterns in section 15 in what the model receives, not every secret on a page.
