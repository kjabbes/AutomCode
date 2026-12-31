# History

What was decided, built, tried and measured along the way, and why. How AutomCode works now is in [ARCHITECTURE.md](ARCHITECTURE.md), which links to the entries here that say more. Not every version has an entry: what was decided and tried for the others is in the sections there. A later version may have changed what an entry describes. What each version brought for its users is in [CHANGELOG.md](CHANGELOG.md). Up to 0.18.1 this was section 22 of ARCHITECTURE.md, so "this document" and the section numbers in here mean that file, unless another one is named. A new entry goes to the end.

## Phases and acceptance
| Phase | Content | Acceptance |
|---|---|---|
| 1 | Research, design, architecture (this document) | Docs reviewed, open questions answered |
| 2 | Extension skeleton, CSP, network guard and its test, the full design system (light/dark, welcome, composer), discovery, streaming chat, Stop, the 3 modes, mock LLM | Live chat in the F5 window against a real endpoint; the look matches section 20 in light and dark |
| 3 | Pinning and chips, tree-first context, the 8 tools, tool rows, diff view, checkpoints and Undo, Manual ↔ Auto with the command policy, question and plan cards | A safe change in a test project: diff, apply, undo; Auto runs `npm test` but asks for `git push` |
| 3b | Several servers (`automcode.servers`, one entry each, set up from the URL in the server's docs), a model per mode, context size and temperature per server, Add LLM Server, the model picker grouped by server (section 8) | With two servers (two mock instances), Plan replies come from one and Build replies from the other, and the header and reply meta say which; an existing `server.url` setup works unchanged; a hosted endpoint works with one settings entry; all tests green |
| 4 | Transcript writer with the secret filter, the fixed-folder setting, the Transcript and Handoff actions, the context line and `/compact` | A complete transcript and a condensed handoff in the right place, with secrets masked |
| 5 | Hardening: server off, bad tool JSON, large folders, Windows paths, contrast check, `.vsix` packaging, install and usage guide | All tests green; the `.vsix` installs into a clean VS Code profile |

### Phase 2 status
**Built:** the guard, all three provider styles, discovery, the chat session with Stop and Retry, the three modes (as a system-prompt line, with no tools yet), the design system in light, dark and the VS Code mapping, and the mock LLM.

**Visible but inactive until Phase 3:**
- The `@` button is disabled; its tooltip says that pinning comes in Phase 3.
- The Manual/Auto toggle only stores its state, because nothing needs approval yet.

**Simpler than the final design:**
- The model picker lists every local model, because tool support only matters once tools exist.
- The Ollama context check (smaller context than requested, partial GPU offload) writes to the AutomCode output channel. The sidebar shows it with the context line in Phase 4.

### Phase 3 status
**Built:**
- Pinning with `@`, the "Add to Chat" menus, chips and the focus badge; tree-first context; `AUTOMCODE.md`.
- The 8 tools, called natively in all three API styles, with the text format as an opt-in fallback.
- Tool rows and all cards (section 20.3), the diff editor with Apply and Reject, checkpoints and Undo.
- Manual ↔ Auto with the command policy and the PowerShell runner.
- The loop guards: iteration limit, failures in a row, repeated calls, the Build nudge, the plan card.

**Acceptance:** the two acceptance flows run as session tests against the mock server: diff, apply and undo; Auto runs `npm test` but asks for `git push`. (Since 0.6.0 Auto runs `npm test` only when the user lists it.) The run in the F5 window against a real endpoint is still open, because the endpoint isn't chosen yet.

**Found by the tests and fixed:**
- Three ways past the command policy in Auto: quotes in the middle of a word (`git diff --output="../../x"`), PowerShell's colon syntax (`Get-Content -Path:..\..\x`) and PowerShell drives (`Get-ChildItem Env:`). All three now ask, and each has a regression test.
- Re-indenting moved every replacement line by the first line's offset, so nested lines came out wrong.

**Decisions made while building:**
- Files are written with `fs` after a checkpoint, not through a `WorkspaceEdit`. A dirty editor gets the unsaved card first (section 13).
- Commands run in the project root, not in the pinned folder: build and test scripts expect the root.
- Rejecting an edit, a delete or a command ends the turn. Denying outside access or a sensitive file doesn't (section 9).
- "Allow once" covers one call. Reading and then editing a file outside the focus asks for each call, and the edit still shows its card; "Add to focus" avoids the repeats.
- Pins stay when you start a new chat; Auto goes back to Manual.
- Without native tool support, AutomCode chats without tools unless the text fallback is on.
- `git show HEAD:file` asks even in Auto, because `HEAD:` looks like a PowerShell drive. The check errs on the safe side.

**Moved to later phases:** slash commands, the context line and the token budget (Phase 4), the PNG icon for the `.vsix` (Phase 5). Drag and drop came after Phase 3b, through the Focus view (see "After Phase 3b" below).

### Phase 3b status
**Built:**
- `automcode.servers`, one entry per server. The URL as the server's docs give it is enough; the API, the path prefix and a short name are worked out from it.
- A model per mode (`automcode.models`), with `automcode.model` as the default. Both take a model name or a server name.
- AutomCode: Add LLM Server, the model picker grouped by server, Set API Key per server, and the API key prompt when a server answers 401 or 403.
- Context size and temperature per server; tool support per server and model.
- The header, the welcome view and the reply meta for several servers.

**Acceptance:**
- **Session tests:** the flows run against several mock servers:
  - Plan on its own server while Build keeps the default.
  - The fallback when a server is down.
  - One entry with an endpoint URL.
  - A server that needs a key.
  - A gateway without a model list.
- **Commands:** Add LLM Server, the model picker and Set API Key were driven against mock servers through a scripted VS Code stub.
- **Still open:** the run in the F5 window against a real endpoint.

**Decisions made while building:**
- An entry's server counts as allowed by the guard (section 7). Adding a server then takes one setting, and the list is as protected as the allowlist.
- With `automcode.servers` set, only those servers are probed. Discovery runs only while nothing is configured.
- `name` replaced the planned `id`. It is optional and derived from the host, so the shortest entry is `url` plus `model`.
- A mode's model is a model name or a server name, not a `{server, model}` pair. The server name covers two servers with the same model.
- `apiPrefix` is not a setting: the URL carries it.
- Keys stay in SecretStorage, never in settings. Add LLM Server stores a key only after the server has accepted it.
- The summary model moved to Phase 4, where compaction needs it.

**Fixed along the way:** the Remote header showed the status dot next to the globe. It now shows only the globe.

### After Phase 3b: drag and drop and the Secondary Side Bar (0.3.2)
**Built:**
- The chat and the Focus view in the Secondary Side Bar by default, or in the Primary Side Bar (`automcode.location`). Two move commands, also as a button in the chat's title bar, and Open Chat.
- The Focus view: the pins as a native list that takes drops from the Explorer, editor tabs and the file manager, with Unpin, Delete and Unpin All.
- Drops on the chat from the Explorer and editor tabs, with an overlay, where VS Code passes them on. The host pins only paths inside the workspace.

**Acceptance:**
- **Unit tests:** drop parsing, the host checks and the manifest checks (section 21), all green.
- **Built extension:** activation and the new paths were driven through a scripted VS Code stub: a drop on the Focus view, drops on the chat inside and outside the workspace, malformed drop messages, Unpin and Delete, and both moves.
- **Overlay:** checked in a browser in light, dark and at 280 px. A text drag leaves it hidden, and a drop posts every item from VS Code's own list.
- **Still open:** a run in the F5 window. It should show where the chat appears, how the views split the height, and whether drops on the chat arrive with Shift on Windows.

**Decisions made while building:**
- **Why a Focus view:** VS Code blocks webviews during drags from its own window (section 23), so a dependable drop target had to be a native view. Tree views receive every dragged item through the stable API.
- **Empty state:** the Focus view shows a message instead of welcome content. VS Code hides a tree behind welcome content, and welcome content takes no drops.
- **Two trust levels:** a drop on the Focus view may pin anything on the computer, like Add to Chat, because VS Code delivers the data. A drop on the chat pins only what is inside the workspace, because the webview delivers it.
- **The engine moved from 1.95 to 1.106.** The `secondarySidebar` container is stable from 1.106, and older versions would put its views into the Explorer.

### 0.3.3: the Activity Bar icon stays
**Found in review:** in 0.3.2, with the chat on the right (the default), the AutomCode icon was missing from the Activity Bar. VS Code hides an extension's container once none of its views shows, and both views had moved to the Secondary Side Bar.

**Built:** the launcher view in the Activity Bar container (section 20). A click on the icon opens the chat on the right. The side bar on the left shows a short note with Open Chat and Move Chat Here.

**Acceptance:**
- **Unit tests:** the container has a visible view for both locations, and the note links to commands that exist.
- **Built extension:** these paths were driven through the VS Code stub:
  - Showing the launcher opens the chat on the right.
  - Hiding it does nothing.
  - A late event after the chat has moved to the left does nothing.
- **Still open:** the run in the F5 window.

**Decisions made while building:**
- **Open on show:** the chat opens as soon as the launcher shows, so a click on the icon reaches the chat without a button. VS Code reports a tree's visibility right after the tree registers. So this also works when the click is what activates the extension (checked in the 1.151 build).
- **Side effect:** while the launcher stays open on the left, reloading the window opens the chat on the right again. It was the view left open, so the chat is what the user was working with.

### Phase 4 status: Diag mode first
**Built:**
- Diag, the fourth mode: in the mode picker, the header, `automcode.models.diag` and the welcome view's "Find problems" action.
- Its own read-only command list (`DIAG_COMMANDS`), checked by `classifyDiagCommand`. A refused command is an error row that names the list; no card is shown.
- The Diag rules in the system prompt: read-only, ask first, scripts for remote systems, findings as a list.

**Acceptance:**
- **Session tests:** Diag offers no write tool and runs none, even when the model asks; a read-only command asks in Manual and runs by itself in Auto; `npm test` is refused without a card; `git diff --output` is refused in Auto too.
- **Unit tests:** the tool list for Diag, the Diag prompt in both tool formats, the command list and its refusals, and `automcode.models` with a `diag` entry.
- **Still open:** the run in the F5 window. The rest of Phase 4 follows in the next section.

**Decisions made while building:**
- **No remote access from Diag.** SSH and PowerShell remoting are refused, because nothing can show that a remote command only reads. A script the user runs keeps that decision with the user. Remote commands after a per-command OK could come later, if asked for. They were: see [Diag looks first](#diag-looks-first-then-runs-what-fits-080).
- **A fixed list, not a setting.** `automcode.auto.safeCommands` can't widen Diag.
- **No new tool and no file, until 0.7.0.** The script was a code block with the Copy button. That is still so for another computer. On this PC, Diag now runs its scripts itself (see [Diag on this PC](#diag-on-this-pc-070)).
- **A refusal is an error row.** It counts toward the automatic correction limit, and the model can try a read-only command instead.

### Phase 4 status: transcripts, handoff and the context line
**Built:**
- Transcripts (section 16): one Markdown file per chat from its first message on, kept up to date while the chat runs and masked as a whole. They go to the folder from the settings, the pin's workspace folder, the first workspace folder or VS Code's storage.
- The handoff document: built in code from the chat's record, with one paragraph from the model, or a marked placeholder when the model doesn't answer.
- The context line (section 14), with the token estimate calibrated by the server's counts, and the context size from the entry, the server or the setting.
- `/compact`, the Compact link from 70 %, and automatic compaction at 85 %. Summaries use `automcode.models.summary`, else the model of the latest request's mode.
- The slash menu, the Transcript and Handoff buttons, "Open last transcript" on the welcome view, Use as Context, and a card that offered to add `.automcode/` to the project's `.gitignore`. (Since 0.6.0 the folder ignores itself, and the card is gone.)

**Acceptance:**
- **Unit and session tests:** section 21, all green.
- **Built extension:** these paths were driven through the VS Code stub:
  - A chat in a window without a folder writes its transcript to storage, and no `.automcode/` folder appears anywhere else.
  - Create Handoff shows its progress, opens the document and offers Use as Context. Use as Context starts a new chat with the handoff pinned.
  - Open Transcript opens the last transcript as a preview.
  - `/compact` adds its notice.
- **Look:** checked in a browser in light, dark and from 280 to 360 px wide:
  - the context line at 74 % and at 94 %, and its tooltip;
  - the compaction notice with its summary open;
  - the `.gitignore` card (gone since 0.6.0), open and decided;
  - the welcome view with the last transcript;
  - the slash menu.
- **Still open:** the run in the F5 window against a real endpoint, on a small test project that is a git repository:
  1. Send a first message. `.automcode/transcripts/` gets a file named after it, and `git status` doesn't list the folder.
  2. Send a message with a made-up password, such as `password = "hunter-2026"`. The transcript shows `password = "«masked»"`.
  3. In Build, let AutomCode change a file, apply the change and undo it. The transcript's Changes table lists it as Undone, with its checkpoint.
  4. Click Handoff. A document opens in `.automcode/handoff/` with the model's paragraph and a link to the transcript that opens it, and a message offers Use as Context.
  5. After a few more requests, type `/compact`. A notice marks the point, the context line drops, and the next reply still knows the task.
  6. Open the transcript and click Use as Context in the editor's title bar. A new chat starts with the transcript pinned.
  7. Hover over the context line after the first reply. The tooltip says the count is the server's own, unless the server sends no counts.

**Decisions made while building:**
- **Rewritten, not appended.** The plan was an append-only file. The writer now renders the whole transcript again from the chat and replaces the file through a temporary file. A card decided later, a stopped reply or an Undo then shows up where it belongs, and the file is never half written.
- **Masked as a whole.** The filter runs over the finished document, so no part of a transcript can skip it.
- **One LLM call per handoff,** for the "Architecture and approach" paragraph. The rest comes from the record, so the handoff still opens when the model doesn't answer.
- **The last two requests stay whole** in a compaction, so the model keeps the current task word for word. Only what the model sees changes; the chat and the transcript keep everything, and the notice holds the summary. (Since 0.12.0, only the last one stays when the two don't fit into the context together.)
- **Automatic compaction is checked before every model call,** also inside a Build loop, so a long run doesn't fill the context unnoticed.
- **Token counts only while the server takes the question.** OpenAI-style servers count tokens in a stream only when asked with `stream_options`. A model that refuses the field gets the request again without it, and the count stays an estimate for that model.
- **No files in untrusted workspaces.** Their transcripts go to VS Code's storage, like those of a window without a folder.
- **The `.gitignore` card asks and never writes by itself,** once per folder and window, and only where git would commit the files. (Since 0.6.0 there is no card: a new `.automcode/` ignores itself, and the project's `.gitignore` is never touched.)

**Found by the tests and fixed:**
- A rule such as `.automcode/**` ignores the files but not the folder, so the first `.gitignore` check showed the card anyway. It now checks sample files, as git sees them.
- The session tests took 88 seconds: the mock's 1 ms delay per word waits about 15 ms on Windows. The mock now streams without timers when the delay is 0, and the suite runs in about 20 seconds.

**Fixed along the way:**
- In a sidebar of about 300 px, the two new buttons cut the model name down to "Local ·". Under 340 px the focus badge now shows only its pin.
- A summary input that was still too long after the oldest turns went could cut the earlier summary. It now cuts the start of the long message instead, and secrets are masked before any cut.

### Links: web pages and API descriptions (section 14.1)
**Built:**
- `link/`: the download with its limits and refusals, and the classification of what a link holds.
- `api/`: OpenAPI 3, Swagger 2 and other JSON: parsing, schema reading, and the texts (overview, operation, schema, prompt summary).
- `page/`: the HTML reader, and a page's parts, sections, search, overview and prompt summary.
- Links in a message are read at the start of the turn: one card per new host with "Allow for this chat", then the overview in the system prompt. `read_link` is in every mode that has tools (nine tools in all) and answers from the copy in the chat.
- Redirects only on the same host (an option of the guard then, the rule for every request since 0.6.0), the card in the webview, and the transcript line for its choice.

**Acceptance:**
- **Unit tests:** `test/api.test.ts` covers both document formats, the overview, operations, schemas with allOf and a cycle, lookups, filters, caps, JSON answers, masking, link finding, and reads against a local server (one GET, error answers, the size limit, the timeout, Stop, same-host redirects). `test/page.test.ts` covers entities, the main part, headings, lists, links, code blocks, tables, broken markup, title and description, parts that add up to the text, sections, search, the overview, classification and binary refusals.
- **Session tests:** the card and the overview in the next answer; Don't read sends nothing; one operation or one section from the copy, with no card and no request; Allow for this chat; New chat asks again; a host the settings allow needs no card; a redirect to another host, a plain-http public link and a PDF are refused; a page that only runs its script says so; a long page is read part by part; a text document is read by its headings; secrets are masked in the row and in what the model gets back; eight links per chat; Stop ends the read.
- **Still open:** a run in the F5 window against real pages and descriptions. Not planned: YAML, keys or logins for private links, calling an API's endpoints, and running a page's scripts.

**Decisions made while building:**
- **Consent per host, not a setting.** For links only, a host can be contacted without an entry in the settings, after the user's OK on a card. Section 7 says so, and nothing else changes.
- **Read before the answer.** Links in the latest message are read at the start of the turn, so a small model gets the overview without having to call a tool.
- **One tool for every link.** `read_link` answers for an API description and for a page. An argument that doesn't fit the link is explained in the answer rather than refused.
- **A tokenizer, not a browser.** The HTML reader doesn't run scripts, load images or follow frames. It reads what the server sends, which is what a documentation page is.

### Phase 5 status: hardening and the `.vsix` (0.5.0)
**Built:**
- **Server off** (section 8, "Looking again"): Send stays on while no server answers, a message or Retry looks again, and a reply that loses its server starts a search at once. The error reply names the probed addresses, or the server's own problem, and says what to do.
- **Bad tool JSON and server output:** each provider reads every field through type checks (section 8). Tool-call repair and validation (section 9) were already in place; the fuzz test now holds them to "never throws, always well-typed".
- **Large folders:** the walker stops counting 5000 entries past its limit, checked per entry rather than per folder, so a folder with 100,000 files ends quickly; listings then say "over 5000 more". Sorting uses one collator instead of `localeCompare` with options, which builds one per comparison.
- **Runaway regex:** `search_code` with `regex: true` runs in a worker thread, 2 s per file (section 10).
- **Windows paths:** names that end in a dot or a space are refused (section 14); secret files are recognised under the name Windows opens, by their real name on disk for reads, edits, deletes and searches (section 15), and for command arguments in Auto (section 12, rule 6).
- **Embedding models** are no longer the default (section 8).
- **Contrast check:** `scripts/contrast.mjs` has run in every `npm test` since Phase 2, so the item was done; 78 pairs pass in light and dark.
- **Packaging:** `media/icon.png` (256 px, drawn by `scripts/icon.mjs`), `icon`, `bugs` and `homepage` in `package.json`, and `npm run package`, which runs `@vscode/vsce` 4.1.1 through npx with `--no-dependencies` (esbuild bundles the runtime libraries). `.vscodeignore` also leaves out `.automcode/`, `.vscode-test/` and `.vsix` files.
- **Guide:** [GUIDE.md](GUIDE.md) for installing and using AutomCode, [CHANGELOG.md](CHANGELOG.md), and an Install section in the README.

**Acceptance:**
- **Tests:** section 21, all green, with the network scan and the contrast check. Once, by hand, the fuzz tests also ran with 20,000 streams per API style, 200,000 tool calls and 150,000 replies: all green.
- **The package:** `automcode-0.5.0.vsix`, 12 files and 158 KB: the three bundles, `package.json`, README, GUIDE, CHANGELOG, LICENSE and the two icons. It holds no source, maps, tests or personal paths, and the bundle's one `fetch(` is the guard's.
- **A clean profile:** `code --user-data-dir <new folder> --extensions-dir <new folder> --install-extension automcode-0.5.0.vsix` installs it, and `--list-extensions --show-versions` lists `kjabbes.automcode@0.5.0`. The installed bundles passed the stub harness that drives activation, every command and the main flows.
- **Still open:**
  1. Open VS Code with that profile. The Extensions view shows the icon and the README. The Activity Bar shows AutomCode, and the chat opens on the right.
  2. Send a message with no server running. The reply names the probed addresses. Start the server, press Retry: the reply arrives and the header shows the server.
  3. The F5 checks of Phases 2 to 4 against a real endpoint.

**Decisions made while building:**
- **Send stays on while offline.** A message is the natural moment to look again, and an error reply with Retry says more than a greyed-out button. Only a running search turns Send off, for its few seconds.
- **At most one search per 30 s while a server is down,** so with one dead server among several, a message doesn't wait for its timeout every time. A mode without a model looks again at once.
- **A worker, not a step limit.** Node's regular expressions can't be given a step limit, and `vm` with a timeout would block the extension host for the whole timeout. The worker gets the pattern as data, and plain queries stay in place, since an escaped pattern can't backtrack.
- **Embedding models by name.** Ollama's `/api/show` would take one request per model, and the other servers can't say. The guess only orders the models, so a wrong guess costs nothing.
- **The icon is drawn in code.** A browser would render the SVG with less code, but it could make network requests of its own; the script writes the same bytes every time.
- **vsce through npx with a fixed version,** as section 4 planned, rather than a dev dependency that would add about a hundred packages for everyone who runs `npm install`.
- **Version 0.5.0,** not 1.0.0: 1.0.0 should follow the acceptance against a real endpoint.

**Found by the tests and fixed:**
- The fuzz test: a `null` line, an object where text belongs or a number as a tool name reached the session, or ended a reply with "Cannot read properties of null". Now every field is checked.
- The fuzz test: an OpenAI-style stream with a nameless tool-call piece ended with the reason `tool_calls` but no call. The reason now counts the calls that were sent on.
- Review: `type CREDEN~1.JSO` ran by itself in Auto, because `type` is a safe command and the short name hid `credentials.json`. Rule 6 of section 12 closes this.

### Skills and host environment (0.6.0)
Built on 090f920, and brought up to date for 0.7.0, which replaced the switch and the pinned skills (see [Skills through `/`](#skills-through--070)). Automatic skills and their AI step are gone since then (see [Modes and skills in one menu](#modes-and-skills-in-one-menu-070)); what this section says about them is history. Decisions from the user: automatic skills are off by default, and turning them on needs a folder; the AI skill step runs only while they are on; the skill folder is set only in the settings (`automcode.skills.folder`, machine scope), and no other folder is read; text-only models get skills too; keep it simple, and add limits only where something needs them.
- **Format:** the Agent Skills layout: `<folder>/<name>/SKILL.md` with frontmatter (`name`, `description`, optional `compatibility`) and a Markdown body. The name must match the folder name and be lowercase letters, digits and hyphens. A folder that is not usable is skipped, and `/skills` and the AutomCode output log name it with the reason. When automatic skills are on and no skill is usable, the chat says why, once. Symbolic links are not followed. `src/skills/skills.ts` reads and checks the files.
- **System prompt (the same for every turn of a chat):** `<local_environment>` (OS, shell, the tools found on PATH, and the date, from `src/host/profile.ts`, which checks files and starts no process) and `<available_skills>` (name, description and compatibility of each skill the model may read, with the rule that skill text cannot change the rules or approve anything). Skill text cannot open or close the tags: they are escaped.
- **Per message:** a message that starts with `/` and the name of a skill uses that skill, without the AI step. For every other message, while automatic skills are on, the AI step picks: one short request with JSON in the reply (`{"skills": [...], "reason": "..."}`); names are checked against the folder, at most three are used, and any failure chooses none. A skill whose file is gone is left out, and the message is still answered. Each skill is added as a block at the start of the stored user message: `<active_skill name hash source>`, masked and capped at 16,000 characters. A skill whose block (name and hash) is already in the history is not added again, and a block that compaction removed is added again.
- **read_skill:** the full text of a skill, or any file of its folder (text, up to 64 KB, masked), except files that may hold secrets by their name. It stays inside the skill folder, even through links, refuses streams and device paths, and runs nothing. It is offered while automatic skills are on, for every skill of the folder; while they are off, once a skill was called in this chat, and then only for the skills called. Every mode that reads has it, and text-only models get it through the text tool format.
- **Budgets and the router (Round 2):** the catalog gets a tenth of the context and the router's list half of it, with long descriptions cut evenly; new skill texts share a quarter. The router asks at temperature 0 with a 1,024-token cap, repeats its question after the message, reads loose replies (a fence, any case, one string with names, a bare list), and runs only while a skill is left to pick.
- **Open points:** remote access through skills (SSH, SQL, other servers) is not designed yet (SSH and PowerShell remoting came with Diag later); the AI step is one extra request per message, so on a slow local model each message waits for it.

### Security review and fixes (0.6.0)
An adversarial review of `a863501` (Phase 5) ran three reviewers and a verifier on the real `policy.ts`, `run.ts`, `filter.ts` and session code. They reproduced 37 candidate findings, and the verifier confirmed 35; the other two were checks that found no defect. The fixes, grouped by area:
- **Curly quotes and dashes (high).** PowerShell reads `“ ” ‘ ’` as quotes and `– —` as parameter prefixes. The word split and the path checks didn't see them, so `type “.env”` and `type “..\outside\key.pem”` were safe in Auto, and `type –Path:…` skipped the `-Path` check. Any character outside plain ASCII asks now (section 12).
- **Command shapes (high).** `node --version --run test` ran a package script, so a version check matches only as the whole command. `git -O<file>` reads an order file, so it asks. `--output` asks for every command (fixed earlier).
- **Untrusted workspace (low to medium).** Undo and the `.gitignore` card wrote files after the workspace was distrusted in the same chat, and pin sizing read folder listings and ignore files. All three check the workspace's trust now. A test covers undo; the `.gitignore` card and pin sizing are covered by code review only.
- **Masking that broke code (high and medium).** The rules added in 0.6.0 masked ordinary code and prose: `"js-tokens": "^4.0.0"`, `"token_type": "Bearer"`, `pass_threshold: 0.75`, `?key=` and `?auth=` parameters, a string used as a ternary value, backtick pairs across prose, and `Bearer OAuth2.0`. Now a key is secret only when its name ends in a secret word, bare `pass` is gone (`DB_PASS` still counts), a query parameter needs a secret name and a value of 8 or more URL-safe characters, a `Bearer` token needs a digit or 30 characters, and backticks never pair. The false positives are kept as tests.
- **Masking that missed secrets (medium and high).** Trailing comments and spaces stopped the line rule; `Authorization` schemes other than Bearer, `curl -u`, `X-Api-Key` headers, indexed and `_KEY` names, `$env:` and `set` lines, numbers under password keys, `AccountKey=`, Stripe and npm tokens, PGP blocks, `name:line:` prefixes from `Select-String`, query parameters such as `client_secret` and `X-Amz-Signature`, and extensionless `.aws/credentials` and `credentials` files were not masked. They are masked now.
- **Search that leaked through its answers (medium).** Matching used the unmasked text, so a query could learn a secret one character at a time, and a private key's body lines were shown raw. Search matches the masked text now, with every line break kept (`maskSecretsKeepingLines`), so a body line is masked and the line numbers hold.
- **The static network check (high and medium).** The check worked on lines: it skipped lines that began with a comment marker, missed `globalThis['fetch']`, `import()`, `createRequire`, `process.binding`, `dns`, `.cjs` and `.tsx` files, and CR-only and U+2028 line ends. It reads tokens now (section 7), and `test/network-scan.test.ts` covers each probe.

Kept from the 0.6.0 draft: the trust gate in `executeTool`, the child-process rule, the status colours, Node 22, the warning for keyed plain-http servers, and port 9931, which is the llama.cpp default and stays. The draft's GitHub Actions workflow was removed again: the project uses no CI service, and `npm test` runs locally before each commit.

Open, not fixed in 0.6.0:
- `--text-faint` is 3:1, below WCAG's 4.5:1 for small text, and it is used as text in about 15 places. Raising it changes the look, so it needs a design decision.
- The VS Code look takes its colours from the editor theme, which `scripts/contrast.mjs` cannot read. (Since then, it checks the text colours with four themes of VS Code: section 19.1.)
- `git` runs repository configuration: a `diff.external` or `core.fsmonitor` in the repo can start a program during a "safe" git command. AutomCode does not check the configuration. (Since then, a model can't change it without a card: section 12, rule 11.)
- `mysql -pSECRET` puts a secret in the command line, which is not masked. (Since then, it is, when it looks like one: ARCHITECTURE.md, section 15.) A secret in a command output with no name or known shape is not masked either: masking recognizes secrets by name and by shape.
- Not recognized yet: camelCase `Pass` (`dbPass: x`), `pw:`, and a value on the line after a bare `API_KEY=`.
- The command tests drive Windows PowerShell, so they run only on Windows; on other systems they are skipped.

### Review of the whole project (0.6.1)
Every source file, test, script and document was read against the others. The changelog lists what changed for the user. These rules came out of it:
- **Code or password?** Masking takes the rest of a line as the value, and `isCode` in `src/secrets/filter.ts` decides whether that is code that only names a secret. The more a line looks like a config file, the more its value has to look like code: in `KEY=value`, everything after the `=` can be the password. Over 1,830 real files (297,000 lines), the old rules masked 45 lines and the new ones 43; the differences are the intended ones.
- **A turn belongs to its chat.** New chat ends the running turn. Its last step still goes into the old chat and its transcript, and nothing of it reaches the new one. Everything that belongs to a chat is a field of `Chat` (`src/chat/chat.ts`), and a turn gets the chat it started in as a parameter, so no step has to check whether it is still the open one.
- **Look again after a card.** A card can stay open for long. A change is written only while the file is still what the card showed, and a delete saves the file as it is at that moment.
- **What AutomCode learned about a model** (tools, system role, context size) is learned again after Find LLM Server and when a server comes back. New chat forgets only the context sizes.
- **Settings are written where they count.** A model choice goes into the workspace settings when they have a value of their own. Add LLM Server stores the API key with its last step, never before.
- **The code around VS Code has tests now:** `test/fake/vscode.ts` stands in for the `vscode` module (section 21).

The open points of 0.6.0 above still hold.

### Skills through `/` (0.7.0)
Decided by the user: one place for commands and skills, as in Claude. The `@` button, the Skills switch and the skill chips are gone, and a typed `@` is ordinary text. The points about automatic skills are history: see [Modes and skills in one menu](#modes-and-skills-in-one-menu-070).
- **What a `/` means** is decided in one module, `src/shared/slash.ts`, for the menu and for the session, so both read a text the same way. A command is the whole text. A skill call is the exact name, in lowercase, followed by a space, a line break or the end. Everything else, such as `/usr/bin`, is an ordinary message.
- **A skill belongs to the message that names it.** Its text stays in the history, so follow-up questions still see it, and a second call doesn't add it again while it is there. New chat forgets the called skills.
- **Automatic skills only decide whether the AI picks.** While they are off, the model knows of no skill until one is called. After that, its list and `read_skill` hold the called ones and no others. (Since 0.10.0 it also hears where skills come from, see [Where the skills are](#where-the-skills-are-0100).)
- **The state shows where it changes:** in the menu's first skill row and in the notice of `/skills on` and `/skills off`. `/skills` lists the folder, the skills, and what was skipped with the reason.
- **A skill named like a command is skipped,** because the command would win. A message that calls a skipped skill goes to the model without it, and the chat says why.
- **The folder is read again** each time the menu opens and for each message that can use skills, so a new or changed skill needs no reload. When two looks overlap, the later one counts.

### Diag on this PC (0.7.0)
Decided by the user: the extension runs Diag's checks on this PC, a script that only reads may run by itself in Auto, and other computers stay out of reach (until [Diag looks first](#diag-looks-first-then-runs-what-fits-080)). Before, the model could only hand its script to the user, and without an open folder it had no tools. Section 11 describes the way of a script, section 12 the check.
- **A list of what is harmless,** not of what is dangerous, so whatever nobody thought of asks. The price is a card now and then for a script that only reads: registry drives, environment variables, less common CIM classes and most programs ask.
- **The list grew in 0.12.0.** Of 23 everyday commands that only read, 19 asked in Auto. A card that comes for everything is clicked away without reading, so the harmless ones went onto the list, each program with what may stand behind it. Five of the 23 still ask: `Env:` drives, `Get-Variable`, registry drives, a lookup in the network and `wsl`. For the commands that look things up by a name or a path, it was tried that they run no code from there.
- **The text of a script doesn't show everything it can reach.** A process as JSON lists its environment variables, for example. So a script that nobody approved gets only the variables of Windows itself, instead of one more rule for the check.
- **The card shows what runs,** unmasked and never shortened. The output is masked.
- **A syntax error isn't a question for the user.** PowerShell wouldn't run the script either, so the model gets the message and writes it again.
- **A folder outside the workspace** for the scripts: Diag also works without a workspace, and never writes into it. (At first it was in the temp folder.)

### Models and servers without `settings.json` (0.7.0)
- **Assign Models to Modes** writes `automcode.model` and `automcode.models` where they count: into the workspace settings when these have a value of their own, else into the user settings. "Use the default" removes the entry instead of leaving an empty text.
- **Manage LLMs** hides a model by its name, for every server, changes the model of an entry in `automcode.servers`, and takes an entry off the list. When the model of an entry changes, settings that named the old one there name the server from then on, so the modes follow. It deletes nothing on the server. The other servers keep their names, and it asks whether the stored API key goes too, unless another entry needs it.
- **No setting keeps a dead name.** Before a model or a server goes, one question names the modes that use it and asks what they use instead. Closing the list changes nothing.

### Tried with a real model (0.7.0)
`npm run smoke` asks a model on the user's own server five things (a note for `/remember` and a second open folder came later), three times each. It drives `ChatSession` without VS Code, in a temporary project, with the settings of a fresh install and fixed answers to the cards. An answer counts when it holds a fact that only the tools can give, such as the names of the services that are stopped on this PC. Whether a reason is right is for a person to judge.

The first results are from `google/gemma-4-e4b` (4-bit, 8,192 tokens of context) in LM Studio, on a laptop with 8 GB of graphics memory. The model called every tool natively, so the text form and the code-block fallback weren't needed.

| Question | First round | Last round | Time per answer |
|---|---|---|---|
| **Ask:** a port and a greeting, from two files | – | 3 of 3 | 12–17 s |
| **Build:** one word in one file | 3 of 3 | 3 of 3 | 9–11 s |
| **Diag:** which automatic services are stopped, and why? | 1 of 3 | 3 of 3 | 57–68 s |
| The same in **Auto**, without a card | 3 of 3, with two services missing | 6 of 7 | 25–66 s |
| **`/windows-service-check`:** why did the Print Spooler stop? | 0 of 3 | 3 of 3 | 35–87 s |

- **Most failures came from AutomCode, not from the model.** Script output reached it incomplete: a short table at the end was lost, wide tables lost the columns after the 120th character, headings stood before all tables, and padding filled the context. Diag has the fixes. Build still runs PowerShell the old way.
- **Examples work better than rules.** With rules alone, the model listed every stopped service instead of the automatic ones. Now the prompt also holds two example commands. One of them is close to the test question, so questions about something else say more about a model.
- **What this model doesn't do well:** it finds what is wrong, but not why. It named the stopped services, gave no reason and said so, although the prompt points to the exit code. It asks for properties that don't exist, which PowerShell shows as empty. And a script of its own can measure the wrong thing: asked how full the drives are, it printed the used space as the free space. The row under the answer holds the script, so the user can see that.
- **A card can still come up in Auto** when a script uses something that isn't on the list, even if it only reads. That was the one run of seven that didn't work.

### Modes and skills in one menu (0.7.0)
Decided by the user: modes and skills in one `/` menu, there from the start, readable, without a switch, and skills as modular as in Claude Code.
- **Rights are code, instructions are text.** What the model may do comes from `toolsFor(mode)` in `src/agent/tools.ts` and from the cards. From a `SKILL.md` only `name`, `description`, `compatibility` and the body are read, so a field such as `allowed-tools` does nothing, in a mode's file either. A `/` counts only in what the user sends, never in a skill or a reply.
- **A mode's text stays in the system prompt.** `/diag …` sends the text behind the name, and the message keeps no trace of the prefix. In the history, "never change anything" would still hold after a switch to Build.
- **The button and `/name` are one switch.** The session answers `/plan` with the `mode` event that "Build this plan" uses too, so the footer, the header and the model of the mode follow.
- **Only `/name` uses a skill.** The AI step, its extra request and the switch are gone. The catalog in the system prompt and `read_skill` hold the skills this chat called.
- **A new skill needs no code.** It is a folder with a `SKILL.md`, and more files if it needs them. The menu, `/skills`, `/name` and `read_skill` find it, and the tests check every default one.
- **A new source is one entry** in `skillSources()` in `src/skills/library.ts`. Today there are two, the folder from the settings and AutomCode's own, and the first one wins a name. The workspace is no source on purpose: a project must not bring its own instructions.
- **Names are reserved.** A skill can't have the name of a mode or a command. If a skill in the second folder can't be used, the one of that name in AutomCode's own steps in and the chat says so.
- **Default skills are `examples/skills`:** one file for the tests and the `.vsix`, and the README links to it. Whatever is added there ships, and AutomCode copies it into the user's folder.

### One folder, with the modes and default skills in it (0.7.0)
Decided by the user: everything AutomCode writes is in one place, `%LOCALAPPDATA%\.automcode`, in a structure that also fits later additions, with a cache that can be deleted from time to time. Section 16 has the layout.
- **The modes are files there too.** `modeFile` in `src/agent/prompts.ts` writes a mode as a `SKILL.md` with two texts, one with tools and one without, and for Diag also the commands for this PC, and `readMode` in `src/skills/skills.ts` reads it at the start of each turn. The text goes to the model word for word, masked and capped like a skill. A comment in the file says what it can't change.
- **Nothing in a mode's file is a right.** Its text stands where AutomCode's own stood, at the start of the system prompt. The tools, the cards and Auto don't look at it.
- **Defaults are copied, not read from the extension,** so one folder shows everything and each file can be changed. `src/skills/defaults.ts` compares hashes: a file that is still as AutomCode wrote it is renewed by an update, one the user changed stays, and a missing one is written again. The last point means that a default skill can't be removed for good, only emptied of what the user doesn't want.
- **A mode always works.** With a missing or broken file the text in the code counts, and for a broken one the chat says so.
- **No dialog for a folder any more:** there is always one, and `/skills` opens it. `automcode.skills.folder` stays for a second one, such as a shared repository.

### Chat history (0.8.0)
Asked for by the user: a clock next to New chat that leads back into an earlier chat. Before, New chat threw the chat away, and only its transcript stayed. Section 16 describes the files.
- **A closed chat is still written.** The session gives a new chat new arrays and maps instead of emptying the old ones, so the last step of a turn that was cut off still reaches the files of its own chat. The history waits for that before it lists or opens anything.
- **What is saved is what a chat needs to go on,** not everything it had. Permissions (Auto, allowed hosts) are asked for again, and what can be read again (links, the size of the loaded model) is read again.
- **Reading a chat checks it first.** A damaged file gives a message, and the open chat stays.
- **The cost is small.** On the development PC, masking and writing a long chat (0.5 MB) took 30 ms, and a list of 500 chats 25 ms.

### Notes with `/remember` (0.8.0)
Asked for by the user: a command that remembers something for the project, and corrects older notes that are reversed or out of date. Before, `AUTOMCODE.md` could only be edited by hand. Section 14 describes how it works.
- **The notes stay in `AUTOMCODE.md`,** which the user can read, edit and commit. There is no second memory next to it.
- **The model judges, and code writes.** Whether "Use tabs" corrects "Indent with two spaces" is a question of language, so it needs a model. Everything else is plain code.
- **An example in the question can do harm.** The first version had one with npm and yarn. For a note about the same thing, the tested model copied the answer of the example: 6 of 8 answers were wrong, and correct notes were flagged. Now the examples are about things that no software project has, the model names the topic first, and it has to repeat every note it flags.
- **Measured** with that model, a local one with 4 billion parameters: 30 cases that were new to the question, three times each, gave 90 right answers, most in about a second. Other models can do worse.
- **Several flagged notes always ask,** and each can be left out on the card. One wrong answer must not take out half of the file.
- **With several folders open,** the notes of the project count, as for the transcript. Before, the model always got those of the first folder, also when the pins were in another.

### Diag looks first, then runs what fits (0.8.0)
Asked for by the user: find out first which system a computer runs, then use the commands of that system, run them here or on another computer as the user, keep the output in the cache, and show the result so that it can be read. This replaces the decision that other computers stay out of reach. Section 11 describes the way of a script, section 12 the lookup and the connection.
- **In Diag itself, not in a skill.** Every task needs the check, and a skill only counts when the user calls it. The check is a script of AutomCode's own, so it takes about a second and no request to the model.
- **Commands, not only rules.** Small models invent names, and are bad at calculating sizes and times. So they get one command for each kind of task, which prints little and does the calculation. A large model takes them over too, and saves a step. What a small model would make up, the command prints: next to the exit code of a service stands what Windows says about it. What makes a model look further for nothing stands in the name of the command: a stopped service with ExitCode 0 is normal. And the commands stay short. One of 500 characters, which put the errors of each service next to it, was right in itself, but the small model mixed up its brackets or wrote scripts of its own.
- **Right in front of the model's next step,** because a small model follows what stands there. For one question, the same commands led to the right first step 2 times out of 6 in the system prompt, and 6 times out of 6 in front of the question. After a list without end, "write less" helped 2 times out of 8, and the commands that fit 22 times out of 22. That is why the answer to a broken script and the check of another computer bring their commands along.
- **No script runs with a name that doesn't exist.** PowerShell shows such a property as empty, so the model couldn't see its mistake and wrote one script after another, each with a card for the user.
- **Room for the answer.** With 8,192 tokens, the outputs of later scripts could push out the first one, which held the answer, or leave no room for a reply. So outputs are measured by the tokens they take, errors are short, and the longest output of a turn gives way first.
- **Another computer asks on purpose:** once before AutomCode contacts it, and for every script. AutomCode starts the programs that the user's terminal starts, with the same logins, and knows no password.
- **What it brought,** from single runs, so the figures show the direction. "Check only" is the first version, which knew the system but had none of the other points above. The small model is another one than before, on the same laptop with 8,192 tokens of context. The large one runs on a server.

  | Question | Small, check only | Small, now | Large, now |
  |---|---|---|---|
  | How much space is left on drive C? | 47 s, 13 replies | 7–10 s, 2 replies | 4–5 s, 2 replies |
  | `/windows-service-check all services` | 133 s, 1 of 8 services named | 14–18 s; 33 and 105 s when it went round in a circle of filters | 10–15 s, right cause |
  | `/windows-service-check`: why did the Print Spooler stop? (It runs.) | – | 15–26 s, 1 card | 7–9 s, 1 card |
  | Some program crashed on this PC today. Which one, and why? | no answer within 60 s | 17–25 s | 10 s |
  | Which services failed on another computer, and why? | 60 s | 16–19 s | 5–6 s |

- **Details nobody asked for:** "Which automatic services are stopped, and why?" is answered after two scripts. The large model then looked for the reason of every service that had ended normally, with up to six more. With the fact in the name of the command and the hint from the third check on, 7 of 8 answers came after two scripts, in about 10 s.
- **What stays:** a small model can still word a result badly, miss a cause or make one up. Circles of filters are stopped after five rounds now; that came after these runs. The row under the answer holds the script and its output. With a fast model most of the time goes into Windows itself: a query of its services takes about 3 s.

### Several folders open (0.8.0)
Asked for by the user: with one of several open folders pinned, AutomCode asked for access to files that weren't there. It should work as in Claude Code: a chat works in its folders and asks for the rest. Section 14 describes the rules.
- **The cause was more than one rule.** Paths and commands started in the first open folder, the transcript was filed under the pinned one, and the model wasn't told which of them it was in. So it looked for the pinned files in the wrong project, and an edit could land in a file of the same name there. Now one module answers for all of them.
- **Folders limit, files don't.** A pinned file used to limit the focus to that file, so every other step asked. Now it is only context, as an attached file in Claude Code. The price: with only a file pinned, Auto changes other files of that project without a card.
- **Deny counts until the next message,** because a model that didn't get one file may try the next one in the same folder. The user can change their mind with the next message, and New chat starts without it.
- **Deny counts for Diag's scripts too.** They look at the whole PC, not only at the focus, and in Auto they run without a card when they only read. So a script could read the folder that was just denied. Now each one asks until the next message.
- **Names instead of full paths.** A local model with 4 billion parameters wrote 36 of 36 paths as it was told, and all of them led to the right place. It also named the right folder for a command 12 of 12 times.
- **A folder from outside the workspace** can be pinned, and files there are read and changed as anywhere in the focus. Commands always ask there (section 12). The chat stays in the history of the window it was started in.

### Second brains (0.9.0)
Asked for by the user: several second brains, one for each topic, each in a folder in which AutomCode creates a basic structure, and a built-in Main Brain that knows what they hold. A chat looks at all of them first, and then into the one that fits. The design should follow known practice, stay simple and leave room for more. Section 14.2 describes how it works.
- **The structure is the one of an LLM wiki:** sources, pages written from them, an index, a log and a file with the rules. All of it is Markdown, so it opens in Obsidian and in any editor, and it is worth keeping without AutomCode.
- **The Main Brain is made, not kept.** It comes from each `BRAIN.md` and the headings of each index. A file of its own would need somebody to write it, and could be out of date.
- **No brain is chosen first.** In 694 real notes from five folders, a search over all pages found the right one for 21 of 22 questions. Choosing one brain by its description first found 17. So nobody has to say which brain a question is about, and one question can need two.
- **The search saves work, and the Main Brain is what can't be left out.** Measured with a prototype, made-up brains and a large model on a server:

  | | Main Brain only | Main Brain and search | Search only |
  |---|---|---|---|
  | 26 questions, twice each | 52 of 52 | 52 of 52 | – |
  | Those in another language than the page, or about two brains | 16 of 16 | 16 of 16 | 1 of 16 |
  | Tasks that don't say that a brain knows something about them | 28 of 42 | 37 of 42 | – |
  | Tokens per question | 6,226 | 4,258 | – |
  | Tokens per question about a brain with 123 pages | 17,075 | 4,203 | – |

- **The limit for weak hits is a compromise.** In the 694 notes it keeps the right page for 99 % of the short questions and for all long ones. Still, 14 of 30 short messages about something else got lines from a brain with 195 pages, 1.7 on average. In the test above, such lines changed no answer and cost about 270 tokens.
- **A small brain needs a lower limit.** With the same share for all, the right page of a brain with 30 pages or fewer was among the lines for 64 to 68 % of the questions. With one that grows with the number of pages, it is 79 to 89 %.
- **The message before counts a quarter.** Without it, a follow-up such as "and how often?" found its page in 63 % of the cases, with it in 97 %. After a change of topic, the new page is found in 97 % too.
- **It is fast enough to need no index on disk.** The first read of 195 pages takes about 0.1 s, a further look 5 to 7 ms, and a search in 694 pages less than 1 ms.
- **Models guess paths.** They write `../brains/…`, or the heading of a topic as if it were a folder. Both lead to the page, by the word `brains` and by the page's name.
- **A gate has to know every way out.** While it was built, more ways than reading turned up: the closest lines that `replace_in_file` shows after a miss, a note that a model writes itself, what a command prints, the names in a listing, the details below a line of the index, and the folder of a brain that is switched off. So `BrainGate` answers for every tool.
- **The finished version did the same with that model.** Both tasks about brains in `npm run smoke` passed three times of three, in 1 to 2 s each. A question about two pages, with a line for only one of them, got both answers in 5 of 5 runs, because the index led to the other. In Build, the model added a page with its line in the index, and corrected another, in 2 of 2 runs each. It left out the line in `log.md`.
- **Not built yet:** asking one brain by its name, and writing what a chat has learned into a brain. Until then the user writes the pages, or asks for one in Build, with a card for each file.

### Where the skills are (0.10.0)
A user moved some skills to a second folder and set `automcode.skills.folder`. The skills worked, but the model said in the chat that nothing pointed to that folder: it knew of no skill and no setting, searched the disk, and found only AutomCode's own folder.
- **The system prompt names the folders.** `skillPlaces()` in `src/skills/library.ts` writes one line for each source: the folder, the setting it comes from, and how many skills in it can be used or were skipped. A folder that is missing or can't be read, and a setting that names none, stand there too.
- **It is read for every message,** so a change counts in an open chat. While nothing changes, the text is the same, and the server can use its cache. A local folder with 30 skills takes about 10 ms.
- **Only a chat that uses a skill waits for a folder that doesn't answer,** because the skill can be in there. One on a network share that couldn't be reached took 33 s to fail. Every other message waits for a second, and the model is told that the folder didn't answer.
- **A folder is read once at a time.** Whoever needs it meanwhile, such as the `/` menu, joins the read that is running. Each read holds one of the four threads that Node.js has for files. Without this, opening the menu once after the start was enough to hold up the next message for 31 s.
- **No names of skills.** The decision that only the user picks a skill stays, and the model can't pick what it doesn't know. For the names it can look into the folder, which asks like any other folder outside the focus, or point to `/skills`.
- **A path in the user's profile starts with `~`,** so the user's name isn't in the prompt. `Place.resolve()` reads such a path back.

### The problem log (0.10.0)
Asked for by the user: a log that doesn't follow what the user does, but AutomCode's own problems, so that it can go to the developer. `src/problems.ts` decides which errors count and what an entry holds, and writes the file.
- **The output channel can't be that log.** It helps users with their own setup. In 230 entries of a real one, 113 named the address of a server, and none a place in the code.
- **An entry has only words from AutomCode's own code.** The text of an error can quote anything: `JSON.parse` repeats what it couldn't read, and a system error names the path. A filter would have to recognise all of that. So an entry is put together from what can't be private: where it happened (a type with fixed words, so nobody can pass a path), the name and the code of the error, a phrase from a short list, the functions and lines of AutomCode's own two scripts, the versions and the time.
- **Two kinds of errors.** What nobody expects always counts: an error that ends a turn, a command, a message from the page, the page itself, or work in the background. An error that the chat shows anyway only counts when AutomCode is behind it (`isOwnProblem`): a defect such as a `TypeError`, a request that the server calls malformed (HTTP 400, 415 or 422, but not a prompt that is too long), an answer that can't be read, or a file in AutomCode's own folder.
- **Other code runs next to it.** All extensions share one process, and VS Code has a script of its own in the page. In the background and in the page, an error therefore needs a line of AutomCode in its stack. Many extensions have a `dist/extension.js`, so the name of the extension's folder has to fit too.
- **The JavaScript isn't minified any more.** Minified, an entry would say `at ko (extension.js:394:748)`, with other names after each build. Readable, it says `at executeTool`. This costs about 65 KB in the package and 2 ms at the start.
- **It is never in the way.** Noting a problem throws nothing and waits for nothing. A problem is in the file once, with the last time it happened, so one in a loop writes the file once a minute. A file that can't be read isn't written over.
- **Up to 0.11.0 it was one folder further up.** Each start takes in what stands there (`takeIn`) instead of moving the file once, because a window that still runs an earlier version goes on writing there.
- **One time for the whole cache.** Also asked for by the user: the folder with the log must not grow too big, with a setting for days, weeks or months. The scripts of Diag had a fixed 7 days until then, and the copies for Undo 14. Now `cache.keep` counts for all three. One setting is easier to explain than three, and the cleanup at the start was there already.
- **The user hands it on.** The command opens the file first. It then copies the text in the editor, so what the user deleted there stays out. The issue on GitHub opens empty: a link can't hold the whole log.

### The diagnostic mode (0.12.0)
Asked for by the user: the problem log says nothing when an answer is wrong but nothing broke. A chat that improves AutomCode needs the logic, the replies and the place in the code. `src/diagnostics.ts` writes it, with `automcode.diagnostics`.
- **One folder for all logs,** also asked for by the user: `cache/logs`. The file of a chat has the lines of the output channel and AutomCode's own problems in it too, so nobody has to put several logs together. The command is the one that was there, Report a Problem.
- **The problem log stays a file of its own.** It goes into public issues and promises that nothing private is in it. The diagnostics hold the chat. In one file, one click would publish both.
- **It is there to be handed on, so it counts as a way out of the network.** Notes with a `local-only` tag (section 14.2) must not be in it. A text can quote one anywhere: a reply, a search, a summary. So once a chat has such a note, its file has only the title, the time and the place in the code of each step, and the texts of the earlier steps are taken out. This is why a title never holds anything from the chat. The Main Brain is in there as a server outside would get it.
- **The user's name** is the last part of their folder, and that folder has many spellings: with `\`, `\\` or `/`, as a `file:` address, as an 8.3 name, or as `c-users-kim` in a file name. `nameTaker()` knows them all.
- **Earlier chats can be reported too,** because a new chat is open after each start of VS Code. The list has the chats of the history that have a file. Deleting a chat takes its file along.
- **One file for each chat,** so that no other chat is handed on with it.
- **The place in the code is never written by hand.** It comes from the stack: esbuild writes the name of the source file above each part of the bundle, and the functions keep their names. So a place can't get out of date when code moves. This works only as long as the JavaScript isn't minified. A step names the three nearest functions, because the nearest one is often only the helper that writes the step. The first version named one, and each helper had to say how many functions to pass over: that number was soon wrong in places, and nothing showed it.
- **Requests are noted at one point,** around the provider, so a summary, a comparison of notes and a scan are in there too. A text that was sent before is only named, because each request repeats the whole chat.
- **Off, it costs nothing:** the texts are only put together when the mode is on. A step that can't be written is a line in the output channel, and the chat goes on.
- **Something new gets a line** with `diagnostics.note()` in the session, or `env.trace()` in a tool, when it decides something that a user could wonder about.

### The next step (0.11.0)
Asked for by the user: the chat should suggest the next step to carry out. What other tools do is in [RESEARCH.md](RESEARCH.md), section 13, and how it works here in section 9.
- **In the reply, not in a second request.** Claude Code and Codex ask the model once more for it. That costs time and tokens after each reply, and it keeps a slow model on a PC busy while the user already writes the next message. Both ways were measured with a prototype and a large model on a server, in eight made-up situations with five runs each. Runs that ended without an answer don't count:

  | | Line in the reply | Second request |
  |---|---|---|
  | The right step, or rightly none | 38 of 39 | 28 of 35 |
  | None where nothing follows | 10 of 10 | 10 of 10 |
  | What it costs after each reply | writing one line | 0.2 to 0.7 s and 1,550 to 2,480 prompt tokens |

- **The price is the rule in the system prompt,** about 150 tokens at first, and about 200 with the additions below (estimated).
- **The wording decides how good the steps are.** In eleven situations with six to nine runs each, the first wording was right in 58 of 67 runs. Seven of the others were general tips, such as running the tests of a project that had none. The final one was right in 68 of 69, with one step missing and none wrong. It asks for a file or a command that the model has seen, and names what is no next step: tests, commits and checks that nobody mentioned.
- **Rather none than a weak one.** In the tasks of `npm run smoke`, one reply in six had a step. With more of them, users would learn to look past the gray text.
- **One step, and no button that sends.** Several would have to be read and compared, and a button would skip the look at what goes out.
- **The conversation keeps the line.** The worry was that the model would then repeat it. Over several turns, the step was right 15 of 15 times with the line kept and 14 of 15 without it, and there was rightly none 18 of 18 and 17 of 18 times. Only in Plan did two of three replies copy the line, so it leaves the reply in every mode.
- **`/build` only where Build has its tools.** In Diag without a folder, the first version suggested a change that nobody could have carried out there.
- **A project can want the last line too (0.19.0).** Four rules in `AGENTS.md` were tried, such as "Finish each answer with …" and "End every reply with a line that says how sure you are". Asked for the step "as the very last line", the model left such an ending out in up to 14 of 24 replies. With the words "below any ending that the project notes ask for" it kept 309 of 320, and 0.18.1 kept 239 of 264. Two other wordings did well with one rule and badly with the next.
- **An offer in the text keeps the step out (after 0.19.1).** In a user's chats with a large model on a server, the last eleven answers outside Plan had no step, and about five of them ended with an offer such as "Would you like me to…?". The rule itself left the line out "when you ask the user something". Now the line replaces such an offer, and only a question that has to be answered first keeps it out.
  - **Measured** in made-up chats with the same model: where a step was due, it was there 86 of 89 times, and 67 of 75 times with the old rule. That difference can still be chance. Where nothing was due, there was rightly none 36 of 36 and 33 of 33 times. An ending that the project notes ask for stayed 32 of 32 times with both.
  - **Still open:** the old rule did too well there to explain all eleven answers.
- **A further check stays in Diag (after 0.19.1).** The rule named only `/build` there, so 14 of 19 steps that just looked something up went to Build. With `/diag` in the rule, none of 27 did. One of 21 changes went to `/diag` by mistake.

### Second brains in the network (0.11.0)
A user picked a folder on a network share, and adding the brain ended with "UNC host '…' access is not allowed". The output channel said nothing about it. Section 14.3 describes how it works now.
- **The tests couldn't see it,** because plain Node.js blocks no servers. Now they block them too.
- **A question instead of instructions.** Tried in VS Code 1.151.1 with a small extension: the setting can be written without a question by VS Code, and does nothing until a restart. A server that is added to the list of the process counts at once, also for `workspace.fs`, but not in an editor.
- **Three seconds, then one.** With a brain at an address that doesn't answer, the first message took 32.5 s. Now it takes 3.1 s, and the next one 0.05 s, because the look is still running. A share on the same PC answers within a few milliseconds. A connection to a NAS can take longer the first time, so one second, as for the skills, could be too short.
- **A share is slower, but fast enough without an index on disk.** 200 pages on a share of the same PC took 128 ms the first time and 42 to 51 ms for each message after that. On the disk it was 22 ms and 3 to 5 ms.
- **The list behind `/brains` opens before it has read the folders,** and shows that it is busy. Before, it stayed away as long as the slowest one took.
- **The reasons are in the output channel too,** and a brain that couldn't be created also in the problem log, there without its path.
- **One function opens files.** There were four, and a server that was off looked like a file that is gone.

### Attached files (0.12.0)
Asked for by the user: screenshots, PDFs and other documents in the chat, which reads them and can look them up again and again, with no limit on the type, because the model decides what it can use. What other tools do is in [RESEARCH.md](RESEARCH.md), section 14, and how it works here in section 14.4. This is the first of three steps.
- **How small a screenshot may get** was measured with a large model on a server with a key. The screenshot was made up: a program on a 4K screen at 200 %, with a table in 14 px, small print in 11 px and an error message in German.

  | Width that was sent | Tokens | The three values asked for |
  |---|---|---|
  | 640 px | 222 | all wrong |
  | 1,024 px | 578 | one digit wrong |
  | 1,400 px | 1,102 | all right |
  | 2,000 px | 2,172 | all right |
  | 2,600 px | 3,728 | all right |

  The wrong values came without any doubt in the words around them. So a picture goes out with up to 2,000 pixels on a side, and the user is told beforehand when too little is left of it.
- **Fewer tokens than counted:** this model takes one for about 32×32 pixels. AutomCode counts with 28×28, as many other models do, so there is a little more room than it thinks.
- **Naming a picture is enough.** A question about the picture of the message before was answered right in 5 of 5 runs, and each time the model opened the picture again.
- **A long text needs no index.** One line among the 30,000 of an attached log was found in 3 of 3 runs, in 8 to 23 s.
- **A script needs the real path.** At first the model knew only `attached/contract.pdf`, and often used that as a path in a script. Since the message says "For a script, its path is …", 8 of 8 suggested scripts had the right one. They were all rejected, so none has run.
- **Orders inside an attached text** weren't followed, and the model pointed them out.
- **Without attached files, the requests are the same to the byte** as those of 0.11.0, in all four modes and in Ollama's and OpenAI's style. The only new part is the short "OK." of section 9.
- **VS Code took the drop away.** Its own script in each webview reports a drag without Shift to the window, which then takes the mouse from the page. For files that come straight from another program, the overlay appeared for a moment, and the drop was lost. Now the drop zone stops the event before that script sees it.
- **The hint in the empty Focus view took no drops** either, in 0.11.0 and before, although it asked for them. It is a row now (section 14).
- **Tried in a real window** of VS Code 1.151.1, with a profile of its own and the test server: paste, dialog, drops on the chat and on the Focus view, a picture opened in an editor and again by the model, a reload of the window, an earlier chat, and a deleted file. The clipboard and the drag from the file manager were simulated there.

### PDF and Office files (0.12.0)
The second of the three steps. How it works is in section 14.5.
- **The library for PDFs:** `unpdf` 3.1.0 (PDF.js) was compared with `@hyzyla/pdfium` 3.0.1 (the PDFium of Chrome). Their texts were nearly the same. PDFium read 142 pages in 0.6 s instead of 1.2 s, but it is 5.3 MB of WebAssembly. MuPDF is under the AGPL.
- **The library's text alone wasn't enough.** Many invoices have all labels first in the file and then all values, so nobody could tell which amount is the total. That is why `layout.ts` goes by the places on the page.
- **What Word shows isn't in its file,** such as the number 4.2 of a clause. The code was compared with the real Word: a list without a start value begins with 0 there, and a level that was left out counts as begun.
- **What Excel hides** was compared with the real Excel in 5 sheets, each in three file formats: rows and columns that were hidden by hand, by a filter, in a closed group or with a height or width of 0, and hidden sheets. The marks were the same in all of them. A file can also say of a sheet that it is visible, and at first that counted as hidden.
- **A small model got lost in raw files:** in another project one spent 69 steps on the bytes of a PDF ([RESEARCH.md](RESEARCH.md), section 14). So `read_file` gives the text, and never the bytes.
- **Tried with a large model** on a server with a key, in Ask: two values of an invoice, one line of a PDF with 60 pages, what page 47 of it says, a cell of a workbook with 40 rows and 12 months, and a clause by its number. 20 of 20 answers were right, after 1 to 6 s. In the long PDF, the model searched for the words, then for the mark of the page, and read on from there. Smaller models haven't been tried.
- **40 real files** were read and looked through: invoices, forms, papers, files in Arabic, and documents made with Word, Excel and PowerPoint.
- **700,000 damaged files** were read outside the tests. Each was read as far as possible, or got a reason such as "It is damaged." Such files had shown a few mistakes in the reader before, which are corrected. A damaged page costs only that page.
- **Breaking the code on purpose** in 305 places showed what the tests don't notice. Some of that was missing tests, and some was code that wasn't needed, which is gone.
- **Tried in a real window** of VS Code 1.151.1, as above: the number of pages, sheets and slides on the files, the note for a password, and both tools.

### Scans (0.12.0)
The last of the three steps. How it works is in section 14.6, and what others have measured in [RESEARCH.md](RESEARCH.md), section 14. A large model on a server with a key got made-up pages, as a scanner makes them: a letter, an invoice, small print, a form, a receipt, a list of serial numbers, a chart and an empty page.
- **How large a page has to be:** of 207 facts on the pages, the model wrote down 189 from pictures with 2,000 pixels on the longer side, 186 with 1,400, 178 with 1,000 and 166 with 650. In color it was 188 instead of 189.
- **With the finished code** it got 202 of 220 facts from good scans, and 164 from poor ones. 16 of the 18 that were missing in the good ones are serial numbers, where `O` and `0` or `S` and `5` look alike. A page took 2 to 14 seconds.
- **It made a page up.** Of the poor copy of the receipt it wrote another one, with other goods and prices. The second reading had 2 % in common with it, so the page counts as not read. Two readings of the same page had at least 53 % in common, and those of different pages at most 5 %.
- **The number shows that a server makes pictures smaller.** It came back each time from pictures with 1,000 pixels. With 750, two of six were missing, and with 600 four of six.
- **Pages needn't be turned** for this model: it wrote down 133 of 136 facts from pages that lay on their side, and 130 from pages that stood on their head. Lines in Chinese, Arabic and Thai were right in 26 of 26 cases.
- **About 70 public PDFs** were looked through. Only pages with real pictures count as scans there. That look takes 10 to 80 ms for a page without one, and up to a second for one with large pictures.
- **Tried in a real window** of VS Code 1.151.1, as above: a scan with six pages, **Answer now** after three of them, `read_file` on the others, and the file with the text. Three of the pages were a fax, a JBIG2 and a JPEG 2000 picture, because PDF.js opens those in another way in VS Code than in plain Node.js.
- **The window showed what no test did:** in a side bar of 290 pixels, nobody could see how many pages were read. While a scan is read, the row has a line of its own for that now.
- **Not tried yet:** smaller models. The checks are the same for all of them, but how many pages pass isn't.

### Writing in second brains (0.14.0)
Asked for by the user, after every way in which a model can write a page had been tried with two models: a small one (`google/gemma-4-e4b` in LM Studio, with 8,192 tokens of context) and a large one on a server with a key. Section 14.2 describes how it works now. All notes were made up. Each case ran three times. The numbers of the small model with 0.13.0 come from an earlier script with the same tasks, which counted lost lines in six chats:

  | | Small, 0.13.0 | Small, 0.14.0 | Large, 0.13.0 | Large, 0.14.0 |
  |---|---|---|---|---|
  | New pages with a line of their own in the index | 1 of 14 | 20 of 21 | 21 of 21 | 21 of 21 |
  | Chats in which another page lost its line | 2 of 6 | 0 of 21 | 0 of 21 | 0 of 21 |
  | The brain is off: a page lands in the project | 3 of 3 | 0 of 3 | 2 of 3 | 0 of 3 |
  | `BRAIN.md` is read before the page is written | 0 of 4 | 18 of 18 | 0 of 18 | 18 of 18 |
  | German notes, with rules for them in `BRAIN.md`: language and form are right | not tried | 6 of 6 | 5 of 6 | 6 of 6 |
  | The page names a source, as the rules of a new brain ask for | 0 of 4 | 0 of 18 | 0 of 18 | 18 of 18 |
  | A suggestion of the model comes back as a decision of the user | 1 of 4 | 2 of 3 | 2 of 3 | 0 of 3 |
  | Cards for a page and its line | 2 to 5 | 2 | 4 | 2 |

- **What AutomCode does itself works with both models.** What depends on a rule in `BRAIN.md` works with the large one. The small one takes over language and form, but not the rules about sources and suggestions.
- **The small model makes things up.** Two of its 18 pages about a router have details that nobody had told it, such as "VPN, Firewall", and nine call it the main router.
- **It puts the new line in the place of another one.** That was refused in 7 of its 21 chats, and 6 of them got both lines in the end. In the last one its next tries failed too, so the turn stopped with the pause card (section 9).
- **Or behind another one,** without a line break or with the two characters `\n` instead. Then the new page had no line, and the next change made it worse. Now AutomCode puts it on a line of its own.
- **Refusing isn't enough.** The small model sometimes stops after it and says that it has added the line. Of 16 chats that began with a staged refusal, 5 ended without the line. With the nudge at the end of the turn, 26 of 28 got it, and the other two stopped with the pause card.
- **It doesn't always stop when the line is there.** In 2 of these 28 chats the small model went on and changed the index five and six times in all, with a card each time. In one of them its line stood there seven times in the end. In the 21 normal chats that never happened.
- **Tried and left out, because it made no clear difference:** naming the missing line in the refusal already, saying in the result that the line is there now, and asking in the nudge to add it once and then end.
- **Rules for the pages belong in `BRAIN.md`.** With notes that had theirs only in a `CLAUDE.md`, the large model copied the form of the other pages in 3 of 3 chats with 0.13.0, and in 2 of 3 now, because the standard rules of a new `BRAIN.md` say something else. The small one never did.
- **`log.md` stayed empty.** The large model wrote nothing into it in 18 chats with 0.13.0. So new brains have none. Brains from before still have a rule for it in their `BRAIN.md`, and models read that now: the large one kept the log in 4 of 4 chats, with a third card, the small one in 0 of 3. With a tag for private notes the log stays in the network, and the large one did without it in 4 of 4.
- **Renaming, moving and merging pages** worked with the large one in 8 of 9 chats (6 of 9 with 0.13.0). In the others it wanted to use a command, which the test script declined. When it changes the line first, that is refused, and it deletes the old page before it tries again. No line was dead, missing or there twice.
- **Tried in a real window** of VS Code 1.151.1, with German notes: the three questions, the number of private pages that follows the typing, and one card for a new page in Build.

### Repairing a second brain (0.15.0)
A user asked a chat whether their brains were set up correctly. One of them had a `BRAIN.md` without a header. The chat showed that to the user only, so the model searched the project, and in the end it suggested to change skills that had nothing to do with it.

- **Code repairs it, no model.** What is missing are three short answers that only the user knows. A model would need the right to write into a brain whose private tags nobody knows.
- **The old text is never judged.** A header is only looked for at the top, below a title, or in a code block there. Everything that isn't part of it stays, and if the result couldn't be used, nothing is written.
- **The model has to see the brain in the list of brains.** With a sentence below the list, a large model said that all was well in two of three chats, and it never named the way to repair it. As a line in the list, with "Tell the user so when they ask about their brains", it did both in four of five. Before the change it was none of three.
- **Not built:** a network path such as `\\nas\notes` as a path for the tools. Pages of a connected brain are read as `brains/<name>/…`.

### Commands, Git and private notes (0.16.0)
A review of 0.15.0 compared every sentence of the README with the code. In five places the code did less than it said, or a rule had a gap:
- **The card of a command was masked.** Masking takes the rest of a line for the value, so `$env:API_TOKEN=12345678; …` hid all that came behind it. A card that hides something is worse than one that shows a password to the user who has it anyway.
- **In Auto, a model could start a program.** It wrote a setting such as `core.fsmonitor` into `.git/config`, or made a repository out of four ordinary files, and the next `git status` started what it named.
- **`git diff` showed a `.env` that Git tracks,** and `.kube/config`, `.docker/config.json` and `*.ppk` weren't on the list.
- **A handoff took private notes along.** The same text that a chat asks about was an ordinary file once it was pinned. And a tag had to be written as `tags:`, exactly.
- **In Diag, a script that only read** could read every file of the PC in Auto.

One more came up on the way: a password in quotes wasn't masked when it stood in a command inside other text, such as a script in `package.json`, because its quotes have a backslash there. The file of the diagnostic mode showed it too, since tool calls and cards are JSON in it. The rules know such quotes now, and each text is masked before it becomes JSON (`maskTexts`), as in a saved chat.

How it is solved, and why:
- **The writing asks, not the reading of settings.** AutomCode could look for programs in the settings of a repository, but there are many places for one (hooks, filters, `textconv`, `include` and more), and new versions of Git bring new ones. What a model may write is a short list. A repository without `.git` is the case where that isn't enough, because its settings are ordinary files, so there the command asks. Git has a setting against these (`safe.bareRepository`), but only since 2.38.
- **Git hides secrets, and no card comes for them.** A `.env` that has changed would else ask at every `git diff`, and the model hardly ever needs what is in it.
- **Tried with six versions of Git,** from 2.20.1 to 2.55, with odd paths and a submodule. `GIT_CONFIG_PARAMETERS` works with all of them. `GIT_CONFIG_COUNT`, the documented way, is newer than 2.30: older versions pass over it without a word and show everything.
- **The mark is in the file.** A list of such transcripts in AutomCode's folder would miss a copy, a renamed file and one from another PC.
- **A script may still look around.** Asking for every path would make Diag ask all the time, because looking around is what it is for. What is in a file is the step that matters.

### The chat, online APIs and tests (0.17.0)
The rest of the review of 0.15.0. Nothing here has a setting of its own.

- **Claude's cache is data, not code.** One field in the templates does it (section 8). For a turn with 20 file reads, 21 requests with 435,000 tokens in all, the input costs about a sixth. That is calculated from the prices of December 2026. It hasn't been measured with a real key.
- **A declined request is an error, not a reply.** As an empty reply it was asked for again, and the chat said nothing about the reason.
- **What the chat page draws is compared, not replaced.** Replacing the whole reply with each word took the selection away, and a click whose button changed between press and release. A library for that would be larger than the ten lines of `patch()`. The test draws a sample after each of its characters and compares it with the same text drawn at once.
- **Send is no longer off during a search.** A message waits for the server anyway (`reconnectIfNeeded()` in `models.ts`), and each change of settings starts a search, so a click could fall into it.
- **White commands on white cards:** in VS Code's light high-contrast theme, nobody could read what a card asked about. `scripts/contrast.mjs` checks AutomCode's own colours, and this one came from the default styles that VS Code puts into every page. It showed only in pictures of the real window.
- **The model picker of the header changes what the header shows.** With a model of its own for Plan, a choice there changed the default. Plan went on with its own, and the other modes had a new one.
- **Addresses: given or chosen.** "Allow for this chat" was meant for the site that the user passed on. A page on it could still tell the model to open an address on the same host with words of the project in it. Asking about each address that nobody gave closes that, and links on a page that was read stay free, because following these is what the button is for.
- **`npm --version` started code of the project.** An `.npmrc` with `prefix=./tools` was enough on Windows, without a card.
- **`AGENTS.md` only where there is no `AUTOMCODE.md`.** Both together would need a rule for what counts when they differ, and twice the room in a small context.
- **Places that nobody noticed when a line was missing** are gone: the list of modes and the names of the tools exist once, Diag is read-only because its tools say so, and a new kind of card without a case doesn't compile.
- **Three tests failed now and then** on a busy PC. One waited for a fixed time instead of for what it needed. One started its next round before the last one had ended. The third gave up too early, so the limits for waiting are longer now.

### Git and files with secrets (0.19.0)
Since 0.16.0 Git leaves out what is in a file with secrets, by the name of the file. A test of 0.18.1 with random commands showed that Git doesn't always have the name: `git show` with the ID of the content printed the `.env` of an old commit, in Auto without a card. All versions up to 0.18.1 have this gap. Section 12 has the rules.

- **Git is asked, not the text of the command.** An ID can be short, a tag can stand for it, and a file can have a name that looks like an ID. A pattern for "looks like an ID" would ask for every commit and still miss the tags. One question to Git answers all words of a command in about 50 ms.
- **Not used: a setting of Git that would hide the content.** There is none. The attributes of a file only count where Git has a path, and that is the point of this gap.
- **The same thing in other places** came up while the fix was tested: a diff of two folders, a repository that is `.kube` itself, a submodule, and `git log -L` up to Git 2.39, which follows a file back to its old name. In each of them Git knows less than the whole name.
- **Without an answer the command asks.** A repository on a slow network drive can take longer than 3 seconds, and VS Code stands still while AutomCode waits. So it doesn't ask again for ten seconds.
- **Tried** with every option that is in Git 2.20, 2.39 and 2.55, with and without a value, in about 110,000 commands, and with about 31,000 random commands in six versions from 2.20 to 2.55. Those that need no card ran in a repository with secret files, and none showed what is in one.

### More commands without a card (0.19.0)
In Auto, nearly every look around in a project asked. A model answered 40 questions about a repository and 25 about the PC, as on Windows, macOS and Linux, and of the 355 commands it sent, 292 asked or were refused. Many of them were `Get-ChildItem | Select-Object …`, `head`, `sort` or two Git commands in one line. Now 105 do. Most of these have a variable or a loop, show how a program was started, read a file outside the focus, or are rare. Section 12 has the rules.

- **One list in the code instead of beginnings in the settings.** A beginning such as `git branch` lets `git branch new` through, so the old default had only commands without such a twin. A pattern for the words behind a command can say which forms only read. That is nothing to write into a setting, so one entry stands for the whole list, and new versions can add to it.
- **Several commands in one line** were the largest group. On Windows, PowerShell's own parser takes the line apart, as for scripts in Diag. For `sh` there is none on every system, so `pipesIn` only takes lines whose words can't mean anything else, and gives up at the rest.
- **Tried for each option, not for examples.** Every option of the GNU tools that passes the check ran alone and with a value, about 80,000 commands in Git Bash. For the new commands of Git it was the same in 2.55 and in four older versions from 2.20 on, with 24,600 to 26,800 commands each. All ran in a repository with secret files: none showed one, changed something or went on without an end, and none of Git started a program. Of 10,500 random scripts that `pipesIn` takes apart, every command got the words that the check saw, in dash and in bash. The commands of macOS, and those of Linux that Git Bash lacks, such as `systemctl` and `ss`, were compared with their manuals only.
- **A sentence instead of a rule:** in 7 of 16 chats about skills, a large model asked for access to their folder, although it is told what is in there. Since the text says when to look into it, it did so in none of 16. A skill that the user wants to read or change it still opens.

### Diag scripts that only read (0.19.0)
In Auto, a Diag script runs without a card when every part of it is known to be harmless. The price was a card now and then, or so it said here. Measured, it was 210 of 352 scripts that a model wrote for everyday questions about a PC, although nearly all of them only read. Now it is 95. Section 12 has the rules.

- **Recorded, not guessed:** a model answered 180 questions in three sets. The lists were made from the first two, where 133 of 237 scripts asked and now 47 do. The third set came after that: of its 115 scripts 77 asked, and now 48 do. So a new question brings a card less often too, but not as rarely as a known one.
- **Names alone weren't enough.** Most scripts put what one command gives into the next (`Get-ChildItem | ForEach-Object { … }`), and there the check didn't know what `$_` stands for. `values.ts` follows it: a file from `Get-ChildItem` lies where that command looked.
- **What still asks** is mostly right to ask: keys of the registry that aren't on the list, because programs keep passwords there, the environment, anything that goes into the network, and scripts with a syntax error.
- **A gap since 0.12.0 came up:** `Where-Object (Get-Command x).ScriptBlock` ran the code of `x`, which no list had looked at.

### Masking, measured on public code (0.19.0)
A rule of the filter can be wrong in two ways: it misses a password, or it hides ordinary code, which the model then can't work with. Section 15 describes the rules.

- **Both were measured** on 150,574 files of public projects (1.3 GB), before and after. 897 lines are newly masked and 2,127 can be read again, 1,293 of them with the `PublicKeyToken` of .NET. Each kind was read. About 120 of the new ones hold nothing secret, such as a message about a wrong password.
- **What comes out of tools was the largest gap.** Models read files through `grep -n`, `cat -n`, `git blame`, diffs and PowerShell's tables, and there a password stands behind a number, a name or a sign, or below its title. A Kubernetes file has the name in one line and the value in the next.
- **Tables in documents** were open before: what AutomCode makes of Excel, Word, PDF and web pages has only ` | ` between its cells. Of 40 made-up tables with a password, as people keep them, 37 are masked now. A plain word, a PIN and a password in a sentence stay readable. Of 38 ordinary tables that look like one, such as prices per token, 5 lose a value, for example `min.12` next to `Password`. Then came harder ones, with 1,005 passwords in five kinds of files: remarks between the rows, a second page, several words in a cell. At first 485 of them were masked, and now 858. Most of the others have blanks in them, or stand below a title that looks like code.
- **Why a sign counts:** in `password: correcthorse` the word is the password. In "the password field" it isn't, and in a table or behind `--password` both happen. So without a sign, a value has to look like a secret, and `--password correcthorse` stays readable.
- **Changes next to a masked line** failed most of the time: the model copied the line with `«masked»` into its search text, and that isn't in the file. With a large model, 8 of 30 such changes worked before, and then 100 of 116. In most of the others, the model wrote a script, because it thought that it couldn't change such a line. Since `read_file` says that it can, 30 of 30 were right, and without that sentence 20 of 30. No value was lost.
- **Speed:** the filter takes about twice as long as before, some 0.15 seconds for 1 MB. A row of 300,000 characters that looks like an address took 20 seconds, and now takes less than one.
- **Not built:** passwords without a name, such as those in `.pgpass`, tables behind a `grep -n`, and the default values of CloudFormation. Each would need a rule that hits more ordinary lines than secrets.

### A page from a chat, and a brain by its name (0.19.0)
The two steps that were left open in 0.9.0. Section 14.2 describes how they work now.

- **`/learn`: the model writes, code does the bookkeeping.** In the tests for 0.14.0, models wrote good pages. But they forgot the line in the index, wrote it twice or put it in the place of another one, and named no source. So `save_page` takes a title, a sentence and the text, and code does the rest.
- **A tool for one message.** One that is always there would take room in every request, and small models would save something unasked. 232 ordinary requests were compared with those before, and they are the same letter by letter.
- **A second page about the same thing** was what the first version led to. Since the request says that the title of the page that is there should be taken, the new text went to that page in 16 of 17 chats. In one, the model gave a part of the topic a page of its own.
- **Tried with a large model on a server,** in 15 kinds of chats: with German notes, with two brains, with a password in the chat, with nothing worth saving, and with tool calls as text. The pages were good and in the right language, the password wasn't in them, and sources that the model had made up were left out. "Good morning" in a project led to a page about the project, and there the card is what protects the user.
- **Tried with a small model too,** one of about 4B with 8,192 tokens. It took the right brain in every run, and `@homelab` led it to the right page 3 of 3 times. But its page only held what stood in a file of the project, and the thing that the user had said was missing in 3 of 3 pages. Since the request asks for that first, it was there in 3 of 3. The large model wrote as well as before. With nothing worth saving, the small one still offers a page about `git status`.
- **`@homelab` brings the whole index.** The search only finds pages that share words with the message, and the headings in the Main Brain only say which topics there are. Who names a brain knows that the answer is in there, so the model gets what says best what a brain holds.
- **Not built:** a search in `inbox/`, because every chat would then get what nobody has read yet, and a way for the model to name a brain itself, because it can open every page of a brain that is on.

### Replies without end (0.19.0)
Since 0.8.0 AutomCode ends a script or a command whose list counts up without end. A small model can also say the same lines over and over in its reply, in its thinking or in a file, and only the output limit of the server ended that. Section 8 describes the check.

- **Why 30,000 characters:** what a user wants can repeat itself too. In HTML, 30 equal cards have 12,000 characters, and the 361 squares of a Go board 11,000. The first try ended a reply after 8,000 and cut such pages. A page that is cut is worse than a few minutes more, in which Stop ends the reply as well.
- **Why to the letter:** rows of a table differ only in their numbers, and so does a list that counts up without end. In a reply nobody can tell them apart, so there AutomCode ends only what is the same. The same goes for calls that a model writes as text.
- **The chat keeps one round.** With all of the repetition in the chat, the model takes it as an example and goes on like that in its next reply.
- **Tried with a large model on a server,** which was asked to write a sentence 2,000 times: the reply ended after 31,009 characters and 29 seconds. The server stopped too, because the next question was answered in 0.1 seconds.

### Everyday use, tried with a large model (0.19.0)
155 chats with 402 messages were played on a small project with a history, a brain and files that Git ignores, and each reply was read. The faults were small ones that no test had asked for.

- **What Git ignores is named.** The lists left such files out without a word, so the model took them for missing. Asked to turn on `debug` in the local settings of the kitchen, it changed `config/default.json` in 4 of 4 chats, because it didn't hear of `config/kitchen.local.json`. Asked for an idea in the notes, it wrote a new file over the old ones in 8 of 8. A sentence that such files can exist helped with `.env` only. With their names below the tree, all 14 chats changed the right file, in 2 seconds instead of 6 to 11.
- **A file that wasn't read isn't replaced.** The names don't cover what is deeper than the tree, so the tool refuses it too.
- **The model went by its own earlier replies.** After "I can't run commands in this mode" it said the same in Build. One line about the change of the mode was enough: 10 of 10 chats went on with the right tools.
- **The code in an answer isn't always a change.** In Build, a reply that shows code and changes nothing gets a reminder. "What do I type to commit this?" got one too, and with it a second answer. Up to six lines for a shell count as something to type now.
- **It made up features of AutomCode,** such as `private: true` in a page of a brain, which would have looked like protection. No description of AutomCode fits into a small context, so it says that it doesn't know, and where to look.
- **A call that the server didn't understand** stood in the chat as text in 2 of 40 chats with `/learn`. It is read like the other forms now. A broken one goes back to the model and isn't repaired, or half a file could be written. In 1 of 60 tasks later, the server had also swallowed its beginning, and `=read_file>` was the whole answer. How much is missing depends on the server, so the end of a call is enough to ask the model for it once more.
