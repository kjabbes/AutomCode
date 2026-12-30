import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { Marked } from 'marked';
import { escapeHtml } from './dom';

const LANGUAGES = { bash, csharp, css, diff, go, java, javascript, json, markdown, powershell, python, rust, sql, typescript, xml, yaml };
for (const [name, lang] of Object.entries(LANGUAGES)) hljs.registerLanguage(name, lang);

const marked = new Marked({ gfm: true, breaks: false });

marked.use({
  renderer: {
    // Raw HTML from the model is shown as text, never rendered.
    html({ text }) {
      return escapeHtml(text);
    },
    code({ text, lang }) {
      const language = (lang ?? '').trim().split(/\s+/)[0].toLowerCase();
      // the colours of a very long word, such as a picture as Base64, take seconds
      const known = language !== '' && hljs.getLanguage(language) !== undefined && !/(?<!\S)\S{2000}/.test(text);
      const body = known ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text);
      return (
        `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(language || 'text')}</span>` +
        `<button class="code-copy" type="button" aria-label="Copy code">Copy</button></div>` +
        `<pre><code class="hljs">${body}</code></pre></div>`
      );
    },
    // Links open only through the extension, after the user confirms.
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      return `<a class="link" href="#" data-href="${escapeHtml(href)}" title="${escapeHtml(title ?? href)}">${text}</a>`;
    },
    // No remote images: show what it would have been.
    image({ href, text }) {
      return `<span class="img-placeholder" title="${escapeHtml(href)}">[image: ${escapeHtml(text || href)}]</span>`;
    },
  },
});

export function renderMarkdown(source: string): string {
  try {
    return marked.parse(source, { async: false });
  } catch {
    // Thousands of lists or quotes in each other are too deep for marked. A small model that repeats itself writes them, as in
    // "- - - -". Without this, a chat that is opened again would end in front of such a reply. The text stands there as it is.
    return `<p>${escapeHtml(source).replaceAll('\n', '<br>')}</p>`;
  }
}
