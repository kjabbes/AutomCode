# Architecture

AutomCode is a VS Code coding agent that talks only to an LLM server you control. This document is the build plan: the decisions, the modules, the safety rules, the design system and the sidebar layout. The evidence behind it is in [RESEARCH.md](RESEARCH.md).

## 1. Goals and non-goals
**Goals**
- A calm, minimal sidebar that a new user understands without reading docs.
- A workflow modelled on Claude Code: plan first, then build; every change reviewed in a real diff; undo per step; a transcript of everything.
- Zero calls to third parties by default, enforced in code and covered by a test.
- Robustness with small local models: a short prompt, few tools, strict validation, and loop guards.

**Non-goals**
- Inline code completion.
- Several agents at once, orchestration, subtasks.
- Browser automation and MCP (possible later).
- Codebase indexing or embeddings: tree first, then targeted reads.
- Translations: the UI is English only.

## 2. Decision log
| Topic | Decision | Why |
|---|---|---|
| Language | English only: UI, model replies, docs. No translation layer. | One string set to test; the project is public. |
| LLM server | Any server, reached over HTTP. The API style is detected: Ollama native, OpenAI-compatible or Anthropic Messages. An optional API key is kept in VS Code SecretStorage. | The target server isn't fixed. Each of the three styles covers several servers. |
| Network | localhost always. LAN hosts only when allowlisted. Public hosts only when allowlisted, over HTTPS, and with a permanent "Remote" marker. | Local by default, while still allowing your own server elsewhere, but never silently. |
| Look | Claude-inspired look with Sans, light or dark following VS Code. Serif replies and "Follow VS Code theme" are settings. High-contrast themes always use VS Code colours. | Sans reads best in a narrow panel full of code; high-contrast users need their theme. |
| Auto scope | Auto applies file edits inside the focus and runs allowlisted safe commands. Deletes outside the focus, `git push`, installs, network and system commands always ask. Auto resets to Manual for each new chat. | Fast loops for builds and tests, with a hard floor of safety. |
| Transcripts | `<focus root>/.automcode/transcripts/YYYY-MM-DD_HHmm_<slug>.md`, handoff docs in `.automcode/handoff/`. A fixed folder in settings overrides this. | One hidden folder and one `.gitignore` line. |
| UI technology | Vanilla TypeScript and CSS in the webview, no framework. | A chat list needs no virtual DOM; less code to audit; easy to keep CSP-strict. |
| Checkpoints | Pre-images of touched files in extension storage, no shadow git. | Fast on any repo size, no nested-repo problems, no `reset --hard`. |
| License | MIT. | Permissive; matches the dependencies. |

## 3. Principles
1. **No telemetry code.** Nothing to switch off, because nothing exists.
2. **One door to the network.** Every request goes through `net/guard.ts`, and a test fails the build if any other file opens a connection.
3. **Deterministic first.** Slugs, handoff sections, command safety, trimming of old tool output: all plain code. The LLM is used only where language is the job (chat, compaction, the handoff summary paragraph).
4. **Small surface for small models.** 8 tools, 3 modes, one compact system prompt per mode.
5. **Honest UI.** Show what is local and what is remote, what was masked, and what undo can't restore (shell side effects).
6. **Flat and small.** One extension package, flat modules, 3 runtime dependencies.

## 4. Stack and dependencies
| Part | Choice | License | Notes |
|---|---|---|---|
| Language | TypeScript (strict) | Apache-2.0 | Type check with `tsc --noEmit` |
| Bundler | esbuild | MIT | Two bundles: `dist/extension.js` (cjs, node, `vscode` external) and `dist/webview.js` (iife, browser) |
| Markdown | `marked` | MIT | Raw HTML in model output is escaped, never rendered |
| Highlighting | `highlight.js` core plus about 15 languages | BSD-3-Clause | ts/js/json/css/html/md/bash/powershell/python/csharp/java/go/rust/sql/yaml/diff |
| Ignore rules | `ignore` | MIT | `.gitignore` semantics for the file walker |
| Tests | `node:test` (built in) | — | No test framework dependency |
| Packaging | `npx @vscode/vsce package` | MIT | Dev-time only, not a project dependency |

Dev dependencies are `typescript`, `esbuild`, `@types/vscode` and `@types/node`, all pinned through `package-lock.json`.

