// Builds the extension (dist/extension.js), the webview (dist/webview.js, dist/webview.css)
// or, with --tests, the unit tests (out/test/*.test.mjs).
import * as esbuild from 'esbuild';
import { readdirSync } from 'node:fs';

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

const targets = tests
  ? [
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
      {
        ...common,
        entryPoints: ['webview/main.ts'],
        outfile: 'dist/webview.js',
        format: 'iife',
        platform: 'browser',
        target: 'es2022',
      },
      {
        ...common,
        entryPoints: ['webview/styles/index.css'],
        outfile: 'dist/webview.css',
        minify: production,
      },
    ];

if (watch) {
  for (const t of targets) {
    const ctx = await esbuild.context(t);
    await ctx.watch();
  }
} else {
  await Promise.all(targets.map((t) => esbuild.build(t)));
}
