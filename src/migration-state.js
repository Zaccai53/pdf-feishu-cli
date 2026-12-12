const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const os = require("os");
const { parseCheckpointJson } = require("./checkpoint-json");

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

function digest(value) {
  const text = JSON.stringify(value, (_key, item) => isObject(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item);
  return crypto.createHash("sha256").update(text).digest("hex");
}

// Follow file links before locking or replacing a checkpoint. Atomic rename
// must replace the resolved file, never the caller's symbolic-link alias.
function canonicalStateFile(file) {
  let current = path.resolve(file);
  const seen = new Set();
  while (true) {
    fs.mkdirSync(path.dirname(current), { recursive: true });
    const parent = fs.realpathSync(path.dirname(current));
    current = path.join(parent, path.basename(current));
    let stat;
    try { stat = fs.lstatSync(current); }
    catch (error) {
      if (error.code === "ENOENT") return current;
      throw error;
    }
    if (!stat.isSymbolicLink()) return fs.realpathSync(current);
    if (seen.has(current)) throw new Error(`Checkpoint symbolic link cycle: ${file}`);
    seen.add(current);
    current = path.resolve(parent, fs.readlinkSync(current));
  }
}

function withStateLock(file, action) {
  const canonical = canonicalStateFile(file);
  const directory = `${canonical}.lock`;
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== "EEXIST") throw error;
    let owner = "owner information unavailable";
    try {
      const name = fs.readdirSync(directory).find(name => /^owner-[\w-]+\.json$/.test(name));
      const metadata = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
      owner = `PID ${metadata.pid} on ${metadata.hostname}, started ${metadata.startedAt}`;
    } catch { /* Never remove an existing lock based on incomplete metadata. */ }
    throw new Error(`Migration checkpoint is in use (${owner}): ${file}. No migration writes were performed. Lock: ${directory}`);
  }
  const ownerFile = path.join(directory, `owner-${process.pid}-${crypto.randomBytes(8).toString("hex")}.json`);
  let failure;
  try {
    fs.writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, hostname: os.hostname(), startedAt: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
    return action(canonical);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      try { fs.unlinkSync(ownerFile); } catch (error) { if (error.code !== "ENOENT") throw error; }
      try { fs.rmdirSync(directory); } catch (error) { if (error.code !== "ENOENT") throw error; }
    } catch (error) {
      const message = `Could not release migration lock ${directory}: ${error.message}`;
      if (failure) failure.message += `; ${message}`;
      else throw new Error(message);
    }
  }
}

