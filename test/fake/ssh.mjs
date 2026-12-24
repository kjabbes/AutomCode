// Stands in for ssh in the tests: the "other computer" is this PC, which starts the command the way an SSH
// server does. The folder in the first argument holds what the tests prepare, and calls.txt gets a line per call:
//
//   node ssh.mjs <folder> -T … -- <computer> <command>
//
//   win…     a Windows computer: cmd runs the command, and finds no sh
//   web…     a Linux computer: sh runs the command, with the programs in <folder>/linux first (mac…: <folder>/macos)
//   silent   never answers
//   a name with a file <folder>/<computer>.json: only prints. The file holds pairs of a pattern and an answer,
//            and every answer whose pattern is in the script is printed, so nothing of the script runs
//   others   fail with the message in <folder>/<computer>.txt and exit code 255, as ssh does
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [folder, ...args] = process.argv.slice(2);
const at = args.indexOf('--');
const [target, command, ...rest] = args.slice(at + 1);
appendFileSync(path.join(folder, 'calls.txt'), `${JSON.stringify({ options: args.slice(0, at), target, command: command.split(' ')[0], rest })}\n`);

const host = target.replace(/^ssh:\/\//, '').replace(/^.*@/, '').replace(/:\d+$/, '');
const answers = path.join(folder, `${host}.json`);
const end = (child) => child.on('close', (code) => process.exit(code ?? 1));
if (existsSync(answers)) {
  const script = readFileSync(0, 'utf8');
  const fitting = JSON.parse(readFileSync(answers, 'utf8')).filter(([pattern]) => new RegExp(pattern).test(script));
  process.stdout.write(fitting.map(([, answer]) => `${answer}\n`).join(''));
} else if (host.startsWith('win')) {
  const system = `${process.env.SystemRoot}\\System32`;
  const env = { ...process.env, PATH: `${system};${system}\\WindowsPowerShell\\v1.0`, Path: undefined };
  end(spawn(`${system}\\cmd.exe`, ['/d', '/s', '/c', `"${command}"`], { stdio: 'inherit', windowsVerbatimArguments: true, env }));
} else if (/^(?:web|mac)/.test(host)) {
  const bin = path.join(folder, host.startsWith('mac') ? 'macos' : 'linux');
  const env = { ...process.env, PATH: bin + path.delimiter + (process.env.PATH ?? process.env.Path), Path: undefined };
  end(spawn(readFileSync(path.join(folder, 'sh.txt'), 'utf8'), ['-c', command], { stdio: 'inherit', env }));
} else if (host === 'silent') {
  setInterval(() => undefined, 1000);
} else {
  const file = path.join(folder, `${host}.txt`);
  process.stderr.write(existsSync(file) ? readFileSync(file, 'utf8') : `ssh: Could not resolve hostname ${host}: No such host is known.\r\n`);
  process.exitCode = 255;
}
