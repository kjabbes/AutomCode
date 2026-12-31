# Changelog

## 0.19.2
The suggested next step takes the place of an offer in the reply, and in Diag it no longer sends a further check to Build.

**Chat**
- **An offer at the end of a reply becomes the next step.** Some replies ended with "Would you like me to…?" or "Let me know if…", and then the next step was missing in the text field. Now the model is told to write it there instead.
- **A further check stays in Diag.** There, a next step that only checks something often started with `/build`. Now it starts with `/diag`.

## 0.19.1
The README says what 0.19.0 brought, two of its pictures are new, and it and the guide say more exactly what asks in Auto.

**Chat**
- **A row that waits for your OK no longer says "checking…".** The check of the script or command is over when the card comes up, so the row says only "waiting for you" now.

## 0.19.0
In Auto, many more commands and Diag scripts that only read run without a card. `/learn` saves what a chat found out as a page in a second brain, and `@homelab` in a message asks this brain. More passwords are masked, and some gaps in the check of commands are closed. Long replies, big web pages and paths with many slashes can't stop VS Code any more.

**Second brains**
- **`/learn` saves a page.** Type it when a chat has found something out, or say what to save, such as `/learn how the backup runs`. The model writes the page. AutomCode adds its title, where it comes from and, for a page in `wiki`, its line in the index. A card shows all of it first, in Auto too, and one Undo takes back the page and its line ([how](GUIDE.md#save-what-a-chat-found-out)).
- **It goes into `inbox` until you say otherwise.** Chats don't look there, and the card says so. With the line `learn: wiki` below `name:` at the top of `BRAIN.md`, it goes into `wiki` at once. A brain with rules of its own always gets it in `inbox`.
- **The model hears how many notes wait in an `inbox`,** only the number. So it says that the answer can still be there, and not that there is none.
- **If the brain has a page about the same thing,** the new text goes to its end, or into a note in the `inbox` that links to it. What is there stays as it is.
- **A page is as private as its chat.** If the chat can hold notes that must not leave your network, the page gets their tag.
- **`@homelab` in a message asks this brain,** for this message only, and also when it is off. The model then gets the whole index of the brain, which helps when you ask in other words than your notes. Typing `@` lists your brains, and the chat says which ones a message used. `/learn @homelab` saves into this brain.
- **`learn` is the name of a command now,** so a skill of yours with this name needs another one.
- **The model can open a page on a NAS by its full path,** such as `\\nas\notes\homelab\wiki\Backup.md`, with the same rules as for `brains/homelab/`. Every other network path is still refused.
- **A NAS that goes off during a reply holds it up for three seconds only.** Then the reply goes on without the brain, and the model says so. Before, each step that needed the brain could wait for half a minute or longer.
- **On macOS and Linux, a NAS that is off no longer takes the brains on your computer along.** Before, they counted as out of reach too when they came later in the list.
- **On Linux, the index of a brain can also be called `Index.md`.** Before, the model couldn't open it there, and **Add a brain** put an empty `index.md` next to it.

**Commands**
- **In Auto, many more commands that only read run without a card,** such as `git branch -a`, `git blame`, `git remote -v`, `git tag` and `git stash list`. On macOS and Linux, `cat`, `grep`, `head`, `find` and `wc` are new too. Each runs only in the forms that read, so `git branch new` still asks. `git --no-pager diff`, as many models write it, runs like `git diff`. The [guide](GUIDE.md#let-auto-run-more-or-less) has the whole list.
- **Several of them in one line run as well,** such as `git status; git diff`, `git log --oneline | head` or, on Windows, `git log --oneline | Select-Object -First 10`. If one of them does more, the card names it.
- **Your own entries count in a line too,** when `read-only commands` is on your list as well. With `npm test`, the line `npm test 2>&1 | tail -40` runs without a card (on Windows `npm test 2>&1 | Select-Object -Last 40`), and with a second entry, `npm run build; npm test` does.
- **Counting needs no card,** as with `du -sh ./*`, `grep -rl TODO src` or, on Windows, `(Get-ChildItem -Recurse -File | Measure-Object Length -Sum).Sum`. What only shows names, sizes and counts may look at every file of the project. What shows content still has to name its files.
- **The setting `automcode.auto.safeCommands` has one entry for all of these now, `read-only commands`.** A list that you already have works as before. Add this entry to it to get all that is new here.
- **A `cd` to the folder where the command runs anyway no longer asks.** Models like to put one in front.
- **On Windows, a command with a syntax error goes back to the model,** with PowerShell's message. Before, a card came up for it, and it failed after your OK.
- **A command that names a folder on a server that is off no longer stops VS Code.** Before, all extensions of the window stood still for half a minute, and only then the card came. Now it comes after three seconds, and nothing stands still. The same goes for a script in Diag, and for a network drive.
- **A command with thousands of words can't stop VS Code any more.** Small models write such lines when they repeat themselves. With more than 2,000 words or 20,000 characters, or `git` in it more than 20 times, a command or a script asks without a closer look.
- **Git for Windows no longer puts a warning about `/dev/null` into each result.** Some versions did, such as 2.34 and 2.39, when AutomCode ran a command that only reads.
- **The output of `sfc` and `wsl` is readable.** These programs of Windows print UTF-16, so the model got a zero byte behind each letter, and a secret in such an output wasn't masked.
- **`Get-Content -Wait` and `git log --help` ask in Auto now.** The first never ends, and the second opens the manual in another program.

**Diag**
- **On Windows, far fewer Diag scripts that only read ask in Auto.** Of 352 scripts that a model wrote for 180 everyday questions about a PC, 210 asked, and now 95 do. The check now knows printers, shared folders, the firewall, local users, certificates and installed programs, among others. It also follows `$env:USERPROFILE`, loops and the files that a script finds. What can hold a password, such as any other key of the registry, still asks.
- **On macOS and Linux, Diag runs simple checks by itself in Auto,** such as `df -h; free -h`, `ps -eo pid,comm | head`, `systemctl --failed` or `journalctl -u cron`. Before, every script asked there, and single commands such as `uname -a` were refused. A script with a variable, a loop or `$(…)` still asks.
- **A correct script no longer goes back to the model because of its names.** Before a script runs, AutomCode looks up whether its commands, parameters and properties exist. It called many missing that do exist: what `Group-Object` or `Get-ScheduledTaskInfo` gives behind another command, the name and version of installed programs, the date of a certificate, `-File` of `Get-ChildItem`, and the properties of devices, VPN connections and shares. Of 129 scripts that a model wrote for everyday questions, 30 correct ones went back for another try. Now none of them does, and the ten with a real mistake still do.
- **`sc.exe query`, `qc` and `qtriggerinfo` run without a card in Auto.** They show why a Windows service is stopped, and what starts it.
- **What you add to `automcode.auto.deniedCommands` asks in Diag too,** in every spelling: `docker` also stands for `docker.exe`, and `Get-Content` for its short names `gc`, `cat` and `type`. Before, this list counted only in Build.
- **Diag reads the errors of PowerShell 7 like those of 5.1:** one line for each, with the line of the script. It also notices there that a script found nothing.
- **A script can print more than 125,000 lines.** Before, its output was lost with an internal error.

**Chat**
- **The model knows which files Git ignores,** such as your own settings and notes. It gets the names of up to 20 of them with the list of files. Before, it said that they don't exist, or changed another file instead. To keep names back, put them into a file `.automcodeignore` ([how](GUIDE.md#focus)).
- **A file whose text the model doesn't have isn't replaced any more.** It took a file that Git ignores for missing and wrote a new one in its place, in Auto without a card. The same happened with a file that it had read long before. Now it has to read the file first. All versions up to 0.18.1 have this fault.
- **The modes know each other,** and the model knows `/brains`, `/learn` and `/remember`. When only a command can answer a question, Ask says that Diag can run it. A plan names the button that starts it, and no longer a mode that doesn't exist. And after a change of the mode, the model knows what it can do now. In Build, it sometimes still said that it can't run commands.
- **An ending that your project notes ask for stays.** With a rule in `AGENTS.md` such as "End every reply with a line that says how sure you are", the model left this line out now and then, because the next step wanted the last line too. Now the step goes below it.
- **Retry knows what has changed.** After an Undo, the model still took its changes for done and often changed nothing. Now it hears that you took them back, and also that you chose another mode. All versions up to 0.18.1 have this fault.
- **A long file shows how far it is.** While the model writes it, the chat says for example "Writing src/app.ts… 120 lines". Before, nothing moved, sometimes for minutes. With Ollama it stays like that, because Ollama sends a file in one piece.
- **A question in Build gets one answer.** After "What do I type to commit this?" or "How would I call this function?", a second one came that made no sense, because AutomCode took the code in the answer for a change that the model had forgotten. In Auto, that could change a file without being asked. Now AutomCode asks the model quietly, and you see something only if there is a change to make, or if that fails.
- **A long attached file can be read to its end without an open folder,** in Ask and Plan too. Before, the model got only the start of it, and could draw a wrong conclusion from that. A search also looks into the files that you have attached in the chat.
- **A table in Word, PowerPoint or a web page keeps its rows.** When a cell held several lines or paragraphs, its row fell apart, and the model couldn't tell what belongs together. Now the row stays one line, with ` / ` between the lines of a cell, as in Excel. On a web page, a cell over several rows is repeated in each of them, so that every value stands below its title.
- **AutomCode can answer in your language.** Put a line such as "Reply in German." into `AUTOMCODE.md`. If you have changed the file of a mode, take out its sentence "Reply in English." too, or delete the file to get the new one.
- **Asked about AutomCode itself, the model says that it doesn't know,** and where to look. Before, it made up answers, for example how to keep a note private.
- **A question about your skills brings no card any more.** The model often wanted to look into the folders with the skills, although it knows where they are and how many of them can be used.
- **A row shows the name of its file, also in a narrow side bar.** A long path lost its end there, as in "Edit src/compon…". Now the folders are cut instead: "Edit src/co…/LoginForm.tsx".
- **Ctrl+Z also takes back what you chose in the menu behind `/`,** and the next step that Tab put into the field. Before, it did nothing after that. And after Esc, the menu stays closed while you type on.
- **A path with many slashes in a row can't stop VS Code any more.** Small models sometimes write twice as many backslashes with each new try. With about 30 in a row, a check of the path took many seconds, with 40 it took hours, and all extensions of the window stood still meanwhile. All versions since 0.9.0 have this fault.
- **A reply that repeats itself without end is ended.** Small models sometimes say the same lines over and over, and only the server's output limit stopped them, after many minutes. AutomCode now ends such a reply after some 30,000 characters, also when the model does it while it thinks or writes a file (not with Ollama, which sends a file in one piece). The chat keeps the text up to the first repetition, also when the server's limit comes first.
- **Half an emoji can't stop a chat any more.** When AutomCode shortened a long text, such as the output of a command, the cut could go through the middle of an emoji. LM Studio and other servers with llama.cpp refused that request with "400", and then every one after it in this chat. All versions up to 0.18.1 have this fault.
- **A long reply with many blocks of JSON no longer stops VS Code.** One with 100 examples did it for about three seconds, and one of a small model that repeats itself for up to half a minute.
- **Other long rows are read fast now too,** such as tens of thousands of spaces in the output of a script or in a web page, a very long address, empty lines in a reply, colons in a command, or brackets in the index of a second brain. In older versions of VS Code, such as 1.106, tens of thousands of spaces took long in any text.
- **A reply with thousands of lists in each other no longer breaks the chat.** Small models that repeat themselves write such rows, as in `- - - -`. The chat didn't show this reply, and when you opened the chat again, everything after it was missing too. Now the reply stands there as plain text. All versions up to 0.18.1 have this fault.
- **A tool call that the server couldn't read works all the same.** Before, it stood in the chat as text, such as `<function=read_file>`, and nothing happened. If too much of it is missing, the model hears that and calls again.
- **The 1 at the icon of the chat goes away with the card.** In older versions of VS Code, such as 1.106, "Waiting for you" stayed there after the first card.
- **An edit no longer deletes a block that it should replace.** That happened when a model gave the new text twice and left it empty once.
- **On a busy PC, your skills stay in the chat.** When reading AutomCode's own skills folder took more than a second, for example while a local model used the whole processor, the skills were missing for one message, and the server had to read the whole chat again.

**Links**
- **Big web pages are read fast.** The specification of JavaScript stopped VS Code for more than 10 seconds, and the index of the Python documentation for more than 3. Now each takes less than one.
- **A page without `</head>` isn't empty any more.** HTML doesn't need it, and the model got only the title of such a page.
- **A page that is one big form isn't empty either,** as many old ASP.NET pages are.
- **On a Turkish page, no text goes missing.** Each `İ` moved the places where AutomCode looked for the end of a script or of the title.

**Secrets and private notes**
- **A column of passwords in Excel, Word, a PDF or a web page is masked.** Before, a list of logins that you attached went to the model as it was. The title can be `Password`, `Passwort Admin` or `WLAN-Schlüssel`, among others, and the name can also stand in the first column, or in the cell itself, as in `Passwort: …`. All versions up to 0.18.1 have this gap.
- **More passwords and keys are masked before the model reads them:** in the hits of `grep`, in `git blame` and in a diff, also when the name stands on the line above, in the tables of PowerShell, in settings that are commented out, in files for Kubernetes, Terraform, Maven and .NET, in the address of a repository (`https://<token>@host`), and behind options such as `--password`. Names such as `Passwort`, `PW`, `mot de passe` and `contraseña` count too, and so do the tokens of GitLab, Vault and other services. And less ordinary code is masked by mistake, so the model can read and change it. AutomCode still can't recognize every secret.
- **The model can work next to a password.** It sees `«masked»` in place of the value, and a change that included such a line failed. Now the line stays as it is in your file, or goes as a whole. So "take the password out of the code" works too. A change after which the model could read the password, or a part of it, is refused.
- **No part of a secret gets through where AutomCode shortens a text.** It masked after the cut, and half a token looks like none. So a part could stand in the title of a row, in an error, in a transcript or a handoff, and at the start of an output of more than 1 MB, which the model gets too. A handoff also showed a line such as `password: …` from your first message. All versions up to 0.18.1 have these gaps.
- **Colours in the output of a command can't hide a secret any more.** Some programs print codes for colours, such as `jq -C` and `git diff --color`, and PowerShell 7 (`automcode.exec.shell`) does it for errors and tables. With such a code between `DB_PASSWORD` and its value, the value wasn't masked. The codes also stood in the chat, as in `[31;1m`. Now the model and the chat get the text without them.
- **A secret in inline code is masked too,** as in "Put `DB_PASSWORD=…` into your `.env`". Models write it like that, and it stood unmasked in transcripts and handoffs.
- **When the connection to another computer breaks off, the error shows no secret.** It repeats what the script printed last, on one line, and a password in it wasn't masked for the model. All versions since 0.8.0 have this fault.
- **More files count as secret:** keys of Apple (`AuthKey_….p8`), `.htpasswd`, `wp-config.php`, the state of Terraform (`*.tfstate`), the passwords and tokens of Cargo, rclone, Ansible and Vault, and on Windows `_netrc`, `pgpass.conf` and `unattend.xml`. As with a `.env`, the model gets them only when you agree.
- **Git no longer shows private notes that lie in the same repository as your project.** Git looks at the whole repository, also when only a part of it is open. So `git diff` or `git log -p` in the folder `app` could send a private note from the brain next to it to a server outside, in Auto without a card. Now each command for Git asks there, and in every other working tree of this repository. Versions since 0.9.0 have this gap.
- **The names of private Markdown notes in `inbox` and `raw` stay in your network too.** Before, a server outside could get them in the list of files, for example while the folder of the brain was open or pinned. It never got their text. The same goes for the folder `.obsidian`, where Obsidian notes which pages you opened last.
- **A list of files says when it leaves out private notes.** Before, a model outside could tell you that such a page doesn't exist.
- **A private note in UTF-16 is private too.** Windows PowerShell writes such files with `>`. AutomCode couldn't read the tag in them, so a server outside could get the name of the note, and a search didn't find it.
- **A transcript no longer names a private page that stayed in your network.** Before, a server outside could get that name when you went on from the transcript of a chat with such a server.
- **A command that names the transcript of a chat with private notes asks,** when the server is outside your network. That matters when `automcode.transcripts.folder` lies in your project: `Get-Content` read such a file without a card, although the model's own tools refused it.
- **In Diag, a project that is only a link to a brain is as private as the brain.** While Auto was on, a command with a pipe that listed such a folder ran without a card, and a server outside could get the names of private notes. Now it asks. Versions since 0.9.0 have this gap.
- **On macOS and Linux, private notes are found behind `~` and `link/..` too.** The card for such a command didn't say that these notes stay in your network, and a chat with a model in the network didn't remember that it has some.

**Gaps in the check of commands that are closed**
- **Git can't show a file with secrets without its name any more.** Git also finds a committed file by the ID of its content. While Auto was on, `git show` with that ID showed a `.env` without a card. So did a tag on the content, and options that stand for many things at once, such as `--all`. Now these ask, and Diag refuses them. With a commit, a branch or a tag on a commit, `git show` and `git diff` run as before. All versions up to 0.18.1 have this gap.
- **Git can't show such a file under another name either.** In a diff of two folders, and in a repository that is itself `.kube`, `.docker` or `.aws`, Git leaves out a part of the names, so Auto could show `.kube/config`, `.docker/config.json` or `.aws/config`. In older versions of Git, such as 2.39, `git log -L` showed the old lines of a file that was once called `.env`. With `git` on your own list, `git -C server/.kube show HEAD:./config` ran without a card. Now all of these ask too.
- **Git's list of files with secrets is never half there.** AutomCode writes it before the first command for Git. When two windows of VS Code did that at the same moment, it was empty for an instant, and a diff could show what is in a `.env`. All versions since 0.16.0 have this fault, and it is very rare.
- **A dot can't hide a link any more.** While Auto was on, `type link.\notes.txt` could show a file outside the focus on Windows, because Windows leaves out a dot or a blank at the end of a name. On macOS and Linux, `link/../notes.txt` could do the same, and now both ask.
- **A Diag script can't run the code of another command in a roundabout way any more.** In Auto, `1 | Where-Object (Get-Command x).ScriptBlock` ran the function or script `x` without a card, because the check took it for reading only. Now it asks. Versions 0.12.0 to 0.18.1 have this gap.
- **In Auto, a program of the project can't take the place of a real one.** For a command that only reads, a folder in `PATH` such as `./node_modules/.bin` doesn't count any more, and on Windows, a batch file such as the `python` of pyenv doesn't look into the project. A change in a folder of the project that is in `PATH` asks, also when `PATH` names a link to it, because a new `git.cmd` there would run at the next `git status`. So does a change in `node_modules`, where `npx tsc` finds its program.
- **A PowerShell module that you develop can't replace `dir` or `type` in Auto.** When the project was a module in PowerShell's own folder for modules, a function in it called `Get-ChildItem` ran in place of the real one, without a card. Versions up to 0.18.1 have this gap, with Windows PowerShell 5.1.
- **`git diff --word-diff` asks in Auto.** It puts the old and the new words into one line, and a password in such a line wasn't masked. With `--word-diff=color` it runs without a card, as before.

## 0.18.1
A gap in the check of commands on Windows is closed, and Git formats in quotes no longer ask.

**Commands**
- **On Windows, `--"%"` can't lead a command past the check any more.** For PowerShell it is the same as `--%`: it puts in the value of each `%NAME%` that follows. While **Auto** was on, `git diff --no-index --"%" %USERPROFILE%\notes.txt README.md` could show a file outside the focus without a card. Now it asks, and Diag refuses it. All versions up to 0.18.0 have this gap.
- **Git formats in quotes run by themselves in Auto,** such as `git log --pretty=format:"%h | %an <%ae>"`. So does other text in the quotes of a Git command, such as `--grep="feat(ui)"`. Before, a `|`, `<`, `(` or `,` in the quotes brought up a card, and Diag refused the command, so the model tried other spellings. A pipe outside the quotes still asks.
- **If your `git` is a batch file,** as some tools for developers install it, a command with such characters still asks. Windows reads them there as its own: `"%h&calc"` would start the calculator.

## 0.18.0
Two gaps in the check of commands are closed, Undo all takes back everything that a request changed, and a busy server no longer ends the reply.

**Commands**
- **On Windows, a command can't hide words from the check any more.** PowerShell reads `-Path.env` as `-Path .env`, and quotes in unusual places can hide an option such as `--output`. While **Auto** was on, a command written like that could show a file with secrets or one outside the focus, or write a file, without a card. In Manual there was a card, but it called the command safe. Now Auto asks too, the card gives the reason, and Diag refuses such a command.
- **A range in Git can't hide a file with secrets any more, on any system.** While Auto was on, `git show HEAD~1:.env..HEAD~1:README.md --no-walk` showed the `.env` of an earlier commit without a card. Now it asks, and Diag refuses it. All versions up to 0.17.3 have these two gaps.
- **`git log --pretty=format:"%h %s"` runs by itself in Auto,** and so do `git show HEAD:src/app.ts` and `git log --grep=fix:`. AutomCode took the word in front of the colon for a PowerShell drive, so a card came up, and Diag refused the command. A file that may hold secrets still asks, such as in `git show HEAD:.env`.

**Chat**
- **Undo all takes back everything that a request changed.** After two or more changes, a line below the reply counts them, with the button next to it. It puts the files back the way they were before your latest message, and asks once before. Files that only a command changed stay as they are.
- **Undo of an earlier change also marks the later ones in the same file as undone,** because they are gone with it. Before, they kept their Undo, and a click on it brought back the change that you had just undone.
- **A long chat opens faster from the history.** One with about 1,000 messages and steps took over two seconds, and now it takes a fraction of one.

**Servers**
- **A busy server no longer ends the reply.** When a server is at its limit, overloaded or still loading the model (HTTP 429, 503 and 529), AutomCode waits and asks again, up to four times. The chat says why and in how many seconds, also during `/compact`, `/remember`, a handoff or a scan, and Stop ends the wait. Before, you had to press Retry.

**Settings**
- **The settings have groups now:** LLM servers, Chat, Auto and shell, Skills and brains, and Files and logs. Before, VS Code showed all 24 in one list. Their names and values stay as they are. The [guide](GUIDE.md#9-settings) has the same groups.

## 0.17.3
Numbers in code are easier to read in light VS Code themes, and Auto runs more Diag scripts that only read.

**Chat**
- **Numbers and built-in names in code are readable when the chat follows a light VS Code theme** (`automcode.appearance.theme`). They had VS Code's green for numbers, which is too pale for text there. Now they have the green of renamed files in the explorer. Dark themes look as before.

**Diag**
- **Most scripts that search in paths no longer ask because of their pattern.** AutomCode took a search pattern such as `\\Temp\\` for a network path. So in Auto a card came up for scripts that only read, such as one that lists the running programs that were started from a Temp folder. A script that could open a network path still asks, and so do a few other ways to write a pattern, such as in the list of a loop.
- **The check knows `$variable:path` as `$path`.** For PowerShell they are one variable. AutomCode took them for two, so in Auto a script could have read another path than the one that the check saw.

## 0.17.2
Type names in code are easier to read in light VS Code themes, and the card for a Diag script that reads XML gives the right reason.

**Chat**
- **Type names in code are readable when the chat follows a light VS Code theme** (`automcode.appearance.theme`). They had the orange of VS Code's class icons, which is too pale for text. Now they have the colour that changed files have in the explorer. In dark themes they are sand-coloured now instead of orange.

**Diag**
- **The card for a script that reads XML gives the right reason.** It took an XPath such as `//book` for a network path. It still asks, because AutomCode doesn't count `Select-Xml` and `SelectNodes()` as harmless.

## 0.17.1
The README has an index, and says for every feature how to set it up. Small text is easier to read when the chat follows your VS Code theme.

**Chat**
- **Small gray text is readable when the chat follows your VS Code theme** (`automcode.appearance.theme`). It had the colour that VS Code gives to things that are switched off, which was too pale in light themes and in Dark 2026.
- **Answer now takes one click.** While AutomCode reads a scan, the button switches off when you click it, as those on a card do. Before, a double click sent your answer twice.

**Diag**
- **The card for a script with `cscript` gives the right reason.** It took options such as `//nologo` for a network path. It still asks, because AutomCode can't know what `cscript` runs.

**README**
- **An index** leads to every section, also on the Marketplace, where there is no outline.
- **Every feature has a line that starts with "Set up".** New are the steps for a model in Ollama, LM Studio, llama.cpp and Jan, for a server in your network, and for the other computers that Diag examines.
- **The pictures** show the chat as it is since 0.17.0.

## 0.17.0
The chat has Retry, Copy and a sign for a waiting card where they were missing, long runs with Claude cost less, and AutomCode reads `AGENTS.md` too.

**Chat**
- **Retry after Stop.** Below a reply that you stopped, a click sends the request again. Before, only a failed reply had this.
- **Copy for a whole reply.** The button stands below it. Code blocks have their own, as before.
- **You see when a card waits for you.** If it is out of view, **Waiting for you ↓** at the lower edge of the chat leads to it. The icon of the chat and the one in the Activity Bar show a 1 as long as it waits.
- **Selected text stays selected while a reply arrives,** so you can copy a part of it before the rest is there.
- **The model picker changes the model that answers you.** If the mode you are in has a model of its own, a click on the header changes that one, and the other modes keep theirs. Before, it changed the default, and the mode went on with the old one ([more](GUIDE.md#models)).
- **A click on Send no longer gets lost** when something else in the chat changes at the same moment. Send also works while AutomCode looks for a server: your message goes out as soon as it has found one.
- **Commands can be read in VS Code's light high-contrast theme.** On a card and in a sentence they were white on white. In the dark one, buttons, the chosen mode and the context line stand out from the background again.

**Online APIs**
- **Long runs with Claude cost less.** AutomCode asks Claude to keep what it has read, so each step pays in full only for what is new. For a run with 20 steps, the input costs about a sixth of before. That is calculated from Anthropic's prices, not measured. A single short question costs a little more ([more](GUIDE.md#online-apis)).
- **When a model declines a request, the chat says so,** with the reason if the API gives one. Before, a reply of Claude was just empty, and AutomCode asked again.
- **Online models are no longer told that they run on your PC or in your network.**

**Commands and links**
- **`npm --version` asks in Auto.** On Windows, a file in the project can decide which program answers it.
- **"Allow for this chat" is only for addresses that you gave.** That is what you wrote, and what stands on a page that was read in the chat. An address that the model put together asks each time, because it could carry words from your project to that server. The card says so ([more](GUIDE.md#links)).

**Project notes**
- **`AGENTS.md` works too,** the file that other coding agents read. It counts when a folder has no `AUTOMCODE.md`, and `/remember` then adds its notes there ([more](GUIDE.md#project-notes-automcodemd)).

**README**
- **LM Studio needs its server switched on** before AutomCode can find it. The README and the guide say so now, and where.

## 0.16.0
Cards show all that runs, Auto asks in more of the places that matter, and Git keeps files with secrets to itself.

**Commands and Git**
- **The card shows the whole command.** Before, something that looked like a password could hide what came behind it. Now the card shows the command exactly as it runs, and warns you about characters that don't show.
- **Auto asks before it changes settings of Git and VS Code** in a project: `.git`, `.vscode`, `.gitattributes`, `.gitconfig` and workspace files. They can name a program, and the next `git status` would start it. Commands of Git in a repository without `.git` ask for the same reason.
- **Git doesn't show what is in files with secrets.** Of a file such as `.env`, `git status`, `git diff`, `git log` and `git show` say only that it changed. They also run no hooks any more ([more](GUIDE.md#commands)).
- **More files count as secret:** keys of PuTTY (`*.ppk`), `.kube/config` and `.docker/config.json`.
- **A password in quotes is masked in a command inside other text too,** such as a script in `package.json`, and in the file of the diagnostic mode.

**Private notes**
- **Transcripts and handoffs name the private notes in them.** When you go on with such a file on a server outside your network, AutomCode asks first. Older files don't have this line ([more](GUIDE.md#second-brains)).
- **The tag counts however you write it,** such as `tags : [private]` or `"tags": ["private"]`. The same goes for `local-only` in `BRAIN.md`.

**Diag**
- **A script asks before it reads a file outside the focus,** in Auto too. Names of files, services, event logs and disks don't ask, as before.

**README**
- **What you type or paste into a message goes to the model as it is.** The README said that passwords are masked there too. They are masked in everything AutomCode reads for the model, and in transcripts, handoffs and saved chats.

## 0.15.0
A second brain that AutomCode can't use any more can be repaired with a click.

**Second brains**
- **A broken brain can be repaired.** When its `BRAIN.md` is missing, empty, saved as UTF-16 or has no header any more, click the brain in `/brains`, or choose **Repair…** when you add it. AutomCode asks for its name, what it holds and the tag of private notes, with what it can still read filled in. It writes the header anew and keeps all other text ([how it works](GUIDE.md#second-brains)).
- **The message says what is wrong,** instead of "the file has no YAML frontmatter between --- lines".
- **The model knows when a brain can't be used,** and why. Before, it looked for the folder elsewhere when you asked about it.

## 0.14.0
Second brains are safer when a model writes in them, and private notes are set up from the start.

**Second brains**
- **No page gets lost from the index any more.** Small models sometimes put the line for a new page in the place of another one. Such a change of `index.md` is refused now, and the model gets the line that has to stay ([what AutomCode checks](GUIDE.md#second-brains)).
- **A new page gets its line in the index.** While it is missing, or names another page, AutomCode tells the model.
- **New pages land where chats find them.** When a brain is off, the model says so now. Before, it could write the page into a new folder `brains` in your project. A new page next to `wiki` is refused too.
- **One card instead of two** when a model adds, changes or deletes a page.
- **Private notes from the start:** when you add a brain, AutomCode asks for the tag of the notes that must not leave your network. If your notes have one already, it is filled in, with the number of pages that stay in your network.
- **In Build the model reads the rules in `BRAIN.md`** before it writes a page. New brains have one more rule: what a model suggested is marked as a suggestion, not as your decision.
- **New brains have no `log.md` any more.** Models hardly ever wrote in it. If your brain has one, it stays. A model can write in it more often now, with a card of its own, because the rules in your `BRAIN.md` ask for it. If you don't need the log, take that sentence out there.

## 0.13.0
AutomCode knows the most common online APIs now, such as Claude, OpenAI and Gemini, and you can adapt it yourself when one of them changes. Newer Claude models answer again.

**Any API**
- **Add LLM Server has a list now:** choose Claude, OpenAI, Gemini, Mistral, OpenRouter, Microsoft Foundry, AWS Bedrock or one of six others, and AutomCode only asks for your key and the model. Any other address works as before ([how it works](GUIDE.md#online-apis)).
- **When a provider changes something, you can adapt AutomCode yourself.** All APIs are in one file, with their address and what their models want otherwise. **AutomCode: Edit API Templates** opens it, and a saved change counts from your next message. You can also replace the file with a newer one. When an API refuses a message, **Edit template** next to **Retry** opens it.
- **Manage LLMs starts with your servers.** Choose one to change its model or its key, to tick the models you want to see, or to remove it. Before, it was one long list of models.
- **APIs with hundreds of models** no longer fill the model list: it shows the ones you use, and one row opens the rest.
- **AutomCode finds more servers on your PC by itself:** vLLM, Jan and KoboldCpp too.
- **Newer Claude models answer now.** They refuse the temperature that AutomCode sends, and the chat showed "`temperature` is deprecated for this model". When a server refuses a setting, AutomCode now asks again without it, and leaves it out from then on.
- **When a server doesn't say what is wrong,** AutomCode asks once more with only what a request needs, and describes the tools in text. This way models can work whose API wants something special for tools.
- **The real sizes of online models:** the context comes from the server's model list, up to 128,000 tokens ([why not more](GUIDE.md#models)). Replies of Claude can be up to 16,000 tokens long. Before, they ended after 4,096.

## 0.12.0
You can show the model a screenshot now, or give it a PDF, a scan, an Office document or any other file with your message. The card of a command says what the command is for. And a diagnostic mode helps to find out why a chat went wrong.

**Screenshots and files in the chat**
- **Any file can go with a message.** Paste a screenshot with **Ctrl+V**, drag files from your file manager onto the chat, or click the paper clip in the text field ([how it works](GUIDE.md#attach-files)).
- **What a file holds decides what the model gets,** not its name: text as text, of a PDF or an Office file its text, and a picture as a picture, if the model sees pictures. When the model won't get what is in a file, a note above the text field says so before you send.
- **The model can look at them again,** also in later chats of the project: it knows the files by name and opens the one it needs. A picture that you paste belongs to its chat. The model can open the pictures in your project too.
- **The Focus view lists them** under **Attached files**. There you can open them, attach them again, or delete AutomCode's copy.
- **A card asks before a picture goes to a server outside your network,** because AutomCode can't mask a password in a picture.

**PDF and Office files**
- **The model reads the text of PDF, Word, Excel and PowerPoint files,** in your project and in second brains too. It knows on which page, slide or sheet something stands, so you can ask "What does page 47 say?", or for clause 4.2 of a contract ([what it gets](GUIDE.md#pdf-and-office-files)).
- **Hidden sheets, rows and columns** of a workbook are marked as hidden, so the model can tell them from what you see in Excel.
- **Long documents work too.** The model gets the start, searches the rest and reads on where it finds something.
- **AutomCode reads them on your PC,** without asking a model. The part that opens them has no network functions.
- **A file with a password can't be opened.** AutomCode says so before you send.
- The download grows from 0.3 to 1.2 MB, because it contains Mozilla's library for PDFs now, with what it takes to open the pictures in a scan. It is loaded only when a document is read.

**Scans**
- **The model reads scans too, if it sees pictures.** Before it answers, it writes down once what is on each page. The text is kept, so every chat of the project can read and search it, also with a model that sees no pictures ([how it works](GUIDE.md#scans)).
- **You don't have to wait for a long scan.** A row in the chat shows how far it is, and **Answer now** goes on with the pages that are read by then.
- **AutomCode checks what the model writes.** The model has to show that it has seen the page, and a part of each page is read twice. If the two texts don't fit together, the page counts as not read. Single mistakes still get through, so check what matters.
- **You can correct the text.** It is in a file that opens with a click.

**Auto and cards**
- **Switching Auto on also answers the card that is open,** if Auto needs no card for that step. Before, the card kept waiting, so Auto seemed not to work. Everything that asks in Auto still waits for you, such as `git push` or a script that changes something. The card waits too if you made the focus smaller while it was open.
- **The card of a command says what it is for,** in one plain sentence above the command. The cards of Diag's scripts show theirs more clearly. After your answer, a click on the row shows it again, and all of a long command. Before, the row had only its first 80 characters.
- **Diag asks less often in Auto.** Programs that only show something run without a card now, such as `ipconfig /all`, `whoami`, `netstat -ano`, `docker ps` and `nvidia-smi`, and so do more commands that only read, such as `Get-Command`, `Get-NetFirewallProfile` and `Get-Disk`. Before, each script with one of them asked. As a single command, Diag refused them ([what runs by itself](GUIDE.md#diag-find-problems)).

**Diagnostic mode**
- **Find out why a chat went wrong.** Switch on `automcode.diagnostics`, and AutomCode writes down what it does in each chat: what it decides and why, what it sends to the model, the raw reply, and why a card came. Each step names the place in AutomCode's code, so a chat that works on this code knows where to look ([how it works](GUIDE.md#diagnostic-mode)).
- **AutomCode: Report a Problem** hands it on, for the open chat and for earlier ones. When there is nothing to report, it offers to switch the mode on.
- **Notes that must not leave your network** stay out of it: from a chat with such a note, the file has only the steps.
- **All logs are in one folder now,** `cache/logs`. The problem log moves there by itself.

**Also**
- The package contains the licenses of the libraries in it, in `dist/licenses.txt`.
- A drop on the text in the empty Focus view counts now. Before, VS Code took drops only in the space below it.
- **Add to Chat**, **+** and a drop on the Focus view put a picture, a PDF or any other file that isn't plain text into your next message. Before, they pinned it, and the model learned nothing from it.
- Text files in UTF-16 and from older Windows programs can be read now. Before, the model couldn't open the first, and got the second without their umlauts.
- The model can search a single file of up to 20 MB, instead of 1 MB.
- The trash can in the chat history also deletes the pictures that you pasted into the chat, and its file from the diagnostic mode.
- Some models, such as Mistral's, can refuse a message that comes right behind the result of a tool, as after **Stop** or a rejected change. AutomCode puts a short "OK." in between now.
- The context line counts tables and numbers in your messages more exactly.
- A long message no longer fails because pinned files, `AUTOMCODE.md` and second brains take up the room: the model gets less of them then. Before, the server refused such a message, and each click on **Retry** made AutomCode count with a smaller context for the rest of the chat.
- After a message that was too long for the model, the next one is answered. Before, it failed too, even a short one, because the long one went along with it. Now the long one becomes a summary, like older turns. The same goes for a turn in which the model wrote more into files than fits.
- Compacting also works in a chat full of logs and tables. Before, the text for the summary could be too long itself, and the chat said "Couldn't compact the context".
- Right after compacting, the model still gets the skill that your message calls, and the names of the files that you attached before.
- The context line shows the right size as soon as a server has refused a message as too long. Before, it showed the old one until the next reply.
- The end of a chat stays in view when the text field gets taller, with pins, files or a long text. Before, the last lines slid out of view.
- Two windows of VS Code that start together no longer get in each other's way when AutomCode deletes old files. Before, one of them could give up and note a problem.

## 0.11.0
A reply can suggest the next step now, and one key puts it into the text field. And a second brain can be on your NAS.

**The next step**
- **It stands in gray in the empty text field** when something clearly follows from a reply, such as the fix for a bug it found. **Tab**, or a click on the small button next to it, puts it into the field. You can change it there, and **Enter** sends it. A step that changes something starts with `/build`, so it goes to Build, with the same cards as any other message. AutomCode never sends it by itself ([how it works](GUIDE.md#the-next-step)).
- It takes no further request, because the model writes the step at the end of its reply. When nothing clearly follows, there is none. After a plan, **Build this plan** stays the next step.
- `automcode.suggestNextStep` switches it off.

**Second brains in your network**
- **A second brain can be on a NAS or another server,** such as `\\nas\notes\homelab`. On Windows, VS Code blocks the files on a server until you allow it, so adding such a brain ended with "UNC host '…' access is not allowed". Now AutomCode asks you once for each server and then goes on, without a restart ([how it works](GUIDE.md#second-brains)).
- **A server that is off holds up a message for about three seconds,** and then the chat goes on without that brain. Before, it could take half a minute.
- If a brain can't be created or used, the reason is in the **AutomCode** output channel too.
- The line in the chat about a brain that isn't used shows its path as it is, and a long path wraps. Before, every backslash was doubled.
- A click on a file whose server is off says that it can't be reached. Before, it said that the file doesn't exist any more.
- If VS Code blocks the server of your skills folder, `/skills` and the model say so, and which setting allows it.

**Also**
- The README is shorter and has a new order, with a picture of the next step. The details that left it are in the guide, and how to work on AutomCode itself is in [DEVELOPMENT.md](DEVELOPMENT.md).

## 0.10.0
The model knows where your skills are now, and AutomCode notes its own problems in a file that you can hand on to its developer.

- **The model knows where your skills are.** Every chat is told which folders AutomCode reads skills from, how many in each can be used, and that `automcode.skills.folder` names the second one. Before, after you had moved your skills, the model searched the disk and said that only AutomCode's own folder counts. It still hears the name of a skill only once you call it. A folder on a network share that can't be reached holds up a message for a second at most, unless the chat uses a skill.
- The model can write a path in your profile with `~`, such as `~/notes/a.md`. Outside the focus it asks first, as before.
- **AutomCode notes its own problems in a file, for its developer.** When something breaks inside AutomCode, the file gets the place in its code, the kind of error, the versions and the time. Nothing from your chats and files goes in there, no model name and no address. **AutomCode: Report a Problem** opens the file, so that you can read all of it first. Then you can copy it into a new issue on GitHub, or send the file yourself. AutomCode never sends it ([how it works](GUIDE.md#report-a-problem)).
- **You choose how long AutomCode keeps that file, Diag's scripts and the copies for Undo.** Set `automcode.cache.keep` to a number of days, weeks or months, such as `10D`, `2W` or `3M`. Each time AutomCode starts, it deletes what is older. Without the setting, that is two weeks for everything; the scripts had one week before. Chats, transcripts and handoffs stay until you delete them.
- When a reply ends with "Something went wrong", the chat says how to report it.
- The package is about 80 KB larger, mostly because its code isn't minified any more: so an entry can name the function and the line.

## 0.9.1
Only what the Marketplace says about AutomCode has changed, so that a search for second brains finds it.

- The description names the second brains, and AutomCode has the tags "second brain", "obsidian" and "notes" too.

## 0.9.0
Every chat can look things up in your own notes now. You connect them as second brains, one folder for each topic ([how it works](README.md#second-brains)).

**Second brains**
- **`/brains` connects folders with your own notes.** AutomCode creates a basic structure in a new one, and changes no file that is there. The pages are Markdown files, for VS Code, Obsidian or any other editor. A click switches a brain on or off.
- **Every chat looks into the brains that are on.** The model knows their topics. AutomCode finds the pages that share words with your message, without an extra request, and shows you which ones. The model reads the pages it needs without a card. A change in a brain asks, in Auto too, unless its folder is open or pinned.
- **Private notes stay in your network.** Name a tag in `BRAIN.md`, such as `local-only: private`. Notes with this tag never go to a server outside your network, and a card asks before a chat that has read some goes to one.
- **Ask and Plan work without an open folder** while a brain is on.

**Also**
- **An opened chat keeps all it knows.** If you opened an earlier chat while AutomCode was compacting the context of another one, the model could lose older tool results of the chat you opened.
- **Stop during an automatic compaction** leaves the context as it was, as the chat says. Before, older tool results could be shortened anyway.
- A chat that you left with **New chat** in the middle of a compaction or of `/remember` now says how that ended when you open it again.
- The README has a section for second brains, with a picture.

## 0.8.1
Only texts have changed.

- The menu behind `/` says that Diag also finds problems on another computer.
- The README says more exactly what waits for your OK, how long changes can be undone, and which models have been tried.

## 0.8.0
Diag finds out which system it is on before it runs anything, and examines other computers too. Earlier chats can be opened again, `/remember` keeps the project's notes up to date, and with several folders open, the chat works in the ones you pinned.

**Chats and notes**
- **Chat history.** The clock next to **New chat** lists the project's earlier chats, also after a restart of VS Code. Click one to go on with it: the conversation, what the model knew, the pins and **Undo** are back, and its transcript goes on. The trash can deletes a chat. Chats from before this version are only there as transcripts.
- **`/remember`** adds a note to the project's `AUTOMCODE.md`, which the model gets with every message. If the file has older notes, the model compares them with the new one, and a card shows each that says the opposite, is out of date or says the same: **Replace**, **Keep both** or **Cancel**. In Auto, a single older note is replaced without a card, and the chat says which one. The chat also lists notes that name files which are gone.

**Several folders open**
- **With several folders open, the chat works in the ones you pinned.** Before, paths, commands and the project's notes always belonged to the first folder. With another one pinned, AutomCode looked for your files in the wrong project, asked for access to it, and could change a file of the same name there. Now:
  - Paths and commands start in the project you pinned. The model is told where it works, also after you change the text of a mode.
  - You can pin several projects, or a folder from outside the workspace. Paths then start with the folder's name, such as `web/src/app.ts`, and a path that fits two projects is an error, not a guess.
  - The card for something outside the focus shows the full path and where the chat works, and it can pin the whole folder. **Deny** keeps the model out of that folder until your next message. Until then, Diag's scripts ask in Auto too. There is no card any more for a file that doesn't exist.
  - Commands in a folder outside the workspace always ask, even in Auto.
- **A pinned file is context, not a limit.** The model gets its text and works in the whole project. Only pinned folders narrow the focus. In Auto, AutomCode can therefore also change other files of that project without a card.

**Diag**
- **Diag looks where it is first.** Before its first answer in a chat it finds out the system, its version, the shell and your rights. With your question, the model gets commands that fit, one for each kind of task, for Windows, macOS or Linux. You can change them in the file of the mode: `/skills`, then `diag`.
- **Diag on other computers.** Name one in your question, and Diag examines it over SSH or PowerShell remoting, with your own login. A card asks before it connects, and every script there asks, in Auto too.
- **Names are looked up.** A command, a parameter or a property that doesn't exist, such as `Get-WinService`, goes back to the model with the names that do exist, before you get a card. So does a variable that nothing sets. PowerShell shows such a property as empty, so the model used to try again and again.
- **Diag's answers are easier to read:** first the result, then a short table, the cause and the fix. `/windows-service-check` looks at all services when you name none, and takes the meaning of an exit code from Windows, so the model doesn't make one up.
- **Fewer detours.** When the model sends a pipe as a single command, Diag runs it like a script instead of refusing it, if it only reads. Outside the focus it asks first, in Auto too. A model that reads the same parts of a long output in turns gets a hint to search instead, and one that goes on after checks that found nothing, or after three checks, is asked for its answer. An empty reply gets one reminder.
- **Room for the answer.** With a small context, the output of a script could fill it, and nothing was left for the reply. AutomCode now counts numbers and signs by the room they take, shortens the errors of PowerShell to the message and its line, and cuts the longest output first.

**Also**
- **A call that was cut off no longer ends the chat.** With LM Studio, a tool call that hit the output limit was followed by "The server answered 500", and Retry failed too. The chat now goes on, and the model is told how to make that call shorter. A script that lists values without end is stopped after seconds, not minutes.
- The title of a step in the chat is whole when there is room for it. It used to lose its last word as soon as the text next to it was cut.
- The README has a new structure, with everything about skills in one place, and a new picture. It and the guide show how to install AutomCode from the Marketplace.

## 0.7.0
Diag examines this PC by itself, modes and skills are in one `/` menu, a model can be assigned to a mode or hidden, and everything AutomCode writes for itself is in one folder.

**Diag on this PC**
- **Diag runs its checks itself.** It writes a script, the card shows all of it with what a check found, and **Run** runs it on this PC. Diag then answers from the output or writes the next script. Nothing has to be copied and pasted, and it works without an open folder too.
- **In Auto,** a script that only reads runs without a card. PowerShell's own parser takes the script apart, and every part has to be on a fixed list of harmless commands. Everything else asks. The check can miss something; with `automcode.auto.scope` set to `edits`, every script asks.
- **Scripts and their output** are kept in a folder of the chat, in AutomCode's `cache`, with secrets in the output masked. Diag reads them without asking. They are deleted after seven days.
- **More single commands** that only read, such as `Get-Service`, `Get-Process` and `Get-WinEvent`, and only for this PC. For another computer, Diag still writes a script that you run there.
- Many local models write a script into their answer instead of calling the tool. Such a script gets the same check and the same card.

**Models and servers**
- **AutomCode: Assign Models to Modes** sets the default model, one for each mode, and one for summaries, without `settings.json`.
- **AutomCode: Manage LLMs** hides models you don't use (`automcode.hiddenModels`) and takes servers off your list. When a mode uses what goes, it asks for a replacement first. Nothing is deleted on the server.
- Both are also in the list that opens when you click the model in the chat's header.

**Modes and skills**
- **Modes with `/`.** `/ask`, `/plan`, `/build` and `/diag` choose the mode, and a text behind the name is sent in it: `/plan add a login`. The buttons in the footer stay and do the same. Each mode keeps the model that is assigned to it.
- **Skills with `/`.** Typing `/` lists them below the modes and commands, and `/my-skill` uses that skill for the message.
- **No automatic skills any more.** Only `/name` uses a skill. The `@` button, the Skills switch, skills that stay for a whole chat, and the extra request that let the AI pick are gone. Files are pinned as before.
- **Default skills.** `/windows-service-check` works right after the installation, without a setting. Your own skills go into the same folder, and `automcode.skills.folder` can name a second one.
- **Everything can be read and changed.** `/skills` lists the modes and skills, and a click on a name opens its `SKILL.md`. For a mode, that is what the model is told in it. What a mode may do is not in the file and can't be changed there. An update renews the files you didn't change.
- The names of the modes are taken: in a second folder, a skill called `ask`, `plan`, `build` or `diag` is skipped, and `/skills` says so.
- The chat says what is wrong with a skills folder: not set, not found, not readable, or without a usable skill. A `SKILL.md` may have comments behind its values.

**One folder**
- Skills, transcripts, handoffs, Diag's scripts and the copies for Undo are in `%LOCALAPPDATA%\.automcode` (macOS and Linux: `~/.local/share/.automcode`): `skills` for all projects, `projects` with a folder for each project, and `cache` for what you can delete at any time. None of it goes into a project, the temp folder or VS Code's storage any more.
- **Transcripts from before** stay in `.automcode/` in the project. AutomCode doesn't look there any more.
- In Auto, a change in AutomCode's own folder always asks. Its copies for Undo count as files that may hold secrets.

**Commands in Build on Windows**
- **No lost output.** A short table at the end of a command, such as `Get-Service Spooler | Select-Object Status, StartType`, came back as "(no output)". Now it is printed.
- **Errors are text** and stand where they happened. Before, they came as XML after everything else.
- **Wide tables keep their columns.** PowerShell left out what came after the 120th character; now there is room for 400. The padding this adds is taken out before the model gets the output. A table that a command writes to a file with `>` gets longer lines too.
- Exit codes are the same as before.

**Also**
- A new icon, white on `#524932`.
- The README shows how to set up each feature and how to build a skill, with an example in [examples/skills](examples/skills/windows-service-check/SKILL.md).
- PowerShell is started by its full path, so a `powershell.exe` in a project folder can't take its place.
- VS Code's log no longer warns about `files.exclude`.
- `npm run smoke` tries AutomCode with a model on your own server.

## 0.6.1
A review of the whole project: fixes only, no new features.

**Privacy and safety**
- **Passwords with special characters.** A password with a quote, a bracket, `;`, `,` or `#` in it was masked only in part or not at all, also in a `.env` file. It is masked whole now. So are `KEY=value` inside a line (`docker run -e DB_PASSWORD=…`), JSON inside a JSON string, a private key whose start or end is cut off, and the live output of a running command.
- **Code stays readable.** Lines such as `this.password = password;` or `if (user.password === password)` reached the model masked, so it couldn't edit them. A line that only names a secret is no longer masked.
- **A file that changed while its card was open** isn't written over; the model reads it again. Nothing is written after Stop, and Undo of a delete brings the file back as it was when it was deleted.
- **Commands in Auto:** options can't hide a denied command. If you list all of `git` as safe, `git -C . push` and `git -c …` ask now.
- **Network:** `host:80` in `automcode.network.allowedHosts` allows only port 80; before, it allowed every port. A redirect from https back to http is refused.

**Chat**
- **New chat during a reply** ends that reply. Nothing of it reaches the new chat, and its transcript says that it was stopped. New chat also clears the skills picked with `@`.
- **Stop** also works while AutomCode looks for a server, and between two steps.
- Two messages sent at once, a double click on Undo and quick changes of the model no longer get in each other's way.
- Failed calls in one reply count as one try, so AutomCode pauses later. A reply that only offers work, or waits for your OK, no longer gets "Go ahead".
- A newer plan closes the card of the older one, and **Keep planning** works while a reply runs.
- The model keeps the full tool output of your last three requests. Before, AutomCode's own notes counted as requests, so it was shortened too early.

**Servers and models**
- A model picked for a chat or a mode is saved where it counts. When the workspace had its own value, the choice had no effect before.
- **Add LLM Server** keeps the API key you typed also with **Add Anyway**, and leaves nothing behind when you press Esc.
- **Find LLM Server**, and a server that comes back, learn again which models take tools and how much context they have.
- A server that stays silent for five minutes gets a message that says so: `automcode.timeoutSec` can't go beyond that.
- Anthropic-style servers: tokens from the prompt cache count in the context line.

**Files, search and links**
- A file with mixed line endings keeps them, and a file that isn't valid UTF-8 is refused instead of damaged.
- A search says what it left out: more hits, large files, and what it had no time for.
- The nearest `.gitignore` decides, as in git. A file called `build` is listed, and so is an ignored folder that you pin or name.
- The `@` picker says when a folder has more than 5,000 entries, and Esc ends its search.
- Web pages in other character sets are read correctly, and links to two parts of one page are one link.
- A very long line, or many brackets after a link, no longer blocks the chat.

**Skills**
- `automcode.skills.folder` can start with `~`, as the guide says. A value in the frontmatter can go on over several lines.
- When Skills are on and no skill can be used, the chat says why. The output log names every folder that can't be used.

**Documents and tests**
- [ARCHITECTURE.md](ARCHITECTURE.md), the guide and the README match the code again.
- The extension's own commands, settings and pickers are tested too, with a stand-in for VS Code.

## 0.6.0
Skills, every model gets the tools, small contexts, and a security review.
- **New extension ID:** `visualgate.automcode` (it was `kjabbes.automcode`). VS Code sees it as a new extension, so uninstall the old one first, then set your API keys again. Your `automcode.*` settings stay.
- **Skills (Agent Skills, SKILL.md):** one folder per skill, set in `automcode.skills.folder`. A Skills switch in the chat (off by default; turning it on asks for the folder when none is set) adds the skills that fit each message: an AI step picks them, and a skill picked with `@` is added to every message of the chat. The AI step reads loose replies from small models, asks at temperature 0 with a short cap, and runs only while a skill is left to pick. New tool `read_skill` reads a skill or any file of its folder, except files that may hold secrets; it is offered only while the chat has skills. Skill text and descriptions are masked like any other file.
- **Every model gets the tools.** A model without native tool calls always uses the text format; `automcode.agent.textToolFallback` is gone. The parser reads `tool` and `json` blocks, `<tool_call>` tags and plain JSON, and a call shows as its tool row.
- **More servers work:** chat templates without a system role, replies that come in one piece, reasoning in its own field, errors sent with HTTP 200, llama-server's `n_ctx` and LM Studio's loaded context, Ollama names without `:latest`, and Add LLM Server for `/v1/messages` URLs.
- **Small contexts:** pinned files, `AUTOMCODE.md` and links share a quarter of the context; skills get their own shares. `read_file` stops where the budget ends and says where to read on, command output keeps its end, and any longer result is cut. A server that refuses a prompt as too long teaches AutomCode its context size, which then compacts and asks once more. In one long request, older tool results shrink to one line.
- **Output limit:** a tool call cut off at the server's output limit isn't run; the model is told to write large files in parts.
- **Build:** a reply that only shows code, with no tool run, gets one nudge to apply it.
- **Auto** is a circled A (Ⓐ) next to Send: muted for Manual, the accent colour for Auto.
- **Transcripts:** a new `.automcode/` folder gets its own `.gitignore`, so the `.gitignore` card is gone. Open code blocks are closed by their own kind of fence, in user messages and handoffs too.
- **Redirects:** every request follows redirects only on the host it was sent to.
- **Summaries** use the server entry's temperature.
- **Host environment:** the OS, the shell and the common tools found on PATH go into the system prompt, names only.
- **Commands in Auto:** a character outside plain ASCII asks, because PowerShell reads curly quotes and dashes as quotes and parameters. Parentheses and commas count as shell syntax, so `dir (rm …)` asks. `--output` and `git -O` ask. `node --version --run x` asks: a version check takes no other argument. A bare file name outside a narrower focus asks, as a link does.
- **Build and test commands** (`npm test`, `npm run build`, `dotnet test`, `npx tsc --noEmit`) are no longer in the default Auto list: they run the project's own code. List them in `automcode.auto.safeCommands` to let Auto run them.
- **Masking:** a key counts as secret when its name ends in a secret word, so `token_type` and `tokenizer` stay readable. JSON members, `DB_PASS`, indexed keys, `Authorization` schemes, `Bearer` tokens, secrets in a URL's query string, Stripe and npm tokens, PGP blocks and trailing comments are masked. Search matches the masked text, and a private key's body is masked in the hits.
- **Untrusted workspace:** no tool runs there, `read_link` included. Undo and pin sizing no longer touch the disk there.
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
