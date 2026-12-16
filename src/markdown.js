import path from "node:path";
import { marked, Renderer } from "marked";
import hljs from "highlight.js";

export const isMarkdown = (file) => /\.(md|markdown)$/i.test(file);

/**
 * Readable defaults for rendered Markdown. This HTML is a viewing surface
 * only — it is never written back to disk, so the styling can be opinionated.
 */
const STYLE = `
  * { box-sizing: border-box; }
  body {
    margin: 0; background: #fdfcfa; color: #1b1a16;
    font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  main { max-width: 72ch; margin: 0 auto; padding: 48px 28px 96px; }
  h1, h2, h3, h4 { line-height: 1.25; margin: 1.6em 0 .5em; }
  h1 { font-size: 2em; margin-top: .4em; }
  h2 { font-size: 1.45em; border-bottom: 1px solid #eceae3; padding-bottom: .25em; }
  h3 { font-size: 1.15em; }
  p, ul, ol { margin: .75em 0; }
  li { margin: .3em 0; }
  a { color: #295fcc; }
  code {
    background: #f2f0ea; border-radius: 4px; padding: .12em .35em;
    font: .88em/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  pre {
    background: #f2f0ea; border-radius: 8px; padding: 14px 16px; overflow-x: auto;
    font: .88em/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  pre code { font: inherit; background: none; padding: 0; display: inline-block; min-width: 100%; }
  /* Prose stays at a readable 72ch; code breaks out to ~180 columns, centered,
     and never wider than the viewport. Narrow windows fall back to 100%. */
  main > pre {
    --wide: max(100%, min(180ch + 34px, 100vw - 48px));
    width: var(--wide); margin-left: calc(50% - var(--wide) / 2);
  }
  pre.diff { background: #fff; border: 1px solid #e4e2db; padding: 8px 0; }
  .dl { display: inline-block; width: 100%; vertical-align: top; padding: 0 16px; }
  .dl-sign { display: inline-block; width: 1.4ch; color: #8c8a84; }
  .dl-add { background: #e6ffec; }
  .dl-add .dl-sign { color: #1a7f37; }
  .dl-del { background: #ffebe9; }
  .dl-del .dl-sign { color: #cf222e; }
  .dl-hunk { background: #ddf4ff; color: #57606a; }
  .dl-meta { color: #57606a; font-weight: 600; }
  /* Token colors: GitHub light, from highlight.js's github.css (BSD-3-Clause). */
  .hljs-doctag, .hljs-keyword, .hljs-meta .hljs-keyword, .hljs-template-tag,
  .hljs-template-variable, .hljs-type, .hljs-variable.language_ { color: #cf222e; }
  .hljs-title, .hljs-title.class_, .hljs-title.class_.inherited__, .hljs-title.function_ { color: #8250df; }
  .hljs-attr, .hljs-attribute, .hljs-literal, .hljs-meta, .hljs-number, .hljs-operator,
  .hljs-variable, .hljs-selector-attr, .hljs-selector-class, .hljs-selector-id { color: #0550ae; }
  .hljs-regexp, .hljs-string, .hljs-meta .hljs-string { color: #0a3069; }
  .hljs-built_in, .hljs-symbol { color: #953800; }
  .hljs-comment, .hljs-code, .hljs-formula { color: #6e7781; }
  .hljs-name, .hljs-quote, .hljs-selector-tag, .hljs-selector-pseudo { color: #116329; }
  .hljs-section { color: #0550ae; font-weight: 600; }
  .hljs-bullet { color: #953800; }
  .hljs-emphasis { font-style: italic; }
  .hljs-strong { font-weight: 600; }
  blockquote { margin: 1em 0; padding: .1em 1em; border-left: 3px solid #d8d5cb; color: #6b6862; }
  table { border-collapse: collapse; margin: 1em 0; width: 100%; }
  th, td { border: 1px solid #e4e2db; padding: 7px 11px; text-align: left; }
  th { background: #f7f5f0; }
  img { max-width: 100%; height: auto; }
  hr { border: none; border-top: 1px solid #eceae3; margin: 2.2em 0; }
  .diagram { margin: 1em 0; }
  .diagram pre.mermaid { background: none; padding: 0; text-align: center; }
  .diagram pre.mermaid svg { max-width: 100%; height: auto; }
`;