## 5. Repository layout
```
AutomCode/
├─ src/
│  ├─ extension.ts            activation, registrations
│  ├─ net/guard.ts            the only network door
│  ├─ providers/              types.ts, discovery.ts, ollama.ts, openai.ts, anthropic.ts, stream.ts (NDJSON/SSE)
│  ├─ agent/                  loop.ts, prompts.ts, tools.ts, validate.ts, toolText.ts, session.ts
│  ├─ tools/                  readFile.ts, listFiles.ts, searchCode.ts, replaceInFile.ts, writeFile.ts, deleteFile.ts, runCommand.ts, askUser.ts
│  ├─ edits/                  matcher.ts, diffView.ts, apply.ts, checkpoints.ts
│  ├─ exec/                   run.ts, policy.ts
│  ├─ context/                focus.ts, tree.ts, tokens.ts, compact.ts, memory.ts
│  ├─ secrets/filter.ts
│  ├─ transcript/             writer.ts, handoff.ts, location.ts, slug.ts
│  └─ ui/                     host side: view.ts (WebviewViewProvider), protocol.ts
├─ webview/
│  ├─ main.ts                 entry, message router, state
│  ├─ components/             header, message, toolRow, diffCard, questionCard, planCard, commandCard, composer, chips, welcome, contextLine
│  ├─ markdown.ts, icons.ts
│  └─ styles/                 tokens.css, base.css, components.css
├─ test/                      unit tests (*.test.ts)
├─ scripts/                   mock-llm.mjs, contrast.mjs, check-network.mjs
├─ media/                     icon.png (no SVG: vsce rejects SVG icons)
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
2. `session` adds it to the history and the transcript.
3. `loop` builds the request: system prompt for the mode, project memory, focus summary, history.
4. The provider streams. Text deltas go straight to the webview; tool calls are collected.
5. Each tool call is validated, checked for repetition, checked against the policy (auto or ask), executed, secret-filtered and truncated. The result goes back into the history.
6. The loop repeats until the model answers without tool calls, the user stops it, or a guard trips.

## 7. Network guard (`net/guard.ts`)
`guardedFetch(url, init)` is the only function that opens connections. It checks every request against these rules:

| Target | Rule |
|---|---|
| `localhost`, `127.0.0.0/8`, `::1` | Always allowed, http or https |
| LAN: `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `fc00::/7`, `fe80::/10`, `*.local`, single-label names | Allowed only if listed in `automcode.network.allowedHosts`; http is fine |
| Anything else | Allowed only if listed **and** https. The header shows "▲ Remote · host" in the warn colour while it is in use, and the transcript header records it. |

- **Redirects** are not followed automatically (`redirect: 'manual'`). The target of a redirect is checked again.
- **Discovery** probes loopback only. It never scans the LAN.
- **Refused requests** show a clear message naming the host and the setting that would allow it.
- **API keys** are stored per host in SecretStorage and sent only to that host.
- **The test** `scripts/check-network.mjs` (run in `npm test`) fails if `fetch(`, `http.request`, `https.request`, `net.connect`, `tls.connect` or `WebSocket` appears anywhere in `src/` outside `net/guard.ts`.
- **What the guard can't cover**, stated in the README:
  - VS Code itself and other extensions.
  - The LLM server's own behaviour, such as Ollama cloud models or LM Studio LM Link (see section 8).
  - Commands you approve, which can do anything your shell can.

## 8. LLM providers and discovery
```ts
interface Provider {
  style: 'ollama' | 'openai' | 'anthropic';
  listModels(): Promise<ModelInfo[]>;            // id, contextMax, supportsTools, isRemote
  loadedContext(model: string): Promise<number | undefined>;
  chat(req: ChatRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}
type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'usage'; input?: number; output?: number }
  | { type: 'done'; reason: 'stop' | 'length' | 'tool_calls' | 'aborted' | 'error'; message?: string };
```
### Discovery
- **When it runs:** at startup, when a server or network setting changes, after an API key is set or cleared, and when the user clicks the status while no server is found. With a server connected, the status opens the model picker instead.
- **Configured URL:** if `server.url` is set, only that URL is probed.
- **Otherwise:** loopback ports 11434, 1234, 9931 and 8080 are probed in parallel, with a 1.5 s timeout each.
- **Style detection, in this order:**
  1. `GET /api/tags` → Ollama.
  2. `GET /api/v1/models` → LM Studio (served through the OpenAI style).
  3. `GET /props` → llama.cpp (OpenAI style).
  4. `GET /v1/models` → generic OpenAI-compatible.
- **Anthropic Messages** has no reliable probe, so it is used only when `server.apiStyle` is set to it.

### Per style
- **Ollama:**
  - **Request:** native `/api/chat` with `options.num_ctx` = `contextWindow` on every request.
  - **Context check:** after the first reply, `/api/ps` gives the real `context_length`. The UI warns if it is smaller than requested, or if `size_vram < size` (partial GPU offload, which is slow).
  - **Cloud models are refused:** any model with `remote_host` or `remote_model`, or a name ending in `-cloud` / `:cloud`, is hidden from the model list and refused. The onboarding note recommends `OLLAMA_NO_CLOUD=1`.
- **OpenAI-compatible (LM Studio, llama.cpp, vLLM, …):**
  - **Request:** `/v1/chat/completions` with SSE; tool-call deltas are assembled by index.
  - **Context size:** read from LM Studio's `loaded_instances[].config.context_length` or from llama.cpp's `/props` (`n_ctx / total_slots`). It can't be set per request, so the UI shows the real value.
  - **LM Link:** the docs mention that LM Studio's LM Link can route `localhost:1234` to another device.
- **Anthropic Messages:** `/v1/messages` with SSE, plus `x-api-key` when a key is set.
- **Tool support:** detected through Ollama `/api/show` `capabilities` containing `tools`, or LM Studio `trained_for_tool_use`. Without it, Build mode is disabled unless `agent.textToolFallback` is on.
- **Stop:** `AbortController.abort()` closes the socket, which is what actually stops generation on Ollama. The UI shows "Stopped" and keeps the partial text.
- **Timeouts:** connect timeout 10 s. `timeoutSec` (default 120) is the idle timeout between stream chunks, not a total limit.

