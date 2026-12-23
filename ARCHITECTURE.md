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
| Several LLMs | From Phase 3b: several servers in `automcode.servers`, and a model per mode (Ask, Plan, Build) with `model` as the default. One model answers at a time. A model for summaries follows with compaction in Phase 4. | Modes differ: a large model can plan while a fast one builds, and local, LAN and remote servers can be mixed. |
| Adding a server | One entry: the URL as the server's docs give it, plus the model. The API, the path prefix and a short name are worked out from the URL, and a configured server needs no separate allowlist entry. | Setting up a server should take one change. The server list is machine-scoped like the allowlist, so naming a server there is the explicit step. |
| Network | localhost always. LAN hosts only when allowlisted. Public hosts only when allowlisted, over HTTPS, and with a permanent "Remote" marker. | Local by default, while still allowing your own server elsewhere, but never silently. |
| Look | Claude-inspired look with Sans, light or dark following VS Code. Serif replies and "Follow VS Code theme" are settings. High-contrast themes always use VS Code colours. | Sans reads best in a narrow panel full of code; high-contrast users need their theme. |
| Auto scope | Auto applies file edits inside the focus and runs allowlisted safe commands. Deletes outside the focus, `git push`, installs, network and system commands always ask. Auto resets to Manual for each new chat. | Fast loops for builds and tests, with a hard floor of safety. |
| Transcripts | `<focus root>/.automcode/transcripts/YYYY-MM-DD_HHmm_<slug>.md`, handoff docs in `.automcode/handoff/`. A fixed folder in settings overrides this. | One hidden folder and one `.gitignore` line. |
| UI technology | Vanilla TypeScript and CSS in the webview, no framework. | A chat list needs no virtual DOM; less code to audit; easy to keep CSP-strict. |
| Chat location | The chat and the Focus view sit in the Secondary Side Bar by default. `automcode.location`, or one button in the chat's title bar, moves both to the Primary Side Bar. The AutomCode icon stays in the Activity Bar either way and opens the chat where it is. Needs VS Code 1.106. | The chat stays next to the code and the Explorer keeps its place, as with other chat tools in VS Code. An installed extension is expected to show its icon. |
| Drag and drop | A native Focus view under the chat takes drops from the Explorer, editor tabs and the file manager. The chat itself takes drops from the Explorer and editor tabs where VS Code passes them on (with Shift), and pins only what is inside the workspace. | VS Code blocks drags into webviews, while tree views get every dragged item through the stable API (section 14). |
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
│  ├─ extension.ts            activation, commands, the pin picker, editor hooks (diagnostics, unsaved files)
│  ├─ settings.ts, keys.ts    settings with clamping; API keys in SecretStorage
│  ├─ net/guard.ts            the only network door
│  ├─ providers/              types.ts, servers.ts (server list, names, model per mode), discovery.ts, http.ts,
│  │                          stream.ts (NDJSON/SSE), ollama.ts, openai.ts, anthropic.ts
│  ├─ chat/session.ts         the conversation: history, pins, Auto, approvals, checkpoints and Undo
│  ├─ agent/                  loop.ts, prompts.ts, tools.ts, validate.ts, toolText.ts
│  ├─ tools/execute.ts        the 8 tools: path checks, approvals, results for the model
│  ├─ edits/                  text.ts (EOL, BOM, placeholders), matcher.ts, diff.ts, checkpoints.ts
│  ├─ exec/                   policy.ts, run.ts
│  ├─ context/                paths.ts (focus boundary), tree.ts (ignore-aware walker); Phase 4 adds tokens.ts, compact.ts
│  ├─ secrets/filter.ts
│  ├─ shared/                 used by both sides: think.ts (<think> handling), dropData.ts (reading a drop)
│  ├─ transcript/             Phase 4: writer.ts, handoff.ts, location.ts, slug.ts
│  └─ ui/                     view.ts (WebviewViewProvider for both chat views), protocol.ts, diffDocs.ts, html.ts,
│                             serverCommands.ts (model picker, Add LLM Server, API keys),
│                             focusView.ts (the Focus tree and its drops), drops.ts (checks dropped paths)
├─ webview/
│  ├─ main.ts                 entry, message router, state
│  ├─ components/             header.ts, thread.ts (messages, tool rows, cards), composer.ts (chips, modes, Auto), welcome.ts,
│  │                          dropZone.ts (the drop overlay)
│  ├─ markdown.ts, icons.ts, dom.ts
│  └─ styles/                 tokens.css, base.css, components.css
├─ test/                      unit and session tests (*.test.ts)
├─ scripts/                   mock-llm.mjs, contrast.mjs, check-network.mjs
├─ media/                     automcode.svg (Activity Bar and Secondary Side Bar); the PNG icon for the .vsix comes with Phase 5 (vsce rejects SVG icons)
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
| LAN: `10/8`, `172.16/12`, `192.168/16`, `169.254/16`, `fc00::/7`, `fe80::/10`, `*.local`, single-label names | Allowed only for a configured server or a host listed in `automcode.network.allowedHosts`; http is fine |
| Anything else | Allowed only when configured or listed, **and** over https. The header shows "Remote · host" with a globe in the warn colour while it is in use, and the transcript header records it. |

