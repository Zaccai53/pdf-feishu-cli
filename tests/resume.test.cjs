const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

const cli = process.env.MIGRATION_TEST_CLI || path.resolve(__dirname, '../src/migrate-invoice-attachments.js');
const pdf = token => `%PDF-1.4\nSynthetic invoice ${token}\n%%EOF\n`;

function fixture(t, direction = 'base-to-sheet') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-migration-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'fake-bin');
  fs.mkdirSync(bin);
  const mock = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path');
const root=process.env.MIGRATION_TEST_ROOT,args=process.argv.slice(2);
const data=JSON.parse(fs.readFileSync(path.join(root,'input.json'),'utf8'));
const option=name=>args[args.indexOf(name)+1];
const schema=data.fields||[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:'text'}];
const log=JSON.parse(fs.readFileSync(path.join(root,'log.json'),'utf8'));
log.push({args,cwd:process.cwd()});fs.writeFileSync(path.join(root,'log.json'),JSON.stringify(log));
const replies=data.commandReplies||{},replyKey=args[1]+':'+(args.includes('--offset')?option('--offset'):'');
const reply=Object.hasOwn(replies,replyKey)?replies[replyKey]:replies[args[1]];
if(reply){
 if(reply.stdoutBase64)process.stdout.write(Buffer.from(reply.stdoutBase64,'base64'));
 if(reply.stderrBase64)process.stderr.write(Buffer.from(reply.stderrBase64,'base64'));
 if(Object.hasOwn(reply,'rawStdout'))process.stdout.write(reply.rawStdout);
 if(Object.hasOwn(reply,'rawStderr'))process.stderr.write(reply.rawStderr);
 if(reply.signal)process.kill(process.pid,reply.signal);
 if(Object.hasOwn(reply,'status'))process.exit(reply.status);
 if(args[1]==='+record-upload-attachment'&&reply.body?.ok===false)fs.writeFileSync(path.join(root,'upload-no-effect.json'),JSON.stringify({callCount:log.length,recordId:option('--record-id')}));
 if(reply.stderr){console.log('synthetic operation log');console.error(JSON.stringify(reply.body));}
 else console.log(JSON.stringify(reply.body));
 process.exit(0);
}

if(args[0]==='base'&&args[1]==='+record-list'){
 if(data.requiredQuery){
  for(const key of ['filter-json','sort-json'])if(Object.hasOwn(data.requiredQuery,key)&&option('--'+key)!==JSON.stringify(data.requiredQuery[key])){console.error('synthetic source requires the unchanged query on every page');process.exit(92);}
 }
 const offset=Number(option('--offset')||0);
 if(data.emptyHasMore && offset){console.error('unexpected second request after an empty page');process.exit(2);}
 const source=data.queryRecords||data.records;
 const records=data.emptyHasMore?[]:data.pageSize?source.slice(offset,offset+data.pageSize):source;
 const more=data.emptyHasMore||Boolean(data.pageSize&&offset+records.length<source.length);
 if(data.listOutputs||Object.hasOwn(data,'listOutput')){console.log(JSON.stringify(data.listOutputs?data.listOutputs[offset]:data.listOutput));process.exit(0);}
 let body={records,has_more:more};
 if(data.listFormat==='matrix'){
  const fields=['Title','Files'];body={fields,record_id_list:records.map(r=>r.record_id),data:records.map(r=>fields.map(f=>r.fields[f])),has_more:more};
 }
 if(data.revisionChanges)body.rev=offset?2:1;
 if(data.listMalformed)body={message:'synthetic unexpected payload'};
 console.log(JSON.stringify(data.bareMatrix?body:{data:body}));
}
else if(args[0]==='sheets'&&args[1]==='+workbook-info')console.log(JSON.stringify({ok:true,data:{sheets:[{sheet_id:'tab-fixture',title:'Sheet',row_count:2}]}}));
else if(args[0]==='base'&&args[1]==='+table-list'){
 const tables=data.tables||[{id:'table-fixture',name:'Invoices'}],offset=args.includes('--offset')?Number(option('--offset')):0,size=data.tablePageSize||Number(option('--limit')||100);
 console.log(JSON.stringify({ok:true,data:{tables:tables.slice(offset,offset+size),total:tables.length}}));
}
else if(args[0]==='base'&&args[1]==='+field-list'){
 if(data.fieldListDenied){console.error('synthetic Base field permission denied');process.exit(2);}
 const offset=args.includes('--offset')?Number(option('--offset')):0;
 if(data.fieldPages){const page=data.fieldPages.shift();fs.writeFileSync(path.join(root,'input.json'),JSON.stringify(data));console.log(JSON.stringify(page));process.exit(0);}
 const size=data.fieldPageSize||Number(option('--limit')||300);
 console.log(JSON.stringify({ok:true,data:{fields:schema.slice(offset,offset+size),total:schema.length}}));
}
else if(args[0]==='sheets'&&args[1]==='+cells-get'){
 if(args.includes('--value-render-option')||option('--range').includes('!')||option('--include')!=='value'||!args.includes('--skip-hidden=false')){console.error('invalid current Sheets read flags');process.exit(2);}
 const range=option('--range'),parts=range.match(/^([A-Z]+)([0-9]+)(?::([A-Z]+)([0-9]+))?$/);
 if(!parts){console.error('bad test range');process.exit(2);}
 const toCol=s=>[...s].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0);
 const letter=n=>{let s='';while(n){n--;s=String.fromCharCode(65+n%26)+s;n=Math.floor(n/26)}return s};
 const first=Number(parts[2]),last=Number(parts[4]||first),left=toCol(parts[1]),right=toCol(parts[3]||parts[1]);
 const saved=JSON.parse(fs.readFileSync(path.join(root,'cells.json'),'utf8'));
 const isReadback=Object.hasOwn(saved,range);
 if((isReadback&&data.readbackOutput)||(!isReadback&&first!==1&&data.sheetOutput)){console.log(JSON.stringify(isReadback?data.readbackOutput:data.sheetOutput));process.exit(0);}
 if(first===1&&data.headerOutput){console.log(JSON.stringify(data.headerOutput));process.exit(0);}
 const values=isReadback?[[data.readbackWrong?'wrong':saved[range]]]:first===1?[data.headers||['Title','Files']]:data.values;
 const columns=Array.from({length:right-left+1},(_,i)=>letter(left+i));
 const cells=Array.from({length:last-first+1},(_,r)=>columns.map((_,c)=>data.typedCells&&!isReadback&&first!==1?(values[r]?.[c]||{}):{value:values[r]?.[c]??null}));
 console.log(JSON.stringify({ok:true,data:{has_more:false,ranges:[{range,actual_range:range,row_indices:Array.from({length:cells.length},(_,i)=>first+i),col_indices:columns,cells}]}}));
}

else if((args[0]==='docs'&&args[1]==='+media-download')||(args[0]==='base'&&args[1]==='+record-download-attachment')){
 const native=args[1]==='+record-download-attachment',token=option(native?'--file-token':'--token');
 if(!native&&data.direction==='base-to-sheet'){console.error('Base attachment requires record context and Base download command');process.exit(2);}
 if(native){
  if(data.direction!=='base-to-sheet'){console.error('Sheet attachments must retain the docs download route');process.exit(2);}
  if(option('--base-token')!==(data.expectedBaseToken||'base-fixture')||option('--table-id')!==(data.expectedTableId||'table-fixture')){console.error('wrong Base download scope');process.exit(2);}
  const record=data.records.find(record=>record.record_id===option('--record-id'));
  if(args.filter(arg=>arg==='--file-token').length!==1||args.includes('--token')||!record||!Object.values(record.fields).some(value=>Array.isArray(value)&&value.some(item=>item.file_token===token))){console.error('Base download must filter one attachment in its owning record');process.exit(2);}
  if(!option('--output').startsWith('./')||path.isAbsolute(option('--output'))||!args.includes('--overwrite')){console.error('expected relative temporary file output');process.exit(2);}
  if(data.unavailableTokens?.includes(token)){console.error('synthetic token missing in Base attachment metadata');process.exit(2);}
 }
 // Optional strict byte limit models a 255-byte filesystem component on any test host.
 if(data.filenameByteLimit&&Buffer.byteLength(path.basename(option('--output')))>data.filenameByteLimit){console.error('Synthetic filesystem ENAMETOOLONG: filename exceeds byte limit');process.exit(2);}
 const mode=data.downloadModes?.[token]||data.downloadMode;
 if(mode==='denied'){console.error('synthetic Base attachment permission denied');process.exit(2);}
 if(mode==='missing'){console.log('{}');process.exit(0);}
 fs.writeFileSync(path.resolve(option('--output')), mode==='empty'?'':Object.hasOwn(data.downloadContents||{},token)?data.downloadContents[token]:'%PDF-1.4\\nSynthetic invoice '+token+'\\n%%EOF\\n');
 if(mode==='fail'){console.error('synthetic download failure');process.exit(2);}
 console.log(JSON.stringify(native?{ok:true,data:{downloaded:[{record_id:option('--record-id'),file_token:token,saved_path:path.resolve(option('--output'))}]}}:{}));
}else if(args[0]==='base'&&args[1]==='+record-batch-create'){
 if(data.requireCreationIntent){
  const state=JSON.parse(fs.readFileSync(path.join(root,'state.json'),'utf8'));
  if(state.resume.version!==2||state.unconfirmedCreation?.rowNumber!==2){console.error('creation started without a durable intent');process.exit(93);}
  fs.writeFileSync(path.join(root,'observed-intent.json'),JSON.stringify(state.unconfirmedCreation));
 }
 const body=JSON.parse(option('--json'));
 // Canonical base/v3 batch-create contract: each entry is a field map.
 // A permissive fake used to accept any JSON, hiding the old fields/rows body.
 if(!Array.isArray(body.create_records)||body.create_records.length!==1||body.fields||body.rows){
  console.error('batch_create requires create_records field maps');process.exit(2);
 }
 const fields=Object.fromEntries(Object.entries(body.create_records[0]).map(([ref,value])=>{const field=schema.find(f=>(f.id||f.field_id)===ref||(f.name||f.field_name)===ref);return [field?(field.name||field.field_name):ref,value]}));
 if(Array.isArray(data.ignoredFields))for(const field of data.ignoredFields)delete fields[field.name];
 const record={record_id:'rec-created-'+log.length,fields};
 const file=path.join(root,'created-records.json');
 const records=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[];
 records.push(record);fs.writeFileSync(file,JSON.stringify(records));
 if(data.creationFailureAfterPersist==='nonzero'){console.error('synthetic failure after remote create');process.exit(2);}
 if(data.creationFailureAfterPersist==='signal'){process.kill(process.pid,'SIGTERM');}
 if(data.creationFailureAfterPersist==='ok-false'){console.log(JSON.stringify({ok:false,error:{message:'synthetic transport failure after remote create'}}));process.exit(0);}
 const result={record_id_list:[record.record_id]};
 if(Object.hasOwn(data,'ignoredFields'))result.ignored_fields=data.ignoredFields;
 let reply=data.createEnvelope?{ok:true,data:result}:result;
 if(Object.hasOwn(data,'creationReply'))reply=data.creationReply;
 else if(data.creationShape==='direct')reply={record_id:record.record_id};
 else if(data.creationShape==='records')reply={records:[record]};
 else if(data.creationShape==='nested metadata')reply={records:[{...record,metadata:{record_id:'unrelated-diagnostic'}}]};
 else if(data.creationShape==='wrapped records')reply={ok:true,data:{records:[record]}};
 else if(data.creationShape==='items')reply={items:[record]};
 else if(data.creationShape==='data array')reply={data:[record]};
 else if(data.creationShape==='root array')reply=[record];
 else if(data.creationShape==='same locations')reply={record_id_list:[record.record_id],data:{record_id_list:[record.record_id]}};
 if(data.creationOutput==='empty')process.exit(0);
 if(data.creationOutput==='whitespace'){console.log('   ');process.exit(0);}
 if(data.creationOutput==='stderr'){console.error(JSON.stringify(reply));process.exit(0);}
 if(data.creationCorruptOutput){const raw=Buffer.from(JSON.stringify({...reply,diagnostic:'PRIVATE_BYTE_MARKER'})),marker=Buffer.from('PRIVATE_BYTE_MARKER'),at=raw.indexOf(marker);process[data.creationCorruptOutput].write(Buffer.concat([raw.subarray(0,at),Buffer.from([255]),raw.subarray(at+marker.length)]));process.exit(0);}
 console.log(JSON.stringify(reply));
}
else if(args[0]==='base'&&args[1]==='+record-upload-attachment'){
 if(data.requireUploadIntent){
  const state=JSON.parse(fs.readFileSync(path.join(root,'state.json'),'utf8')),hold=state.unconfirmedAttachmentUpload;
  if(state.resume.version!==2||hold?.recordId!==option('--record-id')||hold.fieldId!==option('--field-id')){console.error('upload started without a durable intent');process.exit(94);}
  fs.writeFileSync(path.join(root,'observed-upload-intent.json'),JSON.stringify(hold));
 }
 if(args.includes('--name')){console.error('--name is no longer supported; attachment names come from file basenames');process.exit(2);}
 const file=path.resolve(option('--file'));
 log[log.length-1].file={name:path.basename(file),content:fs.readFileSync(file,'utf8')};
 fs.writeFileSync(path.join(root,'log.json'),JSON.stringify(log));
 const fail=path.join(root,'fail-once');
 if(fs.existsSync(fail)&&fs.readFileSync(fail,'utf8')==='upload'){fs.unlinkSync(fail);fs.writeFileSync(path.join(root,'upload-no-effect.json'),JSON.stringify({callCount:log.length,recordId:option('--record-id')}));console.error('synthetic upload failure');process.exit(2);}
 const ledger=path.join(root,'appended-attachments.json'),appended=fs.existsSync(ledger)?JSON.parse(fs.readFileSync(ledger,'utf8')):[];
 appended.push({recordId:option('--record-id'),fieldId:option('--field-id'),name:path.basename(file),fileToken:'uploaded-'+(appended.length+1)});
 fs.writeFileSync(ledger,JSON.stringify(appended));
 const uploadFailure=!data.uploadFailureOnIndex||appended.length===data.uploadFailureOnIndex?data.uploadFailureAfterPersist:undefined;
 if(uploadFailure==='nonzero'){console.error('synthetic failure after append');process.exit(2);}
 if(uploadFailure==='signal'){process.kill(process.pid,'SIGTERM');}
 if(uploadFailure==='ok-false'){console.log(JSON.stringify({ok:false,error:{message:'synthetic failure after append'}}));process.exit(0);}
 if(data.uploadCorruptOutput){process[data.uploadCorruptOutput].write(Buffer.concat([Buffer.from('{\"diagnostic\":\"PRIVATE_'),Buffer.from([255]),Buffer.from('\"}') ]));process.exit(0);}
 console.log('{}');
}
else if(args[0]==='sheets'&&args[1]==='+cells-set'){
 const cell=option('--range'),fail=path.join(root,'fail-once');
 if(fs.existsSync(fail)&&fs.readFileSync(fail,'utf8')===cell){fs.unlinkSync(fail);console.error('synthetic write failure');process.exit(2);}
 const file=path.join(root,'cells.json'),cells=JSON.parse(fs.readFileSync(file,'utf8'));
 if(args.includes('--values')||!args.includes('--cells')){console.error('current Sheets writes require --cells');process.exit(2);}
 const input=JSON.parse(option('--cells'));
 if(input.length!==1||input[0].length!==1||!Object.hasOwn(input[0][0],'value')){console.error('expected one typed cell');process.exit(2);}
 if(!data.writeNoop)cells[cell]=input[0][0].value;fs.writeFileSync(file,JSON.stringify(cells));console.log('{}');
}else{console.error('Unexpected fake lark command');process.exit(90);}
`;
  fs.writeFileSync(path.join(bin, 'lark-cli'), mock, { mode: 0o755 });
  // Windows cannot execute the fixture's Unix shebang script from PATH.
  // Keep the same synthetic CLI process and argv, launching it through Node
  // only at the test transport boundary; production invocation is unchanged.
  const transport = path.join(root, 'fake-lark-transport.cjs');
  fs.writeFileSync(transport, `const cp=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),original=cp.spawnSync;
cp.spawnSync=function(command,args,options){
 const file=path.join(process.env.MIGRATION_TEST_ROOT,'fake-bin','lark-cli');
 return command==='lark-cli'&&fs.existsSync(file)
  ? original(process.execPath,[file,...args],options)
  : original(command,args,options);
};
`);
  const transportArgs = process.platform === 'win32' ? ['--require', transport] : [];
  const prompter = path.join(root, 'fake-prompter.cjs');
  fs.writeFileSync(prompter, `const answers=JSON.parse(process.env.MIGRATION_TEST_ANSWERS);
