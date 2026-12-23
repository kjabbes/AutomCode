# Changelog

## Unreleased (0.6.0, in progress)
Security review and fixes; the Skills work follows in the same release.
- **Skills (Agent Skills, SKILL.md):** one folder per skill, set in `automcode.skills.folder`. A Skills switch in the chat (on by default; turning it on asks for the folder when none is set) adds the skills that fit each message: an AI step picks them, and a skill picked with `@` is added to every message of the chat. Text-only models get skills too. New tool `read_skill` reads a skill, or one file in its `references`, `assets` or `scripts` folder, read only. Skill text is masked like any other file.
- **Host environment:** the OS, the shell and the common tools found on PATH go into the system prompt, names only.
- **Commands in Auto:** a character outside plain ASCII asks, because PowerShell reads curly quotes and dashes as quotes and parameters. Parentheses and commas count as shell syntax, so `dir (rm …)` asks. `--output` and `git -O` ask. `node --version --run x` asks: a version check takes no other argument. A bare file name outside a narrower focus asks, as a link does.
- **Build and test commands** (`npm test`, `npm run build`, `dotnet test`, `npx tsc --noEmit`) are no longer in the default Auto list: they run the project's own code. List them in `automcode.auto.safeCommands` to let Auto run them.
- **Masking:** a key counts as secret when its name ends in a secret word, so `token_type` and `tokenizer` stay readable. JSON members, `DB_PASS`, indexed keys, `Authorization` schemes, `Bearer` tokens, secrets in a URL's query string, Stripe and npm tokens, PGP blocks and trailing comments are masked. Search matches the masked text, and a private key's body is masked in the hits.
- **Untrusted workspace:** no tool runs there, `read_link` included. Undo, the `.gitignore` card and pin sizing no longer touch the disk there.
- **API keys over plain http:** a warning once per server.
- **Node 22 or later** (`engines.node`, `@types/node`).
- **Colours:** the status colours pass on every surface, hover included.
- **Network check** reads tokens, not lines, and also fails if a file other than `src/exec/run.ts` starts a child process.

## 0.5.0
Hardening and packaging (Phase 5).
- **Server off.** A message sent while no server answers says where AutomCode looked and what to do; Send no longer stays greyed out. The next message or **Retry** looks for the server again, so one started after VS Code is found without **Find LLM Server**. When a reply fails because its server went away, the header shows it at once.
- **Broken server output.** Each field a server sends is checked: a buggy server or a proxy's error page ends a reply with a clear message instead of a JavaScript error, and odd values never reach the chat.
- **Regex search** runs in a worker thread with 2 s per file, so a pattern that backtracks without end can't freeze VS Code.
- **Large folders.** Listing a folder with many thousand files stops early, and sorting is faster.
- **Windows paths.** A name that ends in a dot or a space is refused, because Windows would open another file. A secret file reached by its 8.3 short name or through a link still needs your OK.
- **Embedding models** such as `nomic-embed-text` are no longer chosen as the default model.
- **Packaging.** `npm run package` builds the `.vsix`, with a PNG icon. New [GUIDE.md](GUIDE.md) for installing and using AutomCode.
- **Commands in Auto** are also judged by the file each argument names on disk: `type CREDEN~1.JSO` (the short name of `credentials.json`) or a link out of the focus now asks.
- Fuzz tests feed random server streams, tool calls and tool blocks to the parsers; 356 tests in all.

## 0.4.0
Diag mode, links, transcripts, handoff and compaction (Phase 4).
- Diag, the fourth mode, finds problems without changing anything.
- Links pasted in the chat (web pages, text documents, API descriptions) are read after one card per new host.
- A Markdown transcript per chat, handoff documents, a context line, and compaction by hand or at 85 %.
- A command with a wildcard asks even in Auto; LLM calls and link reads refuse redirects to another host.

## 0.3.3
- The AutomCode icon stays in the Activity Bar while the chat is in the Secondary Side Bar.

## 0.3.2
- The chat and a Focus view live in the Secondary Side Bar by default, or in the Primary Side Bar.
- Drag and drop files and folders onto the Focus view, or onto the chat with Shift.

## 0.3.1
Several LLM servers and a model per mode (Phase 3b).
- `automcode.servers`: one entry per server, made from the URL in the server's docs.
- `automcode.models`: a model per mode. **AutomCode: Add LLM Server** sets a server up.

## 0.3.0
The agent (Phase 3).
- Pinning, the 8 tools, diff cards with Apply and Reject, checkpoints and Undo.
- Manual and Auto with a command policy; a secret filter for everything the model sees.

## 0.2.0
The first build (Phase 2).
- The network guard, providers for Ollama, OpenAI-compatible and Anthropic Messages servers, discovery on the usual ports.
- A streaming chat with Stop, Retry and the Ask, Plan and Build modes, in a webview with a strict content security policy.