/**
 * Mermaid renders in the browser from a pinned CDN build, loaded only when a
 * page has a diagram. It is not bundled: the library and its dependencies
 * are 80 MB installed, which every `npx` user would pay for on first run.
 * Offline, or if the load fails, the fence stays a readable code block.
 */
export const MERMAID_VERSION = "11.17.2";
const MERMAID_SRC = `https://cdn.jsdelivr.net/npm/mermaid@${MERMAID_VERSION}/dist/mermaid.esm.min.mjs`;
const MERMAID_LOADER = `<script type="module" data-eh-diagram>
import(${JSON.stringify(MERMAID_SRC)}).then(({ default: mermaid }) => {
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
  return mermaid.run({ nodes: document.querySelectorAll("pre.mermaid") });
}).catch(() => {});
</script>`;

const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

function safeUrl(value, { image = false } = {}) {
  const url = String(value || "").trim();
  const probe = url.replace(/[\u0000-\u0020\u007f]+/g, "");
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(probe);
  if (!match) return url;
  const scheme = match[1].toLowerCase();
  if (scheme === "http" || scheme === "https") return url;
  if (!image && scheme === "mailto") return url;
  if (image && /^data:image\/(?:avif|gif|jpe?g|png|webp);base64,/i.test(probe)) return url;
  return null;
}

// Markdown can contain arbitrary HTML. Show that source as text so event
// handlers, embeds, SVG, and future browser features can never become active.
const INERT_RENDERER = new Renderer();
INERT_RENDERER.html = ({ text }) => escapeHtml(text);
INERT_RENDERER.link = function (token) {
  const href = safeUrl(token.href);
  if (!href) return this.parser.parseInline(token.tokens);
  return Renderer.prototype.link.call(this, { ...token, href });
};
INERT_RENDERER.image = function (token) {
  const href = safeUrl(token.href, { image: true });
  if (!href) return escapeHtml(token.text || "");
  return Renderer.prototype.image.call(this, { ...token, href });
};
// A ```mermaid fence becomes a diagram. The source stays in the element as
// text, which is what Mermaid reads and what the review falls back to.
// Every other fence is highlighted here, on the server, so the page is final
// before the review layer attaches: anchoring sees the same text it always did.
INERT_RENDERER.code = function (token) {
  const info = String(token.lang || "").trim().toLowerCase();
  const lang = info.split(/\s+/)[0];
  if (lang === "mermaid") {
    return `<div class="diagram" data-block="Diagram"><pre class="mermaid">${escapeHtml(token.text)}</pre></div>\n`;
  }
  const diff = /^(diff|patch)(?:$|[-:\s]+(\S+))/.exec(info);
  if (diff) {
    const language = knownLanguage(diff[2]) || languageFromPaths(token.pathHints || []);
    return renderDiff(token.text, language);
  }
  const language = PLAIN.has(lang) ? null : knownLanguage(lang);
  const body = language ? highlight(token.text, language) : escapeHtml(token.text);
  const cls = lang ? ` class="language-${escapeHtml(lang).replace(/"/g, "&quot;")}"` : "";
  return `<pre><code${cls}>${body}\n</code></pre>\n`;
};

// Prose-like fences read better uncolored; Markdown highlighting is mostly noise.
const PLAIN = new Set(["", "text", "txt", "plain", "plaintext", "markdown", "md", "output", "console"]);

const knownLanguage = (name) => (name && hljs.getLanguage(name) ? name : null);

// Highlight spans are presentation only. The tag lets the SDK unwrap them, so
// an edit's HTML carries the code, not a token soup.
const HL_ATTR = "data-eh-hl";
const highlight = (code, language) =>
  hljs.highlight(code, { language, ignoreIllegals: true }).value.replace(/<span /g, `<span ${HL_ATTR} `);

/** The language of the last file path named in `text` (`src/a.ts` → ts). */
function languageFromPath(text) {
  let found = null;
  for (const m of String(text || "").matchAll(/[\w-]\.([A-Za-z][A-Za-z0-9+]*)(?![\w.])/g)) {
    if (knownLanguage(m[1].toLowerCase())) found = m[1].toLowerCase();
  }
  return found;
}

const languageFromPaths = (hints) => {
  for (const hint of hints) {
    const found = languageFromPath(hint);
    if (found) return found;
  }
  return null;
};

/**
 * Split highlighted HTML into per-line fragments, closing spans at each line
 * end and reopening them on the next, so multi-line tokens (block comments,
 * template strings) stay colored line by line.
 */