require('node:readline').createInterface=()=>Object.assign(new(require('node:events').EventEmitter)(),{question(prompt,callback){
 if(!answers.length)throw Error('Unscripted prompt: '+prompt);
 const answer=answers.shift();queueMicrotask(()=>callback(answer));
},close(){this.emit('close')}});
process.on('beforeExit',()=>{if(answers.length){console.error('Unused scripted answers');process.exitCode=91;}});
`);
  const data = {
    direction,
    records: ['A', 'B'].map(id => ({ record_id: `rec-${id}`, fields: {
      Title: `Invoice ${id}`, Files: [{ file_token: `token-${id}`, name: `${id}.pdf` }],
    } })),
    values: [['Invoice A', [{ fileToken: 'token-A', name: 'A.pdf' }]]],
  };
  for (const [name, value] of Object.entries({ 'input.json': data, 'log.json': [], 'cells.json': {} })) {
    fs.writeFileSync(path.join(root, name), JSON.stringify(value));
  }
  const args = direction === 'base-to-sheet' ? [
    '--direction', direction, '--base-token', 'base-fixture', '--table-id', 'table-fixture',
    '--base-attachment-field', 'Files', '--spreadsheet-token', 'sheet-fixture', '--sheet-id', 'tab-fixture',
    '--sheet-attachment-col', 'B', '--field-map', '{"Title":"A"}', '--download-dir', path.join(root, 'downloads'),
  ] : [
    '--spreadsheet-token', 'sheet-fixture', '--sheet-id', 'tab-fixture', '--range', 'A2:B2',
    '--attachment-col', 'B', '--base-token', 'base-fixture', '--table-id', 'table-fixture',
    '--base-attachment-field', 'Files', '--field-map', '{"A":"Title"}', '--temp-dir', path.join(root, 'cache'),
  ];
  args.push('--state-file', path.join(root, 'state.json'));
  return {
    root, args, data,
    update() { fs.writeFileSync(path.join(root, 'input.json'), JSON.stringify(data)); },
    run(extra = [], { preload, script = cli } = {}) { return spawnSync(process.execPath, [...transportArgs, ...(preload ? ['--require', preload] : []), script, ...args, ...extra], {
      cwd: root, env: { PATH: bin, MIGRATION_TEST_ROOT: root }, encoding: 'utf8', timeout: 15000,
    }); },
    start(extra = [], { preload } = {}) {
      const child=spawn(process.execPath,[...transportArgs,...(preload?['--require',preload]:[]),cli,...args,...extra],{
        cwd:root,env:{PATH:bin,MIGRATION_TEST_ROOT:root},stdio:['ignore','pipe','pipe'],
      });
      let stdout='',stderr='';child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});
      const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(status,signal)=>resolve({status,signal,stdout,stderr}))});
      return {child,done};
    },
    runInteractive(extra = [], answers = []) { return spawnSync(process.execPath, [...transportArgs, '--require', prompter, cli, ...args, ...extra], {
      cwd: root, env: { PATH: bin, MIGRATION_TEST_ROOT: root, MIGRATION_TEST_ANSWERS:JSON.stringify(answers) }, encoding:'utf8', timeout:15000,
    }); },
    read(name) { return JSON.parse(fs.readFileSync(path.join(root, name), 'utf8')); },
    calls() { return this.read('log.json'); },
    state() { return this.read('state.json'); },
  };
}

function succeeds(result) { assert.equal(result.status, 0, result.stderr || result.error?.message); }
function refuses(result) { assert.notEqual(result.status, 0, result.stdout); }
const mutations = calls => calls.filter(c => ['+cells-set', '+record-batch-create', '+record-upload-attachment', '+media-download', '+record-download-attachment'].includes(c.args[1]));

function sourceMatrix(records, changes = {}) {
  return { fields: ['Title', 'Files'], field_id_list: ['fld-title', 'fld-files'], field_type_list: ['text', 'attachment'],
    record_id_list: records.map(record => record.record_id),
    data: records.map(record => [record.fields.Title, record.fields.Files]),
    has_more: false, timezone: 'Asia/Shanghai', ...changes };
}
function matrixFixture(t) {
  const f = fixture(t); f.data.listOutput = sourceMatrix(f.data.records); f.update(); return f;
}
function noReverseEffects(f, result) {
  refuses(result); assert.match(result.stderr, /record.list|field bindings/i);
  assert.deepEqual(mutations(f.calls()), []);
  for (const name of ['state.json', 'downloads']) assert(!fs.existsSync(path.join(f.root, name)), name);
  assert.deepEqual(f.read('cells.json'), {});
}

const exportRecord = (id, token, field = 'Files') => ({ record_id: id, fields: {
  Title: id, [field]: [{ file_token: token, name: 'invoice.pdf' }],
} });
const exportReceipt = (f, id, token) => f.state().records[id].downloadedTokens[token];
function exportFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? exportFiles(file) : [file];
  });
}
function legacyExportLayout(f) {
  // The 0.1.17 layout is a baseline fixture, independent of the new layout.
  const state = f.state(), files = [];
  for (const [id, record] of Object.entries(state.records || {})) for (const receipt of Object.values(record.downloadedTokens)) {
    const directory = path.join(f.root, 'downloads', id.replace(/[\\/:*?"<>|]/g, '_').slice(0, 180));
    const legacy = path.join(directory, path.basename(receipt.path));
    fs.mkdirSync(directory, { recursive: true });
    if (path.resolve(receipt.path) !== legacy) fs.renameSync(receipt.path, legacy);
    receipt.path = legacy; files.push(legacy);
  }
  fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state));
  return files;
}

// This is an explicit operator-review fixture, never an automatic retry path.
// The fake CLI proves it rejected BEFORE appending; production errors do not.
function reviewSyntheticRejectedUpload(f, { notStarted = false } = {}) {
  const state = f.state(), hold = state.unconfirmedAttachmentUpload;
  assert(hold, 'review requires a held upload');
  if (notStarted) {
    assert.equal(uploadCalls(f).length, 0);
    assert(!fs.existsSync(path.join(f.root, 'appended-attachments.json')));
  } else {
    const proof = f.read('upload-no-effect.json');
    assert.equal(proof.recordId, hold.recordId);
    assert.equal(f.calls()[proof.callCount - 1].args[1], '+record-upload-attachment');
    assert.deepEqual(mutations(f.calls().slice(proof.callCount)), []);
  }
  delete state.unconfirmedAttachmentUpload;
  state.resume.version = 1;
  fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state));
}

for (const dimension of ['base', 'table', 'attachment field']) test(`Export paths: isolate the same record across ${dimension} sources`, t => {
  const a = fixture(t), b = fixture(t);
  a.data.records = [exportRecord('recSameRecord', 'token-A')];
  b.data.records = [exportRecord('recSameRecord', 'token-B', dimension === 'attachment field' ? 'OtherFiles' : 'Files')];
  if (dimension === 'base') { b.data.expectedBaseToken = 'other-base'; setOption(b, '--base-token', 'other-base'); }
  if (dimension === 'table') { b.data.expectedTableId = 'other-table'; setOption(b, '--table-id', 'other-table'); }
  if (dimension === 'attachment field') setOption(b, '--base-attachment-field', 'OtherFiles');
  setOption(b, '--download-dir', path.join(a.root, 'downloads')); a.update(); b.update();
  succeeds(a.run()); succeeds(b.run());
  const first = exportReceipt(a, 'recSameRecord', 'token-A'), second = exportReceipt(b, 'recSameRecord', 'token-B');
  assert.notEqual(first.path, second.path);
  assert.equal(fs.readFileSync(first.path, 'utf8'), pdf('token-A'));
  assert.equal(fs.readFileSync(second.path, 'utf8'), pdf('token-B'));
  for (const f of [a, b]) { const before = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []); }
});

test('Export paths: concurrent attachment-field exports retain both owning files', async t => {
  const a = fixture(t), b = fixture(t);
  a.data.records = [exportRecord('recSameRecord', 'token-A')]; b.data.records = [exportRecord('recSameRecord', 'token-B', 'OtherFiles')];
  setOption(b, '--base-attachment-field', 'OtherFiles'); setOption(b, '--download-dir', path.join(a.root, 'downloads')); a.update(); b.update();
  const gate = gatePreload(a, '+record-download-attachment'), running = a.start([], { preload: gate.preload });
  let completed;
  try { await waitForFile(gate.ready); succeeds(b.run()); }
  finally { fs.writeFileSync(gate.release, 'release'); completed = await running.done; }
  succeeds(completed);
  assert.equal(fs.readFileSync(exportReceipt(a, 'recSameRecord', 'token-A').path, 'utf8'), pdf('token-A'));
  assert.equal(fs.readFileSync(exportReceipt(b, 'recSameRecord', 'token-B').path, 'utf8'), pdf('token-B'));
});

for (const [name, ids] of [
  ['case-sensitive opaque IDs', ['recAaBbCcDd', 'recaAbBcCdD']],
  ['IDs sharing the old sanitized name', ['rec/A', 'rec:A']],
]) test(`Export paths: preserve distinct files for ${name}`, t => {
  const f = fixture(t); f.data.records = ids.map((id, i) => exportRecord(id, `token-${i}`)); f.update(); succeeds(f.run());
  const files = ids.map((id, i) => exportReceipt(f, id, `token-${i}`).path);
  assert.notEqual(files[0].normalize('NFC').toLowerCase(), files[1].normalize('NFC').toLowerCase());
  files.forEach((file, i) => assert.equal(fs.readFileSync(file, 'utf8'), pdf(`token-${i}`)));
  const before = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
});

test('Export paths: dot record IDs cannot place files above the download directory', t => {
  const f = fixture(t); f.data.records = ['.', '..'].map((id, i) => exportRecord(id, `token-${i}`)); f.update(); succeeds(f.run());
  for (const [i, id] of ['.', '..'].entries()) {
    const file = exportReceipt(f, id, `token-${i}`).path, relative = path.relative(path.join(f.root, 'downloads'), file);
    assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    assert.equal(fs.readFileSync(file, 'utf8'), pdf(`token-${i}`));
  }
});

test('Export paths: reuse verified completed legacy downloads without remote effects', t => {
  const f = fixture(t); succeeds(f.run()); const legacy = legacyExportLayout(f), beforeState = f.state(), before = f.calls().length;
  succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
  const after = f.state(); assert.deepEqual(after.resume, beforeState.resume);
  for (const [id, token] of [['rec-A', 'token-A'], ['rec-B', 'token-B']]) {
    const receipt = after.records[id].downloadedTokens[token];
    assert.notEqual(receipt.path, beforeState.records[id].downloadedTokens[token].path);
    assert.equal(receipt.downloadedAt, beforeState.records[id].downloadedTokens[token].downloadedAt);
    assert.equal(fs.readFileSync(receipt.path, 'utf8'), pdf(token));
  }
  legacy.forEach((file, i) => assert.equal(fs.readFileSync(file, 'utf8'), pdf(`token-${i ? 'B' : 'A'}`)));
});

test('Export paths: partial legacy progress only downloads its unfinished attachment', t => {
  const f = fixture(t); f.data.downloadModes = { 'token-B': 'fail' }; f.update(); refuses(f.run());
  const [legacy] = legacyExportLayout(f); delete f.data.downloadModes; f.update(); const before = f.calls().length;
  succeeds(f.run()); const calls = f.calls().slice(before);
  assert.deepEqual(calls.filter(c => c.args[1] === '+record-download-attachment').map(c => callOption(c, '--file-token')), ['token-B']);
  assert(!calls.some(c => c.args[1] === '+cells-set' && ['A2', 'B2'].includes(callOption(c, '--range'))));
  assert.notEqual(exportReceipt(f, 'rec-A', 'token-A').path, legacy);
});

test('Export paths: repair a mismatched legacy file without replacing it', t => {
  const f = fixture(t); succeeds(f.run()); const [legacy] = legacyExportLayout(f); fs.writeFileSync(legacy, 'another export owns these bytes'); const before = f.calls().length;
  succeeds(f.run()); const calls = f.calls().slice(before);
  assert.deepEqual(calls.filter(c => c.args[1] === '+record-download-attachment').map(c => callOption(c, '--file-token')), ['token-A']);
  assert.equal(fs.readFileSync(legacy, 'utf8'), 'another export owns these bytes');
  assert.equal(fs.readFileSync(exportReceipt(f, 'rec-A', 'token-A').path, 'utf8'), pdf('token-A'));
});

test('Export paths: legacy symlinks remain untouched while a fresh regular file is downloaded', t => {
  const f = fixture(t); succeeds(f.run()); const [legacy] = legacyExportLayout(f), outside = path.join(f.root, 'owned-sentinel');
  fs.writeFileSync(outside, pdf('token-A')); fs.unlinkSync(legacy); fs.symlinkSync(outside, legacy);
  succeeds(f.run()); assert(fs.lstatSync(legacy).isSymbolicLink()); assert.equal(fs.readFileSync(outside, 'utf8'), pdf('token-A'));
  assert(fs.lstatSync(exportReceipt(f, 'rec-A', 'token-A').path).isFile());
});

test('Export paths: recheck the copied bytes if a legacy path changes during reuse', t => {
  const f = fixture(t); succeeds(f.run()); const [legacy] = legacyExportLayout(f), preload = path.join(f.root, 'copy-race.cjs'), marker = path.join(f.root, 'copy-race-entered');
  fs.writeFileSync(preload, `const fs=require('node:fs'),copy=fs.copyFileSync;fs.copyFileSync=function(source,...args){if(source===${JSON.stringify(legacy)}){fs.writeFileSync(${JSON.stringify(marker)},'entered');fs.writeFileSync(source,'another export replaced the legacy file');}return copy.call(this,source,...args);};`);
  const before = f.calls().length; succeeds(f.run([], { preload })); assert(fs.existsSync(marker));
  assert.equal(f.calls().slice(before).filter(c => c.args[1] === '+record-download-attachment').length, 1);
  assert.equal(fs.readFileSync(exportReceipt(f, 'rec-A', 'token-A').path, 'utf8'), pdf('token-A'));
  assert.equal(fs.readFileSync(legacy, 'utf8'), 'another export replaced the legacy file');
});

test('Export paths: a failed legacy copy retains the checkpoint and cleans its partial file', t => {
  const f = fixture(t); succeeds(f.run()); const [legacy] = legacyExportLayout(f), checkpoint = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  const preload = path.join(f.root, 'copy-failure.cjs'); fs.writeFileSync(preload, `const fs=require('node:fs');fs.copyFileSync=function(_source,destination){fs.writeFileSync(destination,'partial');throw Object.assign(Error('synthetic copy ENOSPC'),{code:'ENOSPC'});};`);
  const before = f.calls().length, result = f.run([], { preload }); refuses(result); assert.match(result.stderr, /synthetic copy ENOSPC/);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), checkpoint); assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert(!exportFiles(path.join(f.root, 'downloads')).some(file => file.includes('.partial-')));
  assert.equal(fs.readFileSync(legacy, 'utf8'), pdf('token-A'));
  const retry = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(retry)), []);
});

test('Export paths: receipt paths outside the expected old directory are not adopted', t => {
  const f = fixture(t); succeeds(f.run()); legacyExportLayout(f); const sentinel = path.join(f.root, 'owned-private-file'); fs.writeFileSync(sentinel, 'not an attachment');
  const state = f.state(); Object.assign(state.records['rec-A'].downloadedTokens['token-A'], { path: sentinel, size: fs.statSync(sentinel).size, sha256: require('node:crypto').createHash('sha256').update(fs.readFileSync(sentinel)).digest('hex') });
  fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state)); const before = f.calls().length; succeeds(f.run());
  assert.equal(f.calls().slice(before).filter(c => c.args[1] === '+record-download-attachment').length, 1); assert.equal(fs.readFileSync(sentinel, 'utf8'), 'not an attachment');
  assert.equal(fs.readFileSync(exportReceipt(f, 'rec-A', 'token-A').path, 'utf8'), pdf('token-A'));
});

test('Export paths: target sheet and caller identity do not change the source directory', t => {
  const a = fixture(t), b = fixture(t); a.data.records = [a.data.records[0]]; b.data.records = [b.data.records[0]]; a.update(); b.update();
  setOption(b, '--download-dir', path.join(a.root, 'downloads')); setOption(b, '--sheet-id', 'other-target'); b.args.push('--identity', 'bot');
  succeeds(a.run()); succeeds(b.run()); assert.equal(exportReceipt(a, 'rec-A', 'token-A').path, exportReceipt(b, 'rec-A', 'token-A').path);
  assert.equal(fs.readFileSync(exportReceipt(a, 'rec-A', 'token-A').path, 'utf8'), pdf('token-A'));
});

for (const [name, extra] of [
  ['attachment ID', ['--base-attachment-field', 'fld-files']],
  ['ordinary field ID', ['--field-map', '{"fld-title":"A"}']],
  ['both IDs', ['--base-attachment-field', 'fld-files', '--field-map', '{"fld-title":"A"}']],
  ['both names', []],
]) test(`Base source columns: ${name} resolve to actual matrix columns`, t => {
  const f = matrixFixture(t); succeeds(f.run(extra));
  assert.deepEqual(f.read('cells.json'), { A2: 'Invoice A', B2: 'A.pdf', A3: 'Invoice B', B3: 'B.pdf' });
  assert.equal(f.calls().filter(c => c.args[1] === '+record-download-attachment').length, 2);
  assert.equal(fs.readFileSync(f.state().records['rec-A'].downloadedTokens['token-A'].path, 'utf8'), pdf('token-A'));
  const before = f.calls().length; succeeds(f.run(extra)); assert.deepEqual(mutations(f.calls().slice(before)), []);
});

for (const [name, change] of [
  ['short row', data => { data.data[1].pop(); }],
  ['long row', data => { data.data[1].push('extra'); }],
  ['mixed row types', data => { data.data[1] = { Title: 'wrong shape' }; }],
  ['missing name schema', data => { delete data.fields; }],
  ['blank column name', data => { data.fields[1] = ' '; }],
  ['missing requested name', data => { data.fields[0] = 'Renamed'; }],
  ['duplicate selected name', data => { data.fields[1] = 'Title'; }],
  ['duplicate IDs', data => { data.field_id_list[1] = data.field_id_list[0]; }],
  ['short ID metadata', data => { data.field_id_list.pop(); }],
  ['invalid ID metadata', data => { data.field_id_list = null; }],
  ['blank field ID', data => { data.field_id_list[0] = ''; }],
  ['short type metadata', data => { data.field_type_list.pop(); }],
  ['invalid type metadata', data => { data.field_type_list = {}; }],
  ['wrong attachment type', data => { data.field_type_list[1] = 'text'; }],
  ['ignored requested field', data => { data.ignored_fields = [{ id: 'fld-files', name: 'Files', reason: 'unreadable' }]; }],
  ['malformed ignored-fields diagnostic', data => { data.ignored_fields = {}; }],
  ['record ID count mismatch', data => { data.record_id_list.pop(); }],
]) test(`Base source columns: ${name} stops before local or remote migration effects`, t => {
  const f = matrixFixture(t); change(f.data.listOutput); f.update(); noReverseEffects(f, f.run());
});

test('Base source columns: missing requested ID is not written as an empty value', t => {
  const f = matrixFixture(t); noReverseEffects(f, f.run(['--field-map', '{"fld-missing":"A"}']));
});
test('Base source columns: a name matching another field ID is ambiguous', t => {
  const f = matrixFixture(t); f.data.listOutput.fields[0] = 'fld-files'; f.update();
  noReverseEffects(f, f.run(['--base-attachment-field', 'fld-files', '--field-map', '{}']));
});
test('Base source columns: duplicate labels can still be selected by unique physical IDs', t => {
  const f = matrixFixture(t); f.data.listOutput.fields = ['Same', 'Same']; f.update();
  succeeds(f.run(['--base-attachment-field', 'fld-files', '--field-map', '{"fld-title":"A"}']));
  assert.deepEqual(f.read('cells.json'), { A2: 'Invoice A', B2: 'A.pdf', A3: 'Invoice B', B3: 'B.pdf' });
});
test('Base source columns: explicit null, false, zero and empty cells retain their meaning', t => {
  const f = matrixFixture(t);
  const values = [null, false, 0, ''];
  f.data.records = values.map((value, index) => ({ record_id: `rec-empty-${index}`, fields: { Title: value, Files: [] } }));
  f.data.listOutput = sourceMatrix(f.data.records); f.update(); succeeds(f.run());
  assert.deepEqual(f.read('cells.json'), { A2: '', B2: '', A3: false, B3: '', A4: 0, B4: '', A5: '', B5: '' });
});
for (const ignored of [null, []]) test(`Base source columns: empty ignored_fields ${JSON.stringify(ignored)} remains compatible`, t => {
  const f = matrixFixture(t); f.data.listOutput.ignored_fields = ignored; f.update(); succeeds(f.run());
  assert.equal(f.read('cells.json').A2, 'Invoice A');
});
test('Base source columns: column reordering across pages preserves ID and name bindings', t => {
  const f = matrixFixture(t); const [a,b] = f.data.records;
  f.data.listOutputs = [sourceMatrix([a], { has_more: true }), sourceMatrix([b], {
    fields: ['Files', 'Title'], field_id_list: ['fld-files', 'fld-title'], field_type_list: ['attachment', 'text'], data: [[b.fields.Files, b.fields.Title]]
  })]; delete f.data.listOutput; f.update();
  succeeds(f.run(['--base-attachment-field', 'fld-files']));
  assert.deepEqual(f.read('cells.json'), { A2: 'Invoice A', B2: 'A.pdf', A3: 'Invoice B', B3: 'B.pdf' });
});
for (const [name, change] of [
  ['changed physical field', data => { data.field_id_list[0] = 'fld-replaced-title'; }],
  ['changed field type', data => { data.field_type_list[0] = 'number'; }],
  ['lost identity metadata', data => { delete data.field_id_list; }],
  ['malformed later row', data => { data.data[0].pop(); }],
  ['later ignored field', data => { data.ignored_fields = [{ id: 'fld-files' }]; }],
]) test(`Base source columns: ${name} on a later page stops the entire export before effects`, t => {
  const f = matrixFixture(t); f.data.listOutputs = f.data.records.map((record,index) => sourceMatrix([record], { has_more: index === 0 }));
  delete f.data.listOutput; change(f.data.listOutputs[1]); f.update(); noReverseEffects(f, f.run());
});
test('Base source columns: valid empty matrix page does not invent bindings or writes', t => {
  const f = matrixFixture(t); f.data.listOutput = sourceMatrix([], { fields: [], field_id_list: [], field_type_list: [] }); f.update();
  succeeds(f.run()); assert.deepEqual(mutations(f.calls()), []);
});
test('Base source columns: empty matrix cannot silently discard unmatched record IDs', t => {
  const f = matrixFixture(t); f.data.listOutput.data = []; f.update(); noReverseEffects(f, f.run());
});
test('Base source columns: metadata supports ID projection of object records too', t => {
  const f = matrixFixture(t), data = f.data.listOutput; delete data.data; data.records = f.data.records; f.update();
  succeeds(f.run(['--base-attachment-field', 'fld-files', '--field-map', '{"fld-title":"A"}']));
  assert.deepEqual(f.read('cells.json'), { A2: 'Invoice A', B2: 'A.pdf', A3: 'Invoice B', B3: 'B.pdf' });
});
test('Base source columns: conflicting name and ID values in object records stop before effects', t => {
  const f = matrixFixture(t), data = f.data.listOutput; delete data.data; data.records = f.data.records;
  data.records[0].fields['fld-title'] = 'Other title'; f.update(); noReverseEffects(f, f.run());
});
for (const invalid of [null, false, 0, '', []]) test(`Base source columns: invalid object fields ${JSON.stringify(invalid)} are not empty cells`, t => {
  const f = fixture(t); f.data.records[0].fields = invalid; f.update(); noReverseEffects(f, f.run());
});

for (const [direction, option, value] of [
  ['sheet-to-base', 'record-id-column', 'A'],
  ['sheet-to-base', 'dryrun', 'true'],
  ['sheet-to-base', 'statefile', 'old-checkpoint.json'],
  ['sheet-to-base', 'as', 'bot'],
  ['base-to-sheet', 'sheet-start-rows', '20'],
  ['base-to-sheet', 'sheet-attachment-column', 'Z'],
]) test(`CLI arguments refuse unknown --${option} before any migration activity`, t => {
  const f = fixture(t, direction);
  const result = f.run([`--${option}`, value]);
  refuses(result); assert.match(result.stderr, new RegExp(`Unknown option: --${option}`));
  assert.deepEqual(f.calls(), []);
  assert(!fs.existsSync(path.join(f.root, 'state.json')));
  assert(!fs.existsSync(path.join(f.root, direction === 'base-to-sheet' ? 'downloads' : 'cache')));
});

for (const direction of ['base-to-sheets', 'backward', 'SHEET-TO-BASE']) test(`CLI arguments refuse unknown direction ${direction} before choosing a migration`, t => {
  const f = fixture(t, 'sheet-to-base');
  const result = f.run(['--direction', direction]);
  refuses(result); assert.match(result.stderr, /Invalid --direction/);
  assert.deepEqual(f.calls(), []); assert(!fs.existsSync(path.join(f.root, 'state.json')));
});

for (const identity of ['robot', 'User']) test(`CLI arguments refuse unsupported identity ${identity} before invoking lark-cli`, t => {
  const f = fixture(t, 'sheet-to-base');
  const result = f.run(['--identity', identity]);
  refuses(result); assert.match(result.stderr, /Invalid --identity/);
  assert.deepEqual(f.calls(), []); assert(!fs.existsSync(path.join(f.root, 'state.json')));
});

test('CLI arguments refuse unknown options even beside help', t => {
  const f = fixture(t);
  const result = f.run(['--help', '--dryrun', 'true']);
  refuses(result); assert.match(result.stderr, /Unknown option: --dryrun/);
  assert.deepEqual(f.calls(), []);
});

test('CLI arguments do not replace an ignored statefile typo with a fresh default migration', t => {
  const f = fixture(t, 'sheet-to-base'); succeeds(f.run());
  const checkpoint = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  const created = f.read('created-records.json'); const before = f.calls().length;
  f.args.splice(-2);
  const result = f.run(['--statefile', path.join(f.root, 'state.json')]);
  refuses(result); assert.match(result.stderr, /Unknown option: --statefile/);
  assert.deepEqual(f.calls().slice(before), []); assert.deepEqual(f.read('created-records.json'), created);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), checkpoint);
  assert(!fs.existsSync(path.join(f.root, '.migration-state')));
});

test('CLI arguments retain correctly spelled existing-record uploads', t => {
  const f = fixture(t, 'sheet-to-base');
  f.data.values[0][0] = 'rec-existing-fixture'; f.update();
  succeeds(f.run(['--record-id-col', 'A']));
  assert(!f.calls().some(c => c.args[1] === '+record-batch-create'));
  const upload = f.calls().find(c => c.args[1] === '+record-upload-attachment');
  assert.equal(upload.args[upload.args.indexOf('--record-id') + 1], 'rec-existing-fixture');
});

test('CLI arguments retain explicit forward direction, bot identity and final option override', t => {
  const f = fixture(t, 'sheet-to-base');
  succeeds(f.run(['--direction', 'sheet-to-base', '--identity', 'user', '--identity', 'bot']));
  assert.equal(f.calls().filter(c => c.args[1] === '+record-batch-create').length, 1);
  assert.equal(f.calls().filter(c => c.args[1] === '+record-upload-attachment').length, 1);
  assert(f.calls().every(c => c.args[c.args.indexOf('--as') + 1] === 'bot'));
});

for (const direction of ['base-to-sheet', 'reverse']) test(`CLI arguments retain ${direction} and bot identity`, t => {
  const f = fixture(t);
  succeeds(f.run(['--direction', direction, '--identity', 'bot']));
  assert.equal(f.calls().filter(c => c.args[1] === '+record-download-attachment').length, 2);
  assert.equal(f.calls().filter(c => c.args[1] === '+cells-set').length, 4);
  assert(!f.calls().some(c => c.args[1] === '+record-batch-create'));
  assert(f.calls().every(c => c.args[c.args.indexOf('--as') + 1] === 'bot'));
});

for (const direction of ['sheet-to-base', 'base-to-sheet']) test(`CLI arguments keep dry-run above yes in ${direction}`, t => {
  const f = fixture(t, direction);
  succeeds(f.run(['--dry-run', '--yes']));
  assert.deepEqual(mutations(f.calls()), []); assert(!fs.existsSync(path.join(f.root, 'state.json')));
});

test('CLI arguments retain help without touching the configured CLI', t => {
  const f = fixture(t);
  const result = f.run(['--help']); succeeds(result); assert.match(result.stdout, /Usage:/);
  assert.deepEqual(f.calls(), []); assert(!fs.existsSync(path.join(f.root, 'state.json')));
});

test('CLI arguments treat option-like text inside a value as text', t => {
  const f = fixture(t, 'sheet-to-base');
  succeeds(f.run(['--field-map', '{}', '--title-field', 'Title', '--title-template', 'Invoice --dryrun false {{row}}']));
  assert.equal(f.read('created-records.json')[0].fields.Title, 'Invoice --dryrun false 2');
});

test('CLI arguments retain missing-value and positional-argument errors before CLI access', t => {
  const f = fixture(t, 'sheet-to-base');
  for (const [extra, message] of [[['--identity'], /Missing value for --identity/], [['unexpected'], /Unexpected argument/]]) {
    const result = f.run(extra); refuses(result); assert.match(result.stderr, message);
  }
  assert.deepEqual(f.calls(), []); assert(!fs.existsSync(path.join(f.root, 'state.json')));
});

test('deleted downloaded invoice is recovered on an identical rerun', t => {
  const f = fixture(t); succeeds(f.run());
  const file = f.state().records['rec-A'].downloadedTokens['token-A'].path;
  fs.unlinkSync(file); const before = f.calls().length;
  succeeds(f.run());
  assert.equal(fs.readFileSync(file, 'utf8'), pdf('token-A'));
  assert.equal(mutations(f.calls().slice(before)).filter(c => c.args[1] === '+record-download-attachment').length, 1);
});

test('source reordering after partial export stops before overwriting existing target cells', t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.root, 'fail-once'), 'B2');
  refuses(f.run()); assert.equal(f.read('cells.json').A2, 'Invoice A');
  f.data.records.reverse(); f.update(); const before = f.calls().length;
  refuses(f.run());
  assert.deepEqual(f.read('cells.json'), { A2: 'Invoice A' });
  assert.deepEqual(mutations(f.calls().slice(before)), []);
});

test('unchanged completed export performs no repeated remote writes or downloads', t => {
  const f = fixture(t); succeeds(f.run()); const before = f.calls().length;
  succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
});

test('unchanged partial export resumes only unfinished cells', t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.root, 'fail-once'), 'B2'); refuses(f.run());
  const before = f.calls().length; succeeds(f.run());
  assert.deepEqual(f.read('cells.json'), { A2:'Invoice A', B2:'A.pdf', A3:'Invoice B', B3:'B.pdf' });
  assert(!f.calls().slice(before).some(c => c.args[1] === '+cells-set' && c.args.includes('A2')));
});

test('changed forward attachments cannot be silently skipped by an old completion marker', t => {
  const f = fixture(t, 'sheet-to-base'); succeeds(f.run());
  f.data.values[0][1].push({ fileToken:'token-new', name:'new.pdf' }); f.update();
  const before = f.calls().length; refuses(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)), []);
});

test('same-size corruption and empty downloads are detected and recovered', t => {
  const f = fixture(t); succeeds(f.run());
  const file = f.state().records['rec-A'].downloadedTokens['token-A'].path;
  for (const contents of [pdf('token-X'), '']) {
    fs.writeFileSync(file, contents); const before = f.calls().length;
    succeeds(f.run()); assert.equal(fs.readFileSync(file, 'utf8'), pdf('token-A'));
    assert.equal(mutations(f.calls().slice(before)).filter(c => c.args[1] === '+record-download-attachment').length, 1);
  }
});

for (const mode of ['missing', 'empty', 'fail']) test(`unsuccessful ${mode} download retains checkpoint and existing local file`, t => {
  const f = fixture(t); succeeds(f.run());
  const file = f.state().records['rec-A'].downloadedTokens['token-A'].path;
  fs.writeFileSync(file, 'prior local contents');
  const previous = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  f.data.downloadMode = mode; f.update(); const before = f.calls().length;
  refuses(f.run());
  assert.equal(fs.readFileSync(file, 'utf8'), 'prior local contents');
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), previous);
  assert(!mutations(f.calls().slice(before)).some(c => c.args[1] === '+cells-set'));
  assert(!fs.readdirSync(path.dirname(file)).some(name => name.includes('.partial-')));
  delete f.data.downloadMode; f.update(); succeeds(f.run());
  assert.equal(fs.readFileSync(file, 'utf8'), pdf('token-A'));
});

for (const [label, extra] of [
  ['destination row', ['--sheet-start-row', '20']],
  ['field map', ['--field-map', '{"Title":"C"}']],
  ['download directory', ['--download-dir', 'another-export']],
  ['Base view', ['--base-view-id', 'view-other']],
]) test(`changed ${label} cannot reuse an explicit checkpoint`, t => {
  const f = fixture(t); succeeds(f.run()); const before = f.calls().length;
  const previous = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  refuses(f.run(extra)); assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), previous);
});

test('changed reverse field contents stop before writes', t => {
  const f = fixture(t); succeeds(f.run()); const before = f.calls().length;
  f.data.records[0].fields.Title = 'Revised invoice'; f.update();
  refuses(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
});

test('legacy progress is retained and requires review rather than silently binding to current input', t => {
  const f = fixture(t); const legacy = '{"records":{"rec-A":{"complete":true}}}\n';
  fs.writeFileSync(path.join(f.root, 'state.json'), legacy);
  const result = f.run(); refuses(result); assert.match(result.stderr, /Legacy resume state/);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), legacy);
  assert.deepEqual(mutations(f.calls()), []);
});

test('forward partial upload reuses the created record after explicit no-effect review', t => {
  const f = fixture(t, 'sheet-to-base'); fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload'); refuses(f.run()); reviewSyntheticRejectedUpload(f);
  const recordId = f.state().rows['2'].recordId; const before = f.calls().length;
  succeeds(f.run()); assert.equal(f.state().rows['2'].recordId, recordId);
  assert(!f.calls().slice(before).some(c => c.args[1] === '+record-batch-create'));
  const finalBefore = f.calls().length; succeeds(f.run());
  assert.deepEqual(mutations(f.calls().slice(finalBefore)), []);
});

test('forward creation writes mapped text, zero, false and empty cells to the attachment target', t => {
  const f=fixture(t,'sheet-to-base');
  const attachment=f.data.values[0][1];
  f.data.values=[['发票 "A"\n第二行',0,false,null,attachment]];f.update();
  f.data.fields=[{id:'fld-files',name:'Files',type:'attachment'},...['标题','金额','已核验','备注'].map((name,i)=>({id:'fld-chinese-'+i,name,type:i===1?'number':i===2?'checkbox':'text'}))];f.update();
  succeeds(f.run(['--range','A2:E2','--attachment-col','E','--field-map','{"A":"标题","B":"金额","C":"已核验","D":"备注"}']));
  const [record]=f.read('created-records.json');
  assert.deepEqual(record.fields,{'标题':'发票 "A"\n第二行','金额':0,'已核验':false,'备注':null});
  const upload=f.calls().find(c=>c.args[1]==='+record-upload-attachment');
  assert.equal(upload.args[upload.args.indexOf('--record-id')+1],record.record_id);
  assert.equal(f.state().rows['2'].recordId,record.record_id);
  assert.equal(f.state().rows['2'].complete,true);
});

test('fallback titles create separate target records and a completed retry creates none', t => {
  const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--field-map'),2);
  f.data.values=[['',[{fileToken:'token-A',name:'A.pdf'}]],['',[{fileToken:'token-B',name:'B.pdf'}]]];f.update();
  const extra=['--range','A10:B11','--title-field','Title','--title-template','发票 {{row}}'];
  succeeds(f.run(extra));
  const records=f.read('created-records.json');
  assert.deepEqual(records.map(r=>r.fields),[{Title:'发票 10'},{Title:'发票 11'}]);
  assert.equal(new Set(records.map(r=>r.record_id)).size,2);
  const uploads=f.calls().filter(c=>c.args[1]==='+record-upload-attachment');
  assert.deepEqual(uploads.map(c=>c.args[c.args.indexOf('--record-id')+1]),records.map(r=>r.record_id));
  for(const [index,row] of ['10','11'].entries())assert.equal(f.state().rows[row].recordId,records[index].record_id);
  const before=f.calls().length;succeeds(f.run(extra));
  assert.deepEqual(mutations(f.calls().slice(before)),[]);
  assert.deepEqual(f.read('created-records.json'),records);
});

for(const createEnvelope of [false,true])test(`partial creation with ${createEnvelope?'wrapped':'bare'} ignored fields retains the ID and stops retries`,t=>{
  const f=fixture(t,'sheet-to-base');
  f.data.ignoredFields=[{id:'fld-title',name:'Title',reason:'READONLY: formula cannot be written'}];
  f.data.createEnvelope=createEnvelope;f.update();
  const result=f.run();refuses(result);
  assert.match(result.stderr,/ignored fields/i);
  assert.match(result.stderr,/Title/);
  const [record]=f.read('created-records.json');
  assert.deepEqual(record.fields,{},'the remote record exists but its requested ordinary cell was filtered');
  assert.equal(f.state().rows['2'].recordId,record.record_id);
  assert(!f.state().rows['2'].complete);
  assert(!f.calls().some(c=>['+media-download','+record-upload-attachment'].includes(c.args[1])));
  assert(!result.stdout.includes('Done.'));
  const checkpoint=fs.readFileSync(path.join(f.root,'state.json'),'utf8'),before=f.calls().length;
  // Changing the next response cannot silently waive the saved partial result.
  f.data.ignoredFields=[];f.update();
  const retry=f.run();refuses(retry);assert.match(retry.stderr,/ignored fields/i);
  assert.deepEqual(mutations(f.calls().slice(before)),[]);
  assert.equal(f.read('created-records.json').length,1);
  assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),checkpoint);
});

test('malformed ignored-fields metadata stops after preserving a known created record',t=>{
  const f=fixture(t,'sheet-to-base');f.data.ignoredFields={unexpected:true};f.update();
  const result=f.run();refuses(result);assert.match(result.stderr,/ignored.fields/i);
  assert.equal(f.state().rows['2'].recordId,f.read('created-records.json')[0].record_id);
  assert(!f.state().rows['2'].complete);
  const before=f.calls().length;refuses(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

for(const ignoredFields of [[],null])test(`empty ignored-fields result ${JSON.stringify(ignoredFields)} allows normal migration`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.ignoredFields=ignoredFields;f.data.createEnvelope=true;f.update();
  succeeds(f.run());assert.equal(f.state().rows['2'].complete,true);
  assert.deepEqual(f.read('created-records.json')[0].fields,{Title:'Invoice A'});
  assert.equal(f.calls().filter(c=>c.args[1]==='+record-upload-attachment').length,1);
});

test('mapping wizard excludes readonly fields from ordinary and fallback-title choices',t=>{
  const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--attachment-col'),2);
  const readonly=['created_at','updated_at','created_by','updated_by','auto_number','formula','lookup','not_support'];
  f.data.fields=[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:'text'},
    ...readonly.map(type=>({id:'fld-'+type,name:'Readonly-'+type,type}))];f.update();
  const result=f.runInteractive(['--dry-run'],['','','','','2','','','','']);succeeds(result);
  assert(result.stdout.includes('Title'));
  for(const type of readonly)assert(!result.stdout.includes('Readonly-'+type),type+' must not be offered');
  assert.deepEqual(mutations(f.calls()),[]);
});

for (const direction of ['sheet-to-base', 'base-to-sheet']) test(`${direction} dry run creates no checkpoint or migration effects`, t => {
  const f = fixture(t, direction); succeeds(f.run(['--dry-run']));
  assert(!fs.existsSync(path.join(f.root, 'state.json')));
  assert(!fs.existsSync(path.join(f.root, 'downloads')));
  assert(!fs.existsSync(path.join(f.root, 'cache')));
  assert.deepEqual(mutations(f.calls()), []);
});

for (const direction of ['sheet-to-base', 'base-to-sheet']) {
  for (const scenario of [
    { label:'--dry-run overrides --yes', flags:['--yes', '--dry-run'], dryRun:true },
    { label:'explicit --dry-run skips execution confirmation', flags:['--dry-run'], dryRun:true },
    { label:'--yes still executes an authorized migration', flags:['--yes'], dryRun:false },
    { label:'default confirmation remains preview-only', flags:[], dryRun:true, answer:'' },
    { label:'affirmative confirmation still executes', flags:[], dryRun:false, answer:'yes' },
  ]) test(`${direction} interactive ${scenario.label}`, t => {
    const f = fixture(t, direction);
    const missing = direction === 'sheet-to-base' ? '--attachment-col' : '--sheet-attachment-col';
    f.args.splice(f.args.indexOf(missing), 2);
    const answers = direction === 'sheet-to-base' ? ['', '', '', '', '2', '', '', '', ''] : ['', '', '', '', '', '2', ''];
    if (Object.hasOwn(scenario, 'answer')) answers.push(scenario.answer);
    succeeds(f.runInteractive(scenario.flags, answers));
    if (scenario.dryRun) {
      assert.deepEqual(mutations(f.calls()), []);
      assert(!fs.existsSync(path.join(f.root, 'state.json')));
    } else {
      assert(mutations(f.calls()).some(call => ['+cells-set', '+record-upload-attachment'].includes(call.args[1])));
      assert(fs.existsSync(path.join(f.root, 'state.json')));
    }
  });
}

for (const scenario of [
  { label:'absolute first column', recordCol:'A', attachmentCol:'B', range:'A2:B2', index:0 },
  { label:'relative first column', recordCol:'1', attachmentCol:'B', range:'A2:B2', index:0 },
  { label:'shifted range first column', recordCol:'C', attachmentCol:'D', range:'C2:D2', index:0 },
  { label:'later record column', recordCol:'B', attachmentCol:'C', range:'A2:C2', index:1 },
]) test(`existing record ID in ${scenario.label} works without ordinary field mappings`, t => {
  const f = fixture(t, 'sheet-to-base');
  f.args.splice(f.args.indexOf('--field-map'), 2);
  const attachment = f.data.values[0][1];
  f.data.values[0] = scenario.index === 0 ? ['rec-existing-A', attachment] : ['unused', 'rec-existing-A', attachment];
  f.update();
  const extra = ['--record-id-col', scenario.recordCol, '--attachment-col', scenario.attachmentCol, '--range', scenario.range];
  succeeds(f.run(extra));
  assert(!f.calls().some(c => c.args[1] === '+record-batch-create'));
  const upload = f.calls().find(c => c.args[1] === '+record-upload-attachment');
  assert(upload);
  assert.equal(upload.args[upload.args.indexOf('--record-id') + 1], 'rec-existing-A');
  const before = f.calls().length; succeeds(f.run(extra));
  assert.deepEqual(mutations(f.calls().slice(before)), []);
});

test('existing first-column record does not get a generated fallback title in preview', t => {
  const f = fixture(t, 'sheet-to-base'); f.args.splice(f.args.indexOf('--field-map'), 2);
  f.data.values[0][0] = 'rec-existing-A'; f.update();
  const result = f.run(['--record-id-col', 'A', '--title-field', 'Title', '--dry-run']); succeeds(result);
  const preview = JSON.parse(result.stdout.slice(result.stdout.indexOf('[\n')));
  assert.equal(preview[0].record_id, 'rec-existing-A'); assert.deepEqual(preview[0].fields, {});
  assert.deepEqual(mutations(f.calls()), []);
});

test('blank first-column record ID stops rather than creating a new record', t => {
  const f = fixture(t, 'sheet-to-base'); f.args.splice(f.args.indexOf('--field-map'), 2);
  f.data.values[0][0] = ''; f.update();
  const result = f.run(['--record-id-col', 'A']); refuses(result);
  assert.match(result.stderr, /has attachments but no record_id/);
  assert.deepEqual(mutations(f.calls()), []);
});

test('new-record creation still requires mapped fields or a fallback title', t => {
  const f = fixture(t, 'sheet-to-base'); f.args.splice(f.args.indexOf('--field-map'), 2);
  const result = f.run(); refuses(result);
  assert.match(result.stderr, /Creating Base records requires/);
  assert.deepEqual(mutations(f.calls()), []);
});

for (const mode of ['missing', 'empty', 'fail']) test(`forward ${mode} download cannot upload stale cache or replace prior local bytes`, t => {
  const f = fixture(t, 'sheet-to-base');
  const cache = path.join(f.root, 'cache');
  fs.mkdirSync(cache);
  const prior = path.join(cache, '2-A.pdf');
  fs.writeFileSync(prior, 'prior local invoice; not this source attachment');
  f.data.downloadMode = mode; f.update();
  const result = f.run(); refuses(result);
  assert(!f.calls().some(call => call.args[1] === '+record-upload-attachment'));
  assert.equal(fs.readFileSync(prior, 'utf8'), 'prior local invoice; not this source attachment');
  assert.deepEqual(f.state().rows['2'].uploadedTokens, {});
  assert(!f.state().rows['2'].complete);
  assert(!fs.readdirSync(cache).some(name => name.includes('.partial-')));
});

test('a valid forward download replaces stale cache only after receiving fresh bytes', t => {
  const f = fixture(t, 'sheet-to-base');
  const cache = path.join(f.root, 'cache');
  fs.mkdirSync(cache);
  fs.writeFileSync(path.join(cache, '2-A.pdf'), 'stale cache');
  succeeds(f.run());
  const upload = f.calls().find(call => call.args[1] === '+record-upload-attachment');
  assert.equal(upload.file.content, pdf('token-A'), 'the fake uploader reads the bytes before temporary names are cleaned');
  assert(f.state().rows['2'].complete);
  assert(!fs.readdirSync(cache).some(name => name.includes('.partial-')));
});

test('a failed same-name second attachment resumes without uploading the first invoice as the second', t => {
  const f = fixture(t, 'sheet-to-base');
  f.data.values[0][1].push({ fileToken:'token-B', name:'A.pdf' });
  f.data.downloadModes = { 'token-B':'missing' }; f.update();
  refuses(f.run());
  assert.equal(f.calls().filter(call => call.args[1] === '+record-upload-attachment').length, 1);
  assert(f.state().rows['2'].uploadedTokens['token-A']);
  assert(!f.state().rows['2'].uploadedTokens['token-B']);
  assert.equal(fs.readFileSync(path.join(f.root, 'cache', '2-A.pdf'), 'utf8'), pdf('token-A'));
  delete f.data.downloadModes; f.update();
  succeeds(f.run());
  assert.equal(f.calls().filter(call => call.args[1] === '+record-batch-create').length, 1);
  assert.equal(f.calls().filter(call => call.args[1] === '+record-upload-attachment').length, 2);
  assert(f.state().rows['2'].uploadedTokens['token-B']);
  assert(f.state().rows['2'].complete);
  assert.equal(fs.readFileSync(path.join(f.root, 'cache', '2-A.pdf'), 'utf8'), pdf('token-B'));
});

for (const format of ['records', 'matrix']) test(`short ${format} pages continue from the actual number of returned records`, t => {
  const f = fixture(t);
  f.data.pageSize=1;f.data.listFormat=format;f.update();
  succeeds(f.run());
  assert.equal(f.read('cells.json').A3,'Invoice B');
  assert.deepEqual(f.calls().filter(c=>c.args[1]==='+record-list').map(c=>c.args[c.args.indexOf('--offset')+1]),['0','1']);
  assert(f.state().records['rec-A'].complete);
  assert(f.state().records['rec-B'].complete);
});

test('an unwrapped inline matrix retains its fields, IDs, and pagination metadata', t => {
  const f = fixture(t);f.data.pageSize=1;f.data.listFormat='matrix';f.data.bareMatrix=true;f.update();
  succeeds(f.run());
  assert.equal(f.read('cells.json').A2,'Invoice A');
  assert.equal(f.read('cells.json').A3,'Invoice B');
});

test('an empty unfinished page stops after one read and before migration writes', t => {
  const f = fixture(t);f.data.emptyHasMore=true;f.update();
  const result=f.run();refuses(result);
  assert.match(result.stderr,/pagination.*no records/i);
  assert.equal(f.calls().filter(c=>c.args[1]==='+record-list').length,1);
  assert.deepEqual(mutations(f.calls()),[]);
  assert(!fs.existsSync(path.join(f.root,'state.json')));
});

test('a source revision change between pages stops before migration writes', t => {
  const f = fixture(t);f.data.pageSize=1;f.data.revisionChanges=true;f.update();
  const result=f.run();refuses(result);
  assert.match(result.stderr,/revision changed/i);
  assert.deepEqual(mutations(f.calls()),[]);
  assert(!fs.existsSync(path.join(f.root,'state.json')));
});

test('duplicate record IDs across pages are rejected before using one checkpoint entry for two rows', t => {
  const f = fixture(t);f.data.pageSize=1;f.data.records[1].record_id=f.data.records[0].record_id;f.update();
  const result=f.run();refuses(result);
  assert.match(result.stderr,/duplicate.*record/i);
  assert.deepEqual(mutations(f.calls()),[]);
});

test('an unrecognized record-list response cannot be reported as a complete empty export', t => {
  const f = fixture(t);f.data.listMalformed=true;f.update();
  const result=f.run();refuses(result);
  assert.match(result.stderr,/record.list.*response/i);
  assert.deepEqual(mutations(f.calls()),[]);
});

test('missing real record IDs stop both object and matrix exports before mutation', t => {
  for (const format of ['records','matrix']) {
    const f=fixture(t);f.data.listFormat=format;f.data.records[1].record_id='';f.update();
    const result=f.run();refuses(result);
    assert.match(result.stderr,/record ID/i);
    assert.deepEqual(mutations(f.calls()),[]);
    assert(!fs.existsSync(path.join(f.root,'state.json')));
  }
});

test('reverse preview includes attachment-free records and exactly matches later cell writes', t => {
  const f=fixture(t);f.data.records[1].fields.Files=[];f.update();
  const previewResult=f.run(['--dry-run']);succeeds(previewResult);
  const preview=JSON.parse(previewResult.stdout.slice(previewResult.stdout.indexOf('[\n')));
  assert.equal(preview.length,2,'ordinary fields on attachment-free records are still written');
  assert.deepEqual(mutations(f.calls()),[]);
  assert(!fs.existsSync(path.join(f.root,'state.json')));
  const plannedCells=Object.fromEntries(preview.flatMap(row=>Object.entries(row.sheet_cells).map(([column,value])=>[`${column}${row.sheet_row}`,value])));
  succeeds(f.run());
  assert.deepEqual(f.read('cells.json'),plannedCells);
  assert.equal(plannedCells.A3,'Invoice B');
  assert.equal(plannedCells.B3,'');
});

const uploadCalls = f => f.calls().filter(call => call.args[1] === '+record-upload-attachment');
const stagedNames = f => fs.readdirSync(path.join(f.root, 'cache')).filter(name => name.startsWith('.upload-'));

test('current upload interface preserves the sanitized basename and source bytes', t => {
  const f=fixture(t,'sheet-to-base');
  f.data.values[0][1][0].name='财务 汇总 #1:复核.pdf';f.update();
  succeeds(f.run());
  const [upload]=uploadCalls(f);
  assert(!upload.args.includes('--name'));
  assert.equal(upload.file.name,'财务 汇总 #1_复核.pdf');
  assert.equal(upload.file.content,pdf('token-A'));
  assert.equal(fs.readFileSync(path.join(f.root,'cache','2-财务 汇总 #1_复核.pdf'),'utf8'),pdf('token-A'));
  assert.deepEqual(stagedNames(f),[]);
  const before=f.calls().length;succeeds(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)),[],'a completed retry performs no new attachment writes');
});

test('current upload interface keeps same-name files separate without renaming their attachments', t => {
  const f=fixture(t,'sheet-to-base');
  f.data.values[0][1].push({fileToken:'token-B',name:'A.pdf'});f.update();
  succeeds(f.run());
  const uploads=uploadCalls(f);
  assert.deepEqual(uploads.map(call=>call.file.name),['A.pdf','A.pdf']);
  assert.deepEqual(uploads.map(call=>call.file.content),[pdf('token-A'),pdf('token-B')]);
  assert.notEqual(uploads[0].cwd,uploads[1].cwd);
  assert.deepEqual(stagedNames(f),[]);
});

test('current upload interface cleans a failed staging directory and reuses the reviewed record', t => {
  const f=fixture(t,'sheet-to-base');fs.writeFileSync(path.join(f.root,'fail-once'),'upload');
  refuses(f.run());const record=f.state().rows['2'].recordId;
  assert(record);assert.deepEqual(f.state().rows['2'].uploadedTokens,{});assert.deepEqual(stagedNames(f),[]);
  reviewSyntheticRejectedUpload(f);succeeds(f.run());
  assert.equal(f.calls().filter(call=>call.args[1]==='+record-batch-create').length,1);
  assert.equal(f.state().rows['2'].recordId,record);
  assert.equal(uploadCalls(f).at(-1).file.content,pdf('token-A'));
  assert.deepEqual(stagedNames(f),[]);
});

for(const name of ['.','..','   '])test(`current upload interface uses a safe local name for ${JSON.stringify(name)}`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.values[0][1][0].name=name;f.update();
  succeeds(f.run());
  assert.equal(uploadCalls(f)[0].file.name,'attachment-1.pdf');
  assert.equal(uploadCalls(f)[0].file.content,pdf('token-A'));
  assert.deepEqual(stagedNames(f),[]);
});

test('current upload interface copies the verified cache if hard links are unavailable', t => {
  const f=fixture(t,'sheet-to-base');const preload=path.join(f.root,'no-hardlinks.cjs');
  fs.writeFileSync(preload,"require('node:fs').linkSync=()=>{throw Object.assign(new Error('synthetic unsupported hard link'),{code:'EPERM'})};");
  succeeds(f.run([],{preload}));
  assert.equal(uploadCalls(f)[0].file.name,'A.pdf');
  assert.equal(uploadCalls(f)[0].file.content,pdf('token-A'));
  assert.deepEqual(stagedNames(f),[]);
});

test('current upload interface retains the confirmed receipt when cleanup fails', t => {
  const f=fixture(t,'sheet-to-base');const preload=path.join(f.root,'no-staging-cleanup.cjs');
  fs.writeFileSync(preload,"const fs=require('node:fs'),path=require('node:path'),remove=fs.rmSync;fs.rmSync=(file,options)=>{if(path.basename(String(file)).startsWith('.upload-'))throw new Error('synthetic staging cleanup failure');return remove(file,options)};");
  const result=f.run([],{preload});refuses(result);assert.match(result.stderr,/synthetic staging cleanup failure/);
  assert(f.state().rows['2'].uploadedTokens['token-A'],'a completed remote upload is checkpointed before cleanup');
  succeeds(f.run());
  assert.equal(uploadCalls(f).length,1,'retry does not upload again after a local cleanup failure');
  assert.equal(f.calls().filter(call=>call.args[1]==='+record-batch-create').length,1);
  assert(f.state().rows['2'].complete);
});

function setOption(f,name,value) { f.args[f.args.indexOf(name)+1]=value; }
async function waitForFile(file) {
  const deadline=Date.now()+8000;
  while(!fs.existsSync(file)) {
    if(Date.now()>deadline)throw new Error(`synthetic process did not reach gate: ${file}`);
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}
function gatePreload(f,operation) {
  const ready=path.join(f.root,'operation-ready'),release=path.join(f.root,'operation-release');
  const preload=path.join(f.root,'hold-operation.cjs');
  const gate=`fs.writeFileSync(${JSON.stringify(ready)},'ready');const end=Date.now()+8000;while(!fs.existsSync(${JSON.stringify(release)})){if(Date.now()>end)throw new Error('synthetic process gate timed out');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);}`;
  const source=operation==='link'
    ? `const fs=require('node:fs'),path=require('node:path'),link=fs.linkSync;fs.linkSync=(source,target)=>{if(path.basename(target)==='A.pdf'){${gate}}return link(source,target)};`
    : `const fs=require('node:fs'),cp=require('node:child_process'),spawn=cp.spawnSync;cp.spawnSync=(command,args,options)=>{if(args[1]===${JSON.stringify(operation)}){${gate}}return spawn(command,args,options)};`;
  fs.writeFileSync(preload,source);return {preload,ready,release};
}

for(const scenario of [
  {direction:'sheet-to-base',operation:'+record-upload-attachment'},
  {direction:'base-to-sheet',operation:'+cells-set'},
  {direction:'sheet-to-base',operation:'+record-upload-attachment',alias:true},
])test(`concurrent migration refuses a busy checkpoint (${scenario.direction}${scenario.alias?', parent alias':''})`,async t=>{
  const first=fixture(t,scenario.direction),second=fixture(t,scenario.direction);
  const checkpoint=path.join(first.root,'state.json');
  let secondCheckpoint=checkpoint;
  if(scenario.alias) {
    const alias=path.join(second.root,'checkpoint-parent');
    fs.symlinkSync(first.root,alias,process.platform==='win32'?'junction':'dir');secondCheckpoint=path.join(alias,'state.json');
  }
  setOption(second,'--state-file',secondCheckpoint);
  if(scenario.direction==='base-to-sheet')setOption(second,'--download-dir',path.join(first.root,'downloads'));
  const gate=gatePreload(first,scenario.operation),running=first.start([],{preload:gate.preload});
  let completed;
  try {
    await waitForFile(gate.ready);
    const before=fs.readFileSync(checkpoint,'utf8');
    succeeds(second.run(['--dry-run']));
    assert.deepEqual(mutations(second.calls()),[],'preview remains available without migration writes');
    const blocked=second.run();refuses(blocked);assert.match(blocked.stderr,/checkpoint.*in use/i);
    assert.deepEqual(mutations(second.calls()),[]);
    assert.equal(fs.readFileSync(checkpoint,'utf8'),before,'busy rejection leaves the holder checkpoint untouched');
  } finally {fs.writeFileSync(gate.release,'release');completed=await running.done;}
  succeeds(completed);
  assert(!fs.existsSync(checkpoint+'.lock'));
  const before=second.calls().length;succeeds(second.run());
  assert.deepEqual(mutations(second.calls().slice(before)),[],'retry after the first process finishes reuses its checkpoint');
});

test('concurrent migration sharing a cache uploads each source token own bytes',async t=>{
  const first=fixture(t,'sheet-to-base'),second=fixture(t,'sheet-to-base');
  second.data.values[0][1][0].fileToken='token-B';second.update();
  setOption(second,'--temp-dir',path.join(first.root,'cache'));
  const gate=gatePreload(first,'link'),running=first.start([],{preload:gate.preload});
  let completed;
  try {
    await waitForFile(gate.ready);
    succeeds(second.run());
    assert.equal(fs.readFileSync(path.join(first.root,'cache','2-A.pdf'),'utf8'),pdf('token-B'));
  } finally {fs.writeFileSync(gate.release,'release');completed=await running.done;}
  succeeds(completed);
  assert.equal(uploadCalls(first)[0].file.content,pdf('token-A'),'first process must not upload the other job cache bytes');
  assert.equal(uploadCalls(second)[0].file.content,pdf('token-B'));
});

test('concurrent migration interrupted owner leaves a lock until explicitly reviewed',async t=>{
  const f=fixture(t,'sheet-to-base'),gate=gatePreload(f,'+record-upload-attachment');
  const running=f.start([],{preload:gate.preload});
  try {await waitForFile(gate.ready);}finally{running.child.kill('SIGKILL');await running.done;}
  const checkpoint=path.join(f.root,'state.json'),before=fs.readFileSync(checkpoint,'utf8');
  assert(fs.existsSync(checkpoint+'.lock'),'abruptly interrupted progress is not assumed safe to replay');
  const beforeCalls=f.calls().length;const blocked=f.run();refuses(blocked);
  assert.match(blocked.stderr,/checkpoint.*in use/i);assert.deepEqual(mutations(f.calls().slice(beforeCalls)),[]);
  assert.equal(fs.readFileSync(checkpoint,'utf8'),before);
  // Only the synthetic owner was killed, before its upload call began.
  fs.rmSync(checkpoint+'.lock',{recursive:true});
  const stillHeld=f.run();refuses(stillHeld);assert.match(stillHeld.stderr,/Unconfirmed Base attachment upload/);
  reviewSyntheticRejectedUpload(f,{notStarted:true});succeeds(f.run());
  assert.equal(f.calls().filter(call=>call.args[1]==='+record-batch-create').length,1);
  assert(f.state().rows['2'].complete);
});

test('concurrent migration ordinary upload failure releases the checkpoint',t=>{
  const f=fixture(t,'sheet-to-base');fs.writeFileSync(path.join(f.root,'fail-once'),'upload');
  refuses(f.run());assert(!fs.existsSync(path.join(f.root,'state.json.lock')));
  const paused=f.run();refuses(paused);assert.match(paused.stderr,/Unconfirmed Base attachment upload/);
  reviewSyntheticRejectedUpload(f);succeeds(f.run());assert(f.state().rows['2'].complete);
});

test('concurrent migration invalid state is preserved and releases its lock',t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.root,'state.json'),'{damaged');
  refuses(f.run());assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),'{damaged');
  assert(!fs.existsSync(path.join(f.root,'state.json.lock')));
});

for(const scenario of [
  {name:'two ordinary fields share a column',map:{Title:'A',Amount:'A'}},
  {name:'ordinary field shares the attachment column',map:{Title:'B'}},
  {name:'column aliases share the same location',map:{Title:'a',Amount:' A '}},
  {name:'array instead of a mapping',map:[]},
  {name:'string instead of a mapping',map:'Title'},
  {name:'cell address instead of a column',map:{Title:'A0'}},
  {name:'non-string column',map:{Title:0}},
  {name:'zero starting row',map:{Title:'A'},row:'0'},
  {name:'fractional starting row',map:{Title:'A'},row:'1.5'},
])test(`mapping preflight rejects reverse ${scenario.name}`,t=>{
  const f=fixture(t);f.data.records.forEach(record=>{record.fields.Amount=42});f.update();
  const extra=['--field-map',JSON.stringify(scenario.map),...(scenario.row?['--sheet-start-row',scenario.row]:[])];
  const result=f.run(extra);refuses(result);
  assert.match(result.stderr,/mapping|field-map|column|starting row/i);
  assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

for(const scenario of [
  {name:'two columns share a Base field',map:{A:'Title',C:'Title'},range:'A2:C2'},
  {name:'ordinary mapping uses the attachment field',map:{A:'Files'}},
  {name:'non-string Base field',map:{A:42}},
  {name:'source column outside the requested range',map:{C:'Title'}},
  {name:'fallback title uses the attachment field',map:{A:'Title'},extra:['--title-field','Files']},
])test(`mapping preflight rejects forward ${scenario.name}`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.values[0].push('另一个源字段');f.update();
  const result=f.run(['--field-map',JSON.stringify(scenario.map),...(scenario.range?['--range',scenario.range]:[]),...(scenario.extra||[])]);
  refuses(result);assert.match(result.stderr,/mapping|field-map|field|column|range/i);
  assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

test('mapping preflight preserves a Base field named __proto__',t=>{
  const f=fixture(t,'sheet-to-base');f.data.fields=[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-proto',name:'__proto__',type:'text'}];f.update();succeeds(f.run(['--field-map','{"A":"__proto__"}']));
  const fields=f.read('created-records.json')[0].fields;
  assert(Object.hasOwn(fields,'__proto__'));assert.equal(fields.__proto__,'Invoice A');
});

test('mapping preflight normalizes Sheet letters and preview matches the actual cells',t=>{
  const f=fixture(t);const extra=['--field-map','{"Title":" a "}','--sheet-attachment-col',' b '];
  const result=f.run([...extra,'--dry-run']);succeeds(result);
  const preview=JSON.parse(result.stdout.slice(result.stdout.indexOf('[')));
  assert.deepEqual(Object.keys(preview[0].sheet_cells),['A','B']);
  assert.deepEqual(mutations(f.calls()),[]);succeeds(f.run(extra));
  const planned=Object.fromEntries(preview.flatMap(row=>Object.entries(row.sheet_cells).map(([col,value])=>[`${col}${row.sheet_row}`,value])));
  assert.deepEqual(f.read('cells.json'),planned);
});

test('mapping preflight allows an empty reverse ordinary-field mapping',t=>{
  const f=fixture(t);succeeds(f.run(['--field-map','{}']));
  assert.deepEqual(f.read('cells.json'),{B2:'A.pdf',B3:'B.pdf'});
});

test('mapping preflight allows the fallback title to share its mapped title field',t=>{
  const f=fixture(t,'sheet-to-base');succeeds(f.run(['--title-field','Title']));
  assert.deepEqual(f.read('created-records.json')[0].fields,{Title:'Invoice A'});
});

test('mapping preflight forward wizard omits already assigned Base fields',t=>{
  const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--attachment-col'),2);
  const attachment=f.data.values[0][1];f.data.headers=['Title','Other','Files'];f.data.values=[['Invoice A','Other value',attachment]];f.update();
  const result=f.runInteractive(['--dry-run'],['','','','','3','','','','','']);succeeds(result);
  const offered=result.stdout.split('源列 B: Other')[1].split('选择兜底标题字段')[0];
  assert(!offered.includes('Title'),'an assigned target cannot be offered to the next source column');
  assert.deepEqual(mutations(f.calls()),[]);
});

test('mapping preflight reverse wizard omits reserved and already assigned Sheet columns',t=>{
  const f=fixture(t);f.args.splice(f.args.indexOf('--sheet-attachment-col'),2);
  f.data.headers=['Title','Amount','Files'];f.data.fields=[{id:'fld-files',name:'Files',type:'attachment'},
    {id:'fld-title',name:'Title',type:'text'},{id:'fld-amount',name:'Amount',type:'number'}];
  f.data.records.forEach(record=>{record.fields.Amount=42});f.update();
  const result=f.runInteractive(['--dry-run'],['','','','','','3','','']);succeeds(result);
  const offered=result.stdout.split('Base 字段 Amount')[1].split('Read ')[0];
  assert(!offered.includes('A: Title')&&!offered.includes('C: Files'));
  assert.deepEqual(mutations(f.calls()),[]);
});

function currentSheetOutput(range, rowIndices, colIndices, cells) {
  return {ok:true,data:{has_more:false,ranges:[{range,actual_range:range,row_indices:rowIndices,col_indices:colIndices,cells}]}};
}
function currentPreview(result) { succeeds(result);return JSON.parse(result.stdout.slice(result.stdout.indexOf('['))); }

test('current Sheets preserves typed values and attachment rich text with physical coordinates',t=>{
  const f=fixture(t,'sheet-to-base');
  f.data.sheetOutput=currentSheetOutput('B5:E6',[6,5],['E','D','C','B'],[
    [{rich_text:[{type:'attachment',attachment_token:'token-B',attachment_name:'B.pdf',text:'file'}]},{value:false},{value:0},{value:'Invoice B'}],
    [{rich_text:[{type:'attachment',attachment_token:'token-A',attachment_name:'A.pdf',text:'file'}]},{value:true},{value:42},{rich_text:[{type:'text',text:'Invoice '},{type:'link',text:'A',link:'https://example.test'}]}],
  ]);f.update();
  f.data.fields=[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:'text'},{id:'fld-amount',name:'Amount',type:'number'},{id:'fld-verified',name:'Verified',type:'checkbox'}];f.update();
  const extra=['--range','tab-fixture!B5:E6','--attachment-col','E','--field-map','{"B":"Title","C":"Amount","D":"Verified"}','--identity','bot'];
  const preview=currentPreview(f.run([...extra,'--dry-run']));
  assert.deepEqual(preview.map(row=>row.row),[5,6]);
  assert.deepEqual(preview[0].fields,{'fld-title':'Invoice A','fld-amount':42,'fld-verified':true});
  assert.deepEqual(preview[1].fields,{'fld-title':'Invoice B','fld-amount':0,'fld-verified':false});
  assert.deepEqual(preview.map(row=>row.attachments[0]),[{token:'token-A',name:'A.pdf'},{token:'token-B',name:'B.pdf'}]);
  succeeds(f.run(extra));assert.deepEqual(f.calls().filter(c=>c.args[1]==='+record-batch-create').map(c=>JSON.parse(c.args[c.args.indexOf('--json')+1]).create_records[0]),preview.map(r=>r.fields));
  for(const call of f.calls().filter(c=>c.args[1]==='+cells-get')){
    assert.equal(call.args[call.args.indexOf('--range')+1],'B5:E6');assert.equal(call.args[call.args.indexOf('--as')+1],'bot');
  }
});

test('current Sheets unwraps an existing record ID instead of stringifying the cell object',t=>{
  const f=fixture(t,'sheet-to-base');f.data.typedCells=true;
  f.data.values=[[{value:'rec-existing-A'},{rich_text:[{type:'attachment',attachment_token:'token-A',attachment_name:'A.pdf'}]}]];f.update();
  succeeds(f.run(['--record-id-col','A','--field-map','{}']));
  assert.equal(uploadCalls(f)[0].args[uploadCalls(f)[0].args.indexOf('--record-id')+1],'rec-existing-A');
  assert(!f.calls().some(call=>call.args[1]==='+record-batch-create'));
});

for(const scope of ['top','range'])for(const flag of ['has_more','truncated','is_truncated','complete'])test(`current Sheets refuses ${scope} ${flag} incomplete reads`,t=>{
  const f=fixture(t,'sheet-to-base');const output=currentSheetOutput('A2:B2',[2],['A','B'],[[{value:'Invoice A'},{value:f.data.values[0][1]}]]);
  const target=scope==='top'?output.data:output.data.ranges[0];target[flag]=flag==='complete'?false:true;
  f.data.sheetOutput=output;f.update();const result=f.run();refuses(result);assert.match(result.stderr,/incomplete|truncat/i);
  assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

for(const scenario of [
  {name:'clipped actual range',range:'A2:B3',change:r=>{r.actual_range='A2:B2';r.row_indices=[2];r.cells=r.cells.slice(0,1)}},
  {name:'missing row coordinate',range:'A2:B3',change:r=>{r.row_indices=[2]}},
  {name:'duplicate row coordinate',range:'A2:B3',change:r=>{r.row_indices=[2,2]}},
  {name:'out of range row',range:'A2:B3',change:r=>{r.row_indices=[2,4]}},
  {name:'missing column coordinate',range:'A2:B3',change:r=>{r.col_indices=['A']}},
  {name:'duplicate column coordinate',range:'A2:B3',change:r=>{r.col_indices=['A','A']}},
  {name:'unknown column coordinate',range:'A2:B3',change:r=>{r.col_indices=['A','?']}},
  {name:'ragged cells',range:'A2:B3',change:r=>{r.cells[1].pop()}},
  {name:'missing actual range',range:'A2:B3',change:r=>{delete r.actual_range}},
  {name:'primitive cell without metadata',range:'A2:B3',change:r=>{r.cells[0][0]='Invoice A'}},
])test(`current Sheets refuses ambiguous coordinates: ${scenario.name}`,t=>{
  const f=fixture(t,'sheet-to-base');const output=currentSheetOutput(scenario.range,[2,3],['A','B'],[
    [{value:'Invoice A'},{value:f.data.values[0][1]}],[{value:'Invoice B'},{value:f.data.values[0][1]}],
  ]);scenario.change(output.data.ranges[0]);f.data.sheetOutput=output;f.update();
  const result=f.run(['--range',scenario.range]);refuses(result);assert.match(result.stderr,/incomplete|coordinate|malformed/i);
  assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

test('current Sheets rejects a conflicting range sheet qualifier before any CLI call',t=>{
  const f=fixture(t,'sheet-to-base');const result=f.run(['--range','other-sheet!A2:B2']);refuses(result);
  assert.match(result.stderr,/sheet.*conflict|conflict.*sheet/i);assert.deepEqual(f.calls(),[]);
});

test('current Sheets readback preserves zero, false and blank values before checkpointing',t=>{
  const f=fixture(t);f.data.records=f.data.records.slice(0,1);Object.assign(f.data.records[0].fields,{Title:0,Verified:false,Blank:null});f.update();
  fs.writeFileSync(path.join(f.root,'cells.json'),JSON.stringify({D2:'old value'}));
  succeeds(f.run(['--field-map','{"Title":"A","Verified":"C","Blank":"D"}']));
  assert.deepEqual(f.read('cells.json'),{A2:0,B2:'A.pdf',C2:false,D2:''});
  const writes=f.calls().filter(c=>c.args[1]==='+cells-set'),reads=f.calls().filter(c=>c.args[1]==='+cells-get');
  assert.equal(writes.length,4);assert.equal(reads.length,4);assert(f.state().records['rec-A'].complete);
  for(const write of writes){const i=f.calls().findIndex(c=>JSON.stringify(c)===JSON.stringify(write));assert.equal(f.calls()[i+1].args[1],'+cells-get');}
});

for(const mode of ['wrong value','retained old value','truncated readback'])test(`current Sheets does not checkpoint ${mode}`,t=>{
  const f=fixture(t);f.data.records=f.data.records.slice(0,1);
  if(mode==='wrong value')f.data.readbackWrong=true;
  if(mode==='retained old value'){f.data.writeNoop=true;fs.writeFileSync(path.join(f.root,'cells.json'),JSON.stringify({A2:'old value'}));}
  if(mode==='truncated readback'){f.data.readbackOutput=currentSheetOutput('A2',[2],['A'],[[{value:'Invoice A'}]]);f.data.readbackOutput.data.has_more=true;}
  f.update();const result=f.run();refuses(result);assert.match(result.stderr,/readback|incomplete/i);
  const state=f.state().records['rec-A'];assert(!state.writtenCells.A);assert(!state.complete);
  delete f.data.readbackWrong;delete f.data.writeNoop;delete f.data.readbackOutput;f.update();succeeds(f.run());
  assert(f.state().records['rec-A'].complete);assert.equal(f.calls().filter(c=>c.args[1]==='+record-download-attachment').length,1);
});

for(const direction of ['sheet-to-base','base-to-sheet'])test(`current Sheets ${direction} wizard retains clipped header column letters`,t=>{
  const f=fixture(t,direction);const missing=direction==='sheet-to-base'?'--attachment-col':'--sheet-attachment-col';
  f.args.splice(f.args.indexOf(missing),2);
  f.data.headerOutput=currentSheetOutput('C1:D1',[1],['C','D'],[[{value:'Title'},{value:'Files'}]]);f.update();
  const answers=direction==='sheet-to-base'?['','','','','2','','','','']:['','','','','','2',''];
  const result=f.runInteractive(['--dry-run'],answers);succeeds(result);
  assert.match(result.stdout,/C: Title/);assert.match(result.stdout,/D: Files/);
  const start=result.stdout.lastIndexOf('\n['),preview=JSON.parse(result.stdout.slice(start));
  if(direction==='sheet-to-base')assert.deepEqual(preview[0].fields,{'fld-title':'Invoice A'});
  else assert.deepEqual(preview[0].sheet_cells,{C:'Invoice A',D:'A.pdf'});
  assert.deepEqual(mutations(f.calls()),[]);
  assert(f.calls().some(call=>call.args[1]==='+workbook-info'));
});

test('current Sheets ignores note and validation metadata when finding attachments',t=>{
  const f=fixture(t,'sheet-to-base');f.data.typedCells=true;
  f.data.values=[[{value:'Invoice A'},{value:null,note:'notAFileTokenButALongComment',data_validation:{range:'notAFileTokenButALongRange'}}]];f.update();
  const preview=currentPreview(f.run(['--dry-run']));assert.deepEqual(preview,[]);assert.deepEqual(mutations(f.calls()),[]);
});

const baseDownloads=f=>f.calls().filter(call=>call.args[1]==='+record-download-attachment');
const callOption=(call,name)=>call.args[call.args.indexOf(name)+1];
for(const identity of ['user','bot'])test(`Base download keeps source scope, single token and ${identity} identity`,t=>{
  const f=fixture(t);f.data.records=f.data.records.slice(0,1);
  f.data.expectedBaseToken='bas-synthetic-scope';f.data.expectedTableId='财务发票 2026';f.update();
  const directory=path.join(f.root,'报销 导出');
  succeeds(f.run(['--base-token',f.data.expectedBaseToken,'--table-id',f.data.expectedTableId,'--identity',identity,'--download-dir',directory]));
  const [call]=baseDownloads(f);assert(call);assert.equal(baseDownloads(f).length,1);
  assert.equal(call.args[0],'base');assert.equal(callOption(call,'--base-token'),f.data.expectedBaseToken);
  assert.equal(callOption(call,'--table-id'),f.data.expectedTableId);assert.equal(callOption(call,'--record-id'),'rec-A');
  assert.equal(callOption(call,'--file-token'),'token-A');assert.equal(callOption(call,'--as'),identity);
  assert.equal(call.args.filter(x=>x==='--file-token').length,1);assert(!call.args.includes('--token'));
  const savedFile=f.state().records['rec-A'].downloadedTokens['token-A'].path;
  assert.equal(fs.realpathSync(call.cwd),fs.realpathSync(path.dirname(savedFile)));
  const relative=path.relative(directory,savedFile);assert(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
  assert.match(callOption(call,'--output'),/^\.\/\.1-A\.pdf\.partial-/);
  assert.equal(fs.readFileSync(f.state().records['rec-A'].downloadedTokens['token-A'].path,'utf8'),pdf('token-A'));
  assert(!f.calls().some(call=>call.args[1]==='+media-download'));
});

test('Base download filters the selected field and binds shared tokens to each owning record',t=>{
  const f=fixture(t);const name='财务 汇总 #1.pdf';
  f.data.records[0].fields.Files=[{file_token:'token-A',name},{file_token:'token-B',name}];
  f.data.records[0].fields.OtherFiles=[{file_token:'token-unselected',name:'other.pdf'}];
  f.data.records[1].fields.Files=[{file_token:'token-A',name}];f.update();succeeds(f.run());
  assert.deepEqual(baseDownloads(f).map(c=>[callOption(c,'--record-id'),callOption(c,'--file-token')]),[
    ['rec-A','token-A'],['rec-A','token-B'],['rec-B','token-A'],
  ]);
  for(const [record,token,index] of [['rec-A','token-A',1],['rec-A','token-B',2],['rec-B','token-A',1]]){
    const file=f.state().records[record].downloadedTokens[token].path;
    assert.equal(path.basename(file),`${index}-${name}`);assert.equal(fs.readFileSync(file,'utf8'),pdf(token));
  }
  const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

test('Base download failure resumes only unfinished attachments and preserves completed cells',t=>{
  const f=fixture(t);f.data.downloadModes={'token-B':'fail'};f.update();const failed=f.run();refuses(failed);
  assert.match(failed.stderr,/record-download-attachment failed \(exit 2/);const completed=f.state().records['rec-A'];assert(completed.complete);
  assert(!f.state().records['rec-B']?.downloadedTokens['token-B']);
  assert(!exportFiles(path.join(f.root,'downloads')).some(name=>name.includes('.partial-')));
  assert.deepEqual(f.read('cells.json'),{A2:'Invoice A',B2:'A.pdf'});
  delete f.data.downloadModes;f.update();const before=f.calls().length;succeeds(f.run());
  assert.deepEqual(f.state().records['rec-A'],completed);
  assert.deepEqual(baseDownloads(f).map(c=>callOption(c,'--file-token')),['token-A','token-B','token-B']);
  assert(!f.calls().slice(before).some(c=>c.args[1]==='+cells-set'&&['A2','B2'].includes(callOption(c,'--range'))));
  assert(f.state().records['rec-B'].complete);
});

for(const scenario of ['permission denied','missing attachment metadata'])test(`Base download stops on ${scenario} without a generic fallback`,t=>{
  const f=fixture(t);if(scenario==='permission denied')f.data.downloadMode='denied';else f.data.unavailableTokens=['token-A'];f.update();
  const result=f.run();refuses(result);assert.match(result.stderr,/record-download-attachment failed \(exit 2/);
  assert.equal(baseDownloads(f).length,1);assert.equal(callOption(baseDownloads(f)[0],'--as'),'user');
  assert(!f.calls().some(c=>c.args[1]==='+media-download'||c.args[1]==='+cells-set'));
  assert(!f.state().records?.['rec-A']?.complete);assert(!f.state().records?.['rec-A']?.downloadedTokens['token-A']);
  assert.deepEqual(exportFiles(path.join(f.root,'downloads')),[]);
});

test('Base download change keeps forward Sheet attachments on the docs route',t=>{
  const f=fixture(t,'sheet-to-base');succeeds(f.run());assert.equal(baseDownloads(f).length,0);
  const [download]=f.calls().filter(c=>c.args[1]==='+media-download');assert(download);
  assert.equal(callOption(download,'--token'),'token-A');assert(!download.args.includes('--record-id'));
  assert.equal(uploadCalls(f)[0].file.content,pdf('token-A'));
});

test('Base download dry run shows the plan without downloading attachments',t=>{
  const f=fixture(t);const preview=currentPreview(f.run(['--dry-run']));assert.equal(preview.length,2);
  assert.deepEqual(preview[0].attachments,[{token:'token-A',name:'A.pdf'}]);assert.deepEqual(mutations(f.calls()),[]);
  assert(!fs.existsSync(path.join(f.root,'downloads')));assert(!fs.existsSync(path.join(f.root,'state.json')));
});

test('Base download leaves ordinary records with no attachments exportable',t=>{
  const f=fixture(t);f.data.records.forEach(record=>{record.fields.Files=[]});f.update();succeeds(f.run());
  assert.equal(baseDownloads(f).length,0);assert.deepEqual(f.read('cells.json'),{A2:'Invoice A',B2:'',A3:'Invoice B',B3:''});
});

const schemaFields=()=>[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:'text'}];
function schemaRefusal(f,extra=[],pattern=/field|metadata|writable|attachment/i) {
  f.update();const result=f.run(extra);refuses(result);assert.match(result.stderr,pattern);
  assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
}
for(const scenario of [
  {name:'name and ID target the same ordinary field',extra:['--range','A2:C2','--field-map','{"A":"Title","C":"fld-title"}']},
  {name:'attachment ID is used as an ordinary target',extra:['--field-map','{"A":"fld-files"}']},
  {name:'attachment ID is used as a fallback title',extra:['--title-field','fld-files']},
  {name:'ordinary target does not exist',extra:['--field-map','{"A":"Missing"}']},
  {name:'attachment target does not exist',extra:['--base-attachment-field','Missing']},
  {name:'attachment target has a text type',change:fields=>{fields[0].type='text'}},
  {name:'ordinary target is a formula',change:fields=>{fields[1].type='formula'}},
  {name:'fallback title has a numeric type',change:fields=>{fields[1].type='number'},extra:['--title-field','Title']},
  {name:'field name is ambiguous',change:fields=>{fields.push({id:'fld-other',name:'Title',type:'text'})}},
  {name:'resolved field ID collides with another field name',change:fields=>{fields.push({id:'fld-other',name:'fld-title',type:'text'})}},
])test(`Base schema rejects ${scenario.name} before migration`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.fields=schemaFields();scenario.change?.(f.data.fields);schemaRefusal(f,scenario.extra||[]);
});

for(const value of ['Invoice A',null])test(`Base schema shares a mapped ID and fallback name (${value===null?'blank':'populated'})`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.values[0][0]=value;f.update();const expected=value||'发票 2';const extra=['--field-map','{"A":"fld-title"}','--title-field','Title'];
  const preview=currentPreview(f.run([...extra,'--dry-run']));assert.deepEqual(preview[0].fields,{'fld-title':expected});
  succeeds(f.run(extra));assert.deepEqual(f.read('created-records.json')[0].fields,{Title:expected});
  const create=f.calls().find(call=>call.args[1]==='+record-batch-create');assert.deepEqual(JSON.parse(callOption(create,'--json')).create_records,[{'fld-title':expected}]);
});

test('Base schema accepts explicit field IDs and uploads to the bound attachment ID',t=>{
  const f=fixture(t,'sheet-to-base');succeeds(f.run(['--base-attachment-field','fld-files','--field-map','{"A":"fld-title"}']));
  assert.equal(callOption(uploadCalls(f)[0],'--field-id'),'fld-files');assert.deepEqual(f.read('created-records.json')[0].fields,{Title:'Invoice A'});
});

for(const shortPage of [false,true])test(`Base schema reads complete ${shortPage?'short-page':'over-300-field'} metadata`,t=>{
  const f=fixture(t,'sheet-to-base');const count=shortPage?2:300;
  f.data.fields=[...Array.from({length:count},(_,i)=>({id:`fld-extra-${i}`,name:`Extra ${i}`,type:'text'})),...schemaFields()];
  if(shortPage)f.data.fieldPageSize=1;f.update();succeeds(f.run());
  const pages=f.calls().filter(call=>call.args[1]==='+field-list');assert.deepEqual(pages.map(c=>Number(callOption(c,'--offset'))),shortPage?[0,1,2,3]:[0,300]);
  assert(pages.every(c=>callOption(c,'--limit')==='300'));assert.equal(callOption(uploadCalls(f)[0],'--field-id'),'fld-files');
});

for(const scenario of [
  {name:'unexpected output shape',pages:[{items:schemaFields()}]},
  {name:'missing total',pages:[{ok:true,data:{fields:schemaFields()}}]},
  {name:'missing field identity',pages:[{ok:true,data:{fields:[{name:'Files',type:'attachment'}],total:1}}]},
  {name:'missing field type',pages:[{ok:true,data:{fields:[{id:'fld-files',name:'Files'}],total:1}}]},
  {name:'truncated metadata',pages:[{ok:true,data:{fields:schemaFields(),total:2,truncated:true}}]},
  {name:'duplicate field on a later page',pages:[{data:{fields:[schemaFields()[0]],total:2}},{data:{fields:[schemaFields()[0]],total:2}}]},
  {name:'total changes during pagination',pages:[{data:{fields:[schemaFields()[0]],total:2}},{data:{fields:[schemaFields()[1]],total:3}}]},
  {name:'empty unfinished page',pages:[{data:{fields:[],total:2}}]},
  {name:'pagination contradicts the total',pages:[{data:{fields:schemaFields(),total:2,has_more:true}}]},
])test(`Base schema refuses ${scenario.name}`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.fieldPages=scenario.pages;schemaRefusal(f,[],/field metadata/i);
});

test('Base schema permission failure stops before reading invoices or creating a checkpoint',t=>{
  const f=fixture(t,'sheet-to-base');f.data.fieldListDenied=true;schemaRefusal(f,[],/field-list failed \(exit 2/);
  assert.equal(f.calls().length,1);assert.equal(f.calls()[0].args[1],'+field-list');
});

for(const change of ['ID','type','attachment ID'])test(`Base schema changed target ${change} retains the existing checkpoint`,t=>{
  const f=fixture(t,'sheet-to-base');f.data.fields=schemaFields();f.update();succeeds(f.run());
  const before=fs.readFileSync(path.join(f.root,'state.json'),'utf8'),count=f.calls().length;
  if(change==='ID')f.data.fields[1].id='fld-replacement';else if(change==='attachment ID')f.data.fields[0].id='fld-files-replacement';else f.data.fields[1].type='number';f.update();
  const result=f.run();refuses(result);assert.match(result.stderr,/parameters changed|source.*changed/i);
  assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),before);assert.deepEqual(mutations(f.calls().slice(count)),[]);
});

test('Base schema ignores unrelated field changes when resuming valid progress',t=>{
  const f=fixture(t,'sheet-to-base');f.data.fields=[...schemaFields(),{id:'fld-unrelated',name:'Unrelated',type:'text'}];f.update();succeeds(f.run());
  f.data.fields[2].name='Unrelated renamed';f.data.fields[2].type='number';f.update();const before=f.calls().length;
  succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

test('Base schema existing-record uploads allow unused readonly ordinary fields',t=>{
  const f=fixture(t,'sheet-to-base');f.data.fields=schemaFields();f.data.fields[1].type='formula';f.data.values[0][0]='rec-existing-A';f.update();
  succeeds(f.run(['--record-id-col','A']));assert(!f.calls().some(c=>c.args[1]==='+record-batch-create'));
  assert.equal(callOption(uploadCalls(f)[0],'--record-id'),'rec-existing-A');
});

const progressCases = [
  ['string completion', entry => { entry.complete = 'false'; }],
  ['object completion', entry => { entry.complete = {}; }],
  ['complete without an upload receipt', entry => { entry.complete = true; }],
  ['boolean upload receipt', entry => { entry.uploadedTokens['token-A'] = true; }],
  ['receipt for a different filename', entry => { entry.uploadedTokens['token-A'] = { name: 'other.pdf', uploadedAt: new Date().toISOString() }; }],
  ['receipt without a confirmation time', entry => { entry.uploadedTokens['token-A'] = { name: 'A.pdf' }; }],
  ['invalid record identifier', entry => { entry.recordId = false; }],
];
for (const [label, corrupt] of progressCases) test(`checkpoint progress refuses forward ${label} before any migration effect`, t => {
  const f = fixture(t, 'sheet-to-base'); fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload');
  refuses(f.run()); reviewSyntheticRejectedUpload(f); const state = f.state(); corrupt(state.rows['2']);
  const file = path.join(f.root, 'state.json'), text = JSON.stringify(state, null, 2); fs.writeFileSync(file, text);
  const count = f.calls().length, result = f.run(); refuses(result);
  assert.match(result.stderr, /Invalid resume progress/);
  assert.deepEqual(mutations(f.calls().slice(count)), []);
  assert.equal(fs.readFileSync(file, 'utf8'), text); assert(!fs.existsSync(file + '.lock'));
});

for (const [label, corrupt] of [
  ['truthy cell marker', entry => { entry.writtenCells.B = true; }],
  ['marker for the wrong row', entry => { entry.writtenCells.B = { row: 3, writtenAt: new Date().toISOString() }; }],
  ['cell marker without a confirmation time', entry => { entry.writtenCells.B = { row: 2 }; }],
  ['unknown target column', entry => { entry.writtenCells.C = { row: 2, writtenAt: new Date().toISOString() }; }],
  ['complete without the remaining cell receipt', entry => { entry.complete = true; }],
]) test(`checkpoint progress refuses reverse ${label} before any migration effect`, t => {
  const f = fixture(t); fs.writeFileSync(path.join(f.root, 'fail-once'), 'B2'); refuses(f.run());
  const state = f.state(); corrupt(state.records['rec-A']);
  const file = path.join(f.root, 'state.json'), text = JSON.stringify(state, null, 2); fs.writeFileSync(file, text);
  const count = f.calls().length, cells = f.read('cells.json'), result = f.run(); refuses(result);
  assert.match(result.stderr, /Invalid resume progress/);
  assert.deepEqual(mutations(f.calls().slice(count)), []); assert.deepEqual(f.read('cells.json'), cells);
  assert.equal(fs.readFileSync(file, 'utf8'), text); assert(!fs.existsSync(file + '.lock'));
});

for (const [label, change] of [
  ['unknown source row', state => { state.rows['99'] = state.rows['2']; }],
  ['unplanned upload token', state => { state.rows['2'].uploadedTokens['unexpected-token'] = { name: 'other.pdf', uploadedAt: new Date().toISOString() }; }],
  ['progress from the other direction', state => { state.records = { 'rec-elsewhere': {} }; }],
]) test(`checkpoint progress rejects ${label} across the whole plan`, t => {
  const f = fixture(t, 'sheet-to-base'); fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload'); refuses(f.run()); reviewSyntheticRejectedUpload(f);
  const state = f.state(); change(state); const text = JSON.stringify(state), file = path.join(f.root, 'state.json'); fs.writeFileSync(file, text);
  const count = f.calls().length, result = f.run(); refuses(result); assert.match(result.stderr, /Invalid resume progress/);
  assert.deepEqual(mutations(f.calls().slice(count)), []); assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('checkpoint progress permits an explicit false completion and preserves normal partial resume', t => {
  const f = fixture(t, 'sheet-to-base'); fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload'); refuses(f.run()); reviewSyntheticRejectedUpload(f);
  const state = f.state(); state.rows['2'].complete = false; fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state));
  const count = f.calls().length; succeeds(f.run());
  assert.equal(f.calls().slice(count).filter(call => call.args[1] === '+record-upload-attachment').length, 1);
  assert(!f.calls().slice(count).some(call => call.args[1] === '+record-batch-create'));
});

test('checkpoint progress dry-run can review an invalid checkpoint without modifying it', t => {
  const f = fixture(t, 'sheet-to-base'); fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload'); refuses(f.run()); reviewSyntheticRejectedUpload(f);
  const state = f.state(); state.rows['2'].complete = 'false'; const text = JSON.stringify(state), file = path.join(f.root, 'state.json'); fs.writeFileSync(file, text);
  const count = f.calls().length; succeeds(f.run(['--dry-run'])); assert.deepEqual(mutations(f.calls().slice(count)), []);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

for (const direction of ['sheet-to-base', 'base-to-sheet']) test(`checkpoint progress validates a later planned entry before resuming ${direction}`, t => {
  const f = fixture(t, direction);
  if (direction === 'sheet-to-base') { f.data.values.push(['Invoice B', [{ fileToken: 'token-B', name: 'B.pdf' }]]); f.args[f.args.indexOf('--range') + 1] = 'A2:B3'; f.update(); }
  fs.writeFileSync(path.join(f.root, 'fail-once'), direction === 'sheet-to-base' ? 'upload' : 'B2'); refuses(f.run());
  if (direction === 'sheet-to-base') reviewSyntheticRejectedUpload(f);
  const state = f.state();
  if (direction === 'sheet-to-base') state.rows['3'] = { recordId: 'rec-later', uploadedTokens: {}, complete: 'false' };
  else state.records['rec-B'] = { downloadedTokens: {}, writtenCells: { A: { row: 2, writtenAt: new Date().toISOString() } } };
  const text = JSON.stringify(state), file = path.join(f.root, 'state.json'); fs.writeFileSync(file, text);
  const count = f.calls().length, result = f.run(); refuses(result); assert.match(result.stderr, /Invalid resume progress/);
  assert.deepEqual(mutations(f.calls().slice(count)), [], 'the earlier unfinished row must remain untouched');
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('checkpoint progress cannot redirect an existing-record upload to a different ID', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.values[0][0] = 'rec-original'; f.update();
  const options = ['--record-id-col', 'A']; fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload'); refuses(f.run(options)); reviewSyntheticRejectedUpload(f);
  const state = f.state(); state.rows['2'].recordId = 'rec-other';
  const file = path.join(f.root, 'state.json'), text = JSON.stringify(state); fs.writeFileSync(file, text);
  const count = f.calls().length, result = f.run(options); refuses(result); assert.match(result.stderr, /Invalid resume progress/);
  assert.deepEqual(mutations(f.calls().slice(count)), []); assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('checkpoint progress rejects a malformed upload confirmation time', t => {
  const f = fixture(t, 'sheet-to-base'); fs.writeFileSync(path.join(f.root, 'fail-once'), 'upload'); refuses(f.run()); reviewSyntheticRejectedUpload(f);
  const state = f.state(); state.rows['2'].uploadedTokens['token-A'] = { name: 'A.pdf', uploadedAt: 'not-a-timestamp' };
  const file = path.join(f.root, 'state.json'), text = JSON.stringify(state); fs.writeFileSync(file, text);
  const count = f.calls().length, result = f.run(); refuses(result); assert.match(result.stderr, /Invalid resume progress/);
  assert.deepEqual(mutations(f.calls().slice(count)), []); assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('checkpoint progress retains repair of an unusable download hash without rewriting completed cells', t => {
  const f = fixture(t); succeeds(f.run());
  const state = f.state(); state.records['rec-A'].downloadedTokens['token-A'].sha256 = 'damaged';
  fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state));
  const count = f.calls().length; succeeds(f.run());
  const effects = mutations(f.calls().slice(count)); assert.equal(effects.length, 1); assert.equal(effects[0].args[1], '+record-download-attachment');
  assert.match(f.state().records['rec-A'].downloadedTokens['token-A'].sha256, /^[a-f0-9]{64}$/);
});

function referenceOption(f, name, value) {
  const flag = '--' + name, index = f.args.indexOf(flag);
  if (index >= 0) f.args.splice(index, 2);
  if (value !== undefined) f.args.push(flag, value);
}

const attachmentValueCases = [
  ['name without token', [{ name: 'missing.pdf' }]],
  ['empty token', [{ file_token: '', name: 'missing.pdf' }]],
  ['non-string token', [{ file_token: 123, name: 'missing.pdf' }]],
  ['conflicting token aliases', [{ file_token: 'token-A', fileToken: 'token-other', name: 'A.pdf' }]],
  ['filename containing NUL', [{ file_token: 'token-A', name: 'invalid\0.pdf' }]],
  ['unrecognized object', { unsupported: 'not an attachment' }],
  ['nonempty filename string', 'missing.pdf'],
  ['false scalar', false],
  ['zero scalar', 0],
  ['valid and missing-token entries', [{ file_token: 'token-A', name: 'A.pdf' }, { name: 'missing.pdf' }]],
  ['null entry in a nonempty list', [{ file_token: 'token-A', name: 'A.pdf' }, null]],
];

function attachmentSource(f, value) {
  if (f.data.direction === 'sheet-to-base') f.data.values[0][1] = value;
  else f.data.records = [{ record_id: 'rec-A', fields: { Title: 'Invoice A', Files: value } }];
  f.update();
}

function noAttachmentWrites(f, result) {
  refuses(result); assert.match(result.stderr, /Invalid attachment data/);
  assert.equal(mutations(f.calls()).length, 0);
  for (const name of ['state.json', 'downloads', 'cache']) assert(!fs.existsSync(path.join(f.root, name)), name);
}

for (const direction of ['sheet-to-base', 'base-to-sheet']) {
  for (const [name, value] of attachmentValueCases) test(`attachment preflight: ${direction} refuses ${name} before any migration work`, t => {
    const f = fixture(t, direction); attachmentSource(f, value);
    noAttachmentWrites(f, f.run());
    assert.match(f.run(['--dry-run']).stderr, /Invalid attachment data/);
    assert.equal(mutations(f.calls()).length, 0);
  });

  test(`attachment preflight: a malformed later ${direction} row stops the earlier valid row`, t => {
    const f = fixture(t, direction);
    if (direction === 'sheet-to-base') {
      f.data.values.push(['Invoice B', [{ name: 'missing.pdf' }]]);
      f.args[f.args.indexOf('--range') + 1] = 'A2:B3';
    } else f.data.records[1].fields.Files = [{ name: 'missing.pdf' }];
    f.update(); noAttachmentWrites(f, f.run());
    assert.match(f.run().stderr, direction === 'sheet-to-base' ? /Sheet B3/ : /Record rec-B/);
  });

  test(`attachment preflight: an invalid ${direction} source retains an existing checkpoint verbatim`, t => {
    const f = fixture(t, direction); succeeds(f.run());
    const before = fs.readFileSync(path.join(f.root, 'state.json')), count = f.calls().length;
    attachmentSource(f, [{ name: 'missing.pdf' }]); const result = f.run();
    refuses(result); assert.match(result.stderr, /Invalid attachment data/);
    assert.equal(mutations(f.calls().slice(count)).length, 0);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'state.json')), before);
  });

  test(`attachment preflight: recognized legacy wrappers retain names and deduplicate tokens (${direction})`, t => {
    const f = fixture(t, direction);
    const value = { metadata: 'display only', attachments: [{ fileTokenId: 'token-A', fileName: 'A.pdf' }, { attachment_token: 'token-A', attachment_name: 'A.pdf' }] };
    if (direction === 'sheet-to-base') attachmentSource(f, value);
    else { f.data.records = [f.data.records[0]]; f.data.listOutput = { data: { records: [{ record_id: 'rec-A', fields: { Title: 'Invoice A', Files: value } }], has_more: false } }; f.update(); }
    succeeds(f.run());
    const downloads = f.calls().filter(c => ['+media-download', '+record-download-attachment'].includes(c.args[1]));
    assert.equal(downloads.length, 1);
    if (direction === 'base-to-sheet') assert.equal(f.read('cells.json').B2, 'A.pdf');
  });

  test(`attachment preflight: empty ${direction} cells remain empty and valid`, t => {
    for (const value of [null, '', [], { attachments: [] }]) {
      const f = fixture(t, direction); attachmentSource(f, value); succeeds(f.run());
      assert.equal(f.calls().filter(c => ['+media-download', '+record-download-attachment', '+record-upload-attachment', '+record-batch-create'].includes(c.args[1])).length, 0);
      if (direction === 'base-to-sheet') assert.equal(f.read('cells.json').B2, '');
    }
  });
}

test('attachment preflight: Sheet display text and rich-text attachments describe one complete cell', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.typedCells = true;
  f.data.values = [[{ value: 'Invoice A' }, { value: 'A.pdf', rich_text: [{ type: 'text', text: '附件：' }, { type: 'attachment', attachment_token: 'token-A', attachment_name: 'A.pdf' }] }]];
  f.update(); succeeds(f.run());
  assert.equal(f.calls().filter(c => c.args[1] === '+record-upload-attachment').length, 1);
});

test('attachment preflight: a missing rich-text token cannot be hidden by a valid Sheet value', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.typedCells = true;
  f.data.values = [[{ value: 'Invoice A' }, { value: [{ fileToken: 'token-A', name: 'A.pdf' }], rich_text: [{ type: 'attachment', attachment_name: 'missing.pdf' }] }]];
  f.update(); noAttachmentWrites(f, f.run());
});
const sheetReference = 'https://example.feishu.cn/sheets/sheet-fixture';
const baseReference = 'https://example.feishu.cn/base/base-fixture';
function referenceUrls(f) {
  referenceOption(f, 'base-token'); referenceOption(f, 'spreadsheet-token');
  referenceOption(f, 'base-url', baseReference); referenceOption(f, 'sheet-url', sheetReference);
}
function noReferenceActivity(f) {
  assert.deepEqual(f.calls(), []);
  for (const name of ['state.json', 'downloads', 'cache', '.migration-state']) assert(!fs.existsSync(path.join(f.root, name)), name);
}
for (const direction of ['sheet-to-base', 'base-to-sheet']) {
  test(`resource references: complete ${direction} accepts Base and Sheet URLs without a wizard`, t => {
    const f = fixture(t, direction); referenceUrls(f); succeeds(f.run());
    assert(mutations(f.calls()).length > 0);
    const reads = f.calls().filter(c => c.args[0] === 'sheets');
    assert(reads.length > 0 && reads.every(c => c.args.includes('--spreadsheet-token') && !c.args.includes('--url')));
  });
  test(`resource references: matching URL and token pairs use one canonical Sheet identifier (${direction})`, t => {
    const f = fixture(t, direction);
    referenceOption(f, 'base-url', baseReference); referenceOption(f, 'sheet-url', sheetReference);
    succeeds(f.run(['--dry-run']));
    assert.deepEqual(mutations(f.calls()), []);
    if (direction === 'sheet-to-base') assert(f.calls().filter(c => c.args[0] === 'sheets').every(c => c.args.includes('--spreadsheet-token') && !c.args.includes('--url')));
  });
  for (const kind of ['sheet', 'base']) test(`resource references: conflicting ${kind} identifiers stop before any activity (${direction})`, t => {
    const f = fixture(t, direction);
    referenceOption(f, kind + '-url', `https://example.feishu.cn/${kind === 'sheet' ? 'sheets' : 'base'}/other-resource`);
    const result = f.run(); refuses(result);
    assert.match(result.stderr, kind === 'sheet' ? /conflicts with --spreadsheet-token/ : /conflicts with --base-token/);
    noReferenceActivity(f);
  });
  for (const kind of ['sheet', 'base']) test(`resource references: malformed ${kind} URL is rejected before activity (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, kind + '-url', 'not-an-absolute-url');
    const result = f.run(); refuses(result); assert.match(result.stderr, new RegExp('Invalid --' + kind + '-url'));
    noReferenceActivity(f);
  });
  for (const kind of ['sheet', 'base']) test(`resource references: non-HTTP ${kind} URL is rejected before activity (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, kind + '-url', `file:///${kind === 'sheet' ? 'sheets/sheet' : 'base/base'}-fixture`);
    const result = f.run(); refuses(result); assert.match(result.stderr, new RegExp('Invalid --' + kind + '-url'));
    noReferenceActivity(f);
  });
  test(`resource references: token query parameters are resolved without forwarding an opaque URL (${direction})`, t => {
    const f = fixture(t, direction); referenceUrls(f);
    referenceOption(f, 'base-url', 'https://example.feishu.cn/open?base_token=base-fixture');
    referenceOption(f, 'sheet-url', 'https://example.feishu.cn/open?spreadsheet_token=sheet-fixture');
    succeeds(f.run());
    assert(f.calls().filter(c => c.args[0] === 'sheets').every(c => c.args.includes('--spreadsheet-token') && !c.args.includes('--url')));
  });
  test(`resource references: a percent-encoded Base identifier is decoded once (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, 'base-token');
    referenceOption(f, 'base-url', 'https://example.feishu.cn/base/%62ase-fixture'); succeeds(f.run());
    assert(f.calls().filter(c => c.args[0] === 'base').every(c => c.args[c.args.indexOf('--base-token') + 1] === 'base-fixture'));
  });
  test(`resource references: an unverifiable Sheet URL plus token is not guessed (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, 'sheet-url', 'https://example.feishu.cn/wiki/opaque-reference');
    const result = f.run(); refuses(result); assert.match(result.stderr, /Cannot verify --sheet-url against --spreadsheet-token/);
    noReferenceActivity(f);
  });
  test(`resource references: a single unresolved Sheet URL retains the CLI fallback (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, 'spreadsheet-token');
    referenceOption(f, 'sheet-url', 'https://example.feishu.cn/wiki/opaque-reference'); succeeds(f.run());
    assert(f.calls().filter(c => c.args[0] === 'sheets').every(c => c.args.includes('--url') && !c.args.includes('--spreadsheet-token')));
  });
  test(`resource references: explicit tab and table choices may differ from URL query defaults (${direction})`, t => {
    const f = fixture(t, direction);
    referenceOption(f, 'sheet-url', sheetReference + '?sheet=other-tab');
    referenceOption(f, 'base-url', baseReference + '?table=other-table'); succeeds(f.run());
    assert(f.calls().filter(c => c.args[0] === 'sheets').every(c => c.args[c.args.indexOf('--sheet-id') + 1] === 'tab-fixture'));
    assert(f.calls().filter(c => c.args.includes('--table-id')).every(c => c.args[c.args.indexOf('--table-id') + 1] === 'table-fixture'));
  });
  test(`resource references: URL and token forms resume the same explicit checkpoint (${direction})`, t => {
    const f = fixture(t, direction); referenceUrls(f); succeeds(f.run());
    const before = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), count = f.calls().length;
    referenceOption(f, 'base-url'); referenceOption(f, 'sheet-url');
    referenceOption(f, 'base-token', 'base-fixture'); referenceOption(f, 'spreadsheet-token', 'sheet-fixture');
    succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(count)), []);
    assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), before);
  });
  test(`resource references: the existing default checkpoint filename is retained (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, 'state-file'); referenceOption(f, 'spreadsheet-token');
    referenceOption(f, 'sheet-url', sheetReference); succeeds(f.run());
    assert.deepEqual(fs.readdirSync(path.join(f.root, '.migration-state')), [direction === 'sheet-to-base'
      ? 'invoice-migration-a1bfa30ce530.json' : 'invoice-reverse-a1f7f4c78911.json']);
  });
  test(`resource references: an invalid URL entered in the wizard is stopped before CLI calls (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, 'base-token');
    referenceOption(f, direction === 'sheet-to-base' ? 'attachment-col' : 'sheet-attachment-col');
    const result = f.runInteractive(['--dry-run'], ['file:///base/base-fixture']);
    refuses(result); assert.match(result.stderr, /Invalid --base-url/); noReferenceActivity(f);
  });
  test(`resource references: valid URLs entered in the wizard retain the existing prompts (${direction})`, t => {
    const f = fixture(t, direction); referenceOption(f, 'base-token');
    referenceOption(f, direction === 'sheet-to-base' ? 'attachment-col' : 'sheet-attachment-col');
    const answers = direction === 'sheet-to-base' ? ['', '', '', '', '2', '', '', '', ''] : ['', '', '', '', '', '2', ''];
    succeeds(f.runInteractive(['--dry-run'], [baseReference, ...answers])); assert.deepEqual(mutations(f.calls()), []);
  });
}
test('resource references: help does not resolve otherwise invalid resource values', t => {
  const f = fixture(t); succeeds(f.run(['--help', '--sheet-url', 'invalid', '--base-url', 'invalid'])); noReferenceActivity(f);
});

// Source byte count regression cases.
function byteSource(f, direction, size) {
  if (direction === 'base-to-sheet') f.data.records = f.data.records.slice(0, 1);
  const attachment = direction === 'base-to-sheet' ? f.data.records[0].fields.Files[0] : f.data.values[0][1][0];
  if (size !== undefined) attachment.size = size;
  f.update();
  return attachment;
}
function byteFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? byteFiles(file) : [file];
  });
}
const attachmentWrites = f => f.calls().filter(c => ['+cells-set', '+record-upload-attachment'].includes(c.args[1]));
const byteDownloads = calls => calls.filter(c => ['+media-download', '+record-download-attachment'].includes(c.args[1]));
const sourceByteLength = Buffer.byteLength(pdf('token-A'));

for (const direction of ['base-to-sheet', 'sheet-to-base']) {
  for (const [name, size] of [['negative', -1], ['fractional', 1.5], ['text', '41'], ['object', {}], ['unsafe integer', Number.MAX_SAFE_INTEGER + 1]]) {
    test(`Source bytes: ${direction} refuses ${name} size metadata before migration`, t => {
      const f = fixture(t, direction); byteSource(f, direction, size);
      const result = f.run(); refuses(result); assert.match(result.stderr, /attachment.*size/i);
      assert.deepEqual(mutations(f.calls()), []);
      assert.equal(fs.existsSync(path.join(f.root, 'state.json')), false);
    });
  }
  test(`Source bytes: ${direction} refuses conflicting sizes for a repeated token`, t => {
    const f = fixture(t, direction), attachment = byteSource(f, direction, sourceByteLength);
    const list = direction === 'base-to-sheet' ? f.data.records[0].fields.Files : f.data.values[0][1];
    list.push({ ...attachment, size: sourceByteLength + 1 }); f.update();
    const result = f.run(); refuses(result); assert.match(result.stderr, /size.*disagree/i);
    assert.deepEqual(mutations(f.calls()), []);
  });
  for (const size of [0, sourceByteLength - 1, sourceByteLength + 1]) {
    test(`Source bytes: ${direction} rejects a nonempty ${sourceByteLength}-byte download declared as ${size}`, t => {
      const f = fixture(t, direction); byteSource(f, direction, size);
      const result = f.run(); refuses(result); assert.match(result.stderr, /size mismatch/i);
      assert.deepEqual(attachmentWrites(f), []);
      assert.equal(byteDownloads(f.calls()).length, 1);
      const entry = direction === 'base-to-sheet' ? f.state().records?.['rec-A'] : f.state().rows?.['2'];
      assert.notEqual(entry?.complete, true);
      assert.equal(byteFiles(path.join(f.root, direction === 'base-to-sheet' ? 'downloads' : 'cache')).filter(p => /partial|\.upload-/.test(p)).length, 0);
    });
  }
  test(`Source bytes: ${direction} accepts an exact source size`, t => {
    const f = fixture(t, direction); byteSource(f, direction, sourceByteLength); succeeds(f.run());
    assert.ok(attachmentWrites(f).length);
  });
  for (const [name, size] of [['omitted', undefined], ['null', null]]) {
    test(`Source bytes: ${direction} retains compatibility with ${name} size metadata`, t => {
      const f = fixture(t, direction); byteSource(f, direction, size); succeeds(f.run());
      const offset = f.calls().length; succeeds(f.run());
      assert.deepEqual(mutations(f.calls().slice(offset)), []);
    });
  }
  test(`Source bytes: ${direction} uses size supplied by a later duplicate attachment`, t => {
    const f = fixture(t, direction), attachment = byteSource(f, direction);
    const list = direction === 'base-to-sheet' ? f.data.records[0].fields.Files : f.data.values[0][1];
    list.push({ ...attachment, size: sourceByteLength + 1 }); f.update();
    const result = f.run(); refuses(result); assert.match(result.stderr, /size mismatch/i);
    assert.deepEqual(attachmentWrites(f), []);
    assert.equal(byteDownloads(f.calls()).length, 1);
  });
  test(`Source bytes: ${direction} preflights invalid size in a later row before executing the first`, t => {
    const f = fixture(t, direction);
    if (direction === 'base-to-sheet') f.data.records[1].fields.Files[0].size = -1;
    else {
      f.data.values.push(['Invoice B', [{ fileToken: 'token-B', name: 'B.pdf', size: -1 }]]);
      f.args[f.args.indexOf('--range') + 1] = 'A2:B3';
    }
    f.update(); const result = f.run(); refuses(result); assert.match(result.stderr, /attachment.*size/i);
    assert.deepEqual(mutations(f.calls()), []);
    assert.equal(fs.existsSync(path.join(f.root, 'state.json')), false);
  });
}

test('Source bytes: an old upload without byte evidence is retained for review instead of repeated', t => {
  const f = fixture(t, 'sheet-to-base'); byteSource(f, 'sheet-to-base', sourceByteLength); succeeds(f.run());
  const state = f.state(); delete state.rows['2'].uploadedTokens['token-A'].size; delete state.rows['2'].uploadedTokens['token-A'].sha256;
  const file = path.join(f.root, 'state.json'); fs.writeFileSync(file, JSON.stringify(state));
  const before = fs.readFileSync(file), offset = f.calls().length, result = f.run();
  refuses(result); assert.match(result.stderr, /cannot verify.*upload.*bytes/i);
  assert.deepEqual(fs.readFileSync(file), before); assert.deepEqual(mutations(f.calls().slice(offset)), []);
});

test('Source bytes: verified uploads resume unchanged and refuse a later inconsistent size', t => {
  const f = fixture(t, 'sheet-to-base'), source = byteSource(f, 'sheet-to-base', sourceByteLength); succeeds(f.run());
  const saved = f.state().rows['2'].uploadedTokens['token-A'];
  assert.equal(saved.size, sourceByteLength); assert.match(saved.sha256, /^[a-f0-9]{64}$/);
  let offset = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(offset)), []);
  source.size += 1; f.update(); const before = fs.readFileSync(path.join(f.root, 'state.json')); offset = f.calls().length;
  const result = f.run(); refuses(result); assert.match(result.stderr, /upload.*size.*differ/i);
  assert.deepEqual(fs.readFileSync(path.join(f.root, 'state.json')), before); assert.deepEqual(mutations(f.calls().slice(offset)), []);
});

test('Source bytes: a short forward download retries in the retained created record', t => {
  const f = fixture(t, 'sheet-to-base'), full = pdf('token-A') + '完整合成尾部';
  byteSource(f, 'sheet-to-base', Buffer.byteLength(full)); f.data.downloadContents = { 'token-A': pdf('token-A') }; f.update();
  refuses(f.run()); assert.deepEqual(attachmentWrites(f), []); const record = f.state().rows['2'].recordId;
  const offset = f.calls().length; f.data.downloadContents['token-A'] = full; f.update(); succeeds(f.run());
  const calls = f.calls().slice(offset); assert.equal(calls.filter(c => c.args[1] === '+record-batch-create').length, 0);
  assert.equal(calls.filter(c => c.args[1] === '+record-upload-attachment').length, 1);
  assert.equal(f.state().rows['2'].recordId, record); assert.equal(f.state().rows['2'].uploadedTokens['token-A'].size, Buffer.byteLength(full));
});

test('Source bytes: a self-consistent old truncated download is repaired without rewriting cells', t => {
  const f = fixture(t), full = pdf('token-A') + '完整合成尾部'; byteSource(f, 'base-to-sheet'); succeeds(f.run());
  const state = f.state(), resume = state.resume; state.futureMetadata = { retained: true };
  fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state));
  f.data.records[0].fields.Files[0].size = Buffer.byteLength(full); f.data.downloadContents = { 'token-A': full }; f.update();
  const offset = f.calls().length; succeeds(f.run()); const calls = f.calls().slice(offset), saved = f.state().records['rec-A'].downloadedTokens['token-A'];
  assert.equal(byteDownloads(calls).length, 1); assert.equal(calls.filter(c => c.args[1] === '+cells-set').length, 0);
  assert.equal(fs.readFileSync(saved.path, 'utf8'), full); assert.deepEqual(f.state().resume, resume);
  assert.deepEqual(f.state().futureMetadata, { retained: true });
});

test('Source bytes: a failed reverse replacement retains old bytes and checkpoint until a complete retry', t => {
  const f = fixture(t), full = pdf('token-A') + '完整合成尾部'; byteSource(f, 'base-to-sheet'); succeeds(f.run());
  const file = path.join(f.root, 'state.json'), before = fs.readFileSync(file), saved = f.state().records['rec-A'].downloadedTokens['token-A'];
  const oldBytes = fs.readFileSync(saved.path); f.data.records[0].fields.Files[0].size = Buffer.byteLength(full); f.update();
  let offset = f.calls().length; const result = f.run(); refuses(result); assert.match(result.stderr, /size mismatch/i);
  assert.deepEqual(fs.readFileSync(file), before); assert.deepEqual(fs.readFileSync(saved.path), oldBytes);
  assert.equal(f.calls().slice(offset).filter(c => c.args[1] === '+cells-set').length, 0);
  assert.equal(byteFiles(path.join(f.root, 'downloads')).filter(p => p.includes('.partial-')).length, 0);
  f.data.downloadContents = { 'token-A': full }; f.update(); offset = f.calls().length; succeeds(f.run());
  assert.equal(fs.readFileSync(f.state().records['rec-A'].downloadedTokens['token-A'].path, 'utf8'), full);
  assert.equal(f.calls().slice(offset).filter(c => c.args[1] === '+cells-set').length, 0);
});

// Receipt dictionary regression cases.
function identifierSource(f, { token = 'token-A', record = 'rec-A', size = false } = {}) {
  if (f.data.direction === 'sheet-to-base') {
    f.data.values[0][1][0].fileToken = token;
    if (size) f.data.values[0][1][0].size = Buffer.byteLength(pdf(token));
  } else {
    f.data.records = f.data.records.slice(0, 1);
    f.data.records[0].record_id = record;
    f.data.records[0].fields.Files[0].file_token = token;
  }
  f.update();
}
function noRepeatedIdentifierWork(f) {
  const offset = f.calls().length; succeeds(f.run());
  assert.deepEqual(mutations(f.calls().slice(offset)), []);
}

for (const token of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
  test(`Receipt keys: forward ${token} is uploaded before completion and resumes once`, t => {
    const f = fixture(t, 'sheet-to-base'); identifierSource(f, { token }); succeeds(f.run());
    assert.equal(f.calls().filter(c => c.args[1] === '+media-download').length, 1);
    assert.equal(f.calls().filter(c => c.args[1] === '+record-upload-attachment').length, 1);
    const row = f.state().rows['2']; assert.equal(row.complete, true);
    assert.equal(Object.hasOwn(row.uploadedTokens, token), true);
    assert.equal(row.uploadedTokens[token].size, Buffer.byteLength(pdf(token)));
    noRepeatedIdentifierWork(f);
  });
  test(`Receipt keys: a denied forward ${token} download cannot be reported complete`, t => {
    const f = fixture(t, 'sheet-to-base'); identifierSource(f, { token }); f.data.downloadMode = 'denied'; f.update();
    const result = f.run(); refuses(result); assert.match(result.stderr, /media-download failed \(exit 2/);
    assert.equal(f.calls().filter(c => c.args[1] === '+media-download').length, 1);
    assert.equal(f.calls().filter(c => c.args[1] === '+record-upload-attachment').length, 0);
    assert.notEqual(f.state().rows['2'].complete, true);
    assert.equal(Object.hasOwn(f.state().rows['2'].uploadedTokens, token), false);
  });
  test(`Receipt keys: reverse ${token} has an own JSON receipt and no repeated transfer`, t => {
    const f = fixture(t); identifierSource(f, { token }); succeeds(f.run());
    const row = f.state().records['rec-A']; assert.equal(Object.hasOwn(row.downloadedTokens, token), true);
    assert.equal(fs.readFileSync(row.downloadedTokens[token].path, 'utf8'), pdf(token));
    noRepeatedIdentifierWork(f);
  });
}
for (const record of ['constructor', 'toString', '__proto__']) {
  test(`Receipt keys: reverse record ${record} survives JSON and avoids repeated cell writes`, t => {
    const f = fixture(t); identifierSource(f, { record }); succeeds(f.run());
    const state = f.state(); assert.equal(Object.hasOwn(state.records, record), true);
    assert.equal(state.records[record].complete, true);
    assert.equal(Object.hasOwn(state.records[record].downloadedTokens, 'token-A'), true);
    noRepeatedIdentifierWork(f);
  });
}
test('Receipt keys: a reverse record and its attachment can both be named __proto__', t => {
  const f = fixture(t); identifierSource(f, { token: '__proto__', record: '__proto__' }); succeeds(f.run());
  const state = f.state(); assert.equal(Object.hasOwn(state.records, '__proto__'), true);
  assert.equal(Object.hasOwn(state.records.__proto__.downloadedTokens, '__proto__'), true);
  assert.equal(state.records.__proto__.complete, true); noRepeatedIdentifierWork(f);
});
for (const token of ['constructor', 'toString', '__proto__']) {
  test(`Receipt keys: a valid existing own ${token} upload receipt is retained`, t => {
    const f = fixture(t, 'sheet-to-base'); identifierSource(f, { token, size: true }); succeeds(f.run());
    const state = f.state(), receipt = {
      name: 'A.pdf', uploadedAt: new Date().toISOString(), size: Buffer.byteLength(pdf(token)),
      sha256: require('node:crypto').createHash('sha256').update(pdf(token)).digest('hex'),
    };
    Object.defineProperty(state.rows['2'].uploadedTokens, token, { value: receipt, enumerable: true, configurable: true, writable: true });
    state.futureMetadata = { retained: 'synthetic user metadata' };
    const file = path.join(f.root, 'state.json'); fs.writeFileSync(file, JSON.stringify(state));
    const before = fs.readFileSync(file); f.data.downloadMode = 'denied'; f.update(); noRepeatedIdentifierWork(f);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(f.state().futureMetadata.retained, 'synthetic user metadata');
  });
}
test('Receipt keys: an old completed row with a lost upload receipt is retained for review', t => {
  const f = fixture(t, 'sheet-to-base'); identifierSource(f, { token: '__proto__' }); succeeds(f.run());
  const state = f.state(); state.rows['2'].uploadedTokens = {}; state.rows['2'].complete = true;
  const file = path.join(f.root, 'state.json'); fs.writeFileSync(file, JSON.stringify(state));
  const before = fs.readFileSync(file), offset = f.calls().length, result = f.run(); refuses(result);
  assert.match(result.stderr, /Invalid resume progress/); assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(mutations(f.calls().slice(offset)), []);
});

for(const direction of ['sheet-to-base','base-to-sheet'])for(const kind of ['relative','chain','dangling'])test(`Checkpoint links: ${direction} resumes through ${kind} file aliases`,t=>{
  const f=fixture(t,direction),target=path.join(f.root,'state.json'),alias=path.join(f.root,'current.json');
  if(kind!=='dangling')fs.writeFileSync(target,'{}');
  if(kind==='chain'){fs.symlinkSync('state.json',path.join(f.root,'middle.json'));fs.symlinkSync('middle.json',alias);}else fs.symlinkSync('state.json',alias);
  succeeds(f.run(['--state-file',alias]));assert(fs.lstatSync(alias).isSymbolicLink(),'file alias was replaced');
  const state=JSON.parse(fs.readFileSync(target));assert(Object.values(state[direction==='sheet-to-base'?'rows':'records']).every(entry=>entry.complete));
  const count=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(count)),[],'canonical retry repeated migration');
  const again=f.calls().length;succeeds(f.run(['--state-file',alias]));assert.deepEqual(mutations(f.calls().slice(again)),[],'alias retry repeated migration');
});
for(const direction of ['sheet-to-base','base-to-sheet'])for(const access of ['alias','canonical'])test(`Checkpoint links: busy ${direction} rejects a second ${access} writer after saving`,async t=>{
  const first=fixture(t,direction),second=fixture(t,direction),target=path.join(first.root,'state.json'),alias=path.join(first.root,'current.json');
  fs.writeFileSync(target,'{}');fs.symlinkSync('state.json',alias);setOption(first,'--state-file',alias);setOption(second,'--state-file',access==='alias'?alias:target);
  if(direction==='base-to-sheet')setOption(second,'--download-dir',path.join(first.root,'downloads'));
  const gate=gatePreload(first,direction==='sheet-to-base'?'+record-upload-attachment':'+cells-set'),running=first.start([],{preload:gate.preload});let completed;
  try{await waitForFile(gate.ready);const before=fs.readFileSync(target);succeeds(second.run(['--dry-run']));assert.deepEqual(mutations(second.calls()),[]);const result=second.run();refuses(result);assert.match(result.stderr,/checkpoint.*in use/i);assert.deepEqual(mutations(second.calls()),[]);assert.deepEqual(fs.readFileSync(target),before);assert(fs.lstatSync(alias).isSymbolicLink());}
  finally{fs.writeFileSync(gate.release,'release');completed=await running.done;}
  succeeds(completed);assert(!fs.existsSync(target+'.lock'));assert(!fs.existsSync(alias+'.lock'));const count=second.calls().length;succeeds(second.run());assert.deepEqual(mutations(second.calls().slice(count)),[]);
});
for(const direction of ['sheet-to-base','base-to-sheet'])test(`Checkpoint links: ${direction} retains its original target after alias relinking`,async t=>{
  const f=fixture(t,direction),target=path.join(f.root,'state.json'),other=path.join(f.root,'other.json'),alias=path.join(f.root,'current.json');fs.writeFileSync(target,'{}');fs.writeFileSync(other,'{"custom":"other checkpoint"}');fs.symlinkSync('state.json',alias);setOption(f,'--state-file',alias);
  const gate=gatePreload(f,direction==='sheet-to-base'?'+record-upload-attachment':'+cells-set'),running=f.start([],{preload:gate.preload});let completed;
  try{await waitForFile(gate.ready);fs.unlinkSync(alias);fs.symlinkSync('other.json',alias);}finally{fs.writeFileSync(gate.release,'release');completed=await running.done;}
  succeeds(completed);assert.deepEqual(JSON.parse(fs.readFileSync(other)),{custom:'other checkpoint'});assert(fs.lstatSync(alias).isSymbolicLink());const state=JSON.parse(fs.readFileSync(target));assert(Object.values(state[direction==='sheet-to-base'?'rows':'records']).every(entry=>entry.complete));setOption(f,'--state-file',target);const count=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(count)),[]);
});

for (const [label, id] of [['empty', ''], ['whitespace', '   '], ['null', null], ['number', 123], ['boolean', true], ['object', { text: 'rec-existing-B' }], ['array', ['rec-existing-B']]]) {
  for (const preview of [false, true]) test(`existing record preflight: later ${label} ID refuses the entire ${preview ? 'preview' : 'migration'}`, t => {
    const f = fixture(t, 'sheet-to-base');
    f.args.splice(f.args.indexOf('--field-map'), 2);
    f.data.values = [['rec-existing-A', [{fileToken:'token-A', name:'A.pdf'}]], [id, [{fileToken:'token-B', name:'B.pdf'}]]];
    f.update();
    const extra = ['--range','A2:B3','--record-id-col','A', ...(preview ? ['--dry-run'] : [])];
    const result = f.run(extra); refuses(result);
    assert.match(result.stderr, /Row 3.*record_id/);
    assert.deepEqual(mutations(f.calls()), []);
    assert(!fs.existsSync(path.join(f.root, 'state.json')));
    assert(!fs.existsSync(path.join(f.root, 'cache')));
  });
}

test('existing record preflight: attachment-free rows need no identifier and valid rows resume', t => {
  const f = fixture(t, 'sheet-to-base'); f.args.splice(f.args.indexOf('--field-map'), 2);
  f.data.values = [[null, []], [' rec-existing-B ', [{fileToken:'token-B', name:'B.pdf'}]]]; f.update();
  const extra = ['--range','A2:B3','--record-id-col','A'];
  succeeds(f.run(extra));
  assert.equal(uploadCalls(f).length, 1);
  assert.equal(callOption(uploadCalls(f)[0], '--record-id'), 'rec-existing-B');
  const before = f.calls().length; succeeds(f.run(extra));
  assert.deepEqual(mutations(f.calls().slice(before)), []);
});

for (const stderr of [false,true]) test(`explicit CLI failure: a zero-exit upload rejection is not checkpointed (${stderr ? 'stderr' : 'stdout'})`, t => {
  const f=fixture(t,'sheet-to-base');
  f.data.commandReplies={'+record-upload-attachment':{stderr,body:{ok:false,error:{message:'synthetic upload rejected'}}}};f.update();
  const result=f.run();refuses(result);assert.match(result.stderr,/record-upload-attachment failed \(exit 0; response reported ok=false/);assert(!result.stderr.includes('synthetic upload rejected'));
  const state=f.state(),recordId=state.rows['2'].recordId;
  assert(recordId);assert.deepEqual(state.rows['2'].uploadedTokens,{});assert.notEqual(state.rows['2'].complete,true);
  assert.equal(f.read('created-records.json').length,1);
  reviewSyntheticRejectedUpload(f);delete f.data.commandReplies;f.update();const before=f.calls().length;succeeds(f.run());
  assert.equal(f.read('created-records.json').length,1);assert.equal(f.state().rows['2'].recordId,recordId);
  assert.equal(uploadCalls(f).length,2);assert.equal(f.state().rows['2'].complete,true);
  assert(!f.calls().slice(before).some(c=>c.args[1]==='+record-batch-create'));
});
for (const later of [false,true]) test(`explicit CLI failure: ${later?'later':'first'} failed Base read cannot publish otherwise valid-looking source rows`, t => {
  const f=fixture(t);f.data.pageSize=1;
  const offset=later?'1':'0';
  f.data.commandReplies={['+record-list:'+offset]:{body:{ok:false,error:{message:'synthetic read rejected'},data:{records:[f.data.records[later?1:0]],has_more:false}}}};f.update();
  const result=f.run();refuses(result);assert.match(result.stderr,/record-list failed \(exit 0; response reported ok=false/);assert(!result.stderr.includes('synthetic read rejected'));
  assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
  assert(!fs.existsSync(path.join(f.root,'downloads')));
});
test('explicit CLI failure: metadata rejection remains a read-only refusal',t=>{
  const f=fixture(t,'sheet-to-base');
  f.data.commandReplies={'+field-list':{body:{ok:false,error:{message:'synthetic field rejected'},data:{fields:[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:'text'}],total:2}}}};f.update();
  refuses(f.run());assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
test('explicit CLI failure: existing empty-object upload success remains resumable',t=>{
  const f=fixture(t,'sheet-to-base');succeeds(f.run());const before=f.calls().length;succeeds(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)),[]);assert.equal(f.state().rows['2'].complete,true);
});

for (const [label,name] of [
 ['long Chinese','中文发票'.repeat(30)+'.pdf'],
 ['long emoji','😀'.repeat(90)+'.pdf'],
 ['composed accents','é'.repeat(120)+'.pdf'],
 ['long ASCII','invoice-'.repeat(35)+'.pdf'],
 ['ordinary Unicode','南京发票😀.pdf'],
 ['ordinary ASCII','invoice.pdf'],
 ['multiple dots','invoice.final.pdf'],
]) for (const direction of ['sheet-to-base','base-to-sheet']) test(`Attachment filenames: ${direction} preserves bytes and extension for ${label}`,t=>{
 const f=fixture(t,direction),token='token-long-name';f.data.filenameByteLimit=255;
 if(direction==='sheet-to-base')f.data.values=[['Invoice', [{fileToken:token,name}]]];
 else f.data.records=[{record_id:'rec-long-name',fields:{Title:'Invoice',Files:[{file_token:token,name}]}}];
 f.update();succeeds(f.run());
 const file=direction==='sheet-to-base'?f.calls().find(c=>c.args[1]==='+record-upload-attachment').file:null;
 const receipt=direction==='base-to-sheet'?exportReceipt(f,'rec-long-name',token):null;
 const local=direction==='sheet-to-base'?file.name:path.basename(receipt.path).replace(/^1-/,'');
 assert(local.endsWith('.pdf'));assert(Buffer.byteLength(local)<=180);assert(Buffer.byteLength(local.normalize('NFD'))<=180);
 assert(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u.test(local));
 assert.equal(direction==='sheet-to-base'?file.content:fs.readFileSync(receipt.path,'utf8'),pdf(token));
 if(label.startsWith('ordinary')||label==='multiple dots')assert.equal(local,name);
 const saved=direction==='sheet-to-base'?f.state().rows['2'].uploadedTokens[token]:receipt;
 assert.equal(saved.name,name.replace(/[\\/:*?"<>|]/g,'_').slice(0,180),'checkpoint identity remains compatible');
 const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

for(const legacyDirectory of [false,true])test(`Attachment filenames: verified long-name legacy download is copied without remote effects (${legacyDirectory?'old directory':'current directory'})`,t=>{
 const f=fixture(t),name='中文'.repeat(32)+'.pdf',token='token-long-legacy';
 f.data.records=[{record_id:'rec-long-legacy',fields:{Title:'Invoice',Files:[{file_token:token,name}]}}];f.update();succeeds(f.run());
 const state=f.state(),receipt=state.records['rec-long-legacy'].downloadedTokens[token],first=receipt.path;
 const directory=legacyDirectory?path.join(f.root,'downloads','rec-long-legacy'):path.dirname(first);fs.mkdirSync(directory,{recursive:true});
 const old=path.join(directory,`1-${name}`);fs.renameSync(first,old);receipt.path=old;fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
 const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
 const after=exportReceipt(f,'rec-long-legacy',token);assert.notEqual(after.path,old);assert.equal(fs.readFileSync(after.path,'utf8'),pdf(token));assert.equal(fs.readFileSync(old,'utf8'),pdf(token));
 assert.deepEqual(f.state().resume,state.resume);assert.equal(after.downloadedAt,receipt.downloadedAt);
});

for(const [label,id]of [['null',null],['false',false],['number',17],['object',{}],['array',[]],['empty',''],['blank','   '],['padded',' rec '],['control','rec\nid']])for(const wrapped of[false,true])test(`Creation receipt: ${wrapped?'wrapped':'bare'} ${label} ID holds the checkpoint before attachments and further creation`,t=>{
 const f=fixture(t,'sheet-to-base'),body={record_id_list:[id]};f.data.creationReply=wrapped?{ok:true,data:body}:body;f.update();
 const first=f.run();refuses(first);assert.match(first.stderr,/unconfirmed|creation result/i);assert.equal(f.read('created-records.json').length,1);assert(!f.calls().some(c=>['+media-download','+record-upload-attachment'].includes(c.args[1])));
 const state=f.state();assert.equal(state.unconfirmedCreation.rowNumber,2);assert.equal(state.resume.version,2);assert.equal(state.rows['2'],undefined);
 const before=f.calls().length,bytes=fs.readFileSync(path.join(f.root,'state.json'),'utf8');refuses(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);assert.equal(f.read('created-records.json').length,1);assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),bytes);
});
for(const [label,body]of [
 ['no IDs',{diagnostic:{record_id:'unrelated-record'}}],['empty list',{record_id_list:[]}],['two IDs',{record_id_list:['rec-one','rec-two']}],
 ['text list',{record_id_list:'rec-one'}],['invalid list hides nested ID',{record_id_list:{record_id:'rec-hidden'}}],['conflicting locations',{record_id_list:['rec-one'],data:{record_id_list:['rec-two']}}],
])test(`Creation receipt: ${label} cannot become a destination or silently create again`,t=>{
 const f=fixture(t,'sheet-to-base');f.data.creationReply=body;f.update();refuses(f.run());assert.equal(f.read('created-records.json').length,1);assert(!f.calls().some(c=>['+media-download','+record-upload-attachment'].includes(c.args[1])));assert.equal(f.state().unconfirmedCreation.rowNumber,2);
 const before=f.calls().length;refuses(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);assert.equal(f.read('created-records.json').length,1);
});
for(const shape of ['direct','records','nested metadata','wrapped records','items','data array','root array','same locations'])test(`Creation receipt: accepted explicit ${shape} shape uses only its actual record ID`,t=>{
 const f=fixture(t,'sheet-to-base');f.data.creationShape=shape;f.update();succeeds(f.run());const [created]=f.read('created-records.json');assert.equal(f.state().rows['2'].recordId,created.record_id);assert(!Object.hasOwn(f.state(),'unconfirmedCreation'));const upload=f.calls().find(c=>c.args[1]==='+record-upload-attachment');assert.equal(callOption(upload,'--record-id'),created.record_id);
});

test('Creation receipt: reviewed target ID can resume the same record without creating another',t=>{
 const f=fixture(t,'sheet-to-base');f.data.creationReply={};f.update();refuses(f.run());const state=f.state(),[created]=f.read('created-records.json');assert.equal(state.resume.version,2);assert.equal(state.unconfirmedCreation.rowNumber,2);
 // This fixture models an operator who has separately verified the target
 // fields. Simply clearing the hold without reviewing is not a safe retry.
 state.rows['2']={recordId:created.record_id,uploadedTokens:{}};delete state.unconfirmedCreation;state.resume.version=1;fs.writeFileSync(path.join(f.root,'state.json'),JSON.stringify(state));
 const before=f.calls().length;succeeds(f.run());assert.equal(f.read('created-records.json').length,1);assert.equal(f.state().rows['2'].recordId,created.record_id);assert.equal(f.state().rows['2'].complete,true);assert(!f.calls().slice(before).some(c=>c.args[1]==='+record-batch-create'));
});

for(const output of ['empty','whitespace'])test(`Creation receipt: zero-exit ${output} output holds before any second creation`,t=>{
 const f=fixture(t,'sheet-to-base');f.data.creationOutput=output;f.update();refuses(f.run());assert.equal(f.read('created-records.json').length,1);assert.equal(f.state().unconfirmedCreation.rowNumber,2);assert.equal(f.state().resume.version,2);assert(!f.calls().some(c=>['+media-download','+record-upload-attachment'].includes(c.args[1])));
 const before=f.calls().length,bytes=fs.readFileSync(path.join(f.root,'state.json'),'utf8');refuses(f.run());assert.equal(f.read('created-records.json').length,1);assert.deepEqual(mutations(f.calls().slice(before)),[]);assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),bytes);
});
test('Creation receipt: explicit successful ID on stderr remains usable without a second record',t=>{
 const f=fixture(t,'sheet-to-base');f.data.creationOutput='stderr';f.update();succeeds(f.run());const [created]=f.read('created-records.json');assert.equal(f.state().rows['2'].recordId,created.record_id);assert.equal(f.state().rows['2'].complete,true);assert(!Object.hasOwn(f.state(),'unconfirmedCreation'));const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);assert.equal(f.read('created-records.json').length,1);
});

for (const failure of ['nonzero', 'signal', 'ok-false']) test(`Creation intent: ${failure} after remote persistence cannot create a second record`, t => {
  const f = fixture(t, 'sheet-to-base');
  f.data.creationFailureAfterPersist = failure; f.update();
  refuses(f.run());
  assert.equal(f.read('created-records.json').length, 1);
  assert.equal(f.state().resume.version, 2);
  assert.equal(f.state().unconfirmedCreation.rowNumber, 2);
  const before = f.calls().length, bytes = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  refuses(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(f.read('created-records.json').length, 1);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), bytes);
});

test('Creation intent: the real child observes its hold before creating and a confirmed receipt clears it', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.requireCreationIntent = true; f.update();
  succeeds(f.run());
  assert.equal(f.read('observed-intent.json').rowNumber, 2);
  assert.equal(f.state().resume.version, 1);
  assert(!Object.hasOwn(f.state(), 'unconfirmedCreation'));
  assert.equal(f.state().rows['2'].recordId, f.read('created-records.json')[0].record_id);
});

function creationStateSavePreload(f, phase, gated = false) {
  const preload = path.join(f.root, `creation-${phase}.cjs`), ready = path.join(f.root, 'creation-save-ready');
  const target = path.join(fs.realpathSync(f.root), 'state.json');
  const action = gated
    ? `fs.writeFileSync(${JSON.stringify(ready)},'ready');while(true)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);`
    : `throw new Error('synthetic ${phase} checkpoint failure');`;
  fs.writeFileSync(preload, `const fs=require('node:fs'),path=require('node:path'),rename=fs.renameSync;
