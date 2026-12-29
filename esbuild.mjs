// Builds the extension (dist/extension.js), the thread that reads documents (dist/documents.js), the webview
// (dist/webview.js, dist/webview.css) or, with --tests, the unit tests (out/test/*.test.mjs) with that thread and the page.
import * as esbuild from 'esbuild';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const tests = process.argv.includes('--tests');

/** Prints the lines the VS Code watch task waits for (see .vscode/tasks.json). */
const watchLog = {
  name: 'watch-log',
  setup(build) {
    build.onStart(() => console.log('[watch] build started'));
    build.onEnd((result) => {
      for (const e of result.errors) {
        console.error(`✘ [ERROR] ${e.text}`);
        if (e.location) console.error(`    ${e.location.file}:${e.location.line}:${e.location.column}:`);
      }
      console.log('[watch] build finished');
    });
  },
};

// the JavaScript isn't minified, not even for the package: the problem log names its functions and lines (src/problems.ts)
const common = {
  bundle: true,
  sourcemap: !production,
  logLevel: watch ? 'silent' : 'warning',
  plugins: watch ? [watchLog] : [],
};

/** Loaded only when a document is read: the library for PDFs in it is larger than all the rest. */
const documents = (outfile) => ({
  ...common,
  entryPoints: ['src/documents/worker.ts'],
  outfile,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
});

const forBrowser = { ...common, format: 'iife', platform: 'browser', target: 'es2022' };
/** The chat page. */
const page = (dir) => [
  { ...forBrowser, entryPoints: ['webview/main.ts'], outfile: `${dir}/webview.js` },
  { ...common, entryPoints: ['webview/styles/index.css'], outfile: `${dir}/webview.css`, minify: production },
];

/** The licenses of the libraries that end up in the files above. unpdf has a folder with those of its own parts, such as PDF.js. */
function licenses() {
  return Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies).flatMap((name) => {
    const found = [name, `${name}/dist/licenses`].flatMap((dir) => {
      const all = existsSync(`node_modules/${dir}`) ? readdirSync(`node_modules/${dir}`) : [];
      return all.filter((f) => /^licen[cs]e/i.test(f)).map((f) => `${dir}/${f}`);
    });
    if (found.length === 0) throw new Error(`${name} has no license file.`);
    return found.map((f) => `===== ${f} =====\n\n${readFileSync(`node_modules/${f}`, 'utf8').trim()}\n`);
  }).join('\n');
}

const targets = tests
  ? [
      documents('out/test/documents.js'),
      ...page('out/test/page'),
      { ...forBrowser, entryPoints: ['test/chat-page.ts'], outfile: 'out/test/page/chat-page.js' },
      {
        ...common,
        entryPoints: readdirSync('test')
          .filter((f) => f.endsWith('.test.ts'))
          .map((f) => `test/${f}`),
        outdir: 'out/test',
        outExtension: { '.js': '.mjs' },
        format: 'esm',
        platform: 'node',
        target: 'node20',
        // VS Code provides this module only inside the editor
        alias: { vscode: './test/fake/vscode.ts' },
        sourcemap: 'inline',
      },
    ]
  : [
      {
        ...common,
        entryPoints: ['src/extension.ts'],
        outfile: 'dist/extension.js',
        format: 'cjs',
        platform: 'node',
        target: 'node20',
        external: ['vscode'],
      },
      documents('dist/documents.js'),
      ...page('dist'),
    ];

if (watch) {
  for (const t of targets) {
    const ctx = await esbuild.context(t);
    await ctx.watch();
  }
} else {
  await Promise.all(targets.map((t) => esbuild.build(t)));
  if (!tests) writeFileSync('dist/licenses.txt', licenses());
}
