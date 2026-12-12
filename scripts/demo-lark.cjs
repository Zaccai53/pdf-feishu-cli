'use strict';
// Used only by scripts/demo.cjs: both the explicit Node preload and the local
// subprocess it selects live here. Production invocation is never changed.
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = process.env.PDF_FEISHU_DEMO_ROOT;
if (!root || !path.isAbsolute(root) || fs.realpathSync(root) !== root) throw new Error('Offline demo requires its own canonical output directory.');
const modelFile = path.join(root, 'simulated-data.json');
const model = JSON.parse(fs.readFileSync(modelFile, 'utf8'));
if (model.kind !== 'pdf-feishu-offline-demo' || model.version !== 1) throw new Error('Offline demo model is missing.');
const inside = file => {
  const absolute = path.resolve(file), relative = path.relative(root, absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Offline demo blocked a path outside its output directory.');
  return absolute;
};
const allowed = new Set(['base +field-list', 'base +record-batch-create', 'base +record-upload-attachment', 'base +record-list', 'base +record-download-attachment', 'sheets +cells-get', 'sheets +cells-set', 'docs +media-download']);

if (require.main !== module) {
  if (!process.argv[1] || fs.realpathSync(process.argv[1]) !== fs.realpathSync(path.resolve(__dirname, '../src/migrate-invoice-attachments.js'))) throw new Error('Offline demo transport is only for the migration CLI.');
  const original = cp.spawnSync;
  cp.spawnSync = function(command, args, options) {
    if (command !== 'lark-cli' || !Array.isArray(args) || !args.every(value => typeof value === 'string') || !allowed.has(args.slice(0, 2).join(' '))) throw new Error('Offline demo blocked an unexpected external command.');
    inside(options?.cwd || process.cwd());
    return original(process.execPath, [__filename, ...args], { ...options, shell: false });
  };
} else {
  try {
    const args = process.argv.slice(2), command = args.slice(0, 2).join(' ');
    if (!allowed.has(command)) throw new Error('Offline demo blocked an unknown command.');
    const flags = {
      '+field-list': ['--as', '--base-token', '--table-id', '--offset', '--limit'],
      '+record-batch-create': ['--as', '--base-token', '--table-id', '--json'],
      '+record-upload-attachment': ['--as', '--base-token', '--table-id', '--record-id', '--field-id', '--file'],
      '+record-list': ['--as', '--base-token', '--table-id', '--format', '--limit', '--offset', '--field-id'],
      '+record-download-attachment': ['--as', '--base-token', '--table-id', '--record-id', '--file-token', '--output', '--overwrite'],
      '+cells-get': ['--as', '--sheet-id', '--range', '--include', '--skip-hidden=false', '--spreadsheet-token'],
      '+cells-set': ['--as', '--sheet-id', '--range', '--cells', '--spreadsheet-token'],
      '+media-download': ['--as', '--token', '--output', '--overwrite'],
    }[args[1]];
    for (let i = 2; i < args.length; i += ['--overwrite', '--skip-hidden=false'].includes(args[i]) ? 1 : 2) {
      if (!flags.includes(args[i]) || (!['--overwrite', '--skip-hidden=false'].includes(args[i]) && (i + 1 >= args.length || args[i + 1].startsWith('--')))) throw new Error('Offline demo blocked an unsupported option.');
    }
    inside(process.cwd());
    const option = name => {
      const at = args.indexOf(name);
      if (at < 0 || at === args.length - 1) throw new Error(`Offline demo missing ${name}.`);
      return args[at + 1];
    };
    const requireBase = () => {
      if (option('--base-token') !== 'demo-base' || option('--table-id') !== 'demo-table') throw new Error('Offline demo blocked an unknown Base.');
    };
    const sheet = () => {
      const token = option('--spreadsheet-token'), tab = option('--sheet-id');
      if (!((token === 'demo-source-sheet' && tab === 'demo-source-tab') || (token === 'demo-target-sheet' && tab === 'demo-target-tab'))) throw new Error('Offline demo blocked an unknown Sheet.');
      return token;
    };
    const logFile = path.join(root, 'calls.json'), log = JSON.parse(fs.readFileSync(logFile, 'utf8'));
    log.push({ phase: process.env.PDF_FEISHU_DEMO_PHASE, command: args[1], domain: args[0] });
    fs.writeFileSync(logFile, `${JSON.stringify(log, null, 2)}\n`);
    let response = {};
    if (args[0] === 'base') requireBase();
    if (command === 'base +field-list') {
      const offset = Number(option('--offset')), limit = Number(option('--limit'));
      response = { fields: model.fields.slice(offset, offset + limit), total: model.fields.length };
    } else if (command === 'base +record-batch-create') {
      const input = JSON.parse(option('--json'));
      if (!Array.isArray(input.create_records) || input.create_records.length !== 1) throw new Error('Offline demo expected one record.');
      const values = input.create_records[0];
      if (Object.keys(values).some(id => !model.fields.some(field => field.id === id && field.type === 'text'))) throw new Error('Offline demo blocked unexpected creation fields.');
      const record = { record_id: `demo-record-${model.baseRecords.length + 1}`, fields: { ...values, 'fld-files': [] } };
      model.baseRecords.push(record); response = { record_id_list: [record.record_id] };
    } else if (command === 'base +record-upload-attachment') {
      const record = model.baseRecords.find(record => record.record_id === option('--record-id'));
      if (!record || option('--field-id') !== 'fld-files') throw new Error('Offline demo blocked an unexpected attachment destination.');
      const file = inside(option('--file')), bytes = fs.readFileSync(file);
      if (!['input/alpha.pdf', 'input/beta.pdf'].some(name => bytes.equals(fs.readFileSync(path.join(root, name))))) throw new Error('Offline demo expected a synthetic PDF.');
      const token = `base-attachment-${Object.keys(model.files).length + 1}`, stored = `simulated-base-files/${token}.pdf`;
      fs.copyFileSync(file, path.join(root, stored), fs.constants.COPYFILE_EXCL);
      model.files[token] = stored;
      record.fields['fld-files'].push({ file_token: token, name: path.basename(file), size: bytes.length });
    } else if (command === 'base +record-list') {
      const selected = args.flatMap((value, i) => value === '--field-id' ? [args[i + 1]] : []).map(ref => model.fields.find(field => field.id === ref || field.name === ref));
      if (!selected.length || selected.some(field => !field) || option('--offset') !== '0') throw new Error('Offline demo blocked an unsupported record query.');
      response = { fields: selected.map(field => field.name), field_id_list: selected.map(field => field.id), field_type_list: selected.map(field => field.type), record_id_list: model.baseRecords.map(record => record.record_id), data: model.baseRecords.map(record => selected.map(field => record.fields[field.id] ?? null)), has_more: false };
    } else if (command === 'sheets +cells-get') {
      const token = sheet(), range = option('--range'), match = /^([A-C])([0-9]+)(?::([A-C])([0-9]+))?$/.exec(range);
      if (!match) throw new Error('Offline demo blocked an unsupported Sheet range.');
      const left = match[1].charCodeAt(0) - 65, right = (match[3] || match[1]).charCodeAt(0) - 65, first = Number(match[2]), last = Number(match[4] || match[2]);
      if (first < 2 || last > 3 || last < first) throw new Error('Offline demo blocked an unsupported Sheet row.');
      const columns = Array.from({ length: right - left + 1 }, (_, i) => String.fromCharCode(left + i + 65));
      const cells = Array.from({ length: last - first + 1 }, (_, r) => columns.map((col, c) => ({ value: token === 'demo-source-sheet' ? model.sourceRows[first + r - 2][left + c] : model.targetCells[`${col}${first + r}`] ?? null })));
      response = { ranges: [{ range, actual_range: range, row_indices: Array.from({ length: cells.length }, (_, i) => first + i), col_indices: columns, cells }], has_more: false };
    } else if (command === 'sheets +cells-set') {
      if (sheet() !== 'demo-target-sheet') throw new Error('Offline demo source Sheet is read-only.');
      const range = option('--range'), input = JSON.parse(option('--cells'));
      if (!/^[A-C][23]$/.test(range) || !Array.isArray(input) || input.length !== 1 || !Array.isArray(input[0]) || input[0].length !== 1 || typeof input[0][0]?.value !== 'string') throw new Error('Offline demo expected one text cell.');
      model.targetCells[range] = input[0][0].value;
    } else {
      const native = command === 'base +record-download-attachment', token = option(native ? '--file-token' : '--token');
      if (native) {
        const record = model.baseRecords.find(record => record.record_id === option('--record-id'));
        if (!record?.fields['fld-files'].some(file => file.file_token === token)) throw new Error('Offline demo attachment is not in this record.');
      } else if (!token.startsWith('sheet-')) throw new Error('Offline demo expected a source attachment.');
      if (!Object.hasOwn(model.files, token)) throw new Error('Offline demo blocked an unknown file.');
      const destination = option('--output');
      if (!destination.startsWith('./') || !args.includes('--overwrite')) throw new Error('Offline demo expected a relative temporary output.');
      fs.copyFileSync(inside(path.join(root, model.files[token])), inside(destination), fs.constants.COPYFILE_EXCL);
    }
    fs.writeFileSync(modelFile, `${JSON.stringify(model, null, 2)}\n`);
    console.log(JSON.stringify({ ok: true, data: response }));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