fs.renameSync=function(from,to){if(path.resolve(to)===${JSON.stringify(target)}){
 const state=JSON.parse(fs.readFileSync(from,'utf8'));
 const matches=${phase === 'intent' ? "Object.hasOwn(state,'unconfirmedCreation')" : "!Object.hasOwn(state,'unconfirmedCreation')&&Boolean(state.rows?.['2']?.recordId)"};
 if(matches){${action}}
}return rename.apply(this,arguments)};`);
  return { preload, ready };
}

test('Creation intent: a failed intent save prevents the create command from running', t => {
  const f = fixture(t, 'sheet-to-base'), gate = creationStateSavePreload(f, 'intent');
  refuses(f.run([], { preload: gate.preload }));
  assert(!f.calls().some(c => c.args[1] === '+record-batch-create'));
  assert(!fs.existsSync(path.join(f.root, 'created-records.json')));
  assert.equal(f.state().resume.version, 1);
  assert(!Object.hasOwn(f.state(), 'unconfirmedCreation'));
  succeeds(f.run());
  assert.equal(f.read('created-records.json').length, 1);
});

test('Creation intent: a failed receipt save retains the already durable hold', t => {
  const f = fixture(t, 'sheet-to-base'), gate = creationStateSavePreload(f, 'receipt');
  refuses(f.run([], { preload: gate.preload }));
  assert.equal(f.read('created-records.json').length, 1);
  assert.equal(f.state().resume.version, 2);
  assert.equal(f.state().unconfirmedCreation.rowNumber, 2);
  const before = f.calls().length; refuses(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(f.read('created-records.json').length, 1);
});

for (const phase of ['before command', 'before receipt save']) test(`Creation intent: terminated parent ${phase} cannot replay after stale-lock review`, async t => {
  const f = fixture(t, 'sheet-to-base');
  const gate = phase === 'before command' ? gatePreload(f, '+record-batch-create') : creationStateSavePreload(f, 'receipt', true);
  const running = f.start([], { preload: gate.preload });
  try { await waitForFile(gate.ready); }
  finally { running.child.kill('SIGKILL'); await running.done; }
  const state = f.state();
  assert.equal(state.resume.version, 2);
  assert.equal(state.unconfirmedCreation.rowNumber, 2);
  const created = fs.existsSync(path.join(f.root, 'created-records.json')) ? f.read('created-records.json').length : 0;
  assert.equal(created, phase === 'before command' ? 0 : 1);
  // Only this fixture's now-exited owner is removed, modeling explicit review.
  fs.rmSync(path.join(f.root, 'state.json.lock'), { recursive: true });
  const before = f.calls().length, bytes = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  refuses(f.run());
  assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), bytes);
});

test('Creation intent: existing target IDs never need an external creation hold', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.values[0].push('rec-existing'); f.update();
  const gate = creationStateSavePreload(f, 'intent');
  succeeds(f.run(['--record-id-col', 'C', '--range', 'A2:C2'], { preload: gate.preload }));
  assert(!f.calls().some(c => c.args[1] === '+record-batch-create'));
  assert.equal(f.state().rows['2'].recordId, 'rec-existing');
  assert.equal(f.state().rows['2'].complete, true);
  assert.equal(f.state().resume.version, 1);
});

for (const failure of ['nonzero', 'signal', 'ok-false']) test(`Upload intent: ${failure} after append cannot append the source twice`, t => {
  const f = fixture(t, 'sheet-to-base'); f.data.uploadFailureAfterPersist = failure; f.update();
  refuses(f.run());
  assert.equal(f.read('appended-attachments.json').length, 1);
  const held = f.state(); assert.equal(held.resume.version, 2);
  assert.equal(held.unconfirmedAttachmentUpload.sourceToken, 'token-A');
  assert.equal(held.unconfirmedAttachmentUpload.recordId, held.rows['2'].recordId);
  assert.deepEqual(held.rows['2'].uploadedTokens, {});
  const before = f.calls().length, bytes = fs.readFileSync(path.join(f.root, 'state.json'), 'utf8');
  const retry = f.run(); refuses(retry); assert.match(retry.stderr, /Unconfirmed Base attachment upload/);
  assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(f.read('appended-attachments.json').length, 1);
  assert.equal(fs.readFileSync(path.join(f.root, 'state.json'), 'utf8'), bytes);
});

test('Upload intent: child observes its durable intent and normal completion clears it', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.requireUploadIntent = true; f.update();
  succeeds(f.run());
  const observed = f.read('observed-upload-intent.json');
  assert.equal(observed.sourceToken, 'token-A'); assert.equal(observed.fieldId, 'fld-files');
  assert.equal(observed.size, Buffer.byteLength(pdf('token-A'))); assert.match(observed.sha256, /^[a-f0-9]{64}$/);
  assert.equal(f.state().resume.version, 1); assert(!Object.hasOwn(f.state(), 'unconfirmedAttachmentUpload'));
  assert(f.state().rows['2'].uploadedTokens['token-A']);
  const before = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
});

function uploadStateSavePreload(f, phase, gated = false) {
  const preload = path.join(f.root, `upload-${phase}.cjs`), ready = path.join(f.root, 'upload-save-ready');
  const target = path.join(fs.realpathSync(f.root), 'state.json');
  const action = gated ? `fs.writeFileSync(${JSON.stringify(ready)},'ready');while(true)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);` : `throw new Error('synthetic upload ${phase} save failure');`;
  fs.writeFileSync(preload, `const fs=require('node:fs'),path=require('node:path'),rename=fs.renameSync;
