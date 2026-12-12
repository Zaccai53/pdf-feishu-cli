const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parseArgs } = require('../scripts/demo.cjs');
const runner = path.resolve(__dirname, '../scripts/demo.cjs');
const transport = path.resolve(__dirname, '../scripts/demo-lark.cjs');
const cli = path.resolve(__dirname, '../src/migrate-invoice-attachments.js');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function directory(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-offline-demo-test-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function run(args, cwd, env) {
  return spawnSync(process.execPath, [runner, ...args], { cwd, env: env || process.env, encoding: 'utf8', timeout: 15000 });
}
function model(root) {
  fs.writeFileSync(path.join(root, 'simulated-data.json'), JSON.stringify({ kind: 'pdf-feishu-offline-demo', version: 1 }));
  fs.writeFileSync(path.join(root, 'calls.json'), '[]');
}

test('Offline demo: help requires no model or output and explains simulation', t => {
  const root = directory(t), result = run(['--help'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SIMULATED OFFLINE DEMO/);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('Offline demo: invalid and duplicate options are rejected before creating output', t => {
  const root = directory(t);
  for (const args of [['--output'], ['--output', 'one', '--output', 'two'], ['--output=one'], ['--help', '--output', 'one'], ['--unknown'], ['one']]) {
    const result = run(args, root); assert.equal(result.status, 1); assert.match(result.stderr, /Use node scripts\/demo/);
    assert.deepEqual(fs.readdirSync(root), []);
  }
  assert.deepEqual(parseArgs([]), {});
  assert.deepEqual(parseArgs(['--output', 'new folder']), { output: 'new folder' });
});

test('Offline demo: existing directories and their bytes are preserved', t => {
  const root = directory(t), sentinel = path.join(root, 'operator.txt');
  fs.writeFileSync(sentinel, 'operator data'); const before = fs.statSync(sentinel);
  const result = run(['--output', root], root);
  assert.equal(result.status, 1); assert.equal(fs.readFileSync(sentinel, 'utf8'), 'operator data');
  assert.equal(fs.statSync(sentinel).mtimeMs, before.mtimeMs); assert.deepEqual(fs.readdirSync(root), ['operator.txt']);
});

test('Offline demo: an existing file is not replaced', t => {
  const root = directory(t), file = path.join(root, 'existing'); fs.writeFileSync(file, 'keep');
  assert.equal(run(['--output', file], root).status, 1); assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('Offline demo: an existing directory link is refused without following it', t => {
  const root = directory(t), target = path.join(root, 'target'), link = path.join(root, 'link'); fs.mkdirSync(target);
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(run(['--output', link], root).status, 1);
  assert(fs.lstatSync(link).isSymbolicLink()); assert.deepEqual(fs.readdirSync(target), []);
});

test('Offline demo: a missing explicit parent is not recursively created', t => {
  const root = directory(t); assert.equal(run(['--output', path.join(root, 'missing', 'demo')], root).status, 1);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('Offline demo: real migration subprocesses round trip synthetic PDFs and resume without repeated actions', t => {
  const root = directory(t), output = path.join(root, 'demo 空间 # %'), trap = path.join(root, 'node-options-trap.cjs');
  fs.writeFileSync(trap, "throw new Error('The migration child inherited NODE_OPTIONS');");
  // Set NODE_OPTIONS after this driver starts: it must not enter any of the
  // four real production CLI children or their local lark subprocesses.
  const program = `process.env.NODE_OPTIONS='--require '+JSON.stringify(${JSON.stringify(trap)});process.env.NODE_PATH=${JSON.stringify(root)};process.env.PATH=${JSON.stringify(root)};process.env.LARK_CONFIG_FILE=${JSON.stringify(path.join(root, 'not-an-account.json'))};require(${JSON.stringify(runner)}).runDemo(${JSON.stringify(output)});`;
  const result = spawnSync(process.execPath, ['-e', program], { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, 0, result.stderr);
  const summary = JSON.parse(fs.readFileSync(path.join(output, 'demo-result.json'), 'utf8'));
  const data = JSON.parse(fs.readFileSync(path.join(output, 'simulated-data.json'), 'utf8'));
  const calls = JSON.parse(fs.readFileSync(path.join(output, 'calls.json'), 'utf8'));
  assert.equal(summary.simulated, true); assert.equal(summary.sourcePdfCount, 2); assert.equal(data.baseRecords.length, 2);
  assert.deepEqual(data.targetCells, { A2: 'Synthetic report A', B2: 'Travel', C2: '演示 #1_%.pdf\nreview.pdf', A3: 'Synthetic report B', B3: 'Supplies', C3: '演示 #1_%.pdf' });
  assert.equal(summary.downloadedFiles.length, 3); assert.equal(summary.indexes.length, 2);
  assert.equal(summary.resumeRepeatedActions, 0);
  const repeated = calls.filter(call => call.phase.includes('resume'));
  assert.equal(repeated.length, 3); assert(repeated.every(call => ['+cells-get', '+field-list', '+record-list'].includes(call.command)));
  assert.equal(calls.filter(call => call.command === '+record-batch-create').length, 2);
  assert.equal(calls.filter(call => call.command === '+record-upload-attachment').length, 3);
  assert.equal(calls.filter(call => call.command === '+cells-set').length, 6);
  const alpha = fs.readFileSync(path.join(output, 'input/alpha.pdf')), beta = fs.readFileSync(path.join(output, 'input/beta.pdf'));
  assert.notEqual(digest(alpha), digest(beta));
  for (const file of summary.downloadedFiles) {
    const bytes = fs.readFileSync(path.join(output, ...file.path.split('/')));
    assert.equal(bytes.length, file.size); assert.equal(digest(bytes), file.sha256); assert(bytes.equals(alpha) || bytes.equals(beta));
  }
  for (const index of summary.indexes) {
    const filename = path.join(output, ...index.split('/')), html = fs.readFileSync(filename, 'utf8');
    const links = [...html.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]);
    assert.equal(links.length, 3); assert(html.includes('Synthetic report A')); assert(html.includes('Supplies'));
    assert(links.some(link => link.includes('%23') && link.includes('%25')));
    for (const link of links) {
      assert(!link.startsWith('/') && !link.includes(':'));
      assert(fs.readFileSync(path.resolve(path.dirname(filename), decodeURIComponent(link))).subarray(0, 8).equals(Buffer.from('%PDF-1.4')));
    }
  }
  assert.equal(fs.readdirSync(path.join(output, 'checkpoints')).length, 2);
  assert(fs.readFileSync(path.join(output, 'DEMO.md'), 'utf8').includes('0 repeated'));
  assert(!fs.existsSync(path.join(root, 'not-an-account.json')));
});

test('Offline demo: default invocation creates a unique reviewable directory', t => {
  const root = directory(t), result = run([], root);
  assert.equal(result.status, 0, result.stderr);
  const entries = fs.readdirSync(root); assert.equal(entries.length, 1); assert.match(entries[0], /^pdf-migration-demo-/);
  assert(fs.existsSync(path.join(root, entries[0], 'DEMO.md')));
});

test('Offline demo: unknown local commands and options fail before model or ledger changes', t => {
  const root = directory(t); model(root);
  for (const args of [['auth', 'status'], ['base', '+record-list', '--filter-json', '{}']]) {
    const before = fs.readFileSync(path.join(root, 'simulated-data.json'));
    const result = spawnSync(process.execPath, [transport, ...args], { cwd: root, env: { PDF_FEISHU_DEMO_ROOT: root }, encoding: 'utf8' });
    assert.equal(result.status, 1); assert.match(result.stderr, /blocked/);
    assert.deepEqual(fs.readFileSync(path.join(root, 'simulated-data.json')), before);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'calls.json'), 'utf8')), []);
  }
});

test('Offline demo: transport never falls back for external commands, unknown lark tuples or outside cwd', t => {
  const root = directory(t); model(root);
  const probe = path.join(root, 'probe.cjs');
  fs.writeFileSync(probe, `const assert=require('node:assert/strict'),cp=require('node:child_process');for(const [command,args,options] of [['lark-cli',['auth','status'],{}],['external-command',[],{}],['lark-cli',['base','+field-list'],{cwd:${JSON.stringify(path.dirname(root))}}]])assert.throws(()=>cp.spawnSync(command,args,options),/Offline demo blocked/);`);
  const result = spawnSync(process.execPath, ['--require', transport, '--require', probe, cli, '--help'], { cwd: root, env: { PDF_FEISHU_DEMO_ROOT: root }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'calls.json'), 'utf8')), []);
});

test('Offline demo: preload outside the real migration entry point fails closed', t => {
  const root = directory(t); model(root);
  const result = spawnSync(process.execPath, ['--require', transport, '-e', 'throw Error("must not reach this")'], { cwd: root, env: { PDF_FEISHU_DEMO_ROOT: root }, encoding: 'utf8' });
  assert.equal(result.status, 1); assert.match(result.stderr, /only for the migration CLI/);
  assert(!result.stderr.includes('Error: must not reach this'));
});
