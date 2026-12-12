const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { TextDecoder } = require("node:util");
const { writeDownloadIndex } = require("../src/download-index");

function directory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-download-index-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("Download index: files outside the computed export root cannot enter an index", t => {
  const root = directory(t), downloadRoot = path.join(root, "exports"), outside = path.join(root, "private.pdf");
  fs.mkdirSync(downloadRoot); fs.writeFileSync(outside, "private sentinel");
  assert.throws(() => writeDownloadIndex([{ recordId: "record", sheetRow: 2, sheetCells: {}, attachments: [{ name: "private.pdf", path: outside }] }], { downloadRoot, fieldMap: {} }), /outside the export directory/);
  assert.equal(fs.readFileSync(outside, "utf8"), "private sentinel");
  assert.deepEqual(fs.readdirSync(downloadRoot), []);
});

test("Download index: an unexpected filename collision preserves the existing file", t => {
  const root = directory(t), now = Date.now, random = crypto.randomBytes;
  const existing = path.join(root, "attachment-index-1234-0000000000000000.html");
  fs.writeFileSync(existing, "operator-owned HTML");
  try {
    Date.now = () => 1234; crypto.randomBytes = size => Buffer.alloc(size);
    assert.throws(() => writeDownloadIndex([], { downloadRoot: root, fieldMap: {} }), { code: "EEXIST" });
  } finally { Date.now = now; crypto.randomBytes = random; }
  assert.equal(fs.readFileSync(existing, "utf8"), "operator-owned HTML");
  assert.deepEqual(fs.readdirSync(root), [path.basename(existing)]);
});

test("Download index: valid Unicode is preserved and unrenderable code units are shown explicitly", t => {
  const root = directory(t), file = writeDownloadIndex([{ recordId: "record", sheetRow: 2, sheetCells: { A: "中文😀�\0\u0085\ud800" }, attachments: [] }], { downloadRoot: root, fieldMap: { Title: "A" }, source: { label: "</pre><script>bad</script>" } });
  const html = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file));
  assert(html.includes("中文😀�\\u0000\\u0085\\ud800"));
  assert(!html.includes("<script>bad</script>"));
  assert(html.includes("&lt;/pre&gt;&lt;script&gt;"));
});