fs.renameSync=function(from,to){if(path.resolve(to)===${JSON.stringify(target)}){
 const state=JSON.parse(fs.readFileSync(from,'utf8'));
 const matches=${phase === 'intent' ? "Object.hasOwn(state,'unconfirmedAttachmentUpload')" : "!Object.hasOwn(state,'unconfirmedAttachmentUpload')&&Boolean(state.rows?.['2']?.uploadedTokens?.['token-A'])"};
 if(matches){${action}}
}return rename.apply(this,arguments)};`);
  return { preload, ready };
}

test('Upload intent: failed intent save prevents upload and keeps confirmed record reusable', t => {
  const f = fixture(t, 'sheet-to-base'), gate = uploadStateSavePreload(f, 'intent');
  refuses(f.run([], { preload: gate.preload }));
  assert.equal(uploadCalls(f).length, 0); assert(!fs.existsSync(path.join(f.root, 'appended-attachments.json')));
  const recordId = f.state().rows['2'].recordId;
  assert.equal(f.state().resume.version, 1); assert(!Object.hasOwn(f.state(), 'unconfirmedAttachmentUpload'));
  succeeds(f.run()); assert.equal(f.state().rows['2'].recordId, recordId);
  assert.equal(f.read('created-records.json').length, 1); assert.equal(f.read('appended-attachments.json').length, 1);
});

test('Upload intent: failed receipt save leaves its prior durable hold intact', t => {
  const f = fixture(t, 'sheet-to-base'), gate = uploadStateSavePreload(f, 'receipt');
  refuses(f.run([], { preload: gate.preload }));
  assert.equal(f.read('appended-attachments.json').length, 1); assert.equal(f.state().resume.version, 2);
  assert.equal(f.state().unconfirmedAttachmentUpload.sourceToken, 'token-A');
  assert(!f.state().rows['2'].uploadedTokens['token-A']);
  const before = f.calls().length; refuses(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(f.read('appended-attachments.json').length, 1);
});

test('Upload intent: terminated parent after append remains held after stale-lock review', async t => {
  const f = fixture(t, 'sheet-to-base'), gate = uploadStateSavePreload(f, 'receipt', true), running = f.start([], { preload: gate.preload });
  try { await waitForFile(gate.ready); } finally { running.child.kill('SIGKILL'); await running.done; }
  assert.equal(f.read('appended-attachments.json').length, 1); assert.equal(f.state().resume.version, 2);
  fs.rmSync(path.join(f.root, 'state.json.lock'), { recursive: true });
  const before = f.calls().length; const retry = f.run(); refuses(retry); assert.match(retry.stderr, /Unconfirmed Base attachment upload/);
  assert.deepEqual(mutations(f.calls().slice(before)), []); assert.equal(f.read('appended-attachments.json').length, 1);
});

test('Upload intent: existing-record mode still protects non-idempotent attachment append', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.values[0].push('rec-existing'); f.data.requireUploadIntent = true; f.update();
  succeeds(f.run(['--record-id-col', 'C', '--range', 'A2:C2']));
  assert(!f.calls().some(c => c.args[1] === '+record-batch-create'));
  assert.equal(f.read('observed-upload-intent.json').recordId, 'rec-existing');
  assert.equal(f.state().resume.version, 1); assert(!Object.hasOwn(f.state(), 'unconfirmedAttachmentUpload'));
});

test('Upload intent: a later unknown append preserves earlier confirmed attachment progress', t => {
  const f = fixture(t, 'sheet-to-base'); f.data.values[0][1].push({ fileToken: 'token-B', name: 'B.pdf' });
  f.data.uploadFailureAfterPersist = 'nonzero'; f.data.uploadFailureOnIndex = 2; f.update();
  refuses(f.run()); const state = f.state();
  assert(state.rows['2'].uploadedTokens['token-A']); assert(!state.rows['2'].uploadedTokens['token-B']);
  assert.equal(state.unconfirmedAttachmentUpload.sourceToken, 'token-B');
  const before = f.calls().length; refuses(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
  assert.equal(f.read('appended-attachments.json').length, 2); assert.equal(f.read('created-records.json').length, 1);
});

function commandTransportPause(f, target, recordOnly = false) {
  const child = path.join(f.root, 'paused-command.cjs');
  const marker = path.join(f.root, 'command-stop.json');
  fs.writeFileSync(child, `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(path.join(f.root,'command-start.json'))},JSON.stringify({pid:process.pid}));process.on('SIGTERM',()=>{fs.writeFileSync(${JSON.stringify(marker)},JSON.stringify({signal:'SIGTERM',pid:process.pid}));process.exit(78)});setInterval(()=>{},1000);`);
  const preload = path.join(f.root, 'command-pause-preload.cjs');
  fs.writeFileSync(preload, `const cp=require('node:child_process'),fs=require('node:fs'),original=cp.spawnSync;
