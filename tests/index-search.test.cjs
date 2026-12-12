const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {writeDownloadIndex} = require('../src/download-index');

function output(t, records) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'index-search-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return fs.readFileSync(writeDownloadIndex(records, {downloadRoot: directory, fieldMap: {Title: 'A'}}), 'utf8');
}
function runSearch(script, values, initial = '') {
  const input = {value: initial, listeners: {}, addEventListener(k, f) { this.listeners[k] = f; }, focus() { this.focused = true; }};
  const clear = {listeners: {}, addEventListener(k, f) { this.listeners[k] = f; }};
  const status = {textContent: ''};
  const empty = {hidden: true};
  const records = values.map(row => ({hidden: false, querySelectorAll(selector) {
    assert.equal(selector, 'h2, .record-id, dt, dd, li > a, .file-path');
    return row.map(textContent => ({textContent}));
  }}));
  const controls = {hidden: true, querySelector(selector) { return ({input, button: clear, '[role="status"]': status})[selector]; }};
  const forbidden = () => {throw Error('Unexpected persistence/network access');};
  const document = {querySelector(selector) { return selector === '.index-search' ? controls : empty; }, querySelectorAll(selector) { assert.equal(selector, 'main > .record'); return records; }};
  vm.runInNewContext(script, {document, fetch: forbidden, XMLHttpRequest: forbidden, localStorage: new Proxy({}, {get: forbidden}), sessionStorage: new Proxy({}, {get: forbidden}), location: new Proxy({}, {get: forbidden, set: forbidden})});
  return {records, status, controls, empty, input, clear, search(query) { input.value = query; input.listeners.input(); }, reset() { clear.listeners.click(); }};
}
function trustedScript(html) {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 1);
  return scripts[0][1];
}
function sample(t) {
  return output(t, [{recordId: 'rec', sheetRow: 2, sheetCells: {A: 'business'}, attachments: []}]);
}

test('Search index: only the exact constant script is CSP authorized', t => {
  const a = sample(t);
  const b = output(t, [{recordId: '</script><script>untrusted()</script>', sheetRow: 3, sheetCells: {A: '\" & <img src=x onerror=bad()>'}, attachments: []}]);
  const script = trustedScript(a);
  assert.equal(trustedScript(b), script);
  const hash = crypto.createHash('sha256').update(script, 'utf8').digest('base64');
  assert(a.includes(`script-src 'sha256-${hash}'`));
  assert(a.includes("default-src 'none'"));
  assert(!a.includes("script-src 'unsafe-inline'"));
  assert(!b.includes('<script>untrusted()'));
  assert(b.includes('&lt;/script&gt;&lt;script&gt;untrusted()'));
  assert(a.indexOf('</head>') > a.lastIndexOf('</style>'));
});
test('Search index: without script the control shell is hidden and every record remains readable', t => {
  const html = sample(t);
  assert(html.includes('<div class="index-search" hidden>'));
  assert(html.includes('role="status" aria-live="polite"'));
  assert(html.includes('<section class="record" id="record-1">'));
  assert(!html.includes('<section class="record" hidden'));
  assert(html.includes('business'));
  assert(html.includes('.record[hidden]{display:block!important}'));
});
test('Search index: width, composed accents and emoji match literal visible values', t => {
  const page = runSearch(trustedScript(sample(t)), [['ＡＢＣ café 😀'], ['Beta']]);
  for (const query of ['abc', 'ＣＡＦＥ\u0301', '😀']) {
    page.search(query); assert.deepEqual(page.records.map(r => r.hidden), [false, true]);
    assert.equal(page.status.textContent, '当前显示 1 / 2 条记录');
  }
});
test('Search index: record references, row labels, business values and physical paths are indexed', t => {
  const page = runSearch(trustedScript(sample(t)), [['Sheet 第 27 行', '记录 rec-unique', 'Contract', 'invoice.pdf', 'rec/1-physical--abc.pdf'], ['Sheet 第 28 行', 'other']]);
  for (const query of ['27', 'rec-unique', 'CONTRACT', 'invoice.pdf', 'physical--abc']) {
    page.search(query); assert.deepEqual(page.records.map(r => r.hidden), [false, true]);
  }
});
test('Search index: regular-expression syntax is treated as text', t => {
  const page = runSearch(trustedScript(sample(t)), [['literal [a-z].*'], ['other']]);
  page.search('[a-z].*'); assert.deepEqual(page.records.map(r => r.hidden), [false, true]);
  page.search('^other$'); assert(page.records.every(r => r.hidden));
});
test('Search index: no matches announces zero and clear restores every card and input focus', t => {
  const page = runSearch(trustedScript(sample(t)), [['one'], ['two']]);
  assert.equal(page.controls.hidden, false);
  page.search('missing'); assert.equal(page.empty.hidden, false);
  assert.equal(page.status.textContent, '当前显示 0 / 2 条记录');
  page.reset(); assert.equal(page.input.value, ''); assert.equal(page.input.focused, true);
  assert(page.records.every(r => !r.hidden)); assert.equal(page.empty.hidden, true);
  assert.equal(page.status.textContent, '当前显示 2 / 2 条记录');
});
test('Search index: query is trimmed only at the edges and no persistent or external API is used', t => {
  const page = runSearch(trustedScript(sample(t)), [['one  two'], ['one two']], '  one  two  ');
  assert.deepEqual(page.records.map(r => r.hidden), [false, true]);
  page.search('   '); assert(page.records.every(r => !r.hidden));
});
test('Search index: zero-record export has no unusable control and no-script content remains complete', t => {
  const html = output(t, []);
  assert(!html.includes('<div class="index-search"'));
  assert(html.includes('本次导出没有记录。'));
  vm.runInNewContext(trustedScript(html), {document: {querySelector: () => null}});
});