## 9. Agent loop (`agent/loop.ts`)
- **Iterations:** at most `agent.maxIterations` (default 25) model calls per user turn. At the limit, a question card offers "Continue" or "Stop here".
- **Validation:**
  - Every tool call is checked against its schema.
  - Lenient repairs come first: strip code fences, parse stringified `arguments`, drop trailing commas, map common key aliases (for example `file` → `path`).
  - Anything still invalid is sent back as an error tool result.
- **Retries:** malformed calls and failed edits get **at most 2 automatic correction retries** per problem. After that the loop stops and shows a question card asking the user how to proceed. The counter resets after a successful call.
- **Repetition:** 3 identical calls in a row (same name and same normalised arguments) pause the loop with a question card.
- **Prose without a tool call** in Build mode, when the reply announces work ("I will now…"): one nudge, then hand back to the user.
- **Thinking:** `<think>` blocks are stripped from the visible answer and from the history. The server's think option is used where it exists.
- **System message:** exactly one, always first. Project memory and the focus summary are part of it.
- **Text tool fallback** (`toolText.ts`), off by default:
  - **Prompt:** the tools are described in the system prompt.
  - **Call format:** the model answers with one fenced block, ```` ```tool {"name": "...", "arguments": {...}} ``` ````.
  - **Parsing:** the block is parsed after the stream ends.