function splitHighlightedLines(html) {
  const lines = [];
  const open = [];
  let line = "";
  for (const m of html.matchAll(/(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g)) {
    if (m[1]) {
      open.push(m[1]);
      line += m[1];
    } else if (m[2]) {
      open.pop();
      line += m[2];
    } else if (m[3]) {
      lines.push(line + "</span>".repeat(open.length));
      line = open.join("");
    } else {
      line += m[4];
    }
  }
  lines.push(line);
  return lines;
}

const highlightLines = (codes, language) =>
  language ? splitHighlightedLines(highlight(codes.join("\n"), language)) : codes.map(escapeHtml);

/**
 * A unified diff with GitHub-style line colors, and language colors inside the
 * lines when the language is known. Each hunk's old and new sides are
 * highlighted as whole runs so a token spanning lines keeps its color.
 * The element's text is exactly the fence source, sign column included.
 * Each line's newline sits between the line spans, not inside them: under
 * `white-space: pre` that newline is what stacks the inline-block lines.
 */
function renderDiff(text, fallbackLanguage) {
  const lines = String(text).replace(/\n$/, "").split("\n");
  let language = fallbackLanguage;
  let inHeader = /^(diff |--- |\+\+\+ )/.test(lines[0] || "");
  let run = [];
  const out = [];
  const row = (kind, sign, html) =>
    `<span ${HL_ATTR} class="dl dl-${kind}">${sign === null ? "" : `<span ${HL_ATTR} class="dl-sign">${escapeHtml(sign)}</span>`}${html}</span>\n`;

  const flush = () => {
    if (!run.length) return;
    const oldSide = highlightLines(run.filter((r) => r.kind !== "add").map((r) => r.code), language);
    const newSide = highlightLines(run.filter((r) => r.kind !== "del").map((r) => r.code), language);
    let o = 0;
    let n = 0;
    for (const r of run) {
      if (r.kind === "del") out.push(row("del", r.sign, oldSide[o++]));
      else if (r.kind === "add") out.push(row("add", r.sign, newSide[n++]));
      else {
        out.push(row("ctx", r.sign, newSide[n++]));
        o += 1;
      }
    }
    run = [];
  };

  for (const line of lines) {
    if (line.startsWith("diff ")) inHeader = true;
    if (inHeader && !line.startsWith("@@")) {
      flush();
      const path = /^(?:\+\+\+ |diff --git .* )b\/(.+)$/.exec(line);
      if (path) language = languageFromPath(path[1]) || fallbackLanguage;
      out.push(row("meta", null, escapeHtml(line)));
    } else if (line.startsWith("@@")) {
      inHeader = false;
      flush();
      out.push(row("hunk", null, escapeHtml(line)));
    } else if (line.startsWith("\\")) {
      flush();
      out.push(row("meta", null, escapeHtml(line)));
    } else if (line[0] === "+" || line[0] === "-") {
      run.push({ kind: line[0] === "+" ? "add" : "del", sign: line[0], code: line.slice(1) });
    } else {
      // Context lines start with a space; blank lines often lose it.
      run.push({ kind: "ctx", sign: line[0] === " " ? " " : "", code: line[0] === " " ? line.slice(1) : line });
    }
  }
  flush();
  return `<pre class="diff"><code class="language-diff">${out.join("")}</code></pre>\n`;
}

const BLOCK_TYPES = new Set(["heading", "paragraph", "code", "list", "table", "blockquote", "hr", "html"]);

/**
 * Give each code fence the text that names its file: the paragraph right
 * before it (`**src/a.ts**`), then the nearest heading above it.
 */
function annotatePathHints(tokens) {
  let heading = "";
  let prev = null;
  marked.walkTokens(tokens, (token) => {
    if (!BLOCK_TYPES.has(token.type)) return;
    if (token.type === "code") token.pathHints = [prev && prev.type === "paragraph" ? prev.text : "", heading];
    if (token.type === "heading") heading = token.text;
    prev = token;
  });
}

/** Render a Markdown file into a standalone review page. */
export function renderMarkdownPage(mdText, file) {
  const options = { gfm: true, async: false, renderer: INERT_RENDERER };
  const tokens = marked.lexer(mdText, options);
  annotatePathHints(tokens);
  const body = marked.parser(tokens, options);
  const loader = body.includes('<pre class="mermaid">') ? MERMAID_LOADER : "";
  const title = path.basename(file);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main>${loader}</body>
</html>
`;
}
