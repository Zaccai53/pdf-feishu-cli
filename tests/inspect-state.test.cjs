'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { inspectCheckpoint, summarizeCheckpoint } = require('../src/checkpoint-inspection');
const cli = process.env.MIGRATION_TEST_CLI || path.resolve(__dirname, '../src/migrate-invoice-attachments.js');
const stamp = '2026-12-12T00:00:00.000Z';
const binding = (version = 1) => ({ version, scopeHash: 'a'.repeat(64), planHash: 'b'.repeat(64) });
const checksum = value => crypto.createHash('sha256').update(value).digest('hex');
function fixture(t, state) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'checkpoint-inspect-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const file=path.join(root,'checkpoint.json');fs.writeFileSync(file,JSON.stringify(state));return{root,file};
}
const uploaded = (extra={}) => ({ name:'PRIVATE_FILENAME',uploadedAt:stamp,size:3,sha256:'c'.repeat(64),...extra });
const downloaded = (extra={}) => ({ name:'PRIVATE_FILENAME',downloadedAt:stamp,path:'/PRIVATE/download.pdf',size:3,sha256:'d'.repeat(64),...extra });
const run = args => spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:5000});

test('forward inspection counts recorded progress without inventing a plan total or completion',t=>{
 const{file}=fixture(t,{resume:binding(),rows:{10:{recordId:'rec10',uploadedTokens:{t10:uploaded()},complete:false},2:{recordId:'rec2',uploadedTokens:{t2:uploaded()},complete:true}}});const raw=fs.readFileSync(file);const before=fs.statSync(file);const r=inspectCheckpoint(file);
 assert.equal(r.inferredDirection,'sheet-to-base');assert.equal(r.counts.savedRows,2);assert.equal(r.counts.rowsMarkedComplete,1);assert.equal(r.counts.recordedUploads,2);assert.deepEqual(r.rows.map(x=>x.rowNumber),[2,10]);assert.equal(r.rows[0].uploads[0].byteEvidence,'recorded');assert.equal(r.migrationComplete,null);assert.equal(r.resumeEligibilityChecked,false);assert.equal(r.remoteVerified,false);assert.equal(r.checkpointSha256,checksum(raw));assert.equal(r.checkpointBytes,raw.length);assert.deepEqual(fs.readFileSync(file),raw);assert.equal(fs.statSync(file).mtimeMs,before.mtimeMs);assert.equal(fs.statSync(file).ino,before.ino);assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('reverse inspection reports local file metadata and cell coordinates without reading download paths',t=>{
 const{file}=fixture(t,{resume:binding(),records:{rec:{downloadedTokens:{t:downloaded()},writtenCells:{B:{row:7,writtenAt:stamp},A:{row:7,writtenAt:stamp}},complete:true}}});const r=inspectCheckpoint(file);assert.equal(r.inferredDirection,'base-to-sheet');assert.equal(r.records[0].downloads[0].hasRecordedPath,true);assert.equal(r.downloadFilesVerified,false);assert.deepEqual(r.records[0].writtenCells.map(x=>[x.column,x.row]),[['A',7],['B',7]]);assert.equal(r.counts.recordedDownloads,1);assert.equal(r.counts.recordedCellWrites,2);assert(!JSON.stringify(r).includes('PRIVATE'));
});
for(const key of ['unconfirmedCreation','unconfirmedAttachmentUpload'])test(`version2 ${key} remains a manual-review hold`,t=>{
 const value={rowNumber:2,recordId:'rec',sourceToken:'source',fieldId:'field',name:'PRIVATE_NAME',reason:'PRIVATE_ERROR',observedAt:stamp,size:3,sha256:'e'.repeat(64)};const{file}=fixture(t,{resume:binding(2),[key]:value});const before=fs.readFileSync(file);const r=inspectCheckpoint(file);assert.equal(r.status,'requires-review');assert.equal(r.holds.length,1);assert.equal(r.holds[0].detailsComplete,true);assert.equal(r.inferredDirection,'sheet-to-base');assert.equal(r.resumeVersion,2);assert(!JSON.stringify(r).includes('PRIVATE'));assert.deepEqual(fs.readFileSync(file),before);
});
for(const value of [null,false,0,{},[]])test(`mere presence of an incomplete creation hold is never cleared: ${JSON.stringify(value)}`,t=>{
 const{file}=fixture(t,{resume:binding(2),unconfirmedCreation:value});const r=inspectCheckpoint(file);assert.equal(r.status,'requires-review');assert.equal(r.holds[0].detailsComplete,false);assert.equal(r.holds[0].rowNumber,null);
});
test('partial creation diagnostics are flagged even on a complete row and their text is omitted',t=>{
 const{file}=fixture(t,{resume:binding(),rows:{2:{recordId:'rec',creationIssue:'PRIVATE_FIELD_VALUES',uploadedTokens:{},complete:true}}});const r=inspectCheckpoint(file);assert.equal(r.status,'requires-review');assert.equal(r.counts.rowsMarkedComplete,1);assert.equal(r.holds[0].kind,'partial-created-record');assert.equal(r.rows[0].hasCreationIssue,true);assert(!JSON.stringify(r).includes('PRIVATE'));
});
test('unbound old progress and an unexplained version2 require review without being upgraded',t=>{
 for(const state of [{rows:{2:{recordId:'rec',uploadedTokens:{}}}},{resume:binding(2),rows:{}}]){const{file}=fixture(t,state);const before=fs.readFileSync(file);const r=inspectCheckpoint(file);assert.equal(r.status,'requires-review');assert.equal(r.resumeEligibilityChecked,false);assert.deepEqual(fs.readFileSync(file),before);}
});
test('empty checkpoints cannot reveal direction or whole-migration completion',t=>{
 for(const state of [{},{rows:{}},{resume:binding(),records:{}}]){const{file}=fixture(t,state);const r=inspectCheckpoint(file);assert.equal(r.inferredDirection,null);assert.equal(r.migrationComplete,null);assert.equal(r.counts.savedRows+r.counts.savedRecords,0);assert.equal(r.sourcePlanVerified,false);}
});
test('attachment receipt byte evidence distinguishes old, current and malformed metadata',t=>{
 const{file}=fixture(t,{resume:binding(),rows:{2:{recordId:'rec',uploadedTokens:{old:{name:'n',uploadedAt:stamp},valid:uploaded(),bad:uploaded({size:'3'})}}}});const r=inspectCheckpoint(file);assert.deepEqual(r.rows[0].uploads.map(x=>[x.sourceToken,x.byteEvidence]),[['bad','malformed'],['old','not-recorded'],['valid','recorded']]);assert.equal(r.rows[0].uploads[0].size,undefined);
});
test('own prototype-like record and token keys stay ordinary data',t=>{
 const state=JSON.parse('{"records":{"__proto__":{"downloadedTokens":{"constructor":{"downloadedAt":"'+stamp+'"}}},"constructor":{"writtenCells":{}}}}');state.resume=binding();const{file}=fixture(t,state);const r=inspectCheckpoint(file);assert.deepEqual(r.records.map(x=>x.recordId),['__proto__','constructor']);assert.equal(r.records[0].downloads[0].sourceToken,'constructor');assert.equal(r.counts.savedRecords,2);
});
for(const state of [null,[],{rows:[]},{records:{r:true}},{resume:binding(3)},{resume:{...binding(),scopeHash:'bad'}},{resume:binding(),rows:{2:{recordId:'rec',complete:'yes'}}},{rows:{2:{uploadedTokens:{t:1}}}},{records:{r:{writtenCells:{A:{row:0,writtenAt:stamp}}}}},{rows:{2:{recordId:'rec'}},records:{r:{}}}])test(`invalid structure cannot produce a partial report: ${JSON.stringify(state).slice(0,55)}`,t=>{
 const{file}=fixture(t,state);const raw=fs.readFileSync(file);assert.throws(()=>inspectCheckpoint(file),/Cannot inspect/);assert.deepEqual(fs.readFileSync(file),raw);
});
for(const raw of [Buffer.from([0xff]),Buffer.from('{'),Buffer.from('{"resume":{},"resume":null}'),Buffer.from('{"rows":{"2":{},"\\u0032":{}}}')])test(`invalid bytes, JSON and repeated decoded keys stop with no writes: ${raw.toString('hex').slice(0,25)}`,t=>{
 const{file}=fixture(t,{});fs.writeFileSync(file,raw);assert.throws(()=>inspectCheckpoint(file),/Cannot inspect/);assert.deepEqual(fs.readFileSync(file),raw);
});
test('valid JSON strings containing syntax-like characters and UTF8 BOM remain readable',t=>{
 const{file}=fixture(t,{resume:binding(),metadata:{text:'a \\" } { [ ] : , 😀',list:[null,true,false,-1,1.2e30,{key:'value'}]}});const raw=Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),fs.readFileSync(file)]);fs.writeFileSync(file,raw);const r=inspectCheckpoint(file);assert.equal(r.unrecognizedTopLevelFields,1);assert.equal(r.checkpointSha256,checksum(raw));assert.equal(r.resumeEligibilityChecked,false);
});
test('deep JSON metadata is bounded and does not bypass a complete report',t=>{
 const{file}=fixture(t,{});fs.writeFileSync(file,'{"extra":'+ '['.repeat(300)+'0'+']'.repeat(300)+'}');assert.throws(()=>inspectCheckpoint(file),/deeply nested/);
});
test('inspection does not acquire a lock or invoke any filesystem mutator',t=>{
 const{root,file}=fixture(t,{resume:binding()});const lock=file+'.lock';fs.mkdirSync(lock);fs.writeFileSync(path.join(lock,'owner.json'),'KEEP');const before=fs.readdirSync(root).sort();const saved=new Map();const names=['writeFileSync','mkdirSync','mkdtempSync','renameSync','unlinkSync','rmdirSync','rmSync','copyFileSync','linkSync','symlinkSync'];try{for(const key of names){saved.set(key,fs[key]);fs[key]=()=>assert.fail('unexpected mutation '+key);}const r=inspectCheckpoint(file);assert.equal(r.readOnly,true);}finally{for(const[key,value]of saved)fs[key]=value;}assert.deepEqual(fs.readdirSync(root).sort(),before);assert.equal(fs.readFileSync(path.join(lock,'owner.json'),'utf8'),'KEEP');
});
test('only the checkpoint is opened; receipts cannot make inspection read arbitrary files',t=>{
 const{root,file}=fixture(t,{resume:binding(),records:{rec:{downloadedTokens:{t:downloaded()}}}});const open=fs.openSync,calls=[];fs.openSync=(...args)=>{calls.push(args);return open(...args)};try{inspectCheckpoint(file);}finally{fs.openSync=open;}assert.deepEqual(calls,[[file,'r']]);assert.deepEqual(fs.readdirSync(root),['checkpoint.json']);
});
test('a concurrent writer cannot mix the inspection snapshot, including an open-file replacement refusal',t=>{
 const{file}=fixture(t,{resume:binding(),rows:{2:{recordId:'before'}}});
 const old=fs.readFileSync(file),replacement=JSON.stringify({resume:binding(),rows:{3:{recordId:'after'}}});
 const read=fs.readFileSync;let attempted=false,writerRefusal=null;
 fs.readFileSync=(...args)=>{
  if(typeof args[0]==='number'&&!attempted){
   attempted=true;fs.writeFileSync(file+'.new',replacement);
   try{fs.renameSync(file+'.new',file);}
   catch(error){
    // This is the competing writer's error, not an error in the reader.
    // Windows can refuse replacement until the read handle is closed.
    if(!['EACCES','EPERM','EBUSY'].includes(error.code))throw error;
    writerRefusal=error.code;
   }
  }
  return read(...args);
 };
 let report;try{report=inspectCheckpoint(file);}finally{fs.readFileSync=read;}
 assert(attempted);assert.equal(report.checkpointSha256,checksum(old));assert.equal(report.rows[0].recordId,'before');
 if(writerRefusal){
  assert.deepEqual(fs.readFileSync(file),old,'a refused writer must not alter the old checkpoint');
  fs.renameSync(file+'.new',file); // The reader has closed its handle now.
 }
 assert.equal(fs.readFileSync(file,'utf8'),replacement);
 assert.equal(inspectCheckpoint(file).rows[0].recordId,'after');
 t.diagnostic(writerRefusal?'competing replacement was refused until close: '+writerRefusal:'competing replacement succeeded during read');
});