- **Configured servers count as allowed.** The servers in `automcode.servers` (or `server.url` while that list is empty) are added to the allowlist, each with its exact host and port. Both settings are machine-scoped like the allowlist, so naming a server there is the explicit step, and a workspace can add none. The https rule for public hosts still applies.
- **Redirects** are not followed automatically (`redirect: 'manual'`). The target of a redirect is checked again, so a server that redirects to another host needs that host in `network.allowedHosts`.
- **Discovery** probes loopback only. It never scans the LAN.
- **Refused requests** show a clear message naming the host and the settings that would allow it: "`<host>` isn't a configured server or in automcode.network.allowedHosts, so AutomCode won't contact it."
- **Add LLM Server** checks the typed URL against the same rules before it sends anything, so a public host over http is refused without a request.
- **API keys** are stored per server base URL in SecretStorage and sent only to that server.
- **The test** `scripts/check-network.mjs` (run in `npm test`) fails if `fetch(`, `http.request`, `https.request`, `net.connect`, `tls.connect` or `WebSocket` appears anywhere in `src/` outside `net/guard.ts`.
- **What the guard can't cover**, stated in the README:
  - VS Code itself and other extensions.
  - The LLM server's own behaviour, such as Ollama cloud models or LM Studio LM Link (see section 8).
  - Commands you approve, which can do anything your shell can.

## 8. LLM providers and discovery
```ts
interface Provider {
  readonly endpoint: Endpoint;                   // baseUrl, style, flavor, apiPrefix
  listModels(signal?): Promise<ModelInfo[]>;     // id, remote (cloud), detail
  supportsTools(model, signal?): Promise<boolean | undefined>;
  chat(req: ChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent>;
  loadedInfo?(model, signal?): Promise<{ contextLength?: number; partialOffload: boolean } | undefined>; // Ollama only
}
type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }        // id, name, args
  | { type: 'usage'; input?: number; output?: number }
  | { type: 'done'; reason: 'stop' | 'length' | 'tool_calls' | 'aborted' | 'error'; message?: string };
```
### Discovery
- **When it runs:** at startup, when a server or network setting changes, after an API key is set or cleared, and when the user clicks the status while no server is found. With a server connected, the status opens the model picker instead.
- **Configured servers:** if `automcode.servers` is set (or, while it is empty, `server.url`), only those servers are probed, in parallel: 1.5 s each on loopback, 5 s elsewhere.
- **Otherwise:** loopback ports 11434, 1234, 9931 and 8080 are probed in parallel, with a 1.5 s timeout each, and every server that answers is kept.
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
  - **Context check:** after the first reply, `/api/ps` gives the real `context_length`. The UI warns if it is smaller than requested, or if `size_vram < size` (partial GPU offload, which is slow).
  - **Cloud models are refused:** any model with `remote_host` or `remote_model`, or a name ending in `-cloud` / `:cloud`, is hidden from the model list and refused. The onboarding note recommends `OLLAMA_NO_CLOUD=1`. The name rule applies to the model lists of the other two styles as well.
- **OpenAI-compatible (LM Studio, llama.cpp, vLLM, …):**
  - **Request:** `<prefix>/chat/completions` with SSE; tool-call deltas are assembled by index.
  - **Context size:** read from LM Studio's `loaded_instances[].config.context_length` or from llama.cpp's `/props` (`n_ctx / total_slots`). It can't be set per request, so the UI shows the real value.
  - **LM Link:** the docs mention that LM Studio's LM Link can route `localhost:1234` to another device.
- **Anthropic Messages:** `<prefix>/messages` with SSE, plus `x-api-key` when a key is set.
- **Tool support:** detected through Ollama `/api/show` `capabilities` containing `tools`, or LM Studio `trained_for_tool_use`. Without it, Build mode is disabled unless `agent.textToolFallback` is on.
- **Stop:** `AbortController.abort()` closes the socket, which is what actually stops generation on Ollama. The UI shows "Stopped" and keeps the partial text.
- **Timeouts:** connect timeout 10 s. `timeoutSec` (default 120) is the idle timeout between stream chunks, not a total limit.

### Several servers and a model per mode (Phase 3b)
Phase 3b connects several servers at once and lets each mode use its own model. It sits above the providers: the `Provider` interface, the adapters and the neutral message history are unchanged. One model answers at a time; this is not a step towards parallel agents (section 1).

**One server is one entry.** The URL is the one the server's docs show, so a hosted endpoint takes one change in the user settings:
```jsonc
"automcode.servers": [
  { "url": "https://llm.example.com/v1/chat/completions", "model": "my-model" }
]
```
If the server wants an API key, the sidebar says so and offers **Set API key**. The command **AutomCode: Add LLM Server** writes the same entry:
1. It asks for the URL and probes the server.
2. It asks for the key when the server answers 401 or 403.
3. It offers the server's models.
4. When other servers exist, it asks which modes should use the new one.

Nothing is written before the last step, and a key is stored only after the server has accepted it.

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
  - `automcode.model` is the default: a model name, or a server name, which means that server's model. Empty means the first connected server's model: its entry's `model`, else the first local model it lists.
  - `automcode.models` can set another for `ask`, `plan` and `build`, in the same way. It is window-scoped, so a project can plan with another model, but it can only choose among the servers in the machine-scoped list.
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
  - `Provider` gained the optional `loadedInfo?(model)`, which only Ollama implements (`/api/ps`). It replaced the `instanceof OllamaProvider` check in the session.
  - `chat()` is unchanged.
- **UI** (section 20):
  - The header shows the current mode's server and model.
  - The model picker groups models by server and tags the default and each mode's model.
  - A reply from a mode's own model names the model and server in its meta line.
- **Cloud models** are refused on every server. A gateway that forwards requests to a cloud API is the server's own behaviour, which the guard can't see (section 7).
- **Not in Phase 3b:**
  - A summary model, which comes with compaction in Phase 4.
  - Several models answering in parallel.
  - Routing by task.
  - Failover between servers for one mode.

## 9. Agent loop (`agent/loop.ts`)
- **Iterations:** at most `agent.maxIterations` (default 25) model calls per user turn. At the limit, a pause card offers "Continue" or "Stop".
- **Validation:**
  - Every tool call is checked against its schema.
  - Lenient repairs come first: strip code fences, parse stringified `arguments`, drop trailing commas, and map common aliases for tool names (`readfile` → `read_file`) and keys (`file_path` → `path`, `old_string` → `search`).
  - Anything still invalid is sent back as an error tool result.
