const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepareState, saveState, withStateLock } = require(process.env.MIGRATION_TEST_STATE || '../src/migration-state');

function location(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-state-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return path.join(root, 'checkpoint.json');
}

test('failed atomic replacement retains the previous checkpoint and cleans its temporary file', t => {
  const file = location(t); saveState(file, { progress:'previous' });
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (fs.realpathSync(destination) === fs.realpathSync(file)) throw Object.assign(new Error('synthetic disk error'), { code:'ENOSPC' });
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


test('Checkpoint links: atomic save follows a relative file link', t => {
  const target=location(t),alias=path.join(path.dirname(target),'current.json');
  saveState(target,{stage:'before'});fs.symlinkSync('checkpoint.json',alias);
  saveState(alias,{stage:'after'});
  assert(fs.lstatSync(alias).isSymbolicLink());assert.deepEqual(JSON.parse(fs.readFileSync(target)),{stage:'after'});
  assert.deepEqual(fs.readdirSync(path.dirname(target)).sort(),['checkpoint.json','current.json']);
});
test('Checkpoint links: absolute and chained links retain their identity', t => {
  const target=location(t),root=path.dirname(target),middle=path.join(root,'middle.json'),alias=path.join(root,'current.json');
  saveState(target,{stage:'before'});fs.symlinkSync(target,middle);fs.symlinkSync('middle.json',alias);
  saveState(alias,{stage:'after'});assert(fs.lstatSync(alias).isSymbolicLink());assert(fs.lstatSync(middle).isSymbolicLink());
  assert.deepEqual(JSON.parse(fs.readFileSync(target)),{stage:'after'});
});
test('Checkpoint links: a dangling file link initializes its missing target', t => {
  const locationFile=location(t),root=path.dirname(locationFile),target=path.join(root,'nested','state.json'),alias=path.join(root,'current.json');
  fs.symlinkSync('nested/state.json',alias);saveState(alias,{stage:'new'});
  assert(fs.lstatSync(alias).isSymbolicLink());assert.deepEqual(JSON.parse(fs.readFileSync(target)),{stage:'new'});
});
test('Checkpoint links: saving cannot acquire a second alias lock', t => {
  const target=location(t),alias=path.join(path.dirname(target),'current.json');saveState(target,{});fs.symlinkSync('checkpoint.json',alias);
  withStateLock(alias,()=>{saveState(alias,{stage:'held'});assert.throws(()=>withStateLock(alias,()=>assert.fail('second writer entered')),/checkpoint.*in use/i);assert.throws(()=>withStateLock(target,()=>assert.fail('canonical writer entered')),/checkpoint.*in use/i);});
  assert(!fs.existsSync(target+'.lock'));assert(!fs.existsSync(alias+'.lock'));
});
test('Checkpoint links: resolved callback pins the target if the alias is relinked', t => {
  const target=location(t),root=path.dirname(target),other=path.join(root,'other.json'),alias=path.join(root,'current.json');
  saveState(target,{stage:'before'});saveState(other,{stage:'other'});fs.symlinkSync('checkpoint.json',alias);
  withStateLock(alias,canonical=>{assert.equal(canonical,fs.realpathSync(target));fs.unlinkSync(alias);fs.symlinkSync('other.json',alias);saveState(canonical,{stage:'after'});});
  assert.deepEqual(JSON.parse(fs.readFileSync(target)),{stage:'after'});assert.deepEqual(JSON.parse(fs.readFileSync(other)),{stage:'other'});assert(fs.lstatSync(alias).isSymbolicLink());
});
test('Checkpoint links: failed replacement retains the link and target bytes', t => {
  const target=location(t),alias=path.join(path.dirname(target),'current.json');saveState(target,{stage:'before'});fs.symlinkSync('checkpoint.json',alias);const before=fs.readFileSync(target),rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(from,to)=>{if(fs.realpathSync(to)===fs.realpathSync(target))throw Object.assign(Error('synthetic checkpoint disk full'),{code:'ENOSPC'});return rename(from,to)});
  assert.throws(()=>saveState(alias,{stage:'after'}),/synthetic checkpoint disk full/);assert(fs.lstatSync(alias).isSymbolicLink());assert.deepEqual(fs.readFileSync(target),before);assert.deepEqual(fs.readdirSync(path.dirname(target)).sort(),['checkpoint.json','current.json']);
});
test('Checkpoint links: a cycle stops with all links retained', t => {
  const root=path.dirname(location(t)),a=path.join(root,'a.json'),b=path.join(root,'b.json');fs.symlinkSync('b.json',a);fs.symlinkSync('a.json',b);
  assert.throws(()=>withStateLock(a,()=>assert.fail('cycle entered')),/ELOOP|symbolic link cycle/i);assert(fs.lstatSync(a).isSymbolicLink());assert(fs.lstatSync(b).isSymbolicLink());assert.deepEqual(fs.readdirSync(root).sort(),['a.json','b.json']);
});
test('Checkpoint links: ordinary missing checkpoints remain supported', t => {
  const file=location(t);withStateLock(file,()=>saveState(file,{stage:'new'}));assert.deepEqual(JSON.parse(fs.readFileSync(file)),{stage:'new'});assert(!fs.existsSync(file+'.lock'));
});
test('Checkpoint links: existing directory aliases remain supported', t => {
  const target=location(t),root=path.dirname(target),alias=path.join(root,'directory-alias');fs.symlinkSync(root,alias,'dir');
  withStateLock(path.join(alias,'checkpoint.json'),()=>saveState(path.join(alias,'checkpoint.json'),{stage:'new'}));assert.deepEqual(JSON.parse(fs.readFileSync(target)),{stage:'new'});assert(fs.lstatSync(alias).isSymbolicLink());
});

for (const [label, raw, error] of [
  ['discarded forward progress', '{"rows":{"2":{"recordId":"rec-saved"}},"rows":{}}', /duplicate JSON key/],
  ['discarded reverse progress', '{"records":{"rec-saved":{"complete":true}},"records":{}}', /duplicate JSON key/],
  ['escaped equivalent key', '{"rows":{},"\\u0072ows":{}}', /duplicate JSON key/],
  ['nested overwritten receipt', '{"rows":{"2":{"recordId":"rec-saved","uploadedTokens":{"token":{"name":"invoice.pdf","name":"changed.pdf"}}}}}', /duplicate JSON key/],
  ['unknown duplicate keys', '{"metadata":{"private":"FIRST","private":"SECOND"}}', /duplicate JSON key/],
  ['malformed UTF-8', Buffer.concat([Buffer.from('{"metadata":"PRIVATE_'), Buffer.from([255]), Buffer.from('"}')]), /valid UTF-8 JSON/],
  ['deep JSON', '{"metadata":'+'['.repeat(300)+'0'+']'.repeat(300)+'}', /deeply nested/],
  ['UTF-8 BOM retains previous rejection', Buffer.from('\ufeff{}'), /valid UTF-8 JSON/],
]) test(`Checkpoint JSON: ${label} cannot initialize or replace retained state`, t => {
  const file = location(t), bytes = Buffer.from(raw); fs.writeFileSync(file, bytes);
  const before = fs.statSync(file);
  assert.throws(() => prepareState(file, {}, []), error);
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(fs.statSync(file).ino, before.ino);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['checkpoint.json']);
});

test('Checkpoint JSON: valid Unicode, literal replacement characters and separate same-name keys retain normal resume', t => {
  const file = location(t), metadata = { label: '发票 🧾 �', left: { value: 0 }, right: { value: false } };
  const original = prepareState(file, {}, []); original.metadata = metadata; saveState(file, original);
  assert.deepEqual(prepareState(file, {}, []), original);
  assert.deepEqual(prepareState(file, {}, []).metadata, metadata);
});
