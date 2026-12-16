import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "human-review-markdown-"));
process.env.HUMAN_REVIEW_STATE_DIR = path.join(tmp, "state");

const { start } = await import("../src/server.js");
const { isMarkdown, renderMarkdownPage } = await import("../src/markdown.js");

function request(port, token, { method = "GET", route = "/", body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: route,
        headers: {
          "x-human-review-token": token,
          ...(body ? { "content-type": "application/json" } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, raw }));
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test("isMarkdown matches only markdown extensions", () => {
  assert.equal(isMarkdown("/a/plan.md"), true);
  assert.equal(isMarkdown("/a/plan.markdown"), true);
  assert.equal(isMarkdown("/a/PLAN.MD"), true);
  assert.equal(isMarkdown("/a/plan.html"), false);
  assert.equal(isMarkdown("/a/plan.md.html"), false);
});

test("renderMarkdownPage produces a full document from gfm source", () => {
  const html = renderMarkdownPage("# Plan\n\nShip **soon**.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n", "/x/plan.md");
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<h1[^>]*>Plan<\/h1>/);
  assert.match(html, /<strong>soon<\/strong>/);
  assert.match(html, /<table>/, "gfm tables render");
  assert.match(html, /<title>plan\.md<\/title>/);
});

const docOf = (html) => new JSDOM(html).window.document;

test("code fences are syntax-highlighted by language, and their text is unchanged", () => {
  const src = "```ts\nconst a: number = 1\n```\n\n```markdown\n# not colored\n```\n\n```\nplain\n```\n\n```nosuchlang\nx\n```\n";
  const doc = docOf(renderMarkdownPage(src, "/x/plan.md"));
  const [ts, md, plain, unknown] = doc.querySelectorAll("pre");
  assert.ok(ts.querySelector("span.hljs-keyword[data-eh-hl]"), "ts keywords are colored");
  assert.equal(ts.textContent, "const a: number = 1\n");
  assert.equal(md.querySelector("span"), null, "markdown fences stay plain");
  assert.equal(plain.querySelector("span"), null);
  assert.equal(unknown.querySelector("span"), null);
  assert.equal(unknown.textContent, "x\n");
});

test("diff fences color lines by kind and keep the exact source text", () => {
  const diff = "@@ imports\n import { a } from \"a\"\n-const x = 1\n+const x = 2\n\n context";
  const src = `### src/models/MapObject.ts\n\n\`\`\`diff\n${diff}\n\`\`\`\n`;
  const doc = docOf(renderMarkdownPage(src, "/x/plan.md"));
  const pre = doc.querySelector("pre.diff");
  assert.ok(pre, "diff fences get the diff layout");
  assert.equal(pre.textContent, `${diff}\n`, "anchoring and edits see the fence source");
  const kinds = [...pre.querySelectorAll(".dl")].map((el) => el.className.replace("dl dl-", ""));
  assert.deepEqual(kinds, ["hunk", "ctx", "del", "add", "ctx", "ctx"]);
  assert.ok(pre.querySelector(".dl-add .hljs-keyword"), "the heading's .ts path turns on TypeScript colors");
});

test("a diff's language comes from the fence, the diff header, the paragraph, or the heading", () => {
  const colored = (src) => !!docOf(renderMarkdownPage(src, "/x/p.md")).querySelector("pre.diff .hljs-keyword");
  const body = "```diff\n+const x = 1\n```\n";
  assert.equal(colored(`## Notes\n\n${body}`), false, "no path anywhere: line colors only");
  assert.equal(colored(`## Notes\n\n${body.replace("diff", "diff ts")}`), true, "fence hint");
  assert.equal(colored(`## Notes\n\n**\`src/a.ts\`**\n\n${body}`), true, "paragraph right before");
  assert.equal(colored(`### lib/a.js\n\nIntro.\n\n${body}`), true, "nearest heading");
  const git = "```diff\ndiff --git a/x.py b/x.py\n--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-def f(): pass\n+def g(): pass\n```\n";
  const doc = docOf(renderMarkdownPage(git, "/x/p.md"));
  assert.ok(doc.querySelector(".dl-add .hljs-keyword"), "git header names a .py file");
  assert.equal(doc.querySelectorAll(".dl-meta").length, 3);
});

test("multi-line tokens stay colored on every line of a diff", () => {
  const src = "```diff ts\n+/**\n+ * Docs\n+ */\n+const a = 1\n```\n";
  const doc = docOf(renderMarkdownPage(src, "/x/p.md"));
  const lines = [...doc.querySelectorAll(".dl-add")];
  assert.ok(lines.slice(0, 3).every((l) => l.querySelector(".hljs-comment")), "each comment line is a comment");
  assert.ok(!lines[3].querySelector(".hljs-comment"));
});