function saveState(file, state) {
  file = canonicalStateFile(file);
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(8).toString("hex")}`;
  let fd;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

// Progress is executable state: a truthy malformed marker must never skip work.
function validateProgress(state, scope, plan, file) {
  const direction = scope?.parameters?.direction;
  if (!["sheet-to-base", "base-to-sheet"].includes(direction)) return;
  const forward = direction === "sheet-to-base";
  const key = forward ? "rows" : "records";
  const other = forward ? "records" : "rows";
  const fail = detail => { throw new Error(`Invalid resume progress (${detail}); review the migration and retained original checkpoint: ${file}`); };
  const timestamp = value => typeof value === "string" && value.trim() && Number.isFinite(Date.parse(value));
  if (Object.keys(state[other] || {}).length) fail(`unexpected ${other} for ${direction}`);
  const planned = new Map(plan.map(row => [forward ? String(row.rowNumber) : row.recordId, row]));
  for (const [id, entry] of Object.entries(state[key] || {})) {
    const row = planned.get(id);
    if (!row) fail(`unplanned ${key} entry ${id}`);
    if (Object.hasOwn(entry, "complete") && typeof entry.complete !== "boolean") fail(`${id}: complete is not a boolean`);
    const attachments = new Map(row.attachments.map(item => [item.token, item]));
    const receipts = forward ? entry.uploadedTokens || {} : entry.downloadedTokens || {};
    for (const token of Object.keys(receipts)) if (!attachments.has(token)) fail(`${id}: unplanned attachment receipt`);
    if (forward) {
      if (typeof entry.recordId !== "string" || !entry.recordId.trim()) fail(`${id}: missing record identifier`);
      if (row.recordId && entry.recordId !== row.recordId) fail(`${id}: existing record identifier differs from the source`);
      if (Object.hasOwn(entry, "creationIssue") && typeof entry.creationIssue !== "string") fail(`${id}: invalid partial-creation diagnostic`);
      for (const [token, receipt] of Object.entries(receipts)) {
        if (!isObject(receipt) || receipt.name !== attachments.get(token).name || !timestamp(receipt.uploadedAt)) fail(`${id}: invalid upload receipt`);
      }
      if (entry.complete === true && [...attachments.keys()].some(token => !Object.hasOwn(receipts, token))) fail(`${id}: complete row is missing an upload receipt`);
    } else {
      const written = entry.writtenCells || {};
      for (const [column, receipt] of Object.entries(written)) {
        if (!Object.hasOwn(row.sheetCells, column) || !isObject(receipt) || receipt.row !== row.sheetRow || !timestamp(receipt.writtenAt)) fail(`${id}: invalid target cell receipt ${column}`);
      }
      if (entry.complete === true && Object.keys(row.sheetCells).some(column => !Object.hasOwn(written, column))) fail(`${id}: complete record is missing a cell receipt`);
      // Download receipts remain repairable: missing files or invalid hashes
      // still trigger the existing content check and fresh download.
    }
  }
}

function prepareState(file, scope, plan) {
  const state = fs.existsSync(file) ? parseCheckpointJson(fs.readFileSync(file), { operation: "resume", allowBom: false }) : {};
  if (!isObject(state)) throw new Error(`Invalid resume state; original file was retained: ${file}`);
  if (Object.hasOwn(state, "unconfirmedCreation")) {
    throw new Error(`Unconfirmed Base record creation for row ${state.unconfirmedCreation?.rowNumber ?? "unknown"}; review the target and retained checkpoint before continuing. No migration writes were performed: ${file}`);
  }
  if (Object.hasOwn(state, "unconfirmedAttachmentUpload")) {
    throw new Error(`Unconfirmed Base attachment upload for row ${state.unconfirmedAttachmentUpload?.rowNumber ?? "unknown"}; review the target cell and retained checkpoint before continuing. No migration writes were performed: ${file}`);
  }
  for (const key of ["rows", "records"]) {
    if (state[key] !== undefined && !isObject(state[key])) {
      throw new Error(`Invalid resume state ${key}; original file was retained: ${file}`);
    }
    for (const entry of Object.values(state[key] || {})) {
      if (!isObject(entry) || ["uploadedTokens", "downloadedTokens", "writtenCells"].some(
        name => entry[name] !== undefined && !isObject(entry[name]),
      )) throw new Error(`Invalid resume progress; original file was retained: ${file}`);
    }
  }
  const expected = { version: 1, scopeHash: digest(scope), planHash: digest(plan) };
  if (state.resume === undefined) {
    if (Object.keys(state.rows || {}).length || Object.keys(state.records || {}).length) {
      throw new Error(`Legacy resume state cannot verify its source and destination. Review the existing migration before using a new checkpoint; original file was retained: ${file}`);
    }
    state.resume = expected;
    saveState(file, state);
  } else {
    if (!isObject(state.resume) || state.resume.version !== expected.version) {
      throw new Error(`Unsupported resume state version; original file was retained: ${file}`);
    }
    if (state.resume.scopeHash !== expected.scopeHash) {
      throw new Error(`Migration parameters changed. No migration writes were performed. Review the target before using a new checkpoint: ${file}`);
    }
    if (state.resume.planHash !== expected.planHash) {
      throw new Error(`Migration source or row order changed. No migration writes were performed. Review the target before using a new checkpoint: ${file}`);
    }
  }
  validateProgress(state, scope, plan, file);
  return state;
}

function fileReceipt(file, expectedSize) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size === 0) throw new Error(`Downloaded attachment is not a nonempty regular file: ${file}`);
  if (expectedSize !== undefined && stat.size !== expectedSize) {
    throw new Error(`Downloaded attachment size mismatch: expected ${expectedSize} bytes, received ${stat.size}: ${file}`);
  }
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
  } finally {
    fs.closeSync(fd);
  }
  return { size: stat.size, sha256: hash.digest("hex") };
}

function downloadIsCurrent(saved, file, expectedSize) {
  if (!saved || saved.path !== file || !Number.isSafeInteger(saved.size) || !/^[a-f0-9]{64}$/.test(saved.sha256 || "")) return false;
  if (expectedSize !== undefined && saved.size !== expectedSize) return false;
  try {
    const current = fileReceipt(file);
    return current.size === saved.size && current.sha256 === saved.sha256;
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code) || error.message.startsWith("Downloaded attachment is not")) return false;
    throw error;
  }
}

module.exports = { prepareState, saveState, fileReceipt, downloadIsCurrent, withStateLock };