## 10. Tools
| Tool | Ask | Plan | Build | Manual | Auto |
|---|---|---|---|---|---|
| `read_file(path, offset?, limit?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `list_files(path, depth?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `search_code(query, path?, regex?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `ask_user(question, options[], recommended?)` | ✓ | ✓ | ✓ | question card | question card |
| `replace_in_file(path, edits[{search, replace}])` | – | – | ✓ | diff card | applied, with checkpoint |
| `write_file(path, content)` | – | – | ✓ | diff card | applied, with checkpoint |
| `delete_file(path)` | – | – | ✓ | confirm card | applied, with checkpoint |
| `run_command(command)` | – | – | ✓ | command card | runs if safe (section 12), otherwise card |

- **Outside the focus:** every access outside the focus asks first, in every mode (section 14).
- **Read limits:**
  - `read_file` returns at most 400 lines per call, with a note on how to read more.
  - `search_code` returns at most 50 hits.
  - `run_command` returns the last 64 KB of output.

## 11. Modes
- **Ask:**
  - Answers questions about the code using the read tools.
  - Never edits.
- **Plan:**
  - Reads and asks questions, then writes a plan as Markdown: goal, steps, files, risks.
  - The plan ends in a **plan card** with "Build this plan" (switches to Build with the plan pinned as context) and "Keep planning".
- **Build:**
  - All tools.
  - The system prompt requires `ask_user` whenever the goal, the target files or the expected behaviour is unclear. It should not build on guesses.
  - The first turn in a pinned folder the model hasn't seen yet starts with `list_files`.
- **Question cards:**
  - 2–4 options, one optionally marked "Recommended".
  - A free-text line ("Something else…").
  - They wait indefinitely: there is no auto-answer timeout.

## 12. Approvals, Auto and command policy
- **Manual (default):** every edit, delete and command waits for a card action.
- **Auto:**
  - **Where:** set by the composer toggle and shown with an accent outline and an "Auto" label.
  - **Edits:** file edits and deletes inside the focus are applied directly. Each one gets a checkpoint and an Undo link.
  - **Commands** run without asking only if `policy.ts` classifies them as safe, which requires all of:
    1. **Shape:** none of `;` `&&` `||` `|` `>` `<` `` ` `` `$(` `@(`, a leading `&` (PowerShell call operator), or a newline.
    2. **Allowlist:** the command starts with an entry in `auto.safeCommands`, matched on whole words and case-insensitively.
    3. **Denylist:** it matches no entry in `auto.deniedCommands`. A deny match always wins.
    4. **Paths:** no path argument points outside the focus.
  - **Reset:** Auto is reset to Manual for each new chat and after a window reload.
- **Default safe commands:**
  - git: `git status`, `git diff`, `git log`, `git show`, `git branch --list`, `git rev-parse`.
  - File listing and reading: `dir`, `ls`, `Get-ChildItem`, `Get-Content`, `type`, `Select-String`.
  - npm: `npm test`, `npm run test`, `npm run lint`, `npm run build`, `npm run typecheck`, `npx tsc --noEmit`.
  - .NET: `dotnet build`, `dotnet test`.
  - Version checks: `node --version`, `npm --version`, `python --version`.
- **Always ask (default deny list):**
  - git: `git push`, `git reset`, `git clean`, `git checkout --`, `git rebase`, `git branch -d/-D`.
  - Deleting: `rm`, `del`, `erase`, `rd`, `rmdir`, `Remove-Item`.
  - Package managers: `npm install`, `npm i`, `npm uninstall`, `npm publish`, `npx` (other than the allowlisted entry), `pip`, `winget`, `choco`, `scoop`.
  - Network: `curl`, `wget`, `Invoke-WebRequest`, `Invoke-RestMethod`, `iwr`, `irm`, `ssh`, `scp`.
  - System changes: `Set-ExecutionPolicy`, `reg`, `sc`, `net`, `netsh`, `schtasks`, `Start-Process`, `runas`, `shutdown`, `Restart-Computer`, `format`, `diskpart`, `icacls`, `takeown`.
- **Caveat:** `npm run …` executes the project's own scripts, so it is only as safe as those scripts. The setting's description says so.
- **Running commands** (`exec/run.ts`):
  - **Shell:** `child_process.spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', cmd])`, or `pwsh` if configured. The working directory is the focus root.
  - **Output:** stdout and stderr are captured together with the exit code and shown in the step details.
  - **Stop:** `taskkill /PID <pid> /T /F`.
  - **Why not the terminal API:** shell integration isn't available for Windows PowerShell 5.1, and the exit code can be undefined.

## 13. Edits, diff view and checkpoints
- **Matching** (`edits/matcher.ts`):
  - Normalise line endings to `\n`.
  - Try an exact match first, then a whitespace-insensitive match (line by line, ignoring indentation and trailing spaces).
  - The match must be unique.
  - All blocks of one call are applied, or none of them.
  - On failure the model gets the closest region with line numbers, or the list of ambiguous locations.
- **Placeholder guard:** `write_file` on an existing file is rejected if the content contains placeholder lines such as `// ... rest of file`, `(unchanged)` or `... existing code ...`.
- **Diff view** (`edits/diffView.ts`):
  - `vscode.diff(automcode-orig:…, automcode-proposed:…)`. Both sides are read-only virtual documents, so an accidental save can't accept anything.
  - The editor title bar of the proposed document carries **Apply** and **Reject**, and so does the diff card in the chat.
- **Apply** (`edits/apply.ts`):
  - **How:** a `WorkspaceEdit` followed by a save, so open editors stay in sync.
  - **Unsaved changes:** if the target has unsaved changes, the user is asked first.
  - **Preserved:** the file's line endings (CRLF or LF), BOM and final newline.
  - **Diagnostics:** about 1 s later, only *new* Error diagnostics for the file (at most 20) are added to the tool result.
- **Checkpoints** (`edits/checkpoints.ts`):
  - **Pre-image:** before each applied change, `{path, existed, contentBase64, eol}` is written to `globalStorageUri/checkpoints/<session>/<step>.json`.
  - **Undo:** works per step (the Undo link on the card or row) and through `/undo` for the last step. If the file changed again since then, the diff is shown and the user confirms.
  - **What isn't covered:** changes made by shell commands, which the command card states.
  - **Retention:** 20 sessions or 14 days, pruned on activation.
  - **Location:** never inside the workspace or a synced folder.

## 14. Focus and context
- **Pinning:**
  - `@` in the composer, which opens a fuzzy picker over the walker's file list.
  - The pin button in the composer.
  - Explorer right-click "AutomCode: Add to Chat", with multi-select.
  - Drag and drop, best effort only: it needs Shift and is unreliable since VS Code 1.140.
- **Chips** sit inside the composer card. Each shows a type icon, the name (folders with a trailing `/`), about the token count and a ×.
- **Header badge:** `Focus: src/ (+1)`. Clicking it lists the pins.
- **Boundary** (`context/focus.ts`):
  - **With pins:** the pinned folders and files are the boundary.
  - **Without pins:** the workspace folders are.
  - **Access outside the boundary** shows a card with "Allow once", "Add to focus" and "Deny". Outside the workspace it always asks, even in Auto.
  - **Path normalisation:**
    - Paths are resolved against the focus root.
    - Existing paths are compared after `fs.realpath.native`, which resolves junctions, symlinks and 8.3 short names.
    - Comparison is case-insensitive on Windows, with a trailing separator.
  - **Rejected paths:** `\\?\` and `\\.\` device paths, UNC paths (unless the root itself is UNC), alternate data streams (`file:stream`), and reserved names (`CON`, `NUL`, …).
- **Tree first** (`context/tree.ts`):
  - **What a pinned folder adds:** a tree of up to 4 levels deep and at most 400 entries; the rest is summarised as "… 37 more files". File contents are read later, on demand.
  - **Ignore rules:** `.gitignore` (root and nested), `.automcodeignore` and `files.exclude`.
  - **Always skipped:** `node_modules`, `.git`, `dist`, `out`, `build`, `coverage`, `bin`, `obj`, `.venv`, `__pycache__` and `*.min.*`.
  - **Binary files** (a NUL byte in the first 8 KB) are listed but never read.
  - **Files over 1 MB** are only readable in ranges.
- **Budget** (`context/tokens.ts`):
  - **Context size:** the server-reported value, or the `contextWindow` setting.
  - **Token counts:** estimated at characters / 4 and corrected with the server's usage numbers.
  - **Deterministic trimming first:** tool outputs older than the last 3 turns are replaced by one line, such as `[read_file src/a.ts · 142 lines · removed to save space]`.
- **Context line:** a thin line above the composer. The fill colour is the accent, and the warn colour from 90 %. From 70 % a "Compact" link appears.
- **Compaction** (`context/compact.ts`, also `/compact`):
  - The LLM summarises the older turns, and the summary replaces them in the model context.
  - The last 2 turns stay verbatim, and the pins are listed again.
  - The transcript keeps everything and marks the point.
  - It runs automatically at 85 %.
- **Project memory:** `AUTOMCODE.md` in the focus root (or the workspace root) is loaded into the system prompt, the first 200 lines only. The header tooltip says when it is loaded.

## 15. Secret protection (`secrets/filter.ts`)
- **Sensitive files by name:**
  - `.env` and `.env.*`, except `*.example` and `*.sample`.
  - `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_rsa*`, `id_ed25519*`.
  - `credentials*.json`, `secrets.*`, `.npmrc`, `.netrc`, `*.kdbx`.
- **Reading a sensitive file:** a read returns "sensitive file, ask the user" to the model, and the UI shows a card with "Send masked" and "Don't send". Values are always masked.
- **Content rules**, applied to every file excerpt, search hit and command output before it reaches the model, and to everything written to a transcript:
  - Private-key blocks (`-----BEGIN … PRIVATE KEY-----`).
  - Token formats: `AKIA…`, `ghp_` / `gho_` / `ghs_` / `github_pat_`, `sk-…`, `xox[abprs]-…`, `AIza…`, JWTs (`eyJ….eyJ….…`).
  - Assignments: `password|passwd|pwd|secret|token|api[_-]?key` followed by `:` or `=` and a value; `Password=` in connection strings.
- **Masking:** the key or prefix is kept and the value is replaced, for example `API_KEY=«masked»` or `ghp_«masked»`.
- **Visibility:** the tool row shows "2 secrets masked". Transcripts are always masked, with no exception.
- **False positives** are accepted: masking too much is safer than masking too little.

## 16. Transcripts and handoff
- **Location** (`transcript/location.ts`), first match wins:
  1. `transcripts.folder`, if set.
  2. `<focus root>/.automcode/`.
  3. `<first workspace folder>/.automcode/`.
  4. `globalStorageUri/transcripts/`.
- **Names:**
  - Transcripts: `transcripts/YYYY-MM-DD_HHmm_<slug>.md`.
  - Handoff docs: `handoff/YYYY-MM-DD_HHmm_<slug>-handoff.md`.
  - A name collision appends `-2`.
- **Slug** (`slug.ts`), built from the first prompt:
  1. Lower-case it.
  2. Transliterate `ä→ae ö→oe ü→ue ß→ss` and strip other diacritics.
  3. Turn everything that isn't a letter or digit into `-`.
  4. Keep at most 5 words and 40 characters. The fallback is `session`.
- **`.gitignore` notice:** the first transcript in a git folder whose `.gitignore` lacks `.automcode/` gets a notice row: "Transcripts are saved in .automcode/. Add it to .gitignore?" with [Add] and [Not now].
- **Writing:** the file is appended as the session runs, so a crash loses nothing. Secrets are masked first.
- **Format:**
  ```markdown
  # AutomCode session · 2026-12-23 14:30 · fix-login-redirect
  Focus: src/auth/ · Model: qwen3.5:9b · Endpoint: Local (127.0.0.1:11434) · Started in: Plan

  ## Conversation
  ### 14:30 · You
  Fix the login redirect after sign-in.
  ### 14:31 · AutomCode
  The redirect target is read before the session is stored…
  - Read src/auth/login.ts · 142 lines
  - Edit src/auth/login.ts · +12 −4 · Applied (checkpoint 3)

  ## Decisions
  - 14:32 Plan approved: "Build this plan"
  - 14:35 Question "Keep the old route?" → No (recommended)

  ## Changes
  | File | Change | Status | Checkpoint |
  |---|---|---|---|
  | src/auth/login.ts | +12 −4 | Applied | 3 |

  ## Errors
  - 14:33 replace_in_file failed (no match), retried once
  ```
- **Handoff** (`handoff.ts`):
  - **Built in code from the session log:** goal (the first prompt and the approved plan), focus and key files, what was done (the Changes table), decisions, open points (unbuilt plan steps, rejected changes, errors) and suggested next steps.
  - **The one LLM call:** a short "Architecture and approach" paragraph. If no model is reachable, that paragraph is left as a marked placeholder.
- **Header actions:**
  - **Transcript** opens the current transcript.
  - **Handoff** creates the handoff document and opens it.
  - **"Use as context"** on either file pins it into a new chat.
- **Welcome view:** offers "Open last transcript".

## 17. Settings (`automcode.*`)
| Setting | Default | Meaning |
|---|---|---|
| `server.url` | `""` | Empty = auto-discover on loopback |
| `server.apiStyle` | `auto` | `auto`, `ollama`, `openai` or `anthropic` |
| `model` | `""` | Empty = first model with tool support |
| `contextWindow` | `32768` | Requested context (sent as `num_ctx` to Ollama) |
| `temperature` | `0.2` | |
| `timeoutSec` | `120` | Idle timeout between stream chunks |
| `network.allowedHosts` | `[]` | LAN or remote hosts, e.g. `192.168.1.20:11434`, `llm.example.com` |
| `appearance.theme` | `claude` | `claude` or `vscode` |
| `appearance.font` | `sans` | `sans` or `serif` (assistant prose only) |
| `auto.scope` | `editsAndSafeCommands` | or `edits` |
| `auto.safeCommands` | see section 12 | Prefix allowlist |
| `auto.deniedCommands` | see section 12 | Always ask; wins over the allowlist |
| `exec.shell` | `powershell` | `powershell` or `pwsh` |
| `transcripts.folder` | `""` | Fixed folder; overrides the default location |
| `agent.maxIterations` | `25` | Model calls per user turn |
| `agent.textToolFallback` | `false` | Text tool format for models without native tools |

**Machine scope:** `server.url`, `server.apiStyle` and `network.allowedHosts` are declared with `"scope": "machine"`, so only user settings count. A workspace's `.vscode/settings.json` can't point AutomCode at another server or widen the allowlist.

**Commands:**
- AutomCode: New Chat
- AutomCode: Add to Chat (Explorer and editor context menus)
- AutomCode: Open Transcript
- AutomCode: Create Handoff
- AutomCode: Undo Last Change
- AutomCode: Compact Context
- AutomCode: Select Model
- AutomCode: Set API Key / Clear API Key

**Slash commands in the composer:** `/compact`, `/new`, `/undo` and `/handoff`.

## 18. Webview
- **CSP:** `default-src 'none'; script-src 'nonce-<random>'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; font-src 'none';`
  - There is no `connect-src`, so the webview can't reach any network.
  - Styles come only from bundled CSS files. Dynamic values are set through CSSOM (`el.style.setProperty`), which CSP allows.
- **Local resources:** `localResourceRoots` = `[media, dist]`. Assets are local only: no CDN, no web fonts, no remote images.
- **State:**
  - **Persistence:** `vscode.setState` keeps the draft, scroll position and collapsed rows. `retainContextWhenHidden` is not used.
  - **Source of truth:** the extension host holds the session. On `ready` it sends a full snapshot.
- **Markdown:**
  - `marked` with HTML tokens escaped, and `highlight.js` for code blocks.
  - Every code block has a Copy button; copying goes through the host's clipboard API.
  - Links render as text buttons. Opening one goes through the host, and external URLs need confirmation.
- **Messages from webview to host:** `ready`, `send {text, mode}`, `stop`, `setMode`, `setAuto`, `pinRequest`, `pinRemove`, `answer {cardId, optionId | text}`, `approve {stepId}`, `reject {stepId, feedback?}`, `openDiff {stepId}`, `undo {stepId}`, `compact`, `newChat`, `openTranscript`, `createHandoff`, `copy {text}`, `openLink {url}`, `selectModel`.
- **Messages from host to webview:** `snapshot`, `status {connection, model, endpointKind, host, contextUsed, contextMax, focus}`, `messageStart / messageDelta / messageEnd`, `step {id, kind, title, meta, status, details?}`, `card {id, type, …}`, `chips`, `notice`, `error`.

## 19. Design system
### 19.1 Tokens (`webview/styles/tokens.css`)
These values are AutomCode's own, inspired by a warm, editorial look. The contrast ratios were measured with the WCAG 2 formula; in Phase 5 the same check becomes `scripts/contrast.mjs`:
- Body text: at least 9.6:1 on every surface.
- Muted text: at least 4.5:1 on every text surface.
- Accent and status colours: at least 3:1 everywhere they appear as icons or lines.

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
  --font-reading: var(--font-sans);            /* set to --font-serif when appearance.font = serif */
  /* type scale */
  --text-small: 12px;  --text-ui: 13px;   --lh-ui: 1.4;
  --text-body: 13.5px; --lh-body: 1.6;
  --text-code: 12.5px; --lh-code: 1.5;
  --text-title: 18px;                         /* welcome greeting only */
  /* motion */
  --dur-fast: 120ms; --dur: 200ms; --ease: cubic-bezier(0.2, 0, 0, 1);
  --pulse: 1.4s;
  /* icons */
  --icon-size: 16px; --icon-stroke: 1.5;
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
  --accent-text: #DB8A66;   /* links */
  --accent-soft: rgba(207, 122, 86, 0.16);
  --success: #8FA889;       /* sage */
  --danger: #D57B6C;        /* muted brick */
  --warn: #C9A15B;
  --diff-add-bg: rgba(143, 168, 137, 0.14);
  --diff-del-bg: rgba(213, 123, 108, 0.14);
  --shadow-raised: 0 1px 2px rgba(0, 0, 0, 0.25), 0 6px 20px rgba(0, 0, 0, 0.18);
  --focus-ring: 0 0 0 2px var(--accent);
}

/* Claude-inspired look, light */
body.vscode-light[data-look="claude"] {
  --bg: #F6F3EC;            /* warm parchment, never #FFF */
  --surface-1: #EEE9DE;     /* sand */
  --surface-2: #FBFAF6;     /* composer (raised) */
  --surface-hover: #E6E0D2;
  --border: rgba(40, 35, 25, 0.10);
  --border-strong: rgba(40, 35, 25, 0.16);
  --text: #2B2A27;          /* deep anthracite */
  --text-muted: #625E56;
  --text-faint: #7F7A70;
  --accent: #B05A3B;
  --accent-hover: #9E5034;
  --on-accent: #FFFFFF;
  --accent-text: #97492D;
  --accent-soft: rgba(176, 90, 59, 0.12);
  --success: #526D4C;
  --danger: #A4483B;
  --warn: #7F5F1D;
  --diff-add-bg: rgba(82, 109, 76, 0.12);
  --diff-del-bg: rgba(164, 72, 59, 0.12);
  --shadow-raised: 0 1px 2px rgba(40, 35, 25, 0.06), 0 6px 20px rgba(40, 35, 25, 0.06);
  --focus-ring: 0 0 0 2px var(--accent);
}

/* Follow the VS Code theme; always used for high-contrast themes */
body[data-look="vscode"],
body.vscode-high-contrast,
body.vscode-high-contrast-light {
  --bg: var(--vscode-sideBar-background);
  --surface-1: var(--vscode-editorWidget-background);
  --surface-2: var(--vscode-input-background);
  --surface-hover: var(--vscode-list-hoverBackground);
  --border: var(--vscode-widget-border, var(--vscode-panel-border));
  --border-strong: var(--vscode-contrastBorder, var(--vscode-widget-border));
  --text: var(--vscode-foreground);
  --text-muted: var(--vscode-descriptionForeground);
  --text-faint: var(--vscode-disabledForeground);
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
| `--accent-text` (links) | 6.2 / 5.4 / 5.0 | 5.7 / 5.3 / 6.1 |
| `--accent` (icons, lines, button fill) | 5.2 / 4.6 / 4.2 | 4.3 / 4.0 / 4.6 |
| `--on-accent` on `--accent` | 5.2 | 4.8 |
| `--success` / `--danger` / `--warn` on background | 6.5 / 5.5 / 6.9 | 5.2 / 5.3 / 5.3 |

**Rules for using the tokens:**
- **One accent.** The accent appears only on Send, the active state, the focus ring, the context fill and the Auto marker.
- **Status colours** are muted and never fill large areas.
- **Borders** are 1 px, low opacity, and only where they separate things.

### 19.2 Typography
- **UI and controls:** Sans, 13 px / 1.4.
- **Chat prose:** `--font-reading`, 13.5 px / 1.6. Paragraph spacing is 8 px, and lists are indented 16 px.
- **Code blocks, paths, diffs and commands:** mono, 12.5 px / 1.5. Paths in tool rows are mono and muted.
- **Headings in replies** are at most 15 px, semibold. They never reach title sizes in a sidebar.

### 19.3 Icons (`webview/icons.ts`)
- **Format:** inline SVG strings, 24×24 viewBox shown at 16 px, `stroke="currentColor"`, `stroke-width="1.5"`, round caps and joins, no fills.
- **Set:** arrow-up (send), square (stop), at, pin, file, folder, chevron-right, chevron-down, check, x, undo, diff, terminal, search, book (transcript), handoff, plus (new chat), copy, lock (focus), globe (remote), alert, dot.

### 19.4 Accessibility
- **Keyboard:** everything is reachable by keyboard, and focus is always visible (`--focus-ring` on `:focus-visible`).
- **Composer keys:** Enter sends, Shift+Enter adds a new line, Esc stops, `@` opens the picker, `/` opens the slash commands.
- **Screen readers:** each finished reply is announced once through `aria-live="polite"`; streaming isn't read word by word.
- **Reduced motion:** with `prefers-reduced-motion`, the streaming dot is static and transitions are off.
- **High contrast:** high-contrast themes always use the VS Code mapping.

## 20. Sidebar layout
### 20.1 Main view
```
┌──────────────────────────────────────────────┐
│ ● Local · qwen3.5:9b    ◎ Focus: src/ (+1)   │  header: status, focus badge
│                              ▤   ⇢   ＋      │  Transcript · Handoff · New chat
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
├──────────────────────────────── 41 % ────────┤  context line (thin, accent fill)
│ ╭──────────────────────────────────────────╮ │
│ │ ▢ login.ts ~1.2k ×   ▣ src/auth/ ~0.4k × │ │  pinned chips inside the composer
│ │ Ask, plan or build…                      │ │  growing text field
│ │                                          │ │
│ │ @   Ask · Plan · Build    Manual|Auto  ⬆ │ │  footer: @, modes, toggle, Send
│ ╰──────────────────────────────────────────╯ │
└──────────────────────────────────────────────┘
```
- **Header:**
  - About 36 px high.
  - Status dot: success when local, warn with "▲ Remote · host" when remote, faint when disconnected.
  - Clicking the status opens the model picker. The actions are icon buttons with tooltips and aria-labels.
- **Tool row states:**
  - Running: pulsing dot.
  - Waiting for you: accent dot.
  - Done: no dot.
  - Failed: danger icon.
  - Masked secrets: a lock and "2 masked".
  - Clicking a row opens its details (arguments, output in mono, at most 240 px high with scroll).
- **Auto on:** the toggle gets an accent outline and accent text, and the composer border becomes `--accent-soft`.
- **Send ↔ Stop:** a round 28 px accent button with an up-arrow, which becomes a square icon while a reply runs.

### 20.2 Welcome view (empty chat)
```
┌──────────────────────────────────────────────┐
│ ● Local · qwen3.5:9b                    ＋   │
├──────────────────────────────────────────────┤
│                                              │
│   Good afternoon.                            │  reading font, 18 px
│   What are we working on?                    │  muted
│                                              │
│   ◎  Pin project folder                      │  4 quiet rows,
│   ?  Explain this code                       │  hover = surface-hover
│   ☰  Plan a feature                          │
│   ▤  Open last transcript                    │
│                                              │
├──────────────────────────────────────────────┤
│ ╭──────────────────────────────────────────╮ │
│ │ Ask, plan or build…                      │ │
│ │ @   Ask · Plan · Build    Manual|Auto  ⬆ │ │
│ ╰──────────────────────────────────────────╯ │
└──────────────────────────────────────────────┘
```
**When no server is found,** the quick actions are replaced by a short card. It lists the addresses that were probed and offers a "Search again" button, a "Settings" button for `server.url`, and a one-line hint about `OLLAMA_NO_CLOUD=1`.

**When the server has no usable model,** a "No model to use" card offers "Choose model" and "Search again". If the server offers cloud models, a quiet line under the quick actions says how many were hidden.

**Phase 2** shows three quick actions: Explain code (Ask), Plan a feature (Plan) and Write code (Build). Each prefills the composer and selects its mode. "Pin project folder" arrives with Phase 3, and "Open last transcript" with Phase 4.

### 20.3 Cards
```
Question card                                Command card
╭──────────────────────────────────────╮     ╭──────────────────────────────────────╮
│ Keep the old /login?next= route?     │     │ Run in src/                          │
│ ○ No, redirect it   Recommended      │     │ npm test                             │
│ ○ Yes, keep both                     │     │ Safe · read-only/test command        │
│ ○ Something else… ________________   │     │ [ Run ]   Reject                     │
│                          [ Answer ]  │     │ Shell changes can't be undone.       │
╰──────────────────────────────────────╯     ╰──────────────────────────────────────╯

Plan card                                    Applied change (in place of the diff card)
╭──────────────────────────────────────╮     ✓ Applied src/auth/login.ts · +12 −4 · Undo
│ Plan · 4 steps · 2 files             │
│ 1. …                                 │
│ [ Build this plan ]   Keep planning  │
╰──────────────────────────────────────╯
```
- **Cards:** `--surface-1`, a 1 px `--border` and `--radius-lg`.
- **Buttons:** the primary action uses the accent fill; secondary actions are text buttons.
- **Width:** never more than 3 buttons per row, and labels never wrap.

## 21. Testing
- **Unit tests** (`node:test`, no VS Code needed):
  - Network: guard classification and redirects, plus the source scan for network calls.
  - Commands: the policy, including shape checks, allow/deny and paths.
  - Edits: the matcher (exact, whitespace, ambiguous, CRLF files) and the placeholder guard.
  - Secrets: the filter, with true and false positives.
  - Naming: slug and file collisions.
  - Paths, Windows cases: case, junctions, UNC, ADS, `..`, reserved names.
  - Parsing: NDJSON and SSE with split chunks, and tool-call repair and validation.
  - Context: token budget and trimming.
- **Mock LLM** (`scripts/mock-llm.mjs`):
  - Speaks Ollama native, OpenAI SSE and Anthropic Messages SSE on loopback (`npm run mock`, port 11434).
  - A word in the last user message picks the scenario. Phase 2 has: `slow` (for the Stop test), `stall` (idle timeout), `fail` (connection dropped), `error` (HTTP 500), `flaky` (fails once, then works on Retry) and `think` (a `<think>` block). The model list includes a cloud model, which must be refused.
  - Phase 3 adds a tool call, malformed tool JSON and a repetition loop.
  - Development and tests run against it until a real endpoint is available.
- **Contrast:** `scripts/contrast.mjs` checks every token pair against the targets in section 19.1.
- **Network scan:** `scripts/check-network.mjs` fails if any file in `src/` or `webview/` other than `net/guard.ts` opens a connection.
- **F5:** `.vscode/launch.json` has "Run AutomCode (mock server)", which starts the esbuild watch and the mock LLM first, and "Run AutomCode" for a real server. Both disable other extensions in the test window.
- **Manual acceptance:** a checklist per phase, run in the F5 window, in light and dark, on a small test project.

## 22. Phases and acceptance
| Phase | Content | Acceptance |
|---|---|---|
| 1 | Research, design, architecture (this document) | Docs reviewed, open questions answered |
| 2 | Extension skeleton, CSP, network guard and its test, the full design system (light/dark, welcome, composer), discovery, streaming chat, Stop, the 3 modes, mock LLM | Live chat in the F5 window against a real endpoint; the look matches section 20 in light and dark |
| 3 | Pinning and chips, tree-first context, the 8 tools, tool rows, diff view, checkpoints and Undo, Manual ↔ Auto with the command policy, question and plan cards | A safe change in a test project: diff, apply, undo; Auto runs `npm test` but asks for `git push` |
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

## 23. Risks and open points
- **The endpoint and model aren't chosen yet.** Phase 2 development runs against the mock server; acceptance needs a real endpoint.
- **Small models** may still struggle with tool calling. The mitigations are in section 9; the text fallback is the escape hatch.
- **Explorer drag and drop** into webviews is unreliable in current VS Code. `@` and the context menu are the primary ways to pin.
- **Quoting in PowerShell 5.1** for commands generated by the model. Commands run with `-Command`; complex quoting needs tests.
- **`npm run …` as a safe command** is only as safe as the project's scripts.
- **Open:** publish to the VS Code Marketplace or Open VSX later, or ship only a local `.vsix`. The local `.vsix` is the default, and either choice leaves Phases 2–5 unchanged.
