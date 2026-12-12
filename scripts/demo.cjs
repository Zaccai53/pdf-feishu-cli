#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

// A complete one-page PDF, including byte offsets and cross-reference table.
// Its ASCII text deliberately identifies it as synthetic, not a real invoice.
function makePdf(label) {
  const stream = `BT /F1 18 Tf 40 740 Td (SIMULATED DEMO - NOT AN INVOICE) Tj 0 -36 Td (${label}) Tj 0 -36 Td (Synthetic local data. No account required.) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  let text = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text));
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, 'ascii');
}

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--help') return { help: true };
  if (!argv.length) return {};
  if (argv.length === 2 && argv[0] === '--output' && argv[1] && !argv[1].startsWith('--')) return { output: argv[1] };
  throw new Error('Use node scripts/demo.cjs [--output NEW_DIRECTORY]. Existing directories are never reused.');
}

function runDemo(output) {
  // No recursive creation: an explicit destination must have an existing parent
  // and must itself be new. In particular, an existing file or symlink is kept.
  const created = output ? path.resolve(output) : fs.mkdtempSync(path.join(process.cwd(), 'pdf-migration-demo-'));
  if (output) fs.mkdirSync(created);
  const root = fs.realpathSync(created);
  const json = (name, value) => fs.writeFileSync(path.join(root, name), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  for (const dir of ['input', 'logs', 'checkpoints', 'scratch', 'simulated-base-files']) fs.mkdirSync(path.join(root, dir));
  for (const label of ['Alpha', 'Beta']) fs.writeFileSync(path.join(root, 'input', `${label.toLowerCase()}.pdf`), makePdf(`Synthetic attachment ${label}`), { flag: 'wx' });
  const fields = [{ id: 'fld-title', name: 'Title', type: 'text' }, { id: 'fld-category', name: 'Category', type: 'text' }, { id: 'fld-files', name: 'Files', type: 'attachment' }];
  const attachment = (token, name, file) => ({ fileToken: token, name, size: fs.statSync(path.join(root, file)).size });
  const model = {
    kind: 'pdf-feishu-offline-demo', version: 1,
    fields,
    sourceRows: [
      ['Synthetic report A', 'Travel', [attachment('sheet-alpha', '演示 #1?%.pdf', 'input/alpha.pdf'), attachment('sheet-beta', 'review.pdf', 'input/beta.pdf')]],
      ['Synthetic report B', 'Supplies', [attachment('sheet-copy', '演示 #1?%.pdf', 'input/alpha.pdf')]],
    ],
    files: { 'sheet-alpha': 'input/alpha.pdf', 'sheet-beta': 'input/beta.pdf', 'sheet-copy': 'input/alpha.pdf' },
    baseRecords: [], targetCells: {},
  };
  json('simulated-data.json', model);
  json('calls.json', []);
  const cli = path.resolve(__dirname, '../src/migrate-invoice-attachments.js');
  const transport = path.join(__dirname, 'demo-lark.cjs');
  // Deliberately build the child's environment rather than copying credentials,
  // config paths, NODE_OPTIONS, NODE_PATH or PATH from the invoking shell.
  const env = { PDF_FEISHU_DEMO_ROOT: root, TMPDIR: path.join(root, 'scratch'), TEMP: path.join(root, 'scratch'), TMP: path.join(root, 'scratch') };
  for (const name of ['SystemRoot', 'WINDIR']) if (process.env[name]) env[name] = process.env[name];
  const common = ['--base-token', 'demo-base', '--table-id', 'demo-table', '--base-attachment-field', 'Files'];
  const forward = [...common, '--spreadsheet-token', 'demo-source-sheet', '--sheet-id', 'demo-source-tab', '--range', 'A2:C3', '--attachment-col', 'C', '--field-map', '{"A":"Title","B":"Category"}', '--state-file', path.join(root, 'checkpoints', 'forward.json'), '--temp-dir', path.join(root, 'scratch', 'cache')];
  const reverse = [...common, '--direction', 'base-to-sheet', '--spreadsheet-token', 'demo-target-sheet', '--sheet-id', 'demo-target-tab', '--sheet-attachment-col', 'C', '--field-map', '{"Title":"A","Category":"B"}', '--state-file', path.join(root, 'checkpoints', 'reverse.json'), '--download-dir', path.join(root, 'downloads'), '--write-download-index'];
  console.log('SIMULATED OFFLINE DEMO: local data only; no Feishu account or API.');
  for (const [phase, args] of [['01-sheet-to-base', forward], ['02-base-to-sheet', reverse], ['03-resume-sheet-to-base', forward], ['04-resume-base-to-sheet', reverse]]) {
    const result = spawnSync(process.execPath, ['--require', transport, cli, ...args], { cwd: root, env: { ...env, PDF_FEISHU_DEMO_PHASE: phase }, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    fs.writeFileSync(path.join(root, 'logs', `${phase}.txt`), `${result.stdout || ''}${result.stderr || ''}`, { flag: 'wx' });
    if (result.error || result.status !== 0) throw new Error(`Offline demo did not complete ${phase}; inspect the retained logs in ${JSON.stringify(root)}.`);
    console.log(`${phase}: complete`);
  }
  const final = JSON.parse(fs.readFileSync(path.join(root, 'simulated-data.json'), 'utf8'));
  const calls = JSON.parse(fs.readFileSync(path.join(root, 'calls.json'), 'utf8'));
  const count = command => calls.filter(call => call.command === command).length;
  const effects = ['+record-batch-create', '+record-upload-attachment', '+cells-set', '+media-download', '+record-download-attachment'];
  const repeatedActions = calls.filter(call => call.phase.includes('resume') && effects.includes(call.command)).length;
  if (final.baseRecords.length !== 2 || Object.keys(final.targetCells).length !== 6 || count('+record-batch-create') !== 2 || count('+record-upload-attachment') !== 3 || count('+cells-set') !== 6 || count('+media-download') !== 3 || count('+record-download-attachment') !== 3 || repeatedActions !== 0) throw new Error('Offline demo result did not match its synthetic scenario; retained files require review.');
  const state = JSON.parse(fs.readFileSync(path.join(root, 'checkpoints', 'reverse.json'), 'utf8'));
  const files = Object.values(state.records).flatMap(record => Object.values(record.downloadedTokens)).map(receipt => {
    const bytes = fs.readFileSync(receipt.path), sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (bytes.length !== receipt.size || sha256 !== receipt.sha256) throw new Error('Offline demo download receipt mismatch.');
    return { path: path.relative(root, receipt.path).split(path.sep).join('/'), size: bytes.length, sha256 };
  });
  const indexes = fs.readdirSync(path.join(root, 'downloads')).filter(name => /^attachment-index-.*\.html$/.test(name)).sort().map(name => `downloads/${name}`);
  if (files.length !== 3 || indexes.length !== 2) throw new Error('Offline demo expected three verified downloads and two local indexes.');
  const result = { kind: 'pdf-feishu-offline-demo-result', version: 1, simulated: true, sourcePdfCount: 2, baseRecords: 2, uploadedAttachments: 3, writtenSheetCells: 6, downloadedFiles: files, resumeRepeatedActions: repeatedActions, indexes, commands: Object.fromEntries([...new Set(calls.map(call => call.command))].map(command => [command, count(command)])) };
  json('demo-result.json', result);
  const latest = indexes[indexes.length - 1];
  fs.writeFileSync(path.join(root, 'DEMO.md'), `# Simulated offline migration\n\nAll data and PDFs are synthetic. No account, credentials, official lark-cli, or network API was used. These are not real invoices.\n\nOpen the [download index](${latest}) in a browser to view the verified local PDFs and business fields. The downloads folder and its relative links can be moved together.\n\nThe real migration CLI ran Sheet → Base, Base → Sheet, then repeated both commands with their original checkpoints. Local substitutes created 2 Base records, uploaded 3 attachments and wrote 6 Sheet cells. The repeats read source data again, produced another index and performed **0 repeated create/upload/download/cell-write actions**.\n\nReview [results](demo-result.json), [simulated Sheet/Base data](simulated-data.json), [command ledger](calls.json) and logs/. A local substitute demonstrates this scenario, not permissions, network behavior, server guarantees or compatibility with every official API response.\n\nCheckpoints contain paths belonging to this run. Moving this directory is supported for reading the HTML/PDF output, not for resuming migration elsewhere. Running the demo again creates a new directory; an existing explicit output directory is refused.\n`, { flag: 'wx' });
  console.log(`Offline index: ${JSON.stringify(path.join(root, ...latest.split('/')))}`);
  console.log(`Result: ${JSON.stringify(path.join(root, 'demo-result.json'))}`);
  return { root, result };
}

if (require.main === module) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) console.log('SIMULATED OFFLINE DEMO\nnode scripts/demo.cjs [--output NEW_DIRECTORY]\nNo account or lark-cli installation is required. Existing directories are refused.');
    else runDemo(args.output);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { runDemo, parseArgs, makePdf };
