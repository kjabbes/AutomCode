# Research

This research was done in December 2026, before any AutomCode code was written. It covers how comparable tools solve the problems AutomCode faces, what goes wrong in them, and the hard facts about the local LLM servers and the VS Code API that shape the design. The resulting decisions are in [ARCHITECTURE.md](ARCHITECTURE.md).

## How to read this
- **Linked statements.** A link after a statement means the page or source file was read during this research.
- ***(unverified)*** means the statement comes from prior knowledge or from a search-result snippet only. Check it before code depends on it.
- **File paths in other projects** are as found on their default branch in December 2026, and may move.
- **Added later:** the drag-and-drop and Secondary Side Bar points in section 9 were checked after Phase 3b, while building those features. Section 13 came after version 0.10.0, before the next step was built. Section 14 came after version 0.11.0, before files could be attached.
- **Known gaps:**
  - Cline's current diff and edit code wasn't located after its restructuring into an SDK.
  - Kilo Code's source wasn't read.
  - No tool-calling benchmark was found for any local model.

---

## 1. Claude Code: the workflow reference
- **Permission modes:**
  - The modes are `default` ("Manual"), `acceptEdits`, `plan`, `auto` (a classifier reviews actions), `dontAsk` and `bypassPermissions`.
  - Deny rules apply in every mode. ([permission modes](https://code.claude.com/docs/en/permission-modes))
- **Plan mode:**
  - The agent researches and writes a plan. Edit tools stay blocked until the plan is approved, but shell commands run during planning can still change files.
  - The approval offers three choices: approve with auto-accepted edits, approve with manual edits, or keep planning.
  - In VS Code the plan opens as a Markdown document that can take inline comments. ([permission modes](https://code.claude.com/docs/en/permission-modes), [VS Code guide](https://code.claude.com/docs/en/vs-code-guide))
- **Working directories** (added while building the work with several folders):
  - A session has one primary working directory, where it was started. `--add-dir`, `/add-dir` or a setting adds more. Files there are read without a prompt, and edits follow the permission mode. What is outside prompts.
  - `/cd` moves the session to another directory and keeps the conversation. ([permissions](https://code.claude.com/docs/en/permissions))
  - `CLAUDE.md` files from added directories aren't loaded by default. ([memory](https://code.claude.com/docs/en/memory))
- **Project memory:**
  - `CLAUDE.md` files from managed, user and project scope are concatenated rather than overriding each other, and are read from the top folder down to the working folder.
  - `@path` imports are supported. The recommended size is under 200 lines. ([memory](https://code.claude.com/docs/en/memory))
- **Context:**
  - `/compact [focus]` replaces the history with a structured summary, and the same happens automatically near the limit. Afterwards, project memory, the plan and the paths of recently edited files are loaded again. ([context window](https://code.claude.com/docs/en/context-window))
  - VS Code shows a context indicator once usage passes a threshold (default 50 %), and clicking it offers to compact. ([VS Code settings](https://code.claude.com/docs/en/vs-code-settings))
- **Checkpoints:**
  - One checkpoint per prompt; the latest 100 keep file snapshots.
  - Only edits made by the file tools are tracked. Changes made by shell commands are not.
  - Rewind restores code, conversation or both, or summarises from a point. ([checkpointing](https://code.claude.com/docs/en/checkpointing))
- **Questions:** multiple-choice questions with a free-text "Other" row. ([tools reference](https://code.claude.com/docs/en/tools-reference))
- **Tool display:** tool calls, tool results and thinking collapse into expandable rows, while the to-do list stays visible. ([VS Code settings](https://code.claude.com/docs/en/vs-code-settings))
- **VS Code UI:**
  - The prompt box holds attach, commands, model, selection and mode, plus Send, which turns into Stop while the agent works.
  - Files are added with `@` and part of a name, with Explorer "Add to Chat", or as line references such as `@file#5-10`.
  - A diff opens in the editor with per-hunk accept/reject, and the final Yes/No is given in the chat.
  - The docs warn that saving the diff can accept the edit by accident. ([VS Code guide](https://code.claude.com/docs/en/vs-code-guide))

**Takeaways for AutomCode:**
- Folders say where a chat works, and it knows where that is. Everything outside asks.
- Plan first, then build, with a three-way plan approval.
- Collapsed one-line tool rows.
- A context indicator with one-click compaction.
- A short project-memory file.
- Undo that is honest about shell commands.
- A diff that can't be accepted by an accidental save.

## 2. Claude's visual language
- **Settings in claude.ai:** a theme (System / Light / Dark) and a response font of "Match interface" or a serif. A serif for replies is therefore an option. Whether it is the default was not verified. ([Claude help center](https://support.claude.com/en/articles/8887527))
- **Palette:** only third-party extractions exist: ivory, a near-black slate and a clay/terracotta accent, with the exact accent hex differing between sources. No official guide was found. *(unverified)*
- **Layout:** assistant replies without bubbles, user messages in a subtle rounded block, and a large rounded composer card. *(unverified: observation, not documented)*

**Consequences for AutomCode:**
- It takes the calm, warm, editorial feel, not the brand. The token values are AutomCode's own.
- It uses only system fonts.
- It uses no Anthropic logo, fonts or exact brand colours.

## 3. Cline
**State in December 2026:** Cline has been restructured into an SDK monorepo, with `sdk/packages` (`@cline/shared`, `llms`, `agents`, `core`, `ui`), `apps/vscode` and `apps/cli`. The former `src/integrations/editor/DiffViewProvider.ts` no longer exists. ([sdk/ARCHITECTURE.md](https://github.com/cline/cline/blob/main/sdk/ARCHITECTURE.md))
- **Tool calling:** moved from XML in the system prompt to native JSON-schema tool calling in v3.35 (October 2025), the default for frontier models. *(unverified: search summary of the [release post](https://cline.bot/blog/cline-v3-35))*
- **Checkpoints:** a shadow-git snapshot after every tool use, including untracked files. Restore covers files, task or both, and there is a compare view. The docs warn that large repos use a lot of storage and slow Cline down. ([checkpoints](https://docs.cline.bot/core-workflows/checkpoints))
- **Compaction (SDK):** runs automatically only if the model's input limit is known, and the transcript stays append-only. Large tool results are cached and expire after 5 iterations. ([sdk/ARCHITECTURE.md](https://github.com/cline/cline/blob/main/sdk/ARCHITECTURE.md))
- **Local models:** "Use Compact Prompt" cuts the prompt to about 10 % of its full size. The other advice is to keep tasks small, start a new task when the context grows, and turn off KV-cache quantisation in LM Studio. *(unverified: search summaries of the [local-models docs](https://docs.cline.bot/running-models-locally/lm-studio))*
- **Edit tools:** `replace_in_file` (search/replace) and `write_to_file`. Matching goes exact, then line-trimmed, then block-anchor. *(unverified)*
- **Telemetry:**
  - On by default, with a device ID. The switch is "Allow error and usage reporting".
  - It honours VS Code's telemetry setting, `DO_NOT_TRACK` and `CLINE_TELEMETRY_DISABLED`. ([telemetry](https://docs.cline.bot/more-info/telemetry))
  - A hub daemon and remote configuration add further network paths. ([sdk/ARCHITECTURE.md](https://github.com/cline/cline/blob/main/sdk/ARCHITECTURE.md))

## 4. Roo Code
**Status:** the README says "The Roo Code Extension was shut down on May 15th". It doesn't give the year; a Kilo comparison page places it in 2026. ([README](https://github.com/RooCodeInc/Roo-Code/blob/main/README.md)) The source is still readable and shares its lineage with Cline, which makes it the best-documented reference.
- **Diff loop** ([DiffViewProvider.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/integrations/editor/DiffViewProvider.ts)):
  - **Display:** `vscode.diff`. The left side is a virtual document with scheme `cline-diff:` (the original is base64-encoded in the query). The right side is the real file, and it is editable.
  - **Streaming:** the file is rewritten line by line with a `WorkspaceEdit`.
  - **Approve:** saves, waits `writeDelayMs`, then reports only *new* Error diagnostics (at most 50).
  - **Reject:** restores the original. For a new file it deletes the file and the folders it created.
  - **User edits:** changes made in the diff are compared with the streamed content and sent back to the model as a patch.
- **Edit format** ([multi-search-replace.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/core/diff/strategies/multi-search-replace.ts)):
  - SEARCH/REPLACE blocks with an optional `:start_line:`.
  - Similarity is Levenshtein-based, but the **default threshold is 1.0, i.e. exact**. With a start line it searches ±40 lines.
  - A failed match returns the best match plus the original with line numbers.
  - Matched blocks are applied and failed ones reported, so a call can be applied in part.
- **Repetition guard** ([ToolRepetitionDetector.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/core/tools/ToolRepetitionDetector.ts)): compares a stable JSON of tool name and parameters with the previous call. After 3 identical calls the user is asked.
- **Checkpoints** ([ShadowCheckpointService.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/services/checkpoints/ShadowCheckpointService.ts)):
  - **Storage:** a shadow git repo in VS Code's global storage, with `core.worktree` pointing at the workspace.
  - **Restore:** `git clean -f -d` followed by `git reset --hard`.
  - **Weak points:**
    - A nested repo disables checkpoints.
    - There are no size limits.
    - The guard against home/Desktop/Documents uses an exact string comparison, so a synced `Documents` path would not match. (That last point is an inference.)
- **Mentions** ([mentions/index.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/core/mentions/index.ts)):
  - Types: file, folder, problems, terminal, git changes, commit and URL. A URL is quoted, not fetched.
  - A folder mention inserts a one-level tree **plus the contents** of the files directly inside it.
  - Binaries are skipped, and `.rooignore` is respected.
- **Condensing** ([condense/index.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/core/condense/index.ts)):
  - An LLM summary covers everything since the previous summary.
  - It is non-destructive: old messages are hidden and come back on rewind.
  - Nothing checks that the summary is smaller than what it replaces.
- **Modes** ([modes.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/shared/modes.ts)): tool groups and a file-pattern restriction per mode. The modes are Code, Architect, Ask, Debug and Orchestrator. *(the mode list is unverified)*
- **Auto-approve** ([docs](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/docs/docs/features/auto-approving-actions.mdx)):
  - 8 categories, with sub-toggles for "outside workspace" and "protected files".
  - Commands use prefix allow/deny lists: the longest prefix wins, and deny wins ties.
  - Follow-up questions are answered automatically after 60 s. The write delay is 1000 ms.
- **Native tool parser** ([NativeToolCallParser.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/core/assistant-message/NativeToolCallParser.ts)):
  - Streamed partial arguments are parsed with `partial-json`.
  - Invalid JSON, an unknown tool or a missing argument is logged and returns null.
  - Users report that XML tool calling was removed in February 2026. *(unverified)*
- **Telemetry:** PostHog, **on by default** (machine ID, feature usage, exceptions), with an opt-out in settings. ([PRIVACY.md](https://github.com/RooCodeInc/Roo-Code/blob/main/PRIVACY.md))

## 5. Kilo Code
- **Rebuild:** the extension was rebuilt on the OpenCode server and shares one engine with Kilo's CLI. Beta from 10 March, generally available since 2 April 2026. ([Kilo blog](https://blog.kilo.ai/p/we-completely-rebuilt-the-kilo-vs-code-extension))
- **Diff review:** the Agent Manager has a unified or split diff reviewer, and line comments go to the agent as structured context. (same source)
- **Not checked:** source code and telemetry.

## 6. Continue
- **Layout:** `core/`, `gui/` (Vite) and `extensions/vscode`, talking through typed message protocols in [`core/protocol`](https://github.com/continuedev/continue/tree/main/core/protocol) (`core.ts`, `coreWebview.ts`, `ide.ts`, `ideWebview.ts`, `webview.ts`).
- **Context providers:** about 35 of them in [`core/context/providers`](https://github.com/continuedev/continue/tree/main/core/context/providers), including File, Folder, Codebase, OpenFiles, Problems, Terminal, Diff, RepoMap, FileTree and URL.
- **Modes:** Plan mode has read-only tools. Agent mode adds create, edit and run. The "Automatic" policy asks nothing. ([how it works](https://docs.continue.dev/ide-extensions/agent/how-it-works))
- **"System message tools"** for models without native tool calling ([source](https://github.com/continuedev/continue/tree/main/core/tools/systemMessageTools)):
  - Tools are described in the system prompt, and calls are parsed out of code blocks in the stream.
  - The docs contradict each other on whether this happens automatically or must be configured. ([model capabilities](https://docs.continue.dev/customize/deep-dives/model-capabilities))
- **Capabilities** (`tool_use`, `image_input`) are detected automatically from provider and model name. Configuration can add capabilities but not remove them. (same source)
- **Complaints with local models:**
  - Mistral and Gemma through Ollama fail at tool calls; for Mistral the cause is a system message placed after a tool message.
  - "read_file arguments invalid" errors with Ollama.
  - *(unverified: issue and blog snippets)*

## 7. Local LLM servers

### Ollama
- **`POST /api/chat`:**
  - The stream is NDJSON. The last chunk has `done: true` and `done_reason`.
  - `tool_calls` can arrive spread over several chunks, with `arguments` as an object, so collect them until `done`.
  - Token counts are in `prompt_eval_count` and `eval_count`. ([chat API](https://docs.ollama.com/api/chat))
- **Default context depends on VRAM:** under 24 GiB → 4k, 24–48 GiB → 32k, 48 GiB or more → 256k. Change it with `OLLAMA_CONTEXT_LENGTH` or the app's slider. The docs recommend at least 64k for agents and coding. ([context length](https://docs.ollama.com/context-length)) The FAQ still says 4096, and says `num_ctx` overrides it per request. ([FAQ](https://docs.ollama.com/faq))
- **The OpenAI-compatible endpoint cannot set the context size** (that needs a Modelfile) and doesn't support `tool_choice`. ([OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility))
- **Model information:**
  - `/api/tags`: `name`, `size`, `details.parameter_size`, `quantization_level`, and optional **`remote_model` / `remote_host`**. ([tags](https://docs.ollama.com/api/tags))
  - `/api/ps`: `size`, `size_vram`, `expires_at` and the actual **`context_length`**. ([ps](https://docs.ollama.com/api/ps))
  - `/api/show`: `capabilities` (`completion`, `tools`, `insert`, `vision`, `embedding`, `thinking`, …) and `model_info["<arch>.context_length"]`. ([api.md](https://github.com/ollama/ollama/blob/main/docs/api.md), [capability.go](https://github.com/ollama/ollama/blob/main/types/model/capability.go))
- **`/v1/messages` (Anthropic-compatible):**
  - Supports streaming, tools, thinking and base64 images.
  - Not supported: `tool_choice`, `count_tokens`, `cache_control`, batches and URL images. `budget_tokens` is accepted but not enforced.
  - The docs don't say which version added it. ([Anthropic compatibility](https://docs.ollama.com/api/anthropic-compatibility))
- **Cancelling:** not documented. A third-party test reports that closing the TCP connection stops generation, but a client that merely stops reading does not. *(unverified)*
- **Defaults:** Ollama binds `127.0.0.1:11434`, and on Windows it downloads its own updates. ([FAQ](https://docs.ollama.com/faq))

### LM Studio
- **REST API:** `/api/v1/*` arrived with 0.4.0 (chat, models, load/unload/download). `/api/v1/chat` does not take custom tools; tools go through `/v1/chat/completions`, `/v1/responses` or `/v1/messages`. ([REST API](https://lmstudio.ai/docs/developer/rest))
- **`GET /api/v1/models`:** `max_context_length`, `loaded_instances[].config.context_length` (an empty array when the model isn't loaded), `capabilities.trained_for_tool_use`, `vision` and `reasoning`. ([list models](https://lmstudio.ai/docs/developer/rest/list))
- **Auth and port:** an API token is optional (`x-api-key` or Bearer), and the examples use port 1234. ([Anthropic compatibility](https://lmstudio.ai/docs/developer/anthropic-compat))
- **Not checked:** just-in-time loading and idle TTL.

### llama.cpp server (`llama-server`)
- **Port:** the README on master (read 2026-12-23) gives **9931** as the default port and `127.0.0.1` as the host. The Docker examples still use 8080. ([server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md))
- **Tool calling:** `--jinja` is on by default, which enables OpenAI-style function calling. There is also a `parallel_tool_calls` option.
- **Endpoints:** `/v1/chat/completions`, `/v1/responses`, `/v1/messages`, and `/health` (503 while the model loads).
- **Context size:** `GET /props` returns `default_generation_settings.n_ctx` and `total_slots`. The usable context per request is the total divided by `--parallel`. (same source)
- **Pictures** (added later): `GET /props` also has `modalities.vision`. A model that sees needs a second file, its `mmproj`. ([endpoints](https://mvysny.github.io/llama-server-endpoints/))

## 8. Privacy findings
- **Ollama cloud models leave the machine even when requested via localhost.**
  - Cloud models carry a `-cloud` suffix (for example `gpt-oss:120b-cloud`), require `ollama signin`, and arrived with v0.12 (September 2025).
  - The announcement's own example sends a cloud model request to `localhost:11434/api/chat`. ([cloud models](https://ollama.com/blog/cloud-models))
  - **Detect** them through `remote_model`/`remote_host` in `/api/tags` ([tags](https://docs.ollama.com/api/tags)), with the name pattern as a backup check *(unverified)*.
  - **Disable** them with `OLLAMA_NO_CLOUD=1` or `"disable_ollama_cloud": true` in `~/.ollama/server.json`. This also removes Ollama's web search. ([FAQ](https://docs.ollama.com/faq))
- **LM Studio "LM Link"** (preview, built on Tailscale):
  - `localhost:1234` can serve models that run on the user's *other* devices. Device discovery goes through LM Studio Hub, and the traffic is end-to-end encrypted.
  - No API field marks such a model as remote.
  - Turn it off in Settings → LM Link or with `lms link disable`. ([LM Link FAQ](https://lmstudio.ai/docs/lmlink/basics/faq))
  - No evidence was found that LM Studio forwards requests to third-party cloud models.
- **VS Code itself is never fully offline.**
  - VS Code does not collect telemetry on behalf of extensions. `telemetry.telemetryLevel` does not control extensions. ([telemetry guide](https://code.visualstudio.com/api/extension-guides/telemetry))
  - `@tag:usesOnlineServices` in Settings lists the online features. The docs say turning them off "does not put VS Code into offline mode". ([telemetry docs](https://code.visualstudio.com/docs/configure/telemetry))
- **Comparable extensions ship telemetry that is on by default:** Cline and Roo Code (sections 3 and 4).

## 9. VS Code platform constraints
- **Sidebar webview:**
  - Created with `registerWebviewViewProvider`. ([sample](https://github.com/microsoft/vscode-extension-samples/tree/main/webview-view-sample))
  - `getState`/`setState` is the preferred way to keep state, and `acquireVsCodeApi()` may be called only once. ([webview guide](https://code.visualstudio.com/api/extension-guides/webview))
  - `retainContextWhenHidden` costs a lot of memory, and a hidden view still can't receive messages. *(read in a mirror of the API docs, not VS Code's own page)*
- **Content Security Policy:**
  - The guide starts from `default-src 'none'` and allows `webview.cspSource`; the official sample adds a script nonce.
  - Without `localResourceRoots`, a webview may load files from the extension folder and the open workspace. ([webview guide](https://code.visualstudio.com/api/extension-guides/webview), [sample](https://github.com/microsoft/vscode-extension-samples/tree/main/webview-view-sample))
- **Diff:** `vscode.diff(left, right, title)` shows one file, and `vscode.changes` shows several. ([commands](https://code.visualstudio.com/api/references/commands)) Documents from a `TextDocumentContentProvider` are read-only. ([virtual documents](https://code.visualstudio.com/api/extension-guides/virtual-documents))
- **Drag and drop from the Explorer into a webview** is undocumented. The points below were read in the code that VS Code 1.151.1 ships: the webview host page `out/vs/workbench/contrib/webview/browser/pre/index.html` and the workbench bundle.
  - **The block:** while a drag that started in the workbench window is in progress, VS Code turns off pointer events on every webview. A `drag` or `dragover` event with Shift held turns them back on, so a webview gets such a drop only while Shift is held.
  - **Reports:** Claude Code tells users to hold Shift. Reports that drops fail on Windows and Linux even so trace back to a regression in VS Code 1.140 that is still present in 1.151. ([issue #25128](https://github.com/anthropics/claude-code/issues/25128))
  - **The host page** steps in only for drags whose items are all files, which come from the operating system. It reports them to the workbench, which opens the files in an editor. Drags from the Explorer carry strings and pass through to the webview's own handlers.
  - **The data of a drag from the Explorer or an editor tab:**
    - `application/vnd.code.uri-list`: every item, folders included.
    - `text/uri-list`: only the first item.
    - `resourceurls`: a JSON array of URIs, files only.
    - `codefiles`: a JSON array of paths, set by the Explorer and by tree views.
    - Also `codeeditors`, `downloadurl` and `text/plain` (the paths as text).
    - The type names arrive in lower case.
- **Tree views take drops dependably:**
  - **What arrives:** a `TreeDragAndDropController` with `dropMimeTypes: ['text/uri-list']` gets every dragged item. For Explorer and tab drags VS Code builds `text/uri-list` from its own list; for files from the operating system it builds it from their paths. A drop may land on empty space, with the target `undefined`.
  - **Welcome content takes no drops:** while a view shows `viewsWelcome` content, VS Code hides the tree (`.pane-body.welcome > :not(.welcome-view) { display: none }`), and the welcome area has no drop handler. Welcome content shows only while the tree is empty and has no `message`, so an empty tree with a message stays a drop target.
- **Secondary Side Bar:**
  - **Since 1.106:** the 1.106 release notes list view containers in the Secondary Side Bar (`contributes.viewsContainers.secondarySidebar`) under Extension Authoring. In 1.104 they were behind the proposed API `contribSecondarySideBar`. ([1.106](https://code.visualstudio.com/updates/v1_106), [1.104](https://code.visualstudio.com/updates/v1_104))
  - **Older versions** put the views of an unknown view container into the Explorer, as the 1.151.1 warning text says. So an extension that uses this container needs an engine of at least 1.106.
  - **`initialSize`** on a view sets its share of the container's height. VS Code respects it only when the same extension owns both the view and the container.
  - **Toggle:** Ctrl+Alt+B (Cmd+Alt+B on macOS) runs `workbench.action.toggleAuxiliaryBar`.
  - The last three points were read in the 1.151.1 build.
- **Explorer context menu:** the handler receives the clicked URI plus an array of all selected URIs. ([contribution points](https://code.visualstudio.com/api/references/contribution-points))
- **.gitignore support:** `findFiles2` with `useIgnoreFiles` is still a proposed API ([proposal](https://github.com/microsoft/vscode/blob/main/src/vscode-dts/vscode.proposed.findFiles2.d.ts)), and proposed APIs can't be used by a normally installed extension. Stable `findFiles` ignores `.gitignore`. *(unverified)* AutomCode therefore needs its own ignore-aware file walker.
- **Terminal output:**
  - The shell integration API (`executeCommand`, `onDidEndTerminalShellExecution`, `exitCode`) is final since 1.93. Without shell integration, an extension can't know when a command ended or what its exit code was. ([1.93 release notes](https://code.visualstudio.com/updates/v1_93))
  - Automatic injection on Windows covers Git Bash and pwsh, **not Windows PowerShell 5.1**. ([shell integration](https://code.visualstudio.com/docs/terminal/shell-integration))
- **Packaging:**
  - `vsce package` builds a `.vsix`. `publisher` and `engines.vscode` are required. ([publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension))
  - Flags: `--no-dependencies`, `--skip-license` and `--allow-missing-repository`. vsce also scans for secrets and `.env` files. ([vsce source](https://github.com/microsoft/vscode-vsce/blob/main/src/main.ts))
- **Bundling:** the official esbuild setup is cjs/node, `vscode` external, output to `dist/extension.js`, with `tsc --noEmit` for type checks. ([bundling](https://code.visualstudio.com/api/working-with-extensions/bundling-extension))

## 10. Local models for a mid-range laptop
**Reference machine:** a Windows 11 laptop with an 8 GB laptop GPU (RTX 4060 class) and 64 GB RAM. AutomCode doesn't depend on a particular model.

The figures below come from third-party blogs. Treat them as rough and benchmark locally.

| Model | Size | Reported | Source |
|---|---|---|---|
| Qwen3.5-9B Q4_K_M | 5.7 GB | ~38 tok/s at 8K context on a 4060-class GPU (Ollama) | [runaihome, 2026-08-05](https://runaihome.com/blog/best-local-ai-models-8gb-vram-august-2026/) |
| Qwen3.5-4B Q4_K_M | 2.7 GB | 32K+ context; suits cheap jobs such as summaries | same |
| Gemma 4 12B QAT | ~6.6 GB | ~20 tok/s at 4–8K context | same |
| 30–35B MoE (e.g. Qwen3.6-35B-A3B) with experts in system RAM (`llama-server --n-cpu-moe`) | ~19 GB+ | 4 → 33 tok/s on an 8 GB laptop GPU *(unverified: snippet)*. Partial offload through Ollama gives single digits. | same / *(unverified)* |

- **8K context is tight** for an agent: the system prompt, tool schemas and file excerpts alone fill a lot of it. 16–32K is the practical target, and the KV cache grows with it.
- **No tool-calling benchmark** was found for any of these models.

## 11. Failure modes with local models, and the fix in AutomCode
| Failure | Cause | Mitigation |
|---|---|---|
| The model "forgets" its tools or instructions | Ollama's 4k default context silently cuts the prompt ([context length](https://docs.ollama.com/context-length)) | Send `num_ctx` with every request, read the real context size back, and show it in the context line |
| Malformed tool calls: arguments as a string, wrong keys | Weak chat templates; small models (Continue reports, *unverified*) | Lenient parsing plus schema validation. Send the error back as the tool result; at most 2 retries, then ask the user |
| The same call over and over | A known loop pattern ([Roo detector](https://github.com/RooCodeInc/Roo-Code/blob/main/src/core/tools/ToolRepetitionDetector.ts)) | An identical-call detector (limit 3), then a question card |
| Prose instead of a tool call, or "I will now…" and then nothing | Weak instruction following *(unverified)* | Nudge once, then hand back to the user |
| "Rest of file unchanged" placeholders | Lazy whole-file rewrites *(unverified)* | Prefer search/replace; reject placeholder comments in `write_file` |
| Search/replace doesn't match | Whitespace or stale content | Exact match first, then a whitespace-insensitive fallback. On failure, return the closest region with line numbers (as Roo does) |
| Errors from message order | Chat templates expect a single system message at the top (Continue issue, *unverified*) | Exactly one system message, always first |
| Thinking output fills the budget or leaks into the answer | Reasoning models *(unverified)* | Use the server's think option and strip `<think>` blocks |
| Very slow replies | The model only partly fits in VRAM | Compare `size_vram` with `size` from `/api/ps` and warn |
| Small models get confused | Too many tools, long prompts (Cline's compact prompt, *unverified*) | At most 8 tools, short descriptions, one compact prompt per mode |

## 12. Where AutomCode is simpler
| Topic | Comparable tools | AutomCode |
|---|---|---|
| Modes | Roo: 5+ modes, orchestrator, subtasks | 3 modes: Ask, Plan, Build |
| Approval | Roo: 8 auto-approve categories with sub-toggles | One Manual ↔ Auto toggle with fixed rules, plus one scope setting |
| Checkpoints | Shadow git repo: slow on large repos, breaks on nested repos, restores with `reset --hard` | Pre-images of the files a step touches, kept in extension storage |
| Edit matching | Levenshtein, partial application | Exact, then whitespace-insensitive; all blocks or none |
| Diff review | The real file is edited live, and saving can accept by accident | Read-only diff; Apply happens in the chat card or the diff's title bar |
| Folder context | The folder mention inlines file contents | Tree first; files are read on demand |
| Telemetry | On by default, opt-out | No telemetry code at all |
| Code base | SDK monorepos, rewrites, one shutdown | One extension, flat modules, 4 runtime dependencies |
| Tool calling | Native only (Roo) or XML only (older versions) | Native when the server reports tool support; an explicit text fallback otherwise |

## 13. Suggesting the next step
Read on 26 December 2026. Only sources from the four weeks before count, and pages without a date as they were on that day.

- **ChatGPT and Codex** ("composer predictions"):
  - Out of beta for ChatGPT Pro since 4 December 2026. ([release notes](https://help.openai.com/en/articles/6825453-chatgpt-release-notes))
  - Tab puts the prediction into the message box and doesn't send it. Typing something else replaces it, and it doesn't come after every reply. It uses the conversation only. ([composer predictions](https://learn.chatgpt.com/docs/features/composer-predictions), no date)
- **Claude Code** ("prompt suggestions"):
  - Gray italic text in the empty prompt box, which Tab takes. In VS Code it is on by default, with a setting. ([VS Code settings](https://code.claude.com/docs/en/vs-code-settings), no date)
  - Each suggestion is a further request, mostly read from the prompt cache. There is none in plan mode, after a failed reply, or when the cache is cold. ([interactive mode](https://code.claude.com/docs/en/interactive-mode), no date)
  - Since 2.1.349 of 16 December 2026, they come less often after 8 turns in a row that background tasks started, to save usage. ([changelog](https://code.claude.com/docs/en/changelog))
- **Codex in other clients:** a further request in the background after a turn, with the same model and its prompt cache ([ait](https://github.com/ait-app/ait/pull/995), 8 December 2026). There is none in plan mode, and taking it fills the draft without sending it ([Lody](https://github.com/LodyAI/Lody/pull/4333), 13 December 2026).
- **VS Code:** the author of a custom agent can give it "handoffs", next steps with another agent and a prompt. The user picks one from the buttons below a reply, or from a card in the newer, experimental agent host. ([custom agents](https://code.visualstudio.com/docs/agent-customization/custom-agents), 15 December 2026)
- **What users and smaller projects ask for:**
  - Up to five suggestions instead of one, silent when an answer is complete, within the task, and never sent by themselves. ([T3 Code](https://github.com/pingdotgg/t3code/discussions/46461), 1 December 2026)
  - No further model call, because it takes quota and time after every turn. ([Ledger Craft](https://github.com/jeevan-vj/ledger-craft-app/issues/222), 2 December 2026)
  - A click that fills the field and never sends. ([Code-XR](https://github.com/Code-XR-Project/Code-XR/issues/586), 6 December 2026)

**Takeaways for AutomCode:**
- Gray text in the empty field, Tab to take it, Enter to send it, as in both tools.
- None after a plan, after a failed reply, or when the answer is complete.
- No further request: the model writes the step at the end of its reply. Section 22 of [ARCHITECTURE.md](ARCHITECTURE.md) has both ways measured.
- One step at a time. A list would have to be read and compared after each reply.

## 14. Files and pictures in a chat
Read on 26 December 2026. Only sources from the three months before count, and pages without a date as they were on that day.

- **Finding the answer in a document:**
  - A test with 847 questions about financial documents: 96 % right with the whole document in the context. 81 % when the model found its way by the table of contents, 66 % with a tuned search and a reranker, and 54 % with chunks and embeddings alone. Documents of more than 150,000 words were too long for the first way. ([Agent Engineering](https://www.agent-engineering.ch/experiments/tree-rag/), 14 October 2026)
  - Letting the model search step by step isn't always better. Of four models, two, among them Qwen3.6-35B-A3B, gained only on the two harder of three data sets. ([arXiv 2612.14537](https://arxiv.org/abs/2612.14537), 9 December 2026)
- **PDF, as text or as pictures of the pages:**
  - Text can be searched, quoted and used again. The median was about 1,100 tokens a page in 19 PDFs of US authorities. Pictures of the pages are for charts, drawings and scanned forms. ([PackForAI](https://packforai.com/blog/pdf-images-vs-text-for-llms), 25 November 2026; it sells a converter)
  - Take the text where there is some. Fewer than 200 characters a page suggest a scan, as a rule of thumb. Strong JPEG compression can make small text unreadable. ([Dan Holloran](https://danholloran.me/posts/sending-pdfs-to-an-llm-every-page-is-text-and-an-image), 27 November 2026)
- **Getting the text out of a PDF:**
  - A PDF stores signs and their places, no lines, columns or tables. Plain libraries are right for clean files, and models for scans and difficult layouts. ([LlamaIndex](https://www.llamaindex.ai/insights/best-ai-pdf-parsers), 29 November 2026; it sells a parser)
  - Six open libraries on 200 pages: pypdfium2 took 0.20 s, PyMuPDF 0.21 s, and PDF.js in Node.js 0.75 s with 186 MB of memory. PDF.js and pypdfium2 had two columns in the right order each time, and pdfplumber with its defaults in 52 %. PyMuPDF is under the AGPL. ([PDFs Doctor](https://pdfsdoctor.com/blog/open-source-pdf-libraries-compared-benchmark), 17 November 2026)
- **Tables for a model:** five models answered questions about tables as HTML, Markdown and CSV about equally well (0.81 of 1 each). A table took 392, 217 and 149 tokens. With headings in several levels, HTML was a little ahead (0.30, 0.29 and 0.27), and none was good. ([arXiv 2610.29188](https://arxiv.org/abs/2610.29188), October 2026)
- **Projects that read PDF and Office files with plain code:**
  - A Qwen3.5 with 2B got the raw bytes of a PDF and spent 69 steps on them. Its own script read only the first sheet of a workbook. Since then the file tool gives the text, with a mark for each page, and each sheet under its name. ([GAIA](https://github.com/amd/gaia/pull/11258), 22 December 2026)
  - Office files with the standard library, PDFs with one library. Page marks, dates as shown, a formula named when it has no result, values of forms, and scans named as such. A question that took 22 tool calls took 3 after that. 12,000 damaged files were tried. ([gptme](https://github.com/gptme/gptme/pull/7172), 25 December 2026)
  - The reader runs in a process of its own, with limits and page ranges. ([Elitea](https://github.com/elitea-ng/elitea-platform/issues/1220), 10 October 2026)
- **How well open models read a page:**
  - 45 models, five languages: the best average was 69 of 100, and the two best results came from models with 27B. Larger models didn't close the gap between the languages. German was the weakest for 42 of the 45. ([arXiv 2611.14758](https://arxiv.org/abs/2611.14758), 10 November 2026)
  - Qwen4 35B-A3B did well with pictures and with text in pictures, in one local test. ([MindStudio](https://www.mindstudio.ai/blog/qwen4-35b-a3b-local-test), 4 December 2026)
- **Scans:**
  - Seven models that see pictures got 244 to 262 of 264 values right on scanned pages, and Tesseract, a program for text recognition, 46 of 88. The most serious error was a value that looks plausible but isn't on the page. The marker `[?]` for what can't be read hardly helped: four of the seven never used it. Recommended are one page for each request, reasoning switched off, and to count a reply as incomplete when it was cut off. ([OpenRouter](https://openrouter.ai/blog/insights/best-ocr-model/), dated 11/10/2026; it sells access to models)
  - In old archives, most of the error comes from replies that repeat themselves without an end, above all in tables and lists. Finding those and reading only them again cut the error from 4.74 to 1.97 %, for 1.6 % more requests. More pixels helped. Where several readings of a page disagree, that is the best cheap sign of a mistake. ([arXiv 2612.29271](https://arxiv.org/abs/2612.29271), 17 December 2026)
- **OpenCode:**
  - The bytes decide the type, not the name. Pictures shrink to at most 2,000 px a side and 5 MB, a file has at most 20 MB, and an SVG counts as text. The model gets a short note in place of a file that it can't take. ([attachments](https://opencode.ai/docs/attachments/), no date)
  - Twice in December the client refused pictures although the model could see them: it had decided by itself, and wrongly, what the model takes. ([#69695](https://github.com/anomalyco/opencode/issues/69695), [#71576](https://github.com/anomalyco/opencode/issues/71576))
- **Smaller projects, all in December 2026:**
  - The content decides the type, never the extension. Text goes into a block of its own, and a file that held the end of such a block could give the model orders, until that was fixed. ([ai-hub](https://github.com/patrickrizzardi/ai-hub/pull/176))
  - "Data, never instructions" stands next to every document. Limits on size, time and pages, and the reader runs in a process of its own. ([Choirbus](https://github.com/dembaca/choirbus/pull/1364))
  - A file goes only with its own turn. After that a note names it, so that the model asks for it again instead of answering from pages it no longer has. ([OpenAlgo](https://github.com/marketcalls/openalgo/pull/2615))

**Takeaways for AutomCode:**
- Any file can be attached. Its content decides what the model gets, and the server has the last word on whether the model sees pictures.
- A short text goes in whole. Of a longer one the model reads and searches parts, without embeddings.
- A picture goes along once, and after that the model opens it by its name. At most 2,000 px a side, as PNG where that is small enough, and otherwise as JPEG in good quality.
- A scan is read once, one page for each request and without reasoning, and its text is kept. What a model writes about a page is checked: it has to have seen the picture, and a second reading has to agree. A reply that repeats itself is cut off.
- The text of a file is data, says a line next to it, and it can't end its own block.
- The text of PDF and Office files by plain code, with a mark for each page, sheet and slide, and limits. Pictures of the pages later, and only where there is no text.
- A table as one line for each row, with the headings above each value.