- **Failures:** the model sees each error and can correct itself. After **3 failed calls in a row** (invalid calls, failed edits, tool errors) a pause card shows the last problem and offers "Continue" or "Stop". A successful call, or Continue, resets the count.
- **Repetition:** 3 identical calls in a row (same name and same normalised arguments) show the pause card.
- **Prose without a tool call** in Build mode, when the reply announces work ("I will now…"): one nudge, then hand back to the user.
- **Rejections end the turn:** when you reject an edit, a delete or a command, the model isn't called again. The other calls of the same reply are answered with "Not run: …", so the history stays valid. Denying access outside the focus or to a sensitive file only fails that call, and the loop goes on.
- **Thinking:** `<think>` blocks are stripped from the visible answer and from the history. The server's think option is used where it exists.
- **System message:** exactly one, always first. Project memory and the focus summary are part of it.
- **Tool support** is read from the server (Ollama `/api/show` capabilities) and cached per server and model. A server that answers a request with tools with HTTP 400 "does not support tools" marks the model, and the request is repeated without native tools. vLLM's answer when it runs without tool parsing ("auto" tool choice requires `--enable-auto-tool-choice` …) counts the same way.
- **Without native tools** AutomCode only chats, and the composer says why. With `agent.textToolFallback` on, it uses the text format below instead.
- **Text tool fallback** (`toolText.ts`), off by default:
  - **Prompt:** the tools are described in the system prompt.
  - **Call format:** the model answers with one fenced block, ```` ```tool {"name": "...", "arguments": {...}} ``` ````.
  - **Results** go back as user messages that start with `[Result of NAME]`.
  - **Parsing:** the block is parsed after the stream ends. A model with native tools that writes such a block anyway is parsed the same way.

## 10. Tools
| Tool | Ask | Plan | Build | Manual | Auto |
|---|---|---|---|---|---|
| `read_file(path, offset?, limit?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `list_files(path, depth? 1–4, default 2)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `search_code(query, path?, regex?)` | ✓ | ✓ | ✓ | no prompt inside the focus | no prompt inside the focus |
| `ask_user(question, options[], recommended?)` | ✓ | ✓ | ✓ | question card | question card |
| `replace_in_file(path, edits[{search, replace}])` | – | – | ✓ | diff card | applied, with checkpoint |
| `write_file(path, content)` | – | – | ✓ | diff card | applied, with checkpoint |
| `delete_file(path)` | – | – | ✓ | confirm card | applied, with checkpoint |
| `run_command(command)` | – | – | ✓ | command card | runs if safe and `auto.scope` includes commands (section 12), otherwise card |

- **Outside the focus:** every access outside the focus asks first, in every mode (section 14).
- **Always a card, even in Auto:** writes and deletes outside the focus or on sensitive files (section 15). A file with unsaved changes in an editor first gets the unsaved card (section 13).
- **Read limits:**
  - `read_file` returns at most 400 lines per call, with a note on how to read more. Files over 20 MB are refused.
  - `search_code` returns at most 50 hits and skips files over 1 MB.
  - `run_command` returns the last 64 KB of output and is stopped after 10 minutes.

## 11. Modes
- **Ask:**
  - Answers questions about the code using the read tools.
  - Never edits.
- **Plan:**
  - Reads and asks questions, then writes a plan as Markdown: goal, steps, files, risks.
  - A reply that looks like a plan (numbered steps or a "Steps" heading) ends in a **plan card** with "Build this plan" and "Keep planning". Build switches the composer to Build and sends "Build the plan above.", so the plan is the latest thing in the conversation.
- **Build:**
  - All tools.
  - The system prompt requires `ask_user` whenever the goal, the target files or the expected behaviour is unclear. It should not build on guesses.
  - The model starts from the tree of each pinned folder in the system prompt (section 14), so it doesn't need a `list_files` call to find its way.
- **Question cards:**
  - 2–4 options, one optionally marked "Recommended".
  - A free-text line ("Something else…").
  - They wait indefinitely: there is no auto-answer timeout.