cp.spawnSync=function(command,args,options){
 if(command==='lark-cli'){
  const file=${JSON.stringify(path.join(f.root,'command-options.json'))};
  const list=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[];
  list.push({command:args.slice(0,2),timeout:options.timeout,killSignal:options.killSignal});fs.writeFileSync(file,JSON.stringify(list));
  const result=original.apply(this,arguments);
  if(!${JSON.stringify(recordOnly)}&&args[1]===${JSON.stringify(target)}&&result.status===0)return original(process.execPath,[${JSON.stringify(child)}],options);
  return result;
 }
 return original.apply(this,arguments);
};`);
  return { preload, marker };
}

function assertTimedCommandStopped(f) {
  // Windows terminates SIGTERM targets without invoking a JS signal handler.
  // Verify the actual child has exited on every platform; POSIX also verifies
  // that the configured signal reached the handler.
  const started = f.read('command-start.json');
  assert(Number.isInteger(started.pid));
  assert.throws(() => process.kill(started.pid, 0), error => error.code === 'ESRCH');
  if (process.platform !== 'win32') assert.equal(f.read('command-stop.json').signal, 'SIGTERM');
}

test('Command timeout: every default CLI invocation has a five-minute SIGTERM budget', t => {
  const f=fixture(t,'sheet-to-base'),gate=commandTransportPause(f,'',true);
  succeeds(f.run([], {preload:gate.preload}));
  const options=f.read('command-options.json');assert(options.length>=4);
  for(const call of options){assert.equal(call.timeout,300000);assert.equal(call.killSignal,'SIGTERM');}
});

for(const value of ['0','-1','1.5','NaN','Infinity','1e3','true','2147484','9007199254740993'])test(`Command timeout: invalid seconds ${value} refuse before any CLI call`,t=>{
 const f=fixture(t,'sheet-to-base'),result=f.run(['--command-timeout-seconds',value]);
 refuses(result);assert.match(result.stderr,/command-timeout-seconds.*integer/);
 assert.deepEqual(f.calls(),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

test('Command timeout: valid boundary budgets do not change migration checkpoint identity',t=>{
 const f=fixture(t,'sheet-to-base');succeeds(f.run(['--command-timeout-seconds','1']));const before=f.calls().length;
 succeeds(f.run(['--command-timeout-seconds','2147483']));assert.deepEqual(mutations(f.calls().slice(before)),[]);
 assert.equal(f.read('created-records.json').length,1);assert.equal(f.read('appended-attachments.json').length,1);
});

for(const [name,command,hold] of [['create','+record-batch-create','unconfirmedCreation'],['append','+record-upload-attachment','unconfirmedAttachmentUpload']])test(`Command timeout: ${name} after remote effect exits and retains its no-replay hold`,t=>{
 const f=fixture(t,'sheet-to-base'),gate=commandTransportPause(f,command),result=f.run(['--command-timeout-seconds','1'],{preload:gate.preload});
 refuses(result);assert.match(result.stderr,/timed out after 1s/);assertTimedCommandStopped(f);
 const held=f.state();assert.equal(held.resume.version,2);assert(held[hold]);
 assert(!fs.existsSync(path.join(f.root,'state.json.lock')));
 const before=f.calls().length,bytes=fs.readFileSync(path.join(f.root,'state.json'),'utf8');
 refuses(f.run(['--command-timeout-seconds','2']));assert.deepEqual(mutations(f.calls().slice(before)),[]);
 assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),bytes);
 assert.equal(f.read('created-records.json').length,1);
 if(name==='append')assert.equal(f.read('appended-attachments.json').length,1);
});

test('Command timeout: a metadata timeout has no checkpoint and can be retried',t=>{
 const f=fixture(t,'sheet-to-base'),gate=commandTransportPause(f,'+field-list');
 const result=f.run(['--command-timeout-seconds','1'],{preload:gate.preload});refuses(result);assert.match(result.stderr,/timed out after 1s/);
 assertTimedCommandStopped(f);assert(!fs.existsSync(path.join(f.root,'state.json')));
 assert.deepEqual(mutations(f.calls()),[]);succeeds(f.run());assert.equal(f.read('created-records.json').length,1);
});

test('Command timeout: forward download failure cleans partial bytes and reuses the confirmed record',t=>{
 const f=fixture(t,'sheet-to-base'),gate=commandTransportPause(f,'+media-download');
 const result=f.run(['--command-timeout-seconds','1'],{preload:gate.preload});refuses(result);assert.match(result.stderr,/timed out after 1s/);
 assertTimedCommandStopped(f);
 const state=f.state(),record=state.rows['2'].recordId;assert.equal(state.resume.version,1);assert(!state.unconfirmedAttachmentUpload);
 assert.equal(f.calls().filter(c=>c.args[1]==='+record-upload-attachment').length,0);
 assert.deepEqual(fs.readdirSync(path.join(f.root,'cache')),[]);assert(!fs.existsSync(path.join(f.root,'state.json.lock')));
 succeeds(f.run());assert.equal(f.state().rows['2'].recordId,record);assert.equal(f.read('created-records.json').length,1);
});

test('Command timeout: reverse download timeout leaves no receipt or target cell writes',t=>{
 const f=fixture(t),gate=commandTransportPause(f,'+record-download-attachment');
 const result=f.run(['--command-timeout-seconds','1'],{preload:gate.preload});refuses(result);assert.match(result.stderr,/timed out after 1s/);
 assertTimedCommandStopped(f);
 assert.equal(f.calls().filter(c=>c.args[1]==='+cells-set').length,0);assert.deepEqual(f.state().records||{},{});
 for(const dir of fs.readdirSync(path.join(f.root,'downloads')))assert.deepEqual(fs.readdirSync(path.join(f.root,'downloads',dir)),[]);
 succeeds(f.run());assert.equal(f.state().records['rec-A'].complete,true);assert.equal(f.state().records['rec-B'].complete,true);
});

test('Command timeout: reverse cell timeout does not checkpoint an unverified write and safely retries the same value',t=>{
 const f=fixture(t),gate=commandTransportPause(f,'+cells-set');
 const result=f.run(['--command-timeout-seconds','1'],{preload:gate.preload});refuses(result);assert.match(result.stderr,/timed out after 1s/);
 assertTimedCommandStopped(f);assert.equal(f.read('cells.json').A2,'Invoice A');
 const record=f.state().records['rec-A'];assert(record.downloadedTokens['token-A']);assert.deepEqual(record.writtenCells,{});
 assert(!fs.existsSync(path.join(f.root,'state.json.lock')));
 succeeds(f.run());assert.equal(f.read('cells.json').A2,'Invoice A');assert.equal(f.state().records['rec-A'].complete,true);
 assert.equal(f.calls().filter(call=>call.args[1]==='+cells-set'&&call.args[call.args.indexOf('--range')+1]==='A2').length,2);
 assert.equal(f.calls().filter(call=>call.args[1]==='+record-download-attachment'&&call.args[call.args.indexOf('--record-id')+1]==='rec-A').length,1);
});

const wrappedValueCases = [
 ['value zero',{value:0},0],['value false',{value:false},false],
 ['value null',{value:null},''],['value empty',{value:''},''],
 ['nested false',{value:{value:false}},false],
 ['text zero',{text:0},'0'],['text false',{text:false},'false'],
 ['name zero',{name:0},'0'],['name false',{name:false},'false'],
 ['array wrappers',[{value:0},{text:false},{name:0}],'0, false, 0'],
 ['bare zero',0,0],['bare false',false,false],
 ['text priority',{text:'显示文字',value:false},'显示文字'],
 ['empty text falls back to name',{text:'',name:'名称',value:0},'名称'],
 ['unknown metadata',{custom:0},'{"custom":0}'],
];
for(const format of ['records','matrix'])for(const [name,value,expected]of wrappedValueCases)test(`Wrapped values: ${format} ${name} preview and actual cell agree`,t=>{
 const f=fixture(t);f.data.listFormat=format;f.data.records[0].fields.Title=value;f.update();
 const preview=f.run(['--dry-run']);succeeds(preview);
 const plan=JSON.parse(preview.stdout.slice(preview.stdout.indexOf('[')));
 assert.equal(plan[0].sheet_cells.A,expected);assert.deepEqual(mutations(f.calls()),[]);
 succeeds(f.run());assert.equal(f.read('cells.json').A2,expected);
 assert.equal(f.state().records['rec-A'].complete,true);
});

function legacyWrappedCli(f){
 let source=fs.readFileSync(cli,'utf8');
 for(const key of ['text','name'])source=source.replace(`if (Object.hasOwn(value, "${key}") && value.${key} != null && value.${key} !== "")`, `if (value.${key})`);
 source=source.replace('if (Object.hasOwn(value, "value"))','if (value.value)');
 assert(source.includes('if (value.text)')&&source.includes('if (value.name)')&&source.includes('if (value.value)'));
 const file=path.join(f.root,'legacy-cli.js');fs.writeFileSync(file,source);
 fs.copyFileSync(path.join(path.dirname(cli),'migration-state.js'),path.join(f.root,'migration-state.js'));
 const jsonParser=path.join(path.dirname(cli),'checkpoint-json.js');
 if(fs.existsSync(jsonParser))fs.copyFileSync(jsonParser,path.join(f.root,'checkpoint-json.js'));
 const inspection=path.join(path.dirname(cli),'checkpoint-inspection.js');
 if(fs.existsSync(inspection))fs.copyFileSync(inspection,path.join(f.root,'checkpoint-inspection.js'));
 const index=path.join(path.dirname(cli),'download-index.js');
 if(fs.existsSync(index))fs.copyFileSync(index,path.join(f.root,'download-index.js'));
 fs.copyFileSync(path.join(path.dirname(cli),'download-verification.js'),path.join(f.root,'download-verification.js'));
 return file;
}
for(const [format,value]of [['records',{value:0}],['matrix',{text:false}]])test(`Wrapped values: ${format} a changed legacy plan refuses resume without overwriting cells or receipts`,t=>{
 const f=fixture(t);f.data.listFormat=format;f.data.records[0].fields.Title=value;f.update();
 succeeds(f.run([],{script:legacyWrappedCli(f)}));const beforeCalls=f.calls().length;
 const state=fs.readFileSync(path.join(f.root,'state.json'),'utf8'),cells=fs.readFileSync(path.join(f.root,'cells.json'),'utf8');
 const downloads=Object.values(f.state().records).flatMap(record=>Object.values(record.downloadedTokens)).map(receipt=>[receipt.path,fs.readFileSync(receipt.path)]);
 const result=f.run();refuses(result);assert.match(result.stderr,/source or row order changed/);
 assert.equal(fs.readFileSync(path.join(f.root,'state.json'),'utf8'),state);assert.equal(fs.readFileSync(path.join(f.root,'cells.json'),'utf8'),cells);
 assert.deepEqual(mutations(f.calls().slice(beforeCalls)),[]);
 for(const [file,bytes]of downloads)assert.deepEqual(fs.readFileSync(file),bytes);
});
for(const value of [0,{value:7}])test(`Wrapped values: unchanged legacy ${JSON.stringify(value)} keeps its completed checkpoint`,t=>{
 const f=fixture(t);f.data.records[0].fields.Title=value;f.update();succeeds(f.run([],{script:legacyWrappedCli(f)}));
 const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

for (const scenario of [
 {name:'nonzero stderr',reply:{rawStderr:'PRIVATE_RESPONSE_VALUE',status:2},expected:/exit 2/},
 {name:'nonzero stdout',reply:{rawStdout:'PRIVATE_RESPONSE_VALUE',status:3},expected:/exit 3/},
 {name:'JSON rejection',reply:{body:{ok:false,error:{code:403,message:'PRIVATE_RESPONSE_VALUE'}}},expected:/response reported ok=false/},
 {name:'JSON rejection on stderr',reply:{stderr:true,body:{ok:false,error:{code:'PRIVATE_RESPONSE_VALUE',message:'PRIVATE_RESPONSE_VALUE'}}},expected:/response reported ok=false/},
 {name:'signal exit',reply:{signal:'SIGTERM'},expected:process.platform==='win32'?/exit 1/:/SIGTERM/},
]) test(`safe CLI diagnostic: ${scenario.name} hides command values and raw response`,t=>{
 const f=fixture(t,'sheet-to-base');f.data.values[0][0]='PRIVATE_FIELD_VALUE';
 f.data.commandReplies={'+record-batch-create':scenario.reply};f.update();
 const result=f.run();refuses(result);
 assert.match(result.stderr,/lark-cli base \+record-batch-create/);assert.match(result.stderr,scenario.expected);
 for(const privateValue of ['PRIVATE_FIELD_VALUE','PRIVATE_RESPONSE_VALUE','base-fixture','table-fixture','--json','create_records'])assert(!result.stderr.includes(privateValue),result.stderr);
 const state=f.state();assert(state.unconfirmedCreation);assert.equal(state.resume.version,2);
 assert.equal(f.calls().filter(c=>c.args[1]==='+record-batch-create').length,1);
 assert(!f.calls().some(c=>c.args[1]==='+record-upload-attachment'));
 const before=f.calls().length;refuses(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
});
test('safe CLI diagnostic: empty read output hides selected resource values',t=>{
 const f=fixture(t);f.data.commandReplies={'+record-list':{rawStdout:'',status:0}};f.update();const result=f.run();refuses(result);
 assert.match(result.stderr,/lark-cli base \+record-list returned empty output/);
 assert(!result.stderr.includes('base-fixture'));assert(!result.stderr.includes('table-fixture'));assert.deepEqual(mutations(f.calls()),[]);
});
test('safe CLI diagnostic: missing executable has a useful local error code',t=>{
 const f=fixture(t);fs.unlinkSync(path.join(f.root,'fake-bin','lark-cli'));const result=f.run();refuses(result);
 assert.match(result.stderr,/lark-cli base \+record-list/);assert.match(result.stderr,/ENOENT/);
 assert(!result.stderr.includes('base-fixture'));assert(!result.stderr.includes(f.root));assert.deepEqual(f.calls(),[]);
});

for (const [label, name] of [
  ['reserved console', 'CON.pdf'], ['reserved printer', 'prn.invoice.pdf'],
  ['reserved serial port', 'COM9.pdf'], ['reserved superscript port', 'LPT¹.pdf'],
  ['embedded newline', 'invoice\n2026.pdf'], ['control character', 'invoice\u0001.pdf'],
  ['trailing period', 'invoice.pdf.'], ['trailing space', 'invoice.pdf '],
]) for (const direction of ['sheet-to-base', 'base-to-sheet']) test(`Portable filenames: ${direction} migrates ${label} and retains historical receipt identity`, t => {
  const f = fixture(t, direction), token = 'portable-token';
  if (direction === 'sheet-to-base') f.data.values = [['Invoice', [{ fileToken: token, name }]]];
  else f.data.records = [{ record_id: 'rec-portable', fields: { Title: 'Invoice', Files: [{ file_token: token, name }] } }];
  f.update(); succeeds(f.run());
  const file = direction === 'sheet-to-base' ? f.calls().find(c => c.args[1] === '+record-upload-attachment').file : null;
  const receipt = direction === 'base-to-sheet' ? exportReceipt(f, 'rec-portable', token) : f.state().rows['2'].uploadedTokens[token];
  const physical = file ? file.name : path.basename(receipt.path);
  assert(!/[\u0000-\u001f<>:"/\\|?*]/.test(physical), 'physical component contains a Windows-forbidden character');
  assert(!/[ .]$/.test(physical), 'physical component ends in a period or space');
  assert(!/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(physical), 'upload filename is a Windows device name');
  assert.equal(file ? file.content : fs.readFileSync(receipt.path, 'utf8'), pdf(token));
  assert.equal(receipt.name, name, 'receipt identity must retain its historical name');
  const before = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
});

for (const legacyDirectory of [false, true]) test(`Portable filenames: verified CON.pdf legacy download remains resumable (${legacyDirectory ? 'legacy' : 'current'} directory)`, t => {
  const f = fixture(t), name = 'CON.pdf', token = 'portable-legacy';
  f.data.records = [{ record_id: 'rec-portable', fields: { Title: 'Invoice', Files: [{ file_token: token, name }] } }];
  f.update(); succeeds(f.run());
  const state = f.state(), receipt = state.records['rec-portable'].downloadedTokens[token], first = receipt.path;
  const directory = legacyDirectory ? path.join(f.root, 'downloads', 'rec-portable') : path.dirname(first);
  fs.mkdirSync(directory, { recursive: true });
  const old = path.join(directory, '1-CON.pdf');
  if (first !== old) fs.renameSync(first, old);
  receipt.path = old; fs.writeFileSync(path.join(f.root, 'state.json'), JSON.stringify(state));
  const before = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
  const after = exportReceipt(f, 'rec-portable', token);
  assert.equal(fs.readFileSync(after.path, 'utf8'), pdf(token));
  assert.equal(fs.readFileSync(old, 'utf8'), pdf(token));
  assert.equal(after.downloadedAt, receipt.downloadedAt);
  assert.deepEqual(f.state().resume, state.resume);
});

function encodedReply(data, bytes = [255]) {
 const raw = Buffer.from(JSON.stringify(data)), marker = Buffer.from('PRIVATE_BYTE_MARKER'), at = raw.indexOf(marker);
 assert(at >= 0);
 return Buffer.concat([raw.subarray(0, at), Buffer.from(bytes), raw.subarray(at + marker.length)]).toString('base64');
}
for (const stream of ['stdout', 'stderr']) for (const [label, bytes] of [['invalid', [255]], ['truncated', [195]], ['overlong', [192, 175]]]) {
 test(`CLI byte integrity: ${stream} ${label} read data stops before migration writes`, t => {
  const f = fixture(t); f.data.records[0].fields.Title = 'PRIVATE_BYTE_MARKER';
  const body = { data: { records: f.data.records, has_more: false } };
  f.data.commandReplies = { '+record-list': { [`${stream}Base64`]: encodedReply(body, bytes), ...(stream === 'stderr' ? { rawStdout: 'synthetic operation log' } : {}), status: 0 } }; f.update();
  const result = f.run(); refuses(result); assert.match(result.stderr, /invalid UTF-8/);
  assert(!result.stderr.includes('PRIVATE')); assert.deepEqual(mutations(f.calls()), []);
  assert(!fs.existsSync(path.join(f.root, 'state.json')));
 });
}
for (const stream of ['stdout', 'stderr']) test(`CLI byte integrity: valid ${stream} Chinese emoji and literal replacement character survive`, t => {
 const f = fixture(t), title = '合成中文😀原样�'; f.data.records[0].fields.Title = title;
 const body = JSON.stringify({ data: { records: f.data.records, has_more: false } });
 f.data.commandReplies = { '+record-list': { [`${stream}Base64`]: Buffer.from(body).toString('base64'), ...(stream === 'stderr' ? { rawStdout: 'synthetic operation log' } : {}), status: 0 } }; f.update();
 succeeds(f.run()); assert.equal(f.read('cells.json').A2, title);
});
for (const stream of ['stdout', 'stderr']) test(`CLI byte integrity: corrupt ${stream} creation receipt retains durable unknown result`, t => {
 const f = fixture(t, 'sheet-to-base'); f.data.creationCorruptOutput = stream; f.update();
 const first = f.run(); refuses(first); assert.match(first.stderr, /invalid UTF-8/);
 assert(f.state().unconfirmedCreation); assert.equal(f.state().resume.version, 2);
 assert.equal(f.read('created-records.json').length, 1); assert(!f.calls().some(c => c.args[1] === '+record-upload-attachment'));
 const before = f.calls().length; refuses(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
 assert.equal(f.read('created-records.json').length, 1);
});
for (const stream of ['stdout', 'stderr']) test(`CLI byte integrity: corrupt ${stream} appended attachment receipt is not replayed`, t => {
 const f = fixture(t, 'sheet-to-base'); f.data.uploadCorruptOutput = stream; f.update();
 const first = f.run(); refuses(first); assert.match(first.stderr, /invalid UTF-8/);
 assert(f.state().unconfirmedAttachmentUpload); assert.equal(f.state().resume.version, 2);
 assert.equal(f.read('appended-attachments.json').length, 1);
 const before = f.calls().length; refuses(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
 assert.equal(f.read('appended-attachments.json').length, 1);
});
test('CLI byte integrity: nonzero command with corrupt diagnostics still reports its exit status safely', t => {
 const f = fixture(t); f.data.commandReplies = { '+record-list': { stderrBase64: Buffer.from([255]).toString('base64'), status: 2 } }; f.update();
 const result = f.run(); refuses(result); assert.match(result.stderr, /exit 2/); assert.deepEqual(mutations(f.calls()), []);
});

for (const direction of ['sheet-to-base', 'base-to-sheet']) {
  for (const escaped of [false, true]) test(`Checkpoint JSON execution: ${direction} ${escaped?'escaped ':''}duplicate progress stops before replay`, t => {
    const f = fixture(t, direction); succeeds(f.run());
    const stateFile = path.join(f.root, 'state.json'), key = direction === 'sheet-to-base' ? 'rows' : 'records';
    const spelling = escaped ? '\\u0072' + key.slice(1) : key;
    const original = fs.readFileSync(stateFile, 'utf8');
    const broken = original.trimEnd().slice(0, -1) + ',"' + spelling + '":{}}';
    fs.writeFileSync(stateFile, broken); const before = f.calls().length;
    const cells = fs.readFileSync(path.join(f.root, 'cells.json'));
    const created = fs.existsSync(path.join(f.root,'created-records.json')) ? fs.readFileSync(path.join(f.root,'created-records.json')) : null;
    const appended = fs.existsSync(path.join(f.root,'appended-attachments.json')) ? fs.readFileSync(path.join(f.root,'appended-attachments.json')) : null;
    const downloads = exportFiles(path.join(f.root, direction === 'sheet-to-base' ? 'cache' : 'downloads')).map(file => [file, fs.readFileSync(file)]);
    const result = f.run(); refuses(result); assert.match(result.stderr, /duplicate JSON key/);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), broken);
    assert.deepEqual(mutations(f.calls().slice(before)), []);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'cells.json')), cells);
    if (created) assert.deepEqual(fs.readFileSync(path.join(f.root,'created-records.json')), created);
    if (appended) assert.deepEqual(fs.readFileSync(path.join(f.root,'appended-attachments.json')), appended);
    for (const [file, bytes] of downloads) assert.deepEqual(fs.readFileSync(file), bytes);
    assert(!fs.existsSync(stateFile + '.lock'));
  });

  test(`Checkpoint JSON execution: ${direction} malformed UTF-8 retains exact bytes and performs no mutations`, t => {
    const f = fixture(t, direction); succeeds(f.run());
    const stateFile = path.join(f.root,'state.json'), original = fs.readFileSync(stateFile);
    const broken = Buffer.concat([original.subarray(0, original.lastIndexOf(125)), Buffer.from(',"metadata":"PRIVATE_'), Buffer.from([255]), Buffer.from('"}')]);
    fs.writeFileSync(stateFile, broken); const before = f.calls().length;
    const result = f.run(); refuses(result); assert.match(result.stderr, /valid UTF-8 JSON/); assert(!result.stderr.includes('PRIVATE_'));
    assert.deepEqual(fs.readFileSync(stateFile), broken); assert.deepEqual(mutations(f.calls().slice(before)), []);
    assert(!fs.existsSync(stateFile + '.lock'));
  });

  test(`Checkpoint JSON execution: ${direction} valid Unicode metadata preserves completed receipts`, t => {
    const f = fixture(t, direction); succeeds(f.run()); const stateFile = path.join(f.root,'state.json');
    const state = f.state(); state.metadata = { title:'发票🧾�', first:{key:'same'}, second:{key:'same'} }; fs.writeFileSync(stateFile, JSON.stringify(state));
    const before = f.calls().length; succeeds(f.run()); assert.deepEqual(mutations(f.calls().slice(before)), []);
    assert.deepEqual(f.state().metadata, state.metadata); assert(!fs.existsSync(stateFile + '.lock'));
  });
}

function machinePreview(f, extra = []) {
  const result = f.run(['--dry-run-json', ...extra]); succeeds(result);
  const report = JSON.parse(result.stdout);
  assert.equal(report.format, 'pdf-feishu-migration-preview'); assert.equal(report.version, 1); assert.equal(report.dryRun, true);
  assert.equal(report.countsBasis, 'full-plan-before-resume'); assert(Number.isFinite(Date.parse(report.generatedAt)));
  assert.deepEqual(report.verification, { sourceRead:true, downloadAccessChecked:false, targetWriteAccessChecked:false, resumeEligibilityChecked:false });
  assert.match(result.stderr, /^Read [0-9]+ (?:Base records|rows); [0-9]+ (?:records|rows) contain attachments\.\n$/);
  assert.deepEqual(mutations(f.calls()), []);
  for (const name of ['state.json','state.json.lock','downloads','cache','.migration-state']) assert(!fs.existsSync(path.join(f.root,name)), name);
  return report;
}

test('JSON preview: forward full plan includes resolved fields and all attachment operations', t => {
  const f = fixture(t, 'sheet-to-base');
  f.data.values = [['发票 🧾 �', [{fileToken:'token-A',name:'A.pdf'},{fileToken:'token-B',name:'B.pdf'}]],['No attachment',[]]];f.update();
  const r = machinePreview(f, ['--range','A2:B3','--yes']);
  assert.equal(r.direction,'sheet-to-base');assert.deepEqual(r.counts,{sourceRows:2,plannedRows:1,rowsWithAttachments:1,attachments:2,recordsToCreate:1,attachmentsToUpload:2,attachmentsToDownload:2,cellsToWrite:0});
  assert.equal(r.scope.spreadsheet,'sheet-fixture');assert.equal(r.scope.parameters.range,'A2:B3');assert.equal(r.scope.baseFieldBindings.attachment.id,'fld-files');
  assert.equal(r.plan[0].operation,'create-record-and-append');assert.equal(r.plan[0].row,2);assert.deepEqual(r.plan[0].fields,{'fld-title':'发票 🧾 �'});assert.deepEqual(r.plan[0].attachments.map(x=>x.token),['token-A','token-B']);
});

test('JSON preview: reverse short pages include attachment-free rows, typed values and every target cell', t => {
  const f = fixture(t);f.data.pageSize = 1;f.data.records[0].fields.Title = 0;f.data.records[0].fields.Files.push({file_token:'token-extra',name:'Extra.pdf'});f.data.records[1].fields.Title = false;f.data.records[1].fields.Files=[];f.update();
  const r=machinePreview(f,['--sheet-start-row','10','--yes','--dry-run']);
  assert.equal(r.direction,'base-to-sheet');assert.deepEqual(r.counts,{sourceRows:2,plannedRows:2,rowsWithAttachments:1,attachments:2,recordsToCreate:0,attachmentsToUpload:0,attachmentsToDownload:2,cellsToWrite:4});
  assert.deepEqual(r.plan.map(x=>x.sheet_row),[10,11]);assert.deepEqual(r.plan.map(x=>x.sheet_cells),[{A:0,B:'A.pdf\nExtra.pdf'},{A:false,B:''}]);
  assert.deepEqual(f.calls().filter(c=>c.args[1]==='+record-list').map(c=>callOption(c,'--offset')),['0','1']);
  assert.equal(r.scope.downloadRoot,path.join(f.root,'downloads'));
});

test('JSON preview: existing records show append-only operations with no ordinary fields or creates',t=>{
  const f=fixture(t,'sheet-to-base');f.data.values=[['Source title',[{fileToken:'token-A',name:'A.pdf'}],'rec-existing']];f.update();
  const r=machinePreview(f,['--range','A2:C2','--record-id-col','C']);assert.equal(r.counts.recordsToCreate,0);assert.equal(r.plan[0].record_id,'rec-existing');assert.equal(r.plan[0].operation,'append-attachments');assert.deepEqual(r.plan[0].fields,{});
});

for(const direction of ['sheet-to-base','base-to-sheet']){
 test(`JSON preview: ${direction} empty plan emits valid zero counts`,t=>{
  const f=fixture(t,direction);if(direction==='sheet-to-base')f.data.values=[['No file',[]]];else f.data.records=[];f.update();
  const r=machinePreview(f);assert.deepEqual(r.plan,[]);assert.equal(r.counts.plannedRows,0);assert.equal(r.counts.attachments,0);assert.equal(r.counts.recordsToCreate,0);assert.equal(r.counts.cellsToWrite,0);
 });
 test(`JSON preview: ${direction} does not open or alter an existing paused checkpoint or lock`,t=>{
  const f=fixture(t,direction),file=path.join(f.root,'state.json');fs.writeFileSync(file,'PRIVATE_INVALID_CHECKPOINT');fs.mkdirSync(file+'.lock');fs.writeFileSync(path.join(file+'.lock','owner.json'),'KEEP_OWNER');
  const result=f.run(['--dry-run-json','--yes']);succeeds(result);assert.equal(JSON.parse(result.stdout).verification.resumeEligibilityChecked,false);assert.equal(fs.readFileSync(file,'utf8'),'PRIVATE_INVALID_CHECKPOINT');assert.equal(fs.readFileSync(path.join(file+'.lock','owner.json'),'utf8'),'KEEP_OWNER');assert.deepEqual(mutations(f.calls()),[]);
 });
 test(`JSON preview: ${direction} validation errors emit no JSON or progress prefix`,t=>{
  const f=fixture(t,direction);if(direction==='sheet-to-base')f.data.values[0][1]=[{name:'Missing token'}];else f.data.records[1].fields.Files=[{name:'Missing token'}];f.update();
  const result=f.run(['--dry-run-json']);refuses(result);assert.equal(result.stdout,'');assert.match(result.stderr,/Invalid attachment data/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
 });
 test(`JSON preview: ${direction} old human preview remains compatible`,t=>{
  const f=fixture(t,direction),result=f.run(['--dry-run']);succeeds(result);assert.match(result.stdout,/^Read /);const p=JSON.parse(result.stdout.slice(result.stdout.indexOf('[')));assert(Array.isArray(p));assert.equal(result.stderr,'');assert.deepEqual(mutations(f.calls()),[]);
 });
 const required=direction==='sheet-to-base'?['--range','--attachment-col','--table-id','--base-attachment-field','--sheet-id','--spreadsheet-token']:['--table-id','--base-attachment-field','--sheet-id','--sheet-attachment-col','--spreadsheet-token'];
 for(const missing of required)test(`JSON preview: ${direction} missing ${missing} refuses before CLI or prompts`,t=>{
  const f=fixture(t,direction);f.args.splice(f.args.indexOf(missing),2);const result=f.run(['--dry-run-json','--yes']);refuses(result);assert.equal(result.stdout,'');assert.match(result.stderr,/requires complete migration parameters/);assert.deepEqual(f.calls(),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
 });
}

test('JSON preview: inspect-state remains mutually exclusive before any read or call',t=>{
 const f=fixture(t),result=f.run(['--dry-run-json','--inspect-state',path.join(f.root,'missing-state.json')]);refuses(result);assert.equal(result.stdout,'');assert.match(result.stderr,/standalone read-only mode/);assert.deepEqual(f.calls(),[]);
});

test('JSON preview: a failed later page cannot produce a partial report',t=>{
 const f=fixture(t);f.data.listOutputs=[{records:[f.data.records[0]],has_more:true,rev:1},{records:[f.data.records[1]],has_more:false,rev:2}];f.update();const result=f.run(['--dry-run-json']);refuses(result);assert.equal(result.stdout,'');assert.match(result.stderr,/revision changed/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'downloads')));
});

test('JSON preview: non-finite source numbers are rejected instead of misrepresented as null',t=>{
 const f=fixture(t);f.data.commandReplies={'+record-list':{status:0,rawStdout:'{"records":[{"record_id":"rec-test","fields":{"Title":1e400,"Files":[]}}],"has_more":false}'}};f.update();const result=f.run(['--dry-run-json']);refuses(result);assert.equal(result.stdout,'');assert.match(result.stderr,/non-finite source numbers/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

for(const mapping of [null,'{}'])test(`JSON preview: forward missing creation mapping ${mapping} refuses before CLI`,t=>{
 const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--field-map'),2);const result=f.run(['--dry-run-json',...(mapping===null?[]:['--field-map',mapping])]);refuses(result);assert.equal(result.stdout,'');assert.match(result.stderr,/requires complete migration parameters/);assert.deepEqual(f.calls(),[]);
});

test('JSON preview: default title-only creation remains available without ordinary mappings',t=>{
 const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--field-map'),2);const r=machinePreview(f,['--title-field','Title']);assert.deepEqual(r.plan[0].fields,{'fld-title':'发票 2'});assert.equal(r.counts.recordsToCreate,1);
});

test('JSON preview: reverse alias and matching URL references use the normalized resource scope',t=>{
 const f=fixture(t),r=machinePreview(f,['--direction','reverse','--sheet-url','https://example.feishu.cn/sheets/sheet-fixture','--base-url','https://example.feishu.cn/base/base-fixture']);assert.equal(r.direction,'base-to-sheet');assert.equal(r.scope.spreadsheet,'sheet-fixture');assert.equal(r.scope.parameters['base-token'],'base-fixture');
});

const queryFilter={logic:'and',conditions:[['状态','intersects',['待报销']]]};
const querySort=[{field:'开票日期',desc:true}];
function configuredQueryFixture(t){
 const f=fixture(t);f.data.queryRecords=[f.data.records[1],f.data.records[0]];f.data.pageSize=1;f.data.requiredQuery={'filter-json':queryFilter,'sort-json':querySort};f.update();return f;
}
const queryArgs=['--base-filter-json',JSON.stringify(queryFilter),'--base-sort-json',JSON.stringify(querySort)];

test('Base query: every short page receives the frozen filter, ordered sort and view context',t=>{
 const f=configuredQueryFixture(t),r=machinePreview(f,[...queryArgs,'--base-view-id','vew-synthetic']);assert.deepEqual(r.scope.baseQuery,{filter:queryFilter,sort:querySort});assert.equal(r.scope.parameters['base-view-id'],'vew-synthetic');assert.deepEqual(r.plan.map(p=>p.record_id),['rec-B','rec-A']);
 const reads=f.calls().filter(c=>c.args[1]==='+record-list');assert.equal(reads.length,2);for(const c of reads){assert.equal(callOption(c,'--filter-json'),JSON.stringify(queryFilter));assert.equal(callOption(c,'--sort-json'),JSON.stringify(querySort));assert.equal(callOption(c,'--view-id'),'vew-synthetic');}assert.deepEqual(reads.map(c=>callOption(c,'--offset')),['0','1']);
});

test('Base query: formal reverse migration writes only selected records in returned order',t=>{
 const f=fixture(t);f.data.records.push({record_id:'rec-C',fields:{Title:'Invoice C',Files:[{file_token:'token-C',name:'C.pdf'}]}});f.data.queryRecords=[f.data.records[2],f.data.records[0]];f.data.pageSize=1;f.data.requiredQuery={'filter-json':queryFilter,'sort-json':querySort};f.update();succeeds(f.run(queryArgs));
 assert.deepEqual(f.read('cells.json'),{A2:'Invoice C',B2:'C.pdf',A3:'Invoice A',B3:'A.pdf'});assert.deepEqual(Object.keys(f.state().records).sort(),['rec-A','rec-C']);assert.deepEqual(f.calls().filter(c=>c.args[1]==='+record-download-attachment').map(c=>callOption(c,'--record-id')),['rec-C','rec-A']);
 const before=f.calls().length;succeeds(f.run(queryArgs));assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

for(const [label,filter,sort]of[
 ['filter only',{},undefined],['sort only',undefined,[{field:'Title'}]],['wrapped sort',undefined,{sort_config:querySort}],['empty sort',undefined,[]],['empty conditions',{conditions:[]},undefined],['or and null',{logic:'or',conditions:[['Amount','==',null],['备注','non_empty']]},undefined],
])test(`Base query: ${label} inline shape is supported`,t=>{
 const f=fixture(t),extra=[];if(filter!==undefined)extra.push('--base-filter-json',JSON.stringify(filter));if(sort!==undefined)extra.push('--base-sort-json',JSON.stringify(sort));const r=machinePreview(f,extra);if(filter!==undefined)assert.deepEqual(r.scope.baseQuery.filter,filter);if(sort!==undefined)assert.deepEqual(r.scope.baseQuery.sort,Array.isArray(sort)?sort:sort.sort_config);
 const c=f.calls().find(c=>c.args[1]==='+record-list');assert.equal(c.args.includes('--filter-json'),filter!==undefined);assert.equal(c.args.includes('--sort-json'),sort!==undefined);
});

for(const [option,raw]of[
 ['--base-filter-json','not-json-PRIVATE_FILTER'],['--base-filter-json','null'],['--base-filter-json','[]'],['--base-filter-json','{"logic":"all"}'],['--base-filter-json','{"conditions":{}}'],['--base-filter-json','{"conditions":[{"field_name":"PRIVATE_FILTER"}]}'],['--base-filter-json','{"conditions":[["Amount",">="]]}'],['--base-filter-json','{"conditions":[["Amount","unknown",0]]}'],['--base-filter-json','{"conditions":[["Title","empty","extra"]]}'],['--base-filter-json','{"conditions":[[" ","==",0]]}'],['--base-filter-json','{"PRIVATE_FILTER":true}'],['--base-filter-json','{"conditions":[["Amount",">",1e400]]}'],['--base-filter-json','{"conditions":[["Amount",">",9007199254740993]]}'],['--base-filter-json','@PRIVATE_FILTER.json'],
 ['--base-sort-json','null'],['--base-sort-json','{}'],['--base-sort-json','{"sort_config":{}}'],['--base-sort-json','["PRIVATE_FILTER"]'],['--base-sort-json','[{"field":"Title","desc":"false"}]'],['--base-sort-json','[{"field":""}]'],['--base-sort-json','[{"field":"Title","unexpected":true}]'],['--base-sort-json',JSON.stringify(Array.from({length:11},()=>({field:'Title'})))],
])test(`Base query: invalid ${option} ${raw.slice(0,32)} stops before any CLI or prompt`,t=>{
 const f=fixture(t),r=f.run([option,raw]);refuses(r);assert.equal(r.stdout,'');assert.match(r.stderr,/--base-(filter|sort)-json/);assert(!r.stderr.includes('PRIVATE_FILTER'));assert.deepEqual(f.calls(),[]);for(const name of ['state.json','downloads'])assert(!fs.existsSync(path.join(f.root,name)));
});

for(const option of ['--base-filter-json','--base-sort-json'])test(`Base query: forward misuse of ${option} is rejected before metadata or wizard reads`,t=>{
 const f=fixture(t,'sheet-to-base'),r=f.run([option,option.includes('filter')?'{}':'[]']);refuses(r);assert.match(r.stderr,/only supported for base-to-sheet/);assert.equal(r.stdout,'');assert.deepEqual(f.calls(),[]);
});

test('Base query: changing a query without changing returned rows still cannot reuse the old scope',t=>{
 const f=fixture(t);succeeds(f.run(['--base-filter-json','{"conditions":[]}']));const state=fs.readFileSync(path.join(f.root,'state.json')),cells=fs.readFileSync(path.join(f.root,'cells.json')),before=f.calls().length;
 const r=f.run(['--base-filter-json','{"logic":"and","conditions":[]}']);refuses(r);assert.match(r.stderr,/Migration parameters changed/);assert.deepEqual(fs.readFileSync(path.join(f.root,'state.json')),state);assert.deepEqual(fs.readFileSync(path.join(f.root,'cells.json')),cells);assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

test('Base query: normalized whitespace and object key order preserve an unchanged selection scope',t=>{
 const f=fixture(t),first=['--base-filter-json','{ "logic": "and", "conditions": [] }','--base-sort-json','{"sort_config":[{"field":"Title","desc":true}]}'];succeeds(f.run(first));const before=f.calls().length;succeeds(f.run(['--base-filter-json','{"conditions":[],"logic":"and"}','--base-sort-json','[{"desc":true,"field":"Title"}]']));assert.deepEqual(mutations(f.calls().slice(before)),[]);
});

test('Base query: absent options retain the previous scope structure and completed checkpoint',t=>{
 const f=fixture(t);const r=machinePreview(f);assert(!Object.hasOwn(r.scope,'baseQuery'));succeeds(f.run());const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);assert(!Object.hasOwn(r.scope.parameters,'base-filter-json'));assert(!Object.hasOwn(r.scope.parameters,'base-sort-json'));
});

test('Base query: human preview shows explicit overrides on stderr and keeps the old stdout plan shape',t=>{
 const f=fixture(t),r=f.run([...queryArgs,'--dry-run']);succeeds(r);assert.match(r.stdout,/^Read /);assert(Array.isArray(JSON.parse(r.stdout.slice(r.stdout.indexOf('[')))));assert.match(r.stderr,/Base query overrides:/);assert.deepEqual(mutations(f.calls()),[]);
});

test('Base query: a later page failure still prevents all selected downloads and target writes',t=>{
 const f=configuredQueryFixture(t);f.data.listOutputs=[{records:[f.data.records[1]],has_more:true,rev:1},{records:[f.data.records[0]],has_more:false,rev:2}];f.update();const r=f.run(queryArgs);refuses(r);assert.match(r.stderr,/revision changed/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});

for(const [label,option,raw]of[
 ['repeated filter logic','--base-filter-json','{"logic":"or","logic":"and","conditions":[]}'],
 ['repeated conditions discard selection','--base-filter-json','{"conditions":[["Title","==","PRIVATE_FIRST"]],"conditions":[]}'],
 ['escaped conditions discard selection','--base-filter-json','{"conditions":[["Title","==","PRIVATE_FIRST"]],"\\u0063onditions":[]}'],
 ['duplicate link target','--base-filter-json','{"conditions":[["Linked","intersects",[{"id":"rec-first","id":"rec-last"}]]]}'],
 ['duplicate object attribute','--base-filter-json','{"conditions":[["Value","==",{"__proto__":"first","__proto__":"last"}]]}'],
 ['repeated sort direction','--base-sort-json','[{"field":"Title","desc":true,"desc":false}]'],
 ['escaped sort field','--base-sort-json','[{"field":"PRIVATE_FIRST","fi\\u0065ld":"Title"}]'],
 ['repeated sort wrapper','--base-sort-json','{"sort_config":[{"field":"PRIVATE_FIRST"}],"sort_config":[{"field":"Title"}]}'],
 ['nested sort field','--base-sort-json','{"sort_config":[{"field":"PRIVATE_FIRST","field":"Title"}]}'],
])test(`Base query: ${label} is rejected before a CLI can receive silently changed JSON`,t=>{
 const f=fixture(t),r=f.run([option,raw,'--dry-run-json']);refuses(r);assert.equal(r.stdout,'');assert.match(r.stderr,/duplicate JSON keys/);assert(!r.stderr.includes('PRIVATE_FIRST'));assert.deepEqual(f.calls(),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));assert(!fs.existsSync(path.join(f.root,'downloads')));
});

test('Base query: sort wrapper extra settings cannot silently disappear during normalization',t=>{
 const f=fixture(t),r=f.run(['--base-sort-json','{"sort_config":[{"field":"Title"}],"PRIVATE_IGNORED":{"desc":true}}','--dry-run-json']);refuses(r);assert.equal(r.stdout,'');assert.match(r.stderr,/wrapper must contain only sort_config/);assert(!r.stderr.includes('PRIVATE_IGNORED'));assert.deepEqual(f.calls(),[]);
});

function downloadIndexes(f) {
 const root=path.join(f.root,'downloads');return fs.existsSync(root)?fs.readdirSync(root).filter(file=>/^attachment-index-.*\.html$/.test(file)).map(file=>path.join(root,file)):[];
}
function indexedFiles(index) {
 const {fileURLToPath,pathToFileURL}=require('node:url'),html=fs.readFileSync(index,'utf8');
 return [...html.matchAll(/<a href="([^"]+)"/g)].map(match=>fileURLToPath(new URL(match[1].replace(/&amp;/g,'&').replace(/&#39;/g,"'"),pathToFileURL(index))));
}
test('Download index: completed export connects business values and Sheet rows to exact local bytes',t=>{
 const f=fixture(t);f.data.records.push({record_id:'rec-empty',fields:{Title:'No documents',Files:[]}});f.update();const r=f.run(['--write-download-index']);succeeds(r);const [index]=downloadIndexes(f),html=fs.readFileSync(index,'utf8');assert.equal(downloadIndexes(f).length,1);assert.match(r.stdout,/Download index:/);assert.match(html,/3 条记录 · 2 个已核验文件/);assert.match(html,/Invoice A/);assert.match(html,/Sheet A2/);assert.match(html,/Sheet 第 4 行/);assert.match(html,/无附件/);assert.match(html,/base-fixture/);assert.match(html,/tab-fixture/);assert.equal(indexedFiles(index).length,2);for(const [i,file]of indexedFiles(index).entries())assert.equal(fs.readFileSync(file,'utf8'),pdf('token-'+['A','B'][i]));
});
test('Download index: the existing default export creates no index',t=>{const f=fixture(t);succeeds(f.run());assert.deepEqual(downloadIndexes(f),[]);});
test('Download index: an empty source creates an explicit zero-result index',t=>{
 const f=fixture(t);f.data.records=[];f.update();succeeds(f.run(['--write-download-index']));const [index]=downloadIndexes(f);assert.match(fs.readFileSync(index,'utf8'),/0 条记录 · 0 个已核验文件/);assert.deepEqual(indexedFiles(index),[]);assert.deepEqual(mutations(f.calls()),[]);
});
test('Download index: completed unindexed checkpoint can produce unique indexes without repeating migration effects',t=>{
 const f=fixture(t);succeeds(f.run());const state=fs.readFileSync(path.join(f.root,'state.json')),before=f.calls().length;succeeds(f.run(['--write-download-index']));const [first]=downloadIndexes(f),bytes=fs.readFileSync(first);succeeds(f.run(['--write-download-index']));assert.equal(downloadIndexes(f).length,2);assert(fs.readFileSync(first).equals(bytes));assert(fs.readFileSync(path.join(f.root,'state.json')).equals(state));assert.deepEqual(mutations(f.calls().slice(before)),[]);
});
test('Download index: repeated display filenames still open their distinct owning attachments',t=>{
 const f=fixture(t);f.data.records=[{record_id:'rec-many',fields:{Title:'Many PDFs',Files:[{file_token:'token-one',name:'invoice.pdf'},{file_token:'token-two',name:'invoice.pdf'}]}}];f.update();succeeds(f.run(['--write-download-index']));const files=indexedFiles(downloadIndexes(f)[0]);assert.equal(new Set(files).size,2);assert.deepEqual(files.map(file=>fs.readFileSync(file,'utf8')),[pdf('token-one'),pdf('token-two')]);
});
test('Download index: special filenames, portable question marks and untrusted text retain safe usable links',t=>{
 const f=fixture(t),name="合同 #1?% & '😀.pdf";f.data.records=[{record_id:'rec-special',fields:{Title:'<img src=x onerror=alert(1)> & "客户"\n第二行',Files:[{file_token:'token-special',name}]}}];f.update();succeeds(f.run(['--write-download-index']));const [index]=downloadIndexes(f),html=fs.readFileSync(index,'utf8'),[file]=indexedFiles(index);assert.equal(fs.readFileSync(file,'utf8'),pdf('token-special'));assert.match(html,/%23/);assert.match(html,/%25/);assert.match(html,/%F0%9F%98%80/);assert(!html.includes('<img'));assert.equal((html.match(/<script>/g)||[]).length,1);assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);assert(!path.basename(file).includes('?'));assert.match(html,/default-src 'none'/);assert(!html.includes(f.root));
});
for(const mode of ['--dry-run','--dry-run-json'])test(`Download index: ${mode} retains its read-only contract and creates no directory`,t=>{
 const f=fixture(t),r=f.run(['--write-download-index',mode]);succeeds(r);assert(!fs.existsSync(path.join(f.root,'downloads')));assert(!fs.existsSync(path.join(f.root,'state.json')));assert.deepEqual(mutations(f.calls()),[]);if(mode==='--dry-run-json')assert.equal(JSON.parse(r.stdout).format,'pdf-feishu-migration-preview');
});
test('Download index: forward misuse is rejected before a missing-parameter wizard or external CLI',t=>{
 const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--attachment-col'),2);const r=f.run(['--write-download-index']);refuses(r);assert.match(r.stderr,/only supported for base-to-sheet/);assert.deepEqual(f.calls(),[]);
});
for(const phase of ['download','readback'])test(`Download index: a failed ${phase} cannot produce a completed result index`,t=>{
 const f=fixture(t);if(phase==='download')f.data.downloadModes={'token-B':'denied'};else f.data.readbackWrong=true;f.update();refuses(f.run(['--write-download-index']));assert.deepEqual(downloadIndexes(f),[]);
});
for(const phase of ['open','write'])test(`Download index: ${phase} failure distinguishes completed migration and retry has no remote write or download`,t=>{
 const f=fixture(t),preload=path.join(f.root,'index-output-failure.cjs');fs.writeFileSync(preload,`const fs=require('node:fs'),path=require('node:path'),open=fs.openSync,write=fs.writeFileSync;let descriptor;fs.openSync=function(file,...args){if(typeof file==='string'&&path.basename(file).startsWith('attachment-index-')){if(${JSON.stringify(phase)}==='open')throw Error('synthetic index output denied');descriptor=open.call(this,file,...args);return descriptor;}return open.call(this,file,...args)};fs.writeFileSync=function(file,...args){if(${JSON.stringify(phase)}==='write'&&file===descriptor)throw Error('synthetic index write failure');return write.call(this,file,...args)};`);const r=f.run(['--write-download-index'],{preload});refuses(r);assert.match(r.stderr,/downloads and Sheet writes completed/);assert.match(r.stderr,/checkpoint was retained/);assert.deepEqual(downloadIndexes(f),[]);assert(Object.values(f.state().records).every(record=>record.complete));const before=f.calls().length;succeeds(f.run(['--write-download-index']));assert.equal(downloadIndexes(f).length,1);assert.deepEqual(mutations(f.calls().slice(before)),[]);
});
for(const mode of ['missing','changed'])test(`Download index: a file ${mode} after migration is not described as verified and retry only repairs that file`,t=>{
 const f=fixture(t),preload=path.join(f.root,'index-file-changed.cjs'),marker=path.join(f.root,'changed-once'),stateFile=fs.realpathSync(f.root)+path.sep+'state.json';fs.writeFileSync(preload,`const fs=require('node:fs'),rename=fs.renameSync;fs.renameSync=function(from,to,...args){const result=rename.call(this,from,to,...args);if(to===${JSON.stringify(stateFile)}&&!fs.existsSync(${JSON.stringify(marker)})){const state=JSON.parse(fs.readFileSync(to,'utf8'));if(state.records&&Object.keys(state.records).length===2&&Object.values(state.records).every(record=>record.complete)){const file=state.records['rec-A'].downloadedTokens['token-A'].path;fs.writeFileSync(${JSON.stringify(marker)},'owned fixture changed');${mode==='missing'?'fs.unlinkSync(file)':'fs.writeFileSync(file,"different bytes")'};}}return result};`);const r=f.run(['--write-download-index'],{preload});refuses(r);assert.match(r.stderr,/downloads and Sheet writes completed/);assert.deepEqual(downloadIndexes(f),[]);assert(Object.values(f.state().records).every(record=>record.complete));const before=f.calls().length;succeeds(f.run(['--write-download-index']));const effects=mutations(f.calls().slice(before));assert.equal(effects.length,1);assert.equal(effects[0].args[1],'+record-download-attachment');assert.equal(downloadIndexes(f).length,1);
});
test('Download index: unrelated files and older outputs are excluded from the selected-result index',t=>{
 const f=fixture(t);succeeds(f.run());fs.writeFileSync(path.join(f.root,'downloads','private-unrelated.pdf'),'not selected');const original=f.state().records['rec-A'].downloadedTokens['token-A'].path;f.data.queryRecords=[f.data.records[1]];f.data.requiredQuery={'filter-json':{conditions:[['Title','==','Invoice B']]}};f.update();succeeds(f.run(['--state-file',path.join(f.root,'selected-state.json'),'--base-filter-json',JSON.stringify(f.data.requiredQuery['filter-json']),'--write-download-index']));const [index]=downloadIndexes(f),files=indexedFiles(index);assert.equal(files.length,1);assert.equal(fs.readFileSync(files[0],'utf8'),pdf('token-B'));assert(!fs.readFileSync(index,'utf8').includes('private-unrelated'));assert(!files.includes(original));
});
test('Download index: moving the entire output directory preserves all relative attachment links',t=>{
 const f=fixture(t);succeeds(f.run(['--write-download-index']));const [first]=downloadIndexes(f),moved=path.join(f.root,'moved bundle');fs.renameSync(path.join(f.root,'downloads'),moved);const index=path.join(moved,path.basename(first));assert.deepEqual(indexedFiles(index).map(file=>fs.readFileSync(file,'utf8')),[pdf('token-A'),pdf('token-B')]);
});

function rawNumberFixture(t,direction,raw,{later=false,fieldType='number',richText=false}={}) {
 const f=fixture(t,direction);let payload,command;
 if(direction==='sheet-to-base'){
  f.data.fields=[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:fieldType}];
  const cell=richText?{rich_text:[{type:'text',text:'__RAW_VALUE__'}]}:{value:'__RAW_VALUE__'};
  const rows=later?[[{value:42},{value:[{fileToken:'token-A',name:'A.pdf'}]}],[cell,{value:[{fileToken:'token-B',name:'B.pdf'}]}]]:[[cell,{value:[{fileToken:'token-A',name:'A.pdf'}]}]];
  const range=later?'A2:B3':'A2:B2';f.args[f.args.indexOf('--range')+1]=range;payload=currentSheetOutput(range,later?[2,3]:[2],['A','B'],rows);command='+cells-get';
 }else{
  payload={records:f.data.records.slice(0,later?2:1).map((record,i)=>({...record,fields:{...record.fields,Title:later&&i===0?42:'__RAW_VALUE__'}})),has_more:false};command='+record-list';
 }
 f.rawNumberPayload=payload;f.setRawNumberSource=(value=raw)=>{f.data.commandReplies={[command]:{rawStdout:JSON.stringify(payload).replace('"__RAW_VALUE__"',value),status:0}};f.update()};f.setRawNumberSource();return f;
}
for(const direction of ['sheet-to-base','base-to-sheet'])for(const [label,raw]of[
 ['unsafe positive integer','9007199254740993'],['unsafe negative integer','-9007199254740993'],
 ['positive overflow','1e400'],['negative overflow','-1e400'],
 ['array numeric member','["note",9007199254740993]'],['serialized object member','{"invoice":{"number":9007199254740993}}'],
])test(`Source numbers: ${direction} ${label} refuses before any migration effect`,t=>{
 const f=rawNumberFixture(t,direction,raw),r=f.run();refuses(r);assert.match(r.stderr,/Unsafe integer source value|non-finite source numbers/);assert(!r.stderr.includes('9007199254740993'));assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));assert(!fs.existsSync(path.join(f.root,'downloads')));assert(!fs.existsSync(path.join(f.root,'cache')));
});
for(const direction of ['sheet-to-base','base-to-sheet'])for(const [label,raw,expected,fieldType]of[
 ['maximum safe integer','9007199254740991',9007199254740991,'number'],['minimum safe integer','-9007199254740991',-9007199254740991,'number'],
 ['finite fraction','12.5',12.5,'number'],['long numeric source text','"00012345678901234567890"','00012345678901234567890','text'],
])test(`Source numbers: ${direction} preserves ${label}`,t=>{
 const f=rawNumberFixture(t,direction,raw,{fieldType});succeeds(f.run());assert.equal(direction==='sheet-to-base'?f.read('created-records.json')[0].fields.Title:f.read('cells.json').A2,expected);const before=f.calls().length;succeeds(f.run());assert.deepEqual(mutations(f.calls().slice(before)),[]);
});
for(const [label,raw]of [['text scalar','{"text":9007199254740993}'],['name array','{"name":["invoice",9007199254740993]}'],['recursive value','{"value":[{"value":1e400}]}']])test(`Source numbers: reverse ${label} conversion cannot hide a bad numeric member`,t=>{
 const f=rawNumberFixture(t,'base-to-sheet',raw),r=f.run();refuses(r);assert.match(r.stderr,/Unsafe integer source value|non-finite source numbers/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
for(const raw of ['9007199254740993','1e400'])test(`Source numbers: mapped Sheet rich-text numeric segment ${raw} is checked before joining`,t=>{
 const f=rawNumberFixture(t,'sheet-to-base',raw,{richText:true,fieldType:'text'});const r=f.run();refuses(r);assert.match(r.stderr,/Unsafe integer source value|non-finite source numbers/);assert.deepEqual(mutations(f.calls()),[]);
});
for(const direction of ['sheet-to-base','base-to-sheet'])for(const mode of ['formal','--dry-run','--dry-run-json'])test(`Source numbers: a later bad ${direction} row prevents the entire ${mode} plan before lock creation`,t=>{
 const f=rawNumberFixture(t,direction,'9007199254740993',{later:true}),state=path.join(f.root,'never-created','progress.json');const r=f.run(['--state-file',state,...(mode==='formal'?[]:[mode])]);refuses(r);assert.match(r.stderr,/Unsafe integer source value/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.dirname(state)));assert(!fs.existsSync(path.join(f.root,'downloads')));assert(!fs.existsSync(path.join(f.root,'cache')));if(mode==='--dry-run-json')assert.equal(r.stdout,'');
});
for(const direction of ['sheet-to-base','base-to-sheet'])test(`Source numbers: invalid new ${direction} input leaves an existing checkpoint, lock and target untouched`,t=>{
 const f=rawNumberFixture(t,direction,'42');succeeds(f.run());const stateFile=path.join(f.root,'state.json'),before=fs.readFileSync(stateFile),stat=fs.statSync(stateFile),target=direction==='sheet-to-base'?fs.readFileSync(path.join(f.root,'created-records.json')):fs.readFileSync(path.join(f.root,'cells.json')),lock=stateFile+'.lock';fs.mkdirSync(lock);fs.writeFileSync(path.join(lock,'operator-note'),'keep this lock');f.setRawNumberSource('9007199254740993');const calls=f.calls().length,r=f.run();refuses(r);assert.match(r.stderr,/Unsafe integer source value/);assert(fs.readFileSync(stateFile).equals(before));assert.equal(fs.statSync(stateFile).ino,stat.ino);assert.equal(fs.statSync(stateFile).mtimeMs,stat.mtimeMs);assert.equal(fs.readFileSync(path.join(lock,'operator-note'),'utf8'),'keep this lock');assert((direction==='sheet-to-base'?fs.readFileSync(path.join(f.root,'created-records.json')):fs.readFileSync(path.join(f.root,'cells.json'))).equals(target));assert.deepEqual(mutations(f.calls().slice(calls)),[]);
});
test('Source numbers: an attachment-free forward row does not validate unused ordinary fields',t=>{
 const f=rawNumberFixture(t,'sheet-to-base','9007199254740993');f.rawNumberPayload.data.ranges[0].cells[0][1]={value:[]};f.setRawNumberSource();succeeds(f.run());assert.deepEqual(mutations(f.calls()),[]);
});
test('Source numbers: existing-record append does not validate ordinary fields it never writes',t=>{
 const f=rawNumberFixture(t,'sheet-to-base','9007199254740993'),area=f.rawNumberPayload.data.ranges[0];area.range=area.actual_range='A2:C2';area.col_indices.push('C');area.cells[0].push({value:'rec-existing'});f.args[f.args.indexOf('--range')+1]='A2:C2';f.setRawNumberSource();succeeds(f.run(['--record-id-col','C']));assert(!f.calls().some(c=>c.args[1]==='+record-batch-create'));assert.equal(callOption(uploadCalls(f)[0],'--record-id'),'rec-existing');
});
test('Source numbers: unmapped Sheet cells and cell metadata retain their previous behavior',t=>{
 const f=rawNumberFixture(t,'sheet-to-base','9007199254740993',{fieldType:'text'}),area=f.rawNumberPayload.data.ranges[0];area.range=area.actual_range='A2:C2';area.col_indices.push('C');area.cells[0][0]={value:'Mapped title',note:{number:'__RAW_VALUE__'}};area.cells[0].push({value:'__RAW_VALUE_2__'});f.args[f.args.indexOf('--range')+1]='A2:C2';f.setRawNumberSource();f.data.commandReplies['+cells-get'].rawStdout=f.data.commandReplies['+cells-get'].rawStdout.replace('"__RAW_VALUE_2__"','1e400');f.update();succeeds(f.run());assert.equal(f.read('created-records.json')[0].fields.Title,'Mapped title');
});
test('Source numbers: unconsumed Base fields and wrapper metadata are not included in numeric checks',t=>{
 const f=rawNumberFixture(t,'base-to-sheet','{"text":"Visible title","value":9007199254740993,"metadata":{"number":1e400}}');f.rawNumberPayload.records[0].fields.Unmapped='__UNMAPPED__';f.setRawNumberSource();f.data.commandReplies['+record-list'].rawStdout=f.data.commandReplies['+record-list'].rawStdout.replace('"__UNMAPPED__"','9007199254740993');f.update();succeeds(f.run());assert.equal(f.read('cells.json').A2,'Visible title');
});

function tableWizardFixture(t,direction='base-to-sheet') {
  const f=fixture(t,direction),missing=direction==='sheet-to-base'?'--attachment-col':'--sheet-attachment-col';
  f.args.splice(f.args.indexOf(missing),2);
  f.wizardAnswers=direction==='sheet-to-base'?['','','','','2','','','','']:['','','','','','2',''];
  f.tableCalls=()=>f.calls().filter(c=>c.args[1]==='+table-list');
  return f;
}
function tablePage(tables,total=tables.length,extra={}) { return {ok:true,data:{tables,total,...extra}}; }
function noTableWizardEffects(f,result) {
  refuses(result);assert.deepEqual(mutations(f.calls()),[]);
  for(const name of ['state.json','downloads','cache'])assert(!fs.existsSync(path.join(f.root,name)),name);
}
for(const direction of ['sheet-to-base','base-to-sheet']) {
  test(`Table wizard: ${direction} selects URL table 101 after reading all pages`,t=>{
    const f=tableWizardFixture(t,direction);
    f.data.tables=Array.from({length:101},(_,i)=>({id:i?'tbl-page-'+(i+1):'table-fixture',name:i===100?'Requested invoice archive':'Invoices '+(i+1)}));
    f.data.expectedTableId='tbl-page-101';f.args.push('--base-url','https://example.com/base/base-fixture?table=tbl-page-101');f.update();
    const result=f.runInteractive(['--yes'],f.wizardAnswers);succeeds(result);
    assert.match(result.stdout,/Requested invoice archive/);
    assert.deepEqual(f.tableCalls().map(c=>c.args[c.args.indexOf('--offset')+1]),['0','100']);
    assert(f.calls().filter(c=>c.args.includes('--table-id')).every(c=>c.args[c.args.indexOf('--table-id')+1]==='tbl-page-101'));
    assert(mutations(f.calls()).length>0);
  });
  test(`Table wizard: ${direction} advances by a short page rather than the requested limit`,t=>{
    const f=tableWizardFixture(t,direction);f.data.tables=[{id:'table-fixture',name:'First'},{id:'tbl-2',name:'Second'},{id:'tbl-3',name:'Third'}];f.data.tablePageSize=2;
    f.data.expectedTableId='tbl-3';f.args.push('--base-url','https://example.com/base/base-fixture?table=tbl-3');f.update();
    const result=f.runInteractive(['--yes'],f.wizardAnswers);succeeds(result);
    assert.deepEqual(f.tableCalls().map(c=>c.args[c.args.indexOf('--offset')+1]),['0','2']);
    assert(f.calls().filter(c=>c.args.includes('--table-id')).every(c=>c.args[c.args.indexOf('--table-id')+1]==='tbl-3'));
  });
  test(`Table wizard: ${direction} refuses an absent URL table instead of selecting the first`,t=>{
    const f=tableWizardFixture(t,direction);f.args.push('--base-url','https://example.com/base/base-fixture?table=tbl-missing');f.update();
    const answers=direction==='sheet-to-base'?['','','','','2']:[];
    const result=f.runInteractive(['--yes'],answers);noTableWizardEffects(f,result);assert.match(result.stderr,/URL table is absent/);
    assert(!f.calls().some(c=>c.args[1]==='+field-list'));
  });
  test(`Table wizard: ${direction} preserves the ordinary one-page default`,t=>{
    const f=tableWizardFixture(t,direction);const result=f.runInteractive(['--yes'],f.wizardAnswers);succeeds(result);
    assert.equal(f.tableCalls().length,1);assert(f.calls().filter(c=>c.args.includes('--table-id')).every(c=>c.args[c.args.indexOf('--table-id')+1]==='table-fixture'));
  });
  test(`Table wizard: ${direction} does not list tables for complete noninteractive parameters`,t=>{
    const f=fixture(t,direction);succeeds(f.run());assert(!f.calls().some(c=>c.args[1]==='+table-list'));
  });
  test(`Table wizard: ${direction} reports an empty Base without migration effects`,t=>{
    const f=tableWizardFixture(t,direction);f.data.tables=[];f.update();const answers=direction==='sheet-to-base'?['','','','','2']:[];
    const result=f.runInteractive(['--yes'],answers);noTableWizardEffects(f,result);assert.match(result.stderr,/No choices available/);
  });
}
for(const scenario of [
  {name:'missing table array',pages:[{ok:true,data:{items:[],total:1}}]},
  {name:'string total',pages:[tablePage([], '1')]},
  {name:'negative total',pages:[tablePage([], -1)]},
  {name:'invalid table object',pages:[tablePage([null])]},
  {name:'conflicting table ID aliases',pages:[tablePage([{id:'tbl-one',table_id:'tbl-other',name:'Invoices'}])]},
  {name:'empty table name',pages:[tablePage([{id:'tbl-one',name:''}])]},
  {name:'duplicate ID within a page',pages:[tablePage([{id:'tbl-one',name:'First'},{id:'tbl-one',name:'Duplicate'}])]},
  {name:'repeated later page',pages:[tablePage([{id:'tbl-one',name:'First'}],2),tablePage([{id:'tbl-one',name:'Again'}],2)]},
  {name:'changing total',pages:[tablePage([{id:'tbl-one',name:'First'}],2),tablePage([{id:'tbl-two',name:'Second'}],3)]},
  {name:'empty unfinished later page',pages:[tablePage([{id:'tbl-one',name:'First'}],2),tablePage([],2)]},
  {name:'page exceeds total',pages:[tablePage([{id:'tbl-one',name:'First'},{id:'tbl-two',name:'Second'}],1)]},
  {name:'truncated later page',pages:[tablePage([{id:'tbl-one',name:'First'}],2),tablePage([{id:'tbl-two',name:'Second'}],2,{truncated:true})]},
  {name:'has_more disagrees with total',pages:[tablePage([{id:'tbl-one',name:'First'}],2,{has_more:false})]},
]) test(`Table wizard: refuses ${scenario.name} before choosing or migrating`,t=>{
  const f=tableWizardFixture(t);f.data.commandReplies={};scenario.pages.forEach((body,index)=>{f.data.commandReplies['+table-list:'+index]={body}});f.update();
  const result=f.runInteractive(['--yes'],[]);noTableWizardEffects(f,result);assert.match(result.stderr,/Invalid or incomplete Base table list/);
  assert(!f.calls().some(c=>['+field-list','+record-list','+workbook-info'].includes(c.args[1])));
});

function realReadlineWizard(t,f,answers,{flags=['--yes'],preload,endOnExhaustion=true,endAfterLastAnswer=false}={}) {
  const transport=process.platform==='win32'?['--require',path.join(f.root,'fake-lark-transport.cjs')]:[];
  const child=spawn(process.execPath,[...transport,...(preload?['--require',preload]:[]),cli,...f.args,...flags],{
    cwd:f.root,env:{PATH:path.join(f.root,'fake-bin'),MIGRATION_TEST_ROOT:f.root},stdio:['pipe','pipe','pipe'],timeout:15000,
  });
  t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM')});
  let stdout='',stderr='',answered=0,prompts=0,lastPromptLength=-1,ended=false;
  child.stdin.on('error',()=>{});child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    stdout+=chunk;
    if(!stdout.endsWith(': ')||lastPromptLength===stdout.length)return;
    lastPromptLength=stdout.length;prompts+=1;
    if(answered<answers.length){const line=answers[answered++]+'\n';if(endAfterLastAnswer&&answered===answers.length){ended=true;child.stdin.end(line)}else child.stdin.write(line)}
    else if(endOnExhaustion&&!ended){ended=true;child.stdin.end()}
  });
  child.stderr.on('data',chunk=>{stderr+=chunk});
  return new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(status,signal)=>resolve({status,signal,stdout,stderr,answered,prompts,inputEnded:ended}))});
}
function eofWizardFixture(t,direction) {
  const f=fixture(t,direction),missing=direction==='sheet-to-base'?'--attachment-col':'--sheet-attachment-col';f.args.splice(f.args.indexOf(missing),2);
  f.answers=direction==='sheet-to-base'?['','','','','2','','','','']:['','','','','','2',''];return f;
}
function noReadlineEffects(f,result) {
  refuses(result);assert.equal(result.signal,null);assert.match(result.stderr,/Input (closed|failed).*wizard/);assert(!result.stdout.includes('Done.'));
  assert.deepEqual(mutations(f.calls()),[]);for(const name of ['state.json','cache','downloads'])assert(!fs.existsSync(path.join(f.root,name)),name);
  assert(!/UnhandledPromiseRejection|unhandledRejection|PRIVATE_INPUT|ERR_USE_AFTER_CLOSE/.test(result.stderr));
}
for(const direction of ['sheet-to-base','base-to-sheet']) {
  for(const flags of [[],['--yes'],['--dry-run']])test(`Wizard input: ${direction} EOF at first choice fails with ${flags[0]||'ordinary confirmation'}`,async t=>{
    const f=eofWizardFixture(t,direction),r=await realReadlineWizard(t,f,[],{flags});noReadlineEffects(f,r);assert.equal(r.prompts,1);
  });
  test(`Wizard input: ${direction} EOF at a later question fails after a valid empty answer`,async t=>{
    const f=eofWizardFixture(t,direction),r=await realReadlineWizard(t,f,['']);noReadlineEffects(f,r);assert.equal(r.answered,1);assert.equal(r.prompts,2);
  });
  test(`Wizard input: ${direction} already destroyed stdin fails safely`,t=>{
    const f=eofWizardFixture(t,direction),preload=path.join(f.root,'closed-input.cjs');fs.writeFileSync(preload,"process.stdin.destroy();");noReadlineEffects(f,f.run(['--yes'],{preload}));
  });
  test(`Wizard input: ${direction} actual input error rejects the pending question without raw details`,async t=>{
    const f=eofWizardFixture(t,direction),preload=path.join(f.root,'failed-input.cjs');
    fs.writeFileSync(preload,"const r=require('node:readline'),create=r.createInterface;r.createInterface=function(...a){const rl=create.apply(this,a),question=rl.question;rl.question=function(...q){const result=question.apply(this,q);queueMicrotask(()=>process.stdin.emit('error',new Error('PRIVATE_INPUT_FAILURE')));return result};return rl};");
    const r=await realReadlineWizard(t,f,[],{preload,endOnExhaustion:false});noReadlineEffects(f,r);assert.match(r.stderr,/Input failed/);
  });
  test(`Wizard input: ${direction} real empty answers and closing after the last answer complete normally`,async t=>{
    const f=eofWizardFixture(t,direction),r=await realReadlineWizard(t,f,f.answers,{endAfterLastAnswer:true});succeeds(r);assert.equal(r.signal,null);assert.equal(r.answered,f.answers.length);assert(r.stdout.includes('Done.'));assert.equal(r.stderr,'');assert(mutations(f.calls()).length);
  });
  test(`Wizard input: ${direction} an answered empty final confirmation retains the preview default`,async t=>{
    const f=eofWizardFixture(t,direction),r=await realReadlineWizard(t,f,[...f.answers,''],{flags:[],endAfterLastAnswer:true});succeeds(r);assert.equal(r.signal,null);assert.equal(r.stderr,'');assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
  });
  test(`Wizard input: ${direction} EOF at the first resource question calls no external CLI`,async t=>{
    const f=eofWizardFixture(t,direction);for(const option of ['--base-token','--spreadsheet-token'])f.args.splice(f.args.indexOf(option),2);
    const r=await realReadlineWizard(t,f,[]);noReadlineEffects(f,r);assert.deepEqual(f.calls(),[]);assert.equal(r.prompts,1);
  });
}

for(const field of ['constructor','toString','__proto__']) {
  test(`Source field ownership: missing legacy mapped field ${field} remains empty`,t=>{
    const f=fixture(t);f.data.records=f.data.records.slice(0,1);f.update();succeeds(f.run(['--field-map',JSON.stringify({[field]:'A'})]));assert.equal(f.read('cells.json').A2,'');
  });
  for(const value of [0,false,'业务编号 00012345678901234567890'])test(`Source field ownership: own ${field} value ${typeof value} remains business data`,t=>{
    const f=fixture(t);f.data.records=f.data.records.slice(0,1);f.data.records[0].fields=Object.fromEntries([...Object.entries(f.data.records[0].fields),[field,value]]);f.update();succeeds(f.run(['--field-map',JSON.stringify({[field]:'A'})]));assert.equal(f.read('cells.json').A2,value);
  });
  test(`Source field ownership: missing legacy attachment field ${field} is empty`,t=>{
    const f=fixture(t);f.data.records=f.data.records.slice(0,1);f.update();succeeds(f.run(['--base-attachment-field',field]));assert.deepEqual(f.read('cells.json'),{A2:'Invoice A',B2:''});assert(!f.calls().some(c=>c.args[1]==='+record-download-attachment'));
  });
  test(`Source field ownership: own attachment field ${field} still downloads its file`,t=>{
    const f=fixture(t);f.data.records=f.data.records.slice(0,1);const cells=f.data.records[0].fields;f.data.records[0].fields=Object.fromEntries([...Object.entries(cells),[field,cells.Files]]);f.update();succeeds(f.run(['--base-attachment-field',field]));assert.equal(f.read('cells.json').B2,'A.pdf');assert.equal(f.calls().filter(c=>c.args[1]==='+record-download-attachment').length,1);
  });
}
for(const shape of ['cell_values','inline'])test(`Source field ownership: sparse ${shape} records never read inherited values`,t=>{
 const f=fixture(t);f.data.records=f.data.records.slice(0,1);f.data.listOutput={records:f.data.records.map(record=>shape==='cell_values'?{record_id:record.record_id,cell_values:record.fields}:{record_id:record.record_id,...record.fields}),has_more:false};f.update();succeeds(f.run(['--field-map','{"constructor":"A"}']));assert.equal(f.read('cells.json').A2,'');
});
test('Source field ownership: current matrix null projection retains its normal behavior',t=>{
 const f=fixture(t);f.data.records=f.data.records.slice(0,1);f.data.records[0].fields.Title=null;f.data.listOutput=sourceMatrix(f.data.records);f.data.listOutput.fields[0]='constructor';f.update();succeeds(f.run(['--field-map','{"constructor":"A"}']));assert.equal(f.read('cells.json').A2,'');assert.equal(f.read('cells.json').B2,'A.pdf');
});

function blankAttachmentColumnFixture(t,direction,scenario={}) {
 const f=fixture(t,direction),forward=direction==='sheet-to-base',missing=forward?'--attachment-col':'--sheet-attachment-col';
 f.args.splice(f.args.indexOf(missing),2);
 f.headerRange=scenario.headerRange||'A1:C1';f.attachment=scenario.attachment||'C';f.titleColumn=scenario.titleColumn||'A';
 f.data.headers=scenario.headers||['Title','',''];
 if(scenario.clipped)f.data.headerOutput=currentSheetOutput('D1',[1],['D'],[[{value:'Title'}]]);
 if(forward)f.data.values=[scenario.values||['Invoice A',null,[{fileToken:'token-A',name:'A.pdf'}]]];
 f.answers=forward?['',f.headerRange,'','2',scenario.input||f.attachment,'','',...Array(scenario.normalColumns||1).fill(''),'']:['','','',f.headerRange,'',scenario.input||f.attachment,''];
 f.columnAnswerIndex=forward?4:5;f.expectedRange=scenario.range||'A2:C2';f.update();return f;
}
const blankColumnScenarios=[
 {name:'trailing blank',input:'c'},
 {name:'leading blank',headers:['','','Title'],attachment:'A',titleColumn:'C',values:[[{fileToken:'token-A',name:'A.pdf'}],null,'Invoice A']},
 {name:'interior blank',headers:['Title','','Other'],attachment:'B',values:['Invoice A',[{fileToken:'token-A',name:'A.pdf'}],null],normalColumns:2},
 {name:'clipped header with blank before it',headerRange:'C1:F1',clipped:true,attachment:'C',titleColumn:'D',range:'C2:D2',values:[[{fileToken:'token-A',name:'A.pdf'}],'Invoice A']},
 {name:'clipped header with blank after it',headerRange:'C1:F1',clipped:true,attachment:'F',titleColumn:'D',range:'D2:F2'},
];
for(const direction of ['sheet-to-base','base-to-sheet'])for(const scenario of blankColumnScenarios)test(`Blank attachment column: ${direction} selects ${scenario.name} without inventing ordinary mappings`,t=>{
 const f=blankAttachmentColumnFixture(t,direction,scenario);succeeds(f.runInteractive(['--yes'],f.answers));
 if(direction==='sheet-to-base'){
  assert.deepEqual(f.read('created-records.json')[0].fields,{Title:'Invoice A'});
  const reads=f.calls().filter(c=>c.args[1]==='+cells-get');assert.equal(reads.at(-1).args[reads.at(-1).args.indexOf('--range')+1],f.expectedRange);
  assert.equal(f.read('appended-attachments.json').length,1);
 }else{
  const cells=f.read('cells.json');assert.equal(cells[f.titleColumn+'2'],'Invoice A');assert.equal(cells[f.titleColumn+'3'],'Invoice B');assert.equal(cells[f.attachment+'2'],'A.pdf');assert.equal(cells[f.attachment+'3'],'B.pdf');assert.equal(Object.keys(cells).length,4);
 }
});
for(const direction of ['sheet-to-base','base-to-sheet'])test(`Blank attachment column: ${direction} read-only preview uses the explicitly selected blank column`,t=>{
 const f=blankAttachmentColumnFixture(t,direction),r=f.runInteractive(['--dry-run'],f.answers);succeeds(r);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
 const preview=JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('\n[')));
 if(direction==='sheet-to-base'){assert.equal(preview[0].attachments[0].token,'token-A');assert.equal(preview[0].fields['fld-title'],'Invoice A')}
 else assert.deepEqual(preview[0].sheet_cells,{A:'Invoice A',C:'A.pdf'});
});
for(const direction of ['sheet-to-base','base-to-sheet'])test(`Blank attachment column: ${direction} complete parameters still bypass header choices`,t=>{
 const f=fixture(t,direction);f.data.headers=['','',''];
 if(direction==='sheet-to-base'){f.args[f.args.indexOf('--range')+1]='A2:C2';f.args[f.args.indexOf('--attachment-col')+1]='C';f.data.values=[['Invoice A',null,[{fileToken:'token-A',name:'A.pdf'}]]]}
 else f.args[f.args.indexOf('--sheet-attachment-col')+1]='C';
 f.update();succeeds(f.run());assert(!f.calls().some(c=>c.args[1]==='+workbook-info'));
 if(direction==='sheet-to-base')assert.equal(f.read('created-records.json')[0].fields.Title,'Invoice A');else assert.equal(f.read('cells.json').C2,'A.pdf');
});
for(const direction of ['sheet-to-base','base-to-sheet'])test(`Blank attachment column: ${direction} still requires at least one usable header`,t=>{
 const f=blankAttachmentColumnFixture(t,direction,{headers:['','','']}),answers=direction==='sheet-to-base'?f.answers.slice(0,2):f.answers.slice(0,4),r=f.runInteractive(['--yes'],answers);
 refuses(r);assert.match(r.stderr,/没有读到任何表头/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
for(const direction of ['sheet-to-base','base-to-sheet'])for(const invalid of ['B','G'])test(`Blank attachment column: ${direction} refuses ${invalid} outside declared C:F before migration`,async t=>{
 const f=blankAttachmentColumnFixture(t,direction,blankColumnScenarios[4]),answers=[...f.answers.slice(0,f.columnAnswerIndex),invalid],r=await realReadlineWizard(t,f,answers);
 refuses(r);assert(r.stdout.includes('输入无效'));assert(!r.stdout.includes('Done.'));assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));assert(!fs.existsSync(path.join(f.root,'downloads')));assert(!fs.existsSync(path.join(f.root,'cache')));
});
for(const direction of ['sheet-to-base','base-to-sheet'])test(`Blank attachment column: ${direction} actual readline accepts the blank letter and completes`,async t=>{
 const f=blankAttachmentColumnFixture(t,direction),r=await realReadlineWizard(t,f,f.answers,{endAfterLastAnswer:true});succeeds(r);assert.equal(r.answered,f.answers.length);assert(r.stdout.includes('Done.'));assert(!r.stdout.includes('输入无效'));
 if(direction==='sheet-to-base')assert.equal(f.read('appended-attachments.json').length,1);else assert.deepEqual(f.read('cells.json'),{A2:'Invoice A',C2:'A.pdf',A3:'Invoice B',C3:'B.pdf'});
});

function existingRecordWizard(t, options={}) {
 const f=fixture(t,'sheet-to-base');f.args.splice(f.args.indexOf('--field-map'),2);f.args.splice(f.args.indexOf('--range'),2);f.args.push('--record-id-col',options.id||'A');
 f.data.fields=options.fields||[{id:'fld-files',name:'Files',type:'attachment'}];f.data.headers=options.headers||['Record ID','Files'];f.data.values=options.values||[['rec-existing',[{fileToken:'token-A',name:'A.pdf'}]]];
 f.answers=['',options.headerRange||'A1:B1','',options.endRow||'2','B','',''];f.update();return f;
}
function existingOnlyAppended(f, count=1) {
 assert(!f.calls().some(c=>['+record-batch-create','+cells-set'].includes(c.args[1])));
 assert.equal(f.read('appended-attachments.json').length,count);assert.equal(f.read('appended-attachments.json')[0].recordId,'rec-existing');
}
test('Existing record wizard: attachment-only Base needs no creation fields',t=>{
 const f=existingRecordWizard(t),r=f.runInteractive(['--yes'],f.answers);succeeds(r);assert(r.stdout.includes('仅向对应记录追加附件'));assert(!r.stdout.includes('字段映射'));existingOnlyAppended(f);
});
test('Existing record wizard: preserves explicit mapping and title and resumes a complete-parameter checkpoint',t=>{
 const f=existingRecordWizard(t,{fields:[{id:'fld-files',name:'Files',type:'attachment'},{id:'fld-title',name:'Title',type:'text'}],headers:['Record ID','Files','Title'],headerRange:'A1:C1',values:[['rec-existing',[{fileToken:'token-A',name:'A.pdf'}],'ignored ordinary text']]});
 f.args.push('--range','A2:C2','--field-map','{"C":"Title"}','--title-field','Title');succeeds(f.run());const before=fs.readFileSync(path.join(f.root,'state.json')),calls=f.calls().length;
 f.args.splice(f.args.indexOf('--range'),2);succeeds(f.runInteractive(['--yes'],f.answers));assert.deepEqual(mutations(f.calls().slice(calls)),[]);assert(before.equals(fs.readFileSync(path.join(f.root,'state.json'))));existingOnlyAppended(f);
});
for(const [name,id,headers,values]of[
 ['leading','A',['','Files','Title'],['rec-existing',[{fileToken:'token-A',name:'A.pdf'}],'normal']],
 ['trailing','C',['Title','Files',''],['normal',[{fileToken:'token-A',name:'A.pdf'}],'rec-existing']],
])test(`Existing record wizard: includes an explicitly named ${name} ID column in the declared read range`,t=>{
 const f=existingRecordWizard(t,{id,headers,values:[values],headerRange:'A1:C1'});succeeds(f.runInteractive(['--yes'],f.answers));existingOnlyAppended(f);const reads=f.calls().filter(c=>c.args[1]==='+cells-get');assert.equal(reads.at(-1).args[reads.at(-1).args.indexOf('--range')+1],'A2:C2');
});
for(const id of ['C','0','3'])test(`Existing record wizard: rejects out-of-range ID column ${id} before selecting a Base table`,t=>{
 const f=existingRecordWizard(t,{id}),r=f.runInteractive(['--yes'],f.answers.slice(0,5));refuses(r);assert.match(r.stderr,/column|Column/);assert(!f.calls().some(c=>c.args[0]==='base'));assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
for(const id of [null,'',' ',0,false,{},[]])test(`Existing record wizard: later invalid ID ${JSON.stringify(id)} refuses the whole plan`,t=>{
 const f=existingRecordWizard(t,{endRow:'3',values:[['rec-existing',[{fileToken:'token-A',name:'A.pdf'}]],[id,[{fileToken:'token-B',name:'B.pdf'}]]]}),r=f.runInteractive(['--yes'],f.answers);refuses(r);assert.match(r.stderr,/Row 3 has attachments but no record_id string/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));assert(!fs.existsSync(path.join(f.root,'cache')));
});
test('Existing record wizard: numeric ID keeps its relative source index',t=>{
 const f=existingRecordWizard(t,{id:'1',headers:['Record ID','Files'],headerRange:'C1:D1'});f.answers[4]='D';succeeds(f.runInteractive(['--yes'],f.answers));existingOnlyAppended(f);
});
test('Existing record wizard: rows without attachments do not require an ID',t=>{
 const f=existingRecordWizard(t,{endRow:'3',values:[['rec-existing',[{fileToken:'token-A',name:'A.pdf'}]],[null,null]]});succeeds(f.runInteractive(['--yes'],f.answers));existingOnlyAppended(f);
});
test('Existing record wizard: dry-run remains a preview without state or append',t=>{
 const f=existingRecordWizard(t),r=f.runInteractive(['--dry-run','--yes'],f.answers);succeeds(r);assert(r.stdout.includes('rec-existing'));assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
test('Existing record wizard: default confirmation remains preview only',t=>{
 const f=existingRecordWizard(t),r=f.runInteractive([],f.answers.concat(''));succeeds(r);assert(r.stdout.includes('\"record_id\": \"rec-existing\"'));assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
test('Existing record wizard: creation mode still requires a mapped field or fallback title',t=>{
 const f=existingRecordWizard(t);f.args.splice(f.args.indexOf('--record-id-col'),2);const r=f.runInteractive(['--yes'],f.answers.concat('',''));refuses(r);assert.match(r.stderr,/至少需要映射一个普通字段/);assert.deepEqual(mutations(f.calls()),[]);assert(!fs.existsSync(path.join(f.root,'state.json')));
});
test('Existing record wizard: actual readline appends without creation-only questions',async t=>{
 const f=existingRecordWizard(t),r=await realReadlineWizard(t,f,f.answers,{endAfterLastAnswer:true});succeeds(r);assert.equal(r.answered,7);assert(r.stdout.includes('Done.'));existingOnlyAppended(f);
});
