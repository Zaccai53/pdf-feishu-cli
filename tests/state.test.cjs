const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareState, saveState } = require('../src/migration-state');

function location(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-state-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, 'checkpoint.json');
}

test('failed atomic replacement retains the previous checkpoint and cleans its temporary file', t => {
  const file = location(t); saveState(file, { progress:'previous' });
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (destination === file) throw Object.assign(new Error('synthetic disk error'), { code:'ENOSPC' });
    return rename(source, destination);
  });
  assert.throws(() => saveState(file, { progress:'next' }), /synthetic disk error/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { progress:'previous' });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['checkpoint.json']);
});

test('checkpoint comparison ignores object key order but preserves row order', t => {
  const file = location(t);
  const original = prepareState(file, { source:'s', target:'t' }, [{ a:1, b:2 }, { a:3 }]);
  assert.deepEqual(prepareState(file, { target:'t', source:'s' }, [{ b:2, a:1 }, { a:3 }]), original);
  assert.throws(() => prepareState(file, { source:'s', target:'t' }, [{ a:3 }, { a:1, b:2 }]), /row order changed/);
});

for (const invalid of ['null', '[]', '{"rows":[]}', '{"records":{"r":true}}', '{"rows":{"2":{"uploadedTokens":[]}}}', '{not json']) {
  test(`invalid checkpoint is retained: ${invalid}`, t => {
    const file = location(t); fs.writeFileSync(file, invalid);
    assert.throws(() => prepareState(file, {}, []));
    assert.equal(fs.readFileSync(file, 'utf8'), invalid);
  });
}

test('empty old checkpoint may be safely initialized, unknown future version cannot', t => {
  const file = location(t); fs.writeFileSync(file, '{"rows":{}}');
  const state = prepareState(file, {}, []); assert.equal(state.resume.version, 1);
  state.resume.version = 99; saveState(file, state);
  assert.throws(() => prepareState(file, {}, []), /Unsupported resume state version/);
});
