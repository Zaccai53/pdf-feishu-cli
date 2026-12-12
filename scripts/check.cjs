#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) { console.error(`Cannot start check: ${result.error.code || 'execution error'}`); process.exit(1); }
  if (result.status !== 0) process.exit(result.status || 1);
}
const tests = fs.readdirSync(path.join(root, 'tests'), { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.test.cjs'))
  .map(entry => path.join('tests', entry.name)).sort();
if (!tests.length) { console.error('No regression test files found'); process.exit(1); }
for (const file of ['src/migrate-invoice-attachments.js', 'src/migration-state.js', 'src/checkpoint-inspection.js', 'src/checkpoint-json.js', 'src/download-index.js', 'src/download-verification.js', 'scripts/demo.cjs', 'scripts/demo-lark.cjs', 'scripts/check.cjs']) run(['--check', file]);
run(['--test', ...tests]);