test('read-only aliases preserve link identity and missing targets are not initialized',t=>{
 const{root,file}=fixture(t,{resume:binding()});const alias=path.join(root,'alias.json');fs.symlinkSync(file,alias);const inode=fs.lstatSync(alias).ino;assert.equal(inspectCheckpoint(alias).resumeVersion,1);assert.equal(fs.lstatSync(alias).ino,inode);assert.equal(fs.readlinkSync(alias),file);fs.unlinkSync(file);assert.throws(()=>inspectCheckpoint(alias),/Cannot read/);assert.deepEqual(fs.readdirSync(root),['alias.json']);
});
test('missing files, parent directories and directory paths remain unchanged',t=>{
 const{root}=fixture(t,{});for(const target of [root,path.join(root,'absent.json'),path.join(root,'missing','file.json')])assert.throws(()=>inspectCheckpoint(target),/Cannot read/);assert.deepEqual(fs.readdirSync(root),['checkpoint.json']);
});
test('standalone CLI emits exactly JSON and leaves a paused checkpoint and lock untouched',t=>{
 const{root,file}=fixture(t,{resume:binding(2),unconfirmedCreation:{rowNumber:2,reason:'PRIVATE_DIAGNOSTIC',observedAt:stamp}});fs.mkdirSync(file+'.lock');const before=fs.readFileSync(file),entries=fs.readdirSync(root).sort();const r=run(['--inspect-state',file]);assert.equal(r.status,0,r.stderr);assert.equal(r.stderr,'');const report=JSON.parse(r.stdout);assert.equal(report.status,'requires-review');assert(!r.stdout.includes('PRIVATE'));assert.deepEqual(fs.readFileSync(file),before);assert.deepEqual(fs.readdirSync(root).sort(),entries);
});
test('conflicting or repeated inspection options fail before accessing any file',t=>{
 const{root}=fixture(t,{});const file=path.join(root,'missing','state.json');for(const extra of [['--dry-run'],['--state-file','PRIVATE_VALUE'],['--direction','PRIVATE_VALUE'],['--inspect-state','PRIVATE_VALUE'],['--yes'],['PRIVATE_VALUE'],['--PRIVATE_VALUE'],['--inspect-state=PRIVATE_VALUE']]){const r=run(['--inspect-state',file,...extra]);assert.notEqual(r.status,0);assert.equal(r.stdout,'');assert(!r.stderr.includes('PRIVATE_VALUE'));assert.match(r.stderr,/standalone|exactly once/);}assert(!fs.existsSync(path.join(root,'missing')));
});
test('standalone CLI errors are controlled and never print raw file data or paths',t=>{
 const{root,file}=fixture(t,{});fs.writeFileSync(file,'PRIVATE_BAD_JSON');for(const target of [file,path.join(root,'PRIVATE_ABSENT')]){const r=run(['--inspect-state',target]);assert.equal(r.status,1);assert.equal(r.stdout,'');assert(!r.stderr.includes('PRIVATE'));assert(!r.stderr.includes(root));assert(!r.stderr.includes(' at '));}
});

test('contradictory recorded direction is reported as unknown and requires review',t=>{const{file}=fixture(t,{resume:binding(2),records:{rec:{}},unconfirmedCreation:{rowNumber:2,observedAt:stamp}});const r=inspectCheckpoint(file);assert.equal(r.inferredDirection,null);assert.equal(r.status,'requires-review');assert(r.holds.some(x=>x.kind==='conflicting-direction-evidence'));});