## 12. Approvals, Auto and command policy
- **Manual (default):** every edit, delete and command waits for a card action.
- **Auto:**
  - **Where:** set by the composer toggle and shown with an accent outline and an "Auto" label.
  - **Edits:** file edits and deletes inside the focus are applied directly. Each one gets a checkpoint and an Undo link.
  - **Commands** run without asking only if `auto.scope` is `editsAndSafeCommands` and `policy.ts` classifies them as safe, which requires all of:
    1. **Shape:** none of `;` `|` `<` `>` `` ` `` `&` `$` `{` `}`, `@(` or a line break. This covers chaining, pipes, redirection, the call operator, variables and subexpressions, and script blocks.
    2. **Words:** the command is split like a shell would split it. Quotes group text inside a word, so `--format="%h %s"` is one word.
    3. **Allowlist:** the command starts with an entry in `auto.safeCommands`, matched on whole words and case-insensitively.
    4. **Denylist:** no entry in `auto.deniedCommands` appears anywhere in the command as whole words. A deny match wins, unless a longer allowlist entry covers it: `npx` is denied, but the allowlisted `npx tsc --noEmit` runs.
    5. **Arguments:** every argument that looks like a path, including the value in `--out=x` or `-Path:x`, must stay inside the focus. URLs, `~`, sensitive files (section 15) and PowerShell drives or providers (`Env:`, `HKLM:`, `Cert:`, `Microsoft.PowerShell.Core\Registry::…`) always ask.
  - **Reset:** Auto is reset to Manual for each new chat and after a window reload.
  - **Scope of the settings:** `auto.scope`, `auto.safeCommands`, `auto.deniedCommands` and `exec.shell` are machine-scoped, so a workspace can't widen what runs by itself.
- **Default safe commands:**
  - git: `git status`, `git diff`, `git log`, `git show`, `git branch --list`, `git rev-parse`.
  - File listing and reading: `dir`, `ls`, `Get-ChildItem`, `Get-Content`, `type`, `Select-String`.
  - npm: `npm test`, `npm run test`, `npm run lint`, `npm run build`, `npm run typecheck`, `npx tsc --noEmit`.
  - .NET: `dotnet build`, `dotnet test`.
  - Version checks: `node --version`, `npm --version`, `python --version`.
- **Always ask (default deny list):**
  - git: `git push`, `git reset`, `git clean`, `git checkout --`, `git rebase`, `git branch -d/-D`.
  - Deleting: `rm`, `del`, `erase`, `rd`, `rmdir`, `Remove-Item`, `ri`.
  - Package managers: `npm install`, `npm i`, `npm ci`, `npm uninstall`, `npm publish`, `npx` (other than the allowlisted entry), `pip`, `winget`, `choco`, `scoop`.
  - Network: `curl`, `wget`, `Invoke-WebRequest`, `Invoke-RestMethod`, `iwr`, `irm`, `ssh`, `scp`.
  - System changes: `Set-ExecutionPolicy`, `reg`, `sc`, `net`, `netsh`, `schtasks`, `Start-Process`, `saps`, `runas`, `shutdown`, `Restart-Computer`, `Stop-Computer`, `format`, `diskpart`, `icacls`, `takeown`.
  - Running arbitrary text: `Invoke-Expression`, `iex`.
- **Caveat:** `npm run …` executes the project's own scripts, so it is only as safe as those scripts. The setting's description says so.
- **Running commands** (`exec/run.ts`):
  - **Shell:** `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand <base64>`, or `pwsh` if configured. The encoded script switches the output to UTF-8, runs the command and exits with the command's own exit code. Encoding the command means no quoting layer sits between AutomCode and PowerShell.
  - **Working directory:** the first workspace folder (the project root). The command card shows it.
  - **Output:** stdout and stderr are captured together with the exit code, masked (section 15) and shown in the step details. The model gets the last 64 KB.
  - **Stop and timeout:** `taskkill /PID <pid> /T /F` ends the whole process tree, on Stop or after 10 minutes.
  - **Why not the terminal API:** shell integration isn't available for Windows PowerShell 5.1, and the exit code can be undefined.

## 13. Edits, diff view and checkpoints
- **Matching** (`edits/matcher.ts`):
  - Normalise line endings to `\n`.
  - Try an exact match first, then a whitespace-insensitive match (line by line, ignoring indentation and trailing spaces).
  - **Re-indenting:** when only the whitespace-insensitive match finds the block, the replacement is re-indented. Each indent of the search text maps to the indent found in the file. Indents that only the replacement uses follow the same offset or ratio, with tabs when the file uses tabs.
  - The match must be unique.
  - All blocks of one call are applied, or none of them.
  - On failure the model gets the closest region with line numbers, or the list of ambiguous locations.
- **Placeholder guard:** a replacement or a whole file is rejected if it adds placeholder lines such as `// ... rest of file`, `(unchanged)` or `... existing code ...` that weren't there before. Such lines would delete code.
- **Diff view** (`ui/diffDocs.ts`):
  - `vscode.diff` between two read-only virtual documents, so an accidental save can't accept anything.
  - **Pending change:** the right side uses the `automcode-proposed` scheme. Only that scheme gets **Apply** and **Reject** in the editor title bar, next to the same buttons on the card in the chat.
  - **Decided change:** "Open diff" on a finished row uses the `automcode-applied` scheme, which has no buttons.
  - Deciding on the card closes an open diff tab for that change.
- **Apply** (`tools/execute.ts`):
  - **How:** after the checkpoint, the file is written with `fs`. VS Code reloads open editors that have no unsaved changes.
  - **Unsaved changes:** if the target is dirty in an editor, an unsaved card offers "Save and go on" or "Cancel" first, so neither your typing nor the change is lost.
  - **Preserved:** the file's line endings (CRLF or LF), BOM and final newline.
  - **Diagnostics:** after the write, AutomCode waits until the file's diagnostics have been quiet for 300 ms (at most 1.5 s). Only *new* Error diagnostics (at most 20) are added to the tool result.
- **Checkpoints** (`edits/checkpoints.ts`):
  - **Pre-image:** before each applied change, `{path, existed, before, after, time}` is written to `globalStorageUri/checkpoints/<session>/<step>.json`. `before` holds the old bytes in base64 (so line endings and BOM come back exactly), and `after` is a hash of the written bytes, which tells Undo whether the file changed since.
  - **Undo:** works per step (the Undo link on the row) and through "AutomCode: Undo Last Change". A created file is removed again; a deleted file comes back. If the file changed again since then, a dialog asks before the later changes are lost.
  - **What isn't covered:** changes made by shell commands.
  - **Retention:** 20 sessions or 14 days, pruned on activation.
  - **Location:** never inside the workspace or a synced folder.

## 14. Focus and context
- **Pinning:**
  - The `@` button in the composer, or `@` typed at the start of a word. Both open a multi-select Quick Pick over the project's files and folders (ignore-aware, up to 5,000 entries); the typed `@` is removed once something is pinned.
  - "AutomCode: Add to Chat" in the Explorer, editor tab and editor context menus, with multi-select.
  - "Pin files or folders" on the welcome view, and + in the Focus view's title bar.
  - Drag and drop onto the Focus view or the chat (below).
- **Focus view** (`ui/focusView.ts`): a native tree under the chat, in the same side bar, that lists the pins.
  - **Items:** the path relative to the workspace folder (`src/ui/`; the folder's name for a workspace folder; the full path outside the workspace), the file icon from the icon theme and the token estimate. Clicking opens a file or reveals a folder in the Explorer.
  - **Actions:** × on each item, Delete, or Unpin in the context menu, with multi-select. Unpin All and + in the title bar.
  - **Empty:** a `TreeView.message` says where to drop. It isn't `viewsWelcome`: VS Code hides the tree behind welcome content, and welcome content takes no drops.
- **Drag and drop:**
  - **Onto the Focus view:** its `TreeDragAndDropController` accepts `text/uri-list`. VS Code fills it with every dragged item: files and folders from the Explorer, editor tabs, and files from the operating system. The data comes from VS Code itself, so paths outside the workspace are allowed, as with Add to Chat.
  - **Onto the chat** (`webview/components/dropZone.ts`): the webview reacts only to drags that carry VS Code's resource types (`shared/dropData.ts`). Text drags and files from the operating system are left to VS Code, which opens such files in an editor: a webview can't see their paths. While a resource drag hovers, an overlay says "Drop to add to the focus". On drop, the webview reads `application/vnd.code.uri-list` (every item, folders included), else `resourceurls`, `text/uri-list` and `codefiles`, and posts `drop {uris, paths}`.
  - **The host checks a drop from the chat again** (`ui/drops.ts`). Only `file:` URIs and absolute paths count, and network, device and stream paths are refused as everywhere else. Only existing paths inside a workspace folder, compared after `realpath`, are pinned. The webview shows what the model writes, so a message from it must never widen the focus beyond the workspace. For anything else a notice points to the Focus view or Add to Chat.
  - **Limits:** at most 200 items per drop. A drop on the chat needs Shift, because VS Code blocks webviews during drags from its own window (section 23).
- **Chips** sit inside the composer card. Each shows a type icon, the name (folders with a trailing `/`), about the token count and a ×. Clicking a chip opens the file.
- **Header badge:** a pin icon with the first pin and "+N" for the rest, hidden while nothing is pinned. Clicking it opens a Quick Pick with the pins, "Pin files or folders…" and "Unpin all".
- **Pins and Auto across chats:** pins stay when you start a new chat; Auto goes back to Manual.
- **Boundary** (`context/paths.ts`):
  - **With pins:** the pinned folders and files are the boundary.
  - **Without pins:** the workspace folders are.
  - **Access outside the boundary** shows a card with "Allow once", "Add to focus" and "Deny". Outside the workspace it always asks, even in Auto. "Allow once" covers that one call. "Add to focus" with nothing pinned pins the workspace folders first, so the boundary only grows.
  - **Path normalisation:**
    - Paths are resolved against the focus root.
    - Existing paths are compared after `fs.realpath.native`, which resolves junctions, symlinks and 8.3 short names.
    - Comparison is case-insensitive on Windows, with a trailing separator.
  - **Rejected paths:** `\\?\` and `\\.\` device paths, UNC paths (unless the root itself is UNC), alternate data streams (`file:stream`), and reserved names (`CON`, `NUL`, …).
- **Tree first** (`context/tree.ts`), in the system prompt of every turn with tools:
  - **A pinned folder** adds a tree of up to 4 levels and at most 400 entries; the rest is summarised as "… 37 more entries". File contents are read later, on demand.
  - **A pinned file** adds its first 400 lines, masked (section 15). A pinned sensitive file adds only its name; the model has to read it, and you decide.
  - **Nothing pinned:** each workspace folder (at most 3) adds a tree of 2 levels and at most 150 entries.
  - **Cap:** the focus part of the prompt is cut at 40,000 characters.
  - **Ignore rules:** `.gitignore` (root and nested), `.automcodeignore` and `files.exclude`.
  - **Always skipped:** `node_modules`, `.git`, `dist`, `out`, `build`, `coverage`, `bin`, `obj`, `.venv`, `__pycache__` and `*.min.*`.
  - **Binary files** (a NUL byte in the first 8 KB) are listed but never read.
- **Budget** (`context/tokens.ts`, Phase 4):
  - **Context size:** the server-reported value, or the `contextWindow` setting.
  - **Token counts:** estimated at characters / 4 and corrected with the server's usage numbers.
  - **Deterministic trimming first** (built in Phase 3): tool outputs from before the last 3 user turns are replaced by one line, such as `[Read src/a.ts · 142 lines · output removed to save space]`.
- **Context line:** a thin line above the composer. The fill colour is the accent, and the warn colour from 90 %. From 70 % a "Compact" link appears.
- **Compaction** (`context/compact.ts`, also `/compact`):
  - The LLM summarises the older turns, and the summary replaces them in the model context.
  - The last 2 turns stay verbatim, and the pins are listed again.
  - The transcript keeps everything and marks the point.
  - It runs automatically at 85 %.
- **Project memory:** `AUTOMCODE.md` in a pinned folder (or the workspace root) is loaded into the system prompt, the first 200 lines only, masked. From Phase 4 the context line's tooltip says when it is loaded.

## 15. Secret protection (`secrets/filter.ts`)
- **Sensitive files by name:**
  - `.env` and `.env.*`, except `*.example` and `*.sample`.
  - `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_rsa*`, `id_ed25519*`.
  - `credentials*.json`, `secrets.*`, `.npmrc`, `.netrc`, `*.kdbx`.
- **Reading a sensitive file:** a card asks "Share .env with the model?" with "Share" and "Skip". Values that look like secrets are masked either way. "Skip" tells the model that you chose not to share the file.
- **Writing, deleting or naming one:** edits and deletes of sensitive files always get a card, even in Auto, and a command that names one is never safe (section 12).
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
| `servers` | `[]` | The servers to use, in order: `{url, model?, name?, apiStyle?, contextWindow?, temperature?}` (section 8). Empty = `server.url`, else discovery on loopback |
| `server.url` | `""` | One server, used only while `servers` is empty |
| `server.apiStyle` | `auto` | `auto`, `ollama`, `openai` or `anthropic`, for `server.url` |
| `model` | `""` | The default for every mode: a model name or a server name. Empty = the first server's model (its entry's `model`, else the first local model it lists) |
| `models` | `{}` | A model name or server name per mode: `ask`, `plan`, `build` (section 8) |
| `contextWindow` | `32768` | Requested context (sent as `num_ctx` to Ollama). A server entry can set its own |
| `temperature` | `0.2` | A server entry can set its own |
| `timeoutSec` | `120` | Idle timeout between stream chunks |
| `network.allowedHosts` | `[]` | More LAN or remote hosts, e.g. `192.168.1.20:11434`, `llm.example.com`. Configured servers need no entry |
| `location` | `secondarySideBar` | `secondarySideBar` or `primarySideBar`: where the chat and the Focus view live |
| `appearance.theme` | `claude` | `claude` or `vscode` |
| `appearance.font` | `sans` | `sans` or `serif` (assistant prose only) |
| `auto.scope` | `editsAndSafeCommands` | or `edits` |
| `auto.safeCommands` | see section 12 | Prefix allowlist |
| `auto.deniedCommands` | see section 12 | Always ask; wins over the allowlist |
| `exec.shell` | `powershell` | `powershell` or `pwsh` |
| `transcripts.folder` | `""` | Fixed folder; overrides the default location |
| `agent.maxIterations` | `25` | Model calls per user turn |
| `agent.textToolFallback` | `false` | Text tool format for models without native tools |

**Machine scope:** `servers`, `server.url`, `server.apiStyle`, `network.allowedHosts`, `auto.scope`, `auto.safeCommands`, `auto.deniedCommands` and `exec.shell` are declared with `"scope": "machine"`, so only user settings count. A workspace's `.vscode/settings.json` can't point AutomCode at another server, widen the allowlist or make more commands run by themselves. `model` and `models` may differ per workspace, but they can only choose among the servers in the user settings.

**Untrusted workspaces:** AutomCode chats, but the tools stay off until you trust the workspace. The same applies when no folder is open.

**Commands:**
- AutomCode: Open Chat
- AutomCode: Move Chat to Secondary Side Bar / Move Chat to Primary Side Bar (also a button in the chat's title bar; the palette shows only the one that applies)
- AutomCode: New Chat
- AutomCode: Add to Chat (Explorer, editor tab and editor context menus)
- AutomCode: Pin Files or Folders… / Unpin All (also in the Focus view's title bar). Unpin works on Focus view items: ×, the context menu, or Delete.
- AutomCode: Undo Last Change
- AutomCode: Apply Change / Reject Change (title bar of a pending diff)
- AutomCode: Select Model
- AutomCode: Find LLM Server
- AutomCode: Add LLM Server
- AutomCode: Set API Key / Clear API Key
- Phase 4: Open Transcript, Create Handoff, Compact Context

**Slash commands in the composer** (Phase 4): `/compact`, `/new`, `/undo` and `/handoff`.

## 18. Webview
- **CSP:** `default-src 'none'; script-src 'nonce-<random>'; style-src ${webview.cspSource}; img-src ${webview.cspSource} data:; font-src 'none';`
  - There is no `connect-src`, so the webview can't reach any network.
  - Styles come only from bundled CSS files. Dynamic values are set through CSSOM (`el.style.setProperty`), which CSP allows.
- **Local resources:** `localResourceRoots` = `[media, dist]`. Assets are local only: no CDN, no web fonts, no remote images.
- **State:**
  - **Persistence:** `vscode.setState` keeps only the mode and the draft. `retainContextWhenHidden` is not used.
  - **Source of truth:** the extension host holds the session: the thread, the pins, Auto and every open card. On `ready` it sends a full snapshot to the view that asked, so hiding, showing or moving the view loses nothing.
  - **Two chat views:** one provider serves `automcode.chat` (Primary Side Bar) and `automcode.chatSecondary` (Secondary Side Bar). `automcode.location` shows one of them, and session events go to every view that is alive.
- **Markdown:**
  - `marked` with HTML tokens escaped, and `highlight.js` for code blocks.
  - Every code block has a Copy button; copying goes through the host's clipboard API.
  - Links render as text buttons. Opening one goes through the host, and external URLs need confirmation.
- **Messages** are typed in `src/ui/protocol.ts`, which both sides import:
  - **Webview to host:** `ready`, `send {text, mode}`, `stop`, `retry`, `newChat`, `decide {id, choice, text?}`, `undo {id}`, `openDiff {id}`, `openFile {path}`, `setAuto`, `pickFiles`, `unpin {path}`, `showFocus`, `drop {uris, paths}`, `selectModel`, `findServer`, `addServer`, `setApiKey`, `openSettings`, `copy {text}`, `openLink {url}`.
  - **Host to webview:** `snapshot`, `status` (with each mode's server and model), `appearance`, `itemAdd`, `itemUpdate`, `itemDelta`, `itemRemove`, `busy`, `cleared`, `pins`, `auto`, `mode`, `toolsNotes` (one note per mode).
  - **Thread items:** user and assistant messages, tool rows (with the card they wait for), plan and pause cards, and notice lines.
- **Decisions are checked on the host:** `decide` must name an open card and one of the choices that card offers (`CHOICES` in `protocol.ts`). Anything else is ignored, and Stop answers every open card with "stop". `openFile` only opens a path that a tool row or a pin shows. `drop` must be two arrays of strings, at most 200 entries in all, and pins only paths inside the workspace (section 14).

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
  - **Status:** the server and model of the current mode, so it changes with the mode.
    - The label is `Local · model` or `LAN · model`.
    - With several servers it adds the server's name (`LAN · gpu · big-coder:30b`), unless the name only repeats the kind (`local`).
    - A public host shows a globe instead of the dot, and `Remote · host · model` in the warn colour.
  - **Status dot:** success when the mode's model is ready. Warn when the mode fell back to the default or no model is usable. Faint when disconnected.
  - **Tooltip:** names the mode, model, server and flavor, and says why a fallback happened.
  - **Model picker:** clicking the status opens it.
    - The models are grouped by server, under `name · host` or `name · Remote · host`, and tagged `default`, `Plan`, and so on.
    - Picking one sets `automcode.model`. That is the model name, or the server's name when another server comes first with the same model.
    - A server that isn't connected shows why, or offers to set its API key.
    - The last rows are Add LLM server…, Find LLM servers again and Open AutomCode settings.
  - The actions are icon buttons with tooltips and aria-labels.
- **Reply meta:** a reply from a mode's own model (`automcode.models`) names the model and server in its meta line, e.g. `big-coder:30b · gpu`.
- **Tool rows:** a chevron (only when there are details), the tool's icon, the title and a quiet meta, with row actions on the right (Open file, Open diff, Undo).
  - Running: the icon pulses in the accent colour; a running command also says "running…".
  - Waiting for you: an accent icon, "waiting for you" in accent text, and the card below the row.
  - Done: a muted icon.
  - Failed: a danger icon and meta.
  - Rejected, stopped and undone: a muted title; undone is also struck through.
  - Masked secrets: a lock and "2 secrets masked".
  - Clicking a row opens its details (output or error in mono, at most 240 px high with scroll).
  - **Narrow sidebar:** the meta gives way first and ends in "…", with the full text in its tooltip, so the title stays readable.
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
**When no server is found,** the quick actions are replaced by a short card.
- **Text:** one line per configured server with its problem, or the loopback addresses that were probed.
- **Buttons:** "Search again", "Add server" (the Add LLM Server command) and "Settings".
- **Hint:** one line about `OLLAMA_NO_CLOUD=1`.
- **When a server asked for an API key,** the card is headed "The server needs an API key" and "Set API key" comes first.

**When some servers work and others don't,** the quick actions stay. Below them, a warning line names each failed server or broken entry, with a "Set the API key for …" link when one asked for a key.

**When the server has no usable model,** a "No model to use" card offers "Choose model" and "Search again". If the server offers cloud models, a quiet line under the quick actions says how many were hidden.

**Phase 2** shows three quick actions: Explain code (Ask), Plan a feature (Plan) and Write code (Build). Each prefills the composer and selects its mode. Phase 3 adds "Pin files or folders" as the first row, and "Open last transcript" arrives with Phase 4.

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
- **Width:** never more than 3 buttons per row, and labels never wrap. In a narrow sidebar the buttons move to a second line.
- **Built in Phase 3:** edit (with a diff preview), delete, command, outside the focus, sensitive file, unsaved file, question, plan and pause cards. An applied change keeps its row with Open diff and Undo, instead of a separate "Applied" line.

### 20.4 Focus view and drop overlay
```
Focus view, under the chat
┌──────────────────────────────────────┐
│ ▾ FOCUS                       ＋  ⊗  │  title bar: Pin Files or Folders…, Unpin All
│   ▣ src/ui/       ≈3,200 tokens   ×  │  click: reveal in the Explorer
│   ▢ package.json     ≈410 tokens  ×  │  click: open the file
└──────────────────────────────────────┘
Empty: "Drop files or folders here to pin them: from the Explorer, an editor tab
or your file manager. Without pins, the focus is the whole workspace."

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
- **Focus view:** a native tree, so it follows the VS Code theme rather than the chat's look. The title bar has Pin Files or Folders… (＋) and, while something is pinned, Unpin All. Each item has × on hover.
- **Overlay:**
  - **Look:** `--accent-soft` over the whole view, with a 1.5 px dashed `--accent` border 8 px from the edges, and a `--surface-2` card in the middle with the pin icon in the accent.
  - **Behaviour:** it never takes pointer events and fades in over 120 ms, with no fade under reduced motion. It hides 300 ms after the last `dragover`, when the drag leaves the view, or on drop.

## 21. Testing
- **Unit tests** (`node:test`, no VS Code needed):
  - Network: guard classification and redirects, plus the source scan for network calls.
  - Commands: the policy (shape checks, quoting, allow/deny, paths, URLs, PowerShell drives), with a regression test for every bypass found so far, and the runner (exit codes, UTF-8 output, Stop).
  - Edits: the matcher (exact, whitespace, ambiguous, CRLF files, re-indenting with spaces and tabs), the placeholder guard, EOL and BOM, and checkpoints.
  - Secrets: the filter, with true and false positives.
  - Paths, Windows cases: case, junctions, UNC, ADS, `..`, reserved names.
  - Parsing: NDJSON and SSE with split chunks, tool calls in each API style, and tool-call repair and validation.
  - Context: the walker with ignore rules, tree rendering, and history trimming (the token budget follows in Phase 4).
  - Manifest: settings defaults equal the code's defaults, security settings are machine-scoped, every command is registered with the right `when` clauses, and the server entry schema lists every field the code reads.
    - Both locations show one chat and one Focus view, with `when` clauses that match `automcode.location` and the IDs in the code.
    - Each move command shows only where it applies, and the Focus views have no welcome content.
    - The Activity Bar container has a visible view for either location. The launcher's welcome content links to Open Chat and Move Chat Here.
    - `engines.vscode` is at least 1.106, and `@types/vscode` isn't newer.
  - Drops:
    - Reading a drop: VS Code's own list first, then the fallbacks. Comments, duplicates and the cap are handled, and text drags are ignored.
    - The host checks, under Windows and POSIX rules: file URIs, other schemes, UNC, device and stream paths, reserved names, case-insensitive duplicates.
    - The workspace check with a junction that points outside, the check of the webview's message, and the Focus view's labels.
  - Naming (Phase 4): slug and file collisions.
  - Servers (Phase 3b):
    - Reading the URL: full endpoint URLs, prefixes, refused URLs.
    - Names and duplicates, broken entries and the `server.url` compatibility.
    - The implicit allowlist, with https for public hosts.
    - Resolving the default and each mode's model, with the fallback notes.
  - Providers (Phase 3b): probes of full endpoint URLs, a `/api` prefix, a server that needs a key and one without a model list, and loopback discovery with several servers.
- **Session tests** drive the real session, agent loop and tools against the mock LLM in a temporary project. They cover the Phase 3 acceptance flows: an edit waits for Apply, keeps CRLF and is undone; a rejected edit leaves the file untouched; Auto runs `npm test` but asks for `git push`. They also cover outside access, sensitive files, unsaved editors, questions, the plan card, the guards, every tool format and the pin listeners that feed the Focus view. The Phase 3b flows run against several mock servers:
  - Plan on its own server while Build keeps the default.
  - A mode whose server is down falls back and says so once.
  - One entry with an endpoint URL and a model.
  - A server that needs a key.
  - A gateway without a model list.
  - Discovery of several loopback servers.
  - `model` naming a server.
  - Context size and temperature per server.
- **Mock LLM** (`scripts/mock-llm.mjs`):
  - Speaks Ollama native, OpenAI SSE and Anthropic Messages SSE on loopback (`npm run mock`, port 11434).
  - A word in the last user message picks the scenario. Phase 2 has: `slow` (for the Stop test), `stall` (idle timeout), `fail` (connection dropped), `error` (HTTP 500), `flaky` (fails once, then works on Retry) and `think` (a `<think>` block). The model list includes a cloud model, which must be refused.
  - **Phase 3 agent script:** each line of the last user message is one directive, and the mock answers with the matching tool call in the style of the request (native in each of the three API styles, or a ```` ```tool ```` block in the text format): `read`, `edit`, `create`, `delete`, `run <command>`, `list`, `search`, `ask`, `outside`, `secret`, `badjson`, `loop`, `announce` and `sneaky`. The table is in the file's header comment.
  - **A model without tools:** `mock-notools:1b` has no `tools` capability, and a request with tools for it gets HTTP 400 "does not support tools", as real servers answer.
  - **Several servers (Phase 3b):** options and flags set the models (`--models`), the APIs (`--apis`), the path prefix (`--prefix`), a required API key (`--key`) and a missing model list (`--no-model-list`). Tests can then run differently shaped servers side by side on their own ports (`--port`).
  - Development and tests run against it until a real endpoint is available.
- **Contrast:** `scripts/contrast.mjs` checks every token pair against the targets in section 19.1.
- **Network scan:** `scripts/check-network.mjs` fails if any file in `src/` or `webview/` other than `net/guard.ts` opens a connection.
- **F5:** `.vscode/launch.json` has three configurations, and all of them disable other extensions in the test window:
  - "Run AutomCode (mock server)" starts the esbuild watch and the mock LLM first.
  - "Run AutomCode (two mock servers)" also starts a second mock on port 1234 (OpenAI style, models `big-coder:30b` and `mock-planner:14b`), so discovery finds two servers.
  - "Run AutomCode" is for a real server.
- **Manual acceptance:** a checklist per phase, run in the F5 window, in light and dark, on a small test project.

## 22. Phases and acceptance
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

**Acceptance:** the two acceptance flows run as session tests against the mock server: diff, apply and undo; Auto runs `npm test` but asks for `git push`. The run in the F5 window against a real endpoint is still open, because the endpoint isn't chosen yet.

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

## 23. Risks and open points
- **No real endpoint has been tested yet.** Phases 2 to 3b were built and tested against the mock server; their final acceptance needs a real endpoint, and real models will show how well the prompts and guards hold up.
- **Default model:** with `automcode.model` empty, AutomCode uses the first local model a server lists. On Ollama that can be an embedding model. Phase 5 should skip models without chat support (Ollama's `completion` capability).
- **Small models** may still struggle with tool calling. The mitigations are in section 9; the text fallback is the escape hatch.
- **Switching models** (Phase 3b) throws away the server's prompt cache. On a single GPU the server may also unload one model to load the other, which takes a while for large models. The model therefore changes only with the mode, never inside a Build loop, and two modes on one GPU work best with models that fit into memory together.
- **Drops on the chat depend on VS Code.**
  - **The block:** VS Code 1.151 turns off pointer events on every webview while a drag from its own window is in progress. Only a `drag` or `dragover` event with Shift held turns them back on.
  - **Reports:** since VS Code 1.140, users on Windows and Linux report that such drops don't arrive even with Shift.
  - **Fallback:** the Focus view doesn't depend on this, so it is the dependable drop target. The overlay on the chat helps where drops do arrive.
- **The Secondary Side Bar can be closed.** Then the chat isn't visible until you click the AutomCode icon, press Ctrl+Alt+B or run Open Chat. The README says so.
- **PowerShell syntax from small models:** commands are passed with `-EncodedCommand`, so there is no quoting layer in between, but a model may still write Unix syntax (`&&`, `export`, `rm -rf`). Such commands fail or ask; they never run by themselves, because the shape rule and the deny list catch them.
- **`npm run …` as a safe command** is only as safe as the project's scripts.
- **Open:** publish to the VS Code Marketplace or Open VSX later, or ship only a local `.vsix`. The local `.vsix` is the default, and either choice leaves Phases 2–5 unchanged.