test("code blocks break out wider than prose", () => {
  const html = renderMarkdownPage("# a\n", "/x/p.md");
  assert.match(html, /main \{ max-width: 72ch/);
  assert.match(html, /main > pre \{[^}]*180ch/);
});

test("raw HTML in markdown is visible but never active", () => {
  const html = renderMarkdownPage(
    "# Hi\n\n<script>alert(1)</script>\n\n<img src=x onerror=alert(2)>\n\n<iframe src=\"https://evil.example\"></iframe>\n\n<svg onload=alert(3)><circle /></svg>\n\n<div>Kept text</div>\n\n[Bad link](javascript:alert(4))\n\n![Bad image](data:text/html,bad)\n",
    "/x/notes.md"
  );
  const document = new JSDOM(html).window.document;
  assert.equal(document.querySelectorAll("script, iframe, svg").length, 0, "active elements are rendered only as text");
  assert.equal(
    [...document.querySelectorAll("*")].some((element) => [...element.attributes].some((attr) => /^on/i.test(attr.name))),
    false,
    "event-handler attributes never become active"
  );
  assert.equal(document.querySelectorAll('[href^="javascript:"], [src^="javascript:"], [src^="data:text/html"]').length, 0);
  assert.match(document.body.textContent, /Kept text/, "the source remains readable");
  assert.match(document.body.textContent, /Bad link/, "unsafe links retain their readable label");
});

test("normal Markdown links and images remain available", () => {
  const html = renderMarkdownPage(
    "[Relative](./spec.md) [Web](https://example.com) [Email](mailto:hi@example.com) ![Image](./image.png)",
    "/x/notes.md"
  );
  const document = new JSDOM(html).window.document;
  assert.deepEqual(
    [...document.querySelectorAll("a")].map((element) => element.getAttribute("href")),
    ["./spec.md", "https://example.com", "mailto:hi@example.com"]
  );
  assert.equal(document.querySelector("img").getAttribute("src"), "./image.png");
});

test("a markdown review is rendered, flagged, and never writable", async (t) => {
  const { port, token, dispose } = await start();
  t.after(() => dispose());

  const file = path.join(tmp, "notes.md");
  fs.writeFileSync(file, "# Notes\n\nFirst draft.\n\nSee [the spec](./spec.md).\n");
  fs.writeFileSync(path.join(tmp, "spec.md"), "# Spec\n\nDetails.\n");

  const opened = await request(port, token, { method: "POST", route: "/api/session", body: { file } });
  assert.equal(opened.status, 200);
  const { key, sessionId, artifactToken } = JSON.parse(opened.raw);

  await t.test("the artifact route serves rendered html with the sdk injected", async () => {
    const res = await request(port, token, { route: `/artifact/${artifactToken}/${key}/index.html` });
    assert.equal(res.status, 200);
    assert.match(res.raw, /<h1[^>]*>Notes<\/h1>/);
    assert.match(res.raw, /data-eh-sdk/);
    assert.doesNotMatch(res.raw, /# Notes/, "raw markdown syntax does not leak through");
  });

  await t.test("page state marks the page as markdown", async () => {
    const res = await request(port, token, { route: `/api/page/${key}` });
    assert.equal(JSON.parse(res.raw).markdown, true);
  });

  await t.test("saves are refused so the source file survives", async () => {
    const res = await request(port, token, {
      method: "POST",
      route: `/api/page/${key}/save`,
      body: { html: "<!DOCTYPE html><html><body>overwritten</body></html>" },
    });
    assert.equal(res.status, 400);
    assert.equal(fs.readFileSync(file, "utf8"), "# Notes\n\nFirst draft.\n\nSee [the spec](./spec.md).\n");
  });

  await t.test("navigation can follow a link to a sibling markdown page", async () => {
    const res = await request(port, token, {
      method: "POST",
      route: `/api/session/${sessionId}/navigate`,
      body: { href: "./spec.md" },
    });
    assert.equal(res.status, 200);
    const nav = JSON.parse(res.raw);
    assert.equal(nav.page.markdown, true);
    assert.equal(nav.page.filename, "spec.md");
  });

  await t.test("comments on a markdown page ship in the batch with the md path", async () => {
    await request(port, token, {
      method: "POST",
      route: `/api/page/${key}/comment`,
      body: { kind: "selection", quote: "First draft.", feedback: "Add a timeline." },
    });
    const sent = await request(port, token, {
      method: "POST",
      route: `/api/page/${key}/send`,
      body: { sessionId, note: "" },
    });
    assert.equal(sent.status, 200);
    const polled = await request(port, token, { route: `/api/poll?file=${encodeURIComponent(file)}` });
    const batch = JSON.parse(polled.raw);
    assert.equal(batch.status, "feedback");
    // The server canonicalizes paths (symlinked tmpdirs on macOS), so match on realpath.
    const page = batch.pages.find((p) => p.file === fs.realpathSync(file));
    assert.equal(page.comments[0].feedback, "Add a timeline.");
    assert.match(batch.next_step, /Markdown source/);
  });
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("a mermaid fence renders as a diagram with a lazy loader; other fences stay code", () => {
  const withDiagram = renderMarkdownPage("# Flow\n\n```mermaid\ngraph TD; A-->B;\n```\n\n```js\nconst x = 1;\n```\n", "/x/flow.md");
  assert.match(withDiagram, /<div class="diagram" data-block="Diagram"><pre class="mermaid">graph TD; A--&gt;B;<\/pre><\/div>/);
  assert.match(withDiagram, /<pre><code class="language-js"><span data-eh-hl class="hljs-keyword">const<\/span> x = /);
  assert.match(withDiagram, /<script type="module" data-eh-diagram>/);
  assert.match(withDiagram, /cdn\.jsdelivr\.net\/npm\/mermaid@11\.17\.2\/dist\/mermaid\.esm\.min\.mjs/);
  assert.match(withDiagram, /securityLevel: "strict"/);

  const plain = renderMarkdownPage("# Notes\n\n```js\nconst x = 1;\n```\n", "/x/notes.md");
  assert.doesNotMatch(plain, /data-eh-diagram/, "no loader when there is nothing to render");

  // Diagram source is text, never markup: a hostile fence cannot inject.
  const hostile = renderMarkdownPage("```mermaid\n<script>alert(1)</script>\n```\n", "/x/h.md");
  assert.doesNotMatch(hostile, /<script>alert/);
  assert.match(hostile, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
