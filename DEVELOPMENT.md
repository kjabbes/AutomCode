# Working on AutomCode

This page is for changing AutomCode itself: running it from source, trying it without a model, and testing it. How it is built, and why, is in [ARCHITECTURE.md](ARCHITECTURE.md), and what was tried and measured along the way in [HISTORY.md](HISTORY.md). If you only want to use a version that isn't published yet, see [Build it yourself](GUIDE.md#build-it-yourself) in the guide.

## Run it from source
1. Install Node.js 22 or later. Clone the repository, run `npm install` in it and open the folder in VS Code.
2. Press **F5** to start **Run AutomCode (mock server)**. It builds the extension, starts a small test server on `127.0.0.1:11434` and opens a second VS Code window with AutomCode in its Secondary Side Bar.
3. In that window, open a small project (**File › Open Folder**). Without a folder, only Diag has tools, and Ask and Plan while a [second brain](README.md#second-brains) is on or a file is attached. In a workspace you haven't trusted, AutomCode only chats.
4. Send a message. The test server answers by itself, and [some words and lines](#what-you-can-write-to-the-test-server) make it do something particular.

Two more configurations are in the **Run and Debug** view:
- **Run AutomCode** uses a real server, set up as described in the [guide](GUIDE.md#3-connect-an-llm-server).
- **Run AutomCode (two mock servers)** starts a second test server on port 1234 with the models `big-coder:30b` and `mock-planner:14b`. Set `"automcode.models": { "plan": "mock-planner:14b" }` in the test window's workspace settings: Plan then answers from the second server, and the header shows it.

If Ollama already runs on port 11434, the test server doesn't start and AutomCode talks to Ollama.

`npm run package` builds the `.vsix` ([how to install it](GUIDE.md#build-it-yourself)).

## What you can write to the test server
One of these words in a message:

| Word | What happens |
|---|---|
| `slow` | The reply streams slowly, so you can try Stop. |
| `think` | The reply starts with a hidden thinking block. |
| `fail` | The connection drops halfway through. |
| `error` | The server answers HTTP 500. |
| `flaky` | The first try fails and Retry works. |
| `stall` | One word arrives, then nothing until `automcode.timeoutSec` runs out. |
| `babble` | The model says the same sentence over and over, until AutomCode ends the reply. |
| `decline` | The model declines after two words, as online models do. Not with the Ollama API, which has no way to say so. |

Or one instruction per line. The test server then calls the tools the way a real model would:

| Line | What the test server does |
|---|---|
| `read src/app.ts` | Reads the file. |
| `read brains/homelab/wiki/index.md` | Reads a file of a [second brain](README.md#second-brains), here one that you connected as `homelab`. |
| `read attached/error.png` | Opens a file again that you [attached](GUIDE.md#attach-files) to an earlier message, here a picture. |
| `edit src/app.ts` | Reads the file, then adds a comment to its first line: try Apply, Open diff and Undo. |
| `create notes.md`, `delete notes.md` | Creates a new file, or deletes one. |
| `run npm test`, `runin web npm test` | Runs the command; with several folders open, `runin` names the one to run it in. In Auto it asks first, since it runs the project's own code; `run git push` asks too. |
| `list`, `search <text>` | Lists the files, or searches the code. |
| `ask` | Asks you a question with two options. |
| `/learn NAS backups` | Saves a page with this title in a second brain that is on. `/learn save {"title": "NAS backups", "content": "At 2:40."}` then adds this text to it, and `/learn nothing` answers that nothing is worth a page. |
| `next /build Fix the loop` | Suggests the rest of the line as the [next step](README.md#the-next-step). |
| `script Get-Service Spooler` | In Diag: runs the script on this PC. The card shows what the check found; in Auto a script that only reads runs by itself. Try `script Restart-Service Spooler` and reject it. |
| `page https://example.com/docs +?q=words` | Reads the link, then asks for the same address with `?q=words` added. The card says that the model chose it. |
| `system <name>` | In Diag: asks to connect to a computer of yours, and then checks which system it runs. |
| `outside`, `secret` | Tries to read `../outside.txt`, a file next to the project, or `.env`. Create the file first to see the card. |
| `badjson`, `loop`, `announce` | Sends a broken call, repeats a call, or only promises work, to try the guards. |

There are more words and lines at the top of [mock-llm.mjs](scripts/mock-llm.mjs). Edits and deletes need Build mode. Commands run in Build, and a few that only read also in Diag (for example `run node --version`). The model `mock-notools:1b` has no tool support, so you can see how such a model gets the tools in text form. `mock-vision:4b` sees pictures and says how many it got and how large; the other models see none. For a page of a [scan](GUIDE.md#scans) it writes down the same two lines each time, because it can't read real letters.

After three messages, `/compact` summarises the first one (the test server sends a fixed summary), and `/handoff` writes and opens a handoff document. `/remember Use npm for everything` and then `/remember Use yarn, not npm` show the card for an older note.

## Test it
- `npm test` checks the types, runs the unit and integration tests, scans for network calls and checks the colour contrast. One of the tests opens the chat page in Edge, Chrome or Chromium, without a window, and clicks through it. Without such a browser it is skipped, and the result says so. If yours is in an unusual place, put its path into the environment variable `CHROME_PATH`.
- `npm run smoke -- --url http://127.0.0.1:1234 --model <name>` tries AutomCode with a model on your own server: 25 tasks, a note for `/remember` and four chats with `/learn`, three times each, in a temporary project. It takes some minutes and prints how often each one worked. For a server that needs a key, put `AUTOMCODE_URL`, `AUTOMCODE_KEY` and `AUTOMCODE_MODEL` into an `.env` file outside the project and run `node --env-file=<file> scripts/smoke-llm.mjs`. The questions about this PC send that server what the checks print.

## Add a default skill
Put its folder into `examples/skills`. Nothing else has to change: the tests check it, and AutomCode copies it into the user's skills folder.

## Publish a version
The Marketplace takes a version number only once, so everything is tried before.

1. **Give it its number.** In [CHANGELOG.md](CHANGELOG.md), "Unreleased" becomes the number. The same number goes into `package.json` and `package-lock.json`, and into the lines with "current version is" in the README and the guide. `npm test` fails where one is missing.
2. **Commit, and build it from a fresh clone,** so that nothing gets in that only your folder has: `npm ci`, `npm test`, `npm run package`, `npm run check-package`. The last one looks into the `.vsix`: every file that belongs in it and no other, the right version, built from what is committed, and nothing about you or your PC.
3. **Try this `.vsix`** in VS Code, with the test server and with a real model.
4. **Publish the same file,** without building it again: upload it on the [Marketplace's page for publishers](https://marketplace.visualstudio.com/manage). Then push the commit.
