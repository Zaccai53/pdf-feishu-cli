'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseCheckpointJson } = require('./checkpoint-json');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const identity = stat => `${stat.dev}:${stat.ino}`;
const snapshot = stat => `${identity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
const errorStatus = error => ['ENOENT', 'ENOTDIR'].includes(error.code) ? 'missing' : 'unreadable';

// These paths are explicitly authorized by the caller, never inferred from a
// checkpoint hash. The checkpoint is one open/read snapshot and is never saved.
function verifyDownloads(file, directory) {
  if (typeof directory !== 'string' || !directory.trim()) throw Error('Download verification requires an explicit --download-dir authorization.');
  let fd, raw;
  try {
    if (!fs.statSync(file).isFile()) throw Error('not a regular checkpoint');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    if (!fs.fstatSync(fd).isFile()) throw Error('not a regular checkpoint');
    raw = fs.readFileSync(fd);
  } catch {
    throw Error('Cannot read existing regular checkpoint for download verification. Nothing was written.');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  const state = parseCheckpointJson(raw, { operation: 'verify downloads in' });
  if (!object(state) || (own(state, 'records') && !object(state.records)) || (own(state, 'rows') && !object(state.rows))) {
    throw Error('Cannot verify downloads: invalid checkpoint collections. Nothing was written.');
  }
  const root = path.resolve(directory);
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
    if (!fs.lstatSync(realRoot).isDirectory()) throw Error('not a directory');
  } catch {
    throw Error('Cannot verify downloads: --download-dir must be an existing readable directory. Nothing was written.');
  }
  const entries = [], issues = [];
  const recognized = new Set(['resume', 'rows', 'records', 'unconfirmedCreation', 'unconfirmedAttachmentUpload']);
  const unknownFields = Object.keys(state).filter(key => !recognized.has(key)).length;
  if (unknownFields) issues.push({ status: 'unsupported', reason: 'unrecognized-checkpoint-fields' });
  const supportedVersion = !own(state, 'resume') || (object(state.resume) && [1, 2].includes(state.resume.version));
  if (!supportedVersion) issues.push({ status: 'unsupported', reason: 'unsupported-resume-metadata' });
  if (Object.keys(state.rows || {}).length || own(state, 'unconfirmedCreation') || own(state, 'unconfirmedAttachmentUpload')) {
    issues.push({ status: 'unsupported', reason: 'checkpoint-has-forward-progress' });
  }
  for (const [recordId, record] of Object.entries(state.records || {})) {
    if (!object(record) || (own(record, 'downloadedTokens') && !object(record.downloadedTokens))) {
      issues.push({ recordId, status: 'unsupported', reason: 'invalid-download-collection' });
      continue;
    }
    for (const [sourceToken, receipt] of Object.entries(record.downloadedTokens || {})) {
      const row = { recordId, sourceToken, relativePath: null, status: 'pending' };
      entries.push(row);
      if (!supportedVersion) { row.status = 'unsupported'; row.reason = 'unsupported-resume-metadata'; continue; }
      if (!recordId.trim() || !sourceToken.trim() || !object(receipt) || typeof receipt.path !== 'string' || receipt.path.includes('\0')
        || !path.isAbsolute(receipt.path) || path.normalize(receipt.path) !== receipt.path
        || !Number.isSafeInteger(receipt.size) || receipt.size < 0 || typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.sha256 || '')) {
        row.status = 'unsupported'; row.reason = 'invalid-byte-receipt'; continue;
      }
      const relative = path.relative(root, receipt.path);
      if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) {
        row.status = 'unsupported'; row.reason = 'outside-authorized-directory'; continue;
      }
      row.relativePath = relative.split(path.sep).join('/');
      row.expectedSize = receipt.size; row.expectedSha256 = receipt.sha256;
      // All candidates are prepared before any attachment content is opened.
      row.target = path.join(realRoot, relative);
      row.parts = relative.split(path.sep);
    }
  }
  const rejectDuplicates = (key, reason) => {
    const groups = new Map();
    for (const row of entries.filter(row => row.status === 'pending')) {
      const name = key(row); if (!groups.has(name)) groups.set(name, []); groups.get(name).push(row);
    }
    for (const group of groups.values()) if (group.length > 1) for (const row of group) { row.status = 'unsupported'; row.reason = reason; }
  };
  // Conservatively refuse aliases on every volume, including case-sensitive
  // ones, so identical targets cannot be credited to two recorded receipts.
  rejectDuplicates(row => row.relativePath.normalize('NFC').toLowerCase(), 'duplicate-target-path');
  function inspectTarget(row) {
    let current = realRoot;
    for (let i = 0; i < row.parts.length; i += 1) {
      current = path.join(current, row.parts[i]);
      const stat = fs.lstatSync(current, { bigint: true });
      if (stat.isSymbolicLink() || (i < row.parts.length - 1 ? !stat.isDirectory() : !stat.isFile())) {
        const error = Error('unsupported target'); error.code = 'UNSUPPORTED_TARGET'; throw error;
      }
      if (i === row.parts.length - 1) return stat;
    }
  }
  for (const row of entries.filter(row => row.status === 'pending')) {
    try { row.stat = inspectTarget(row); }
    catch (error) { row.status = error.code === 'UNSUPPORTED_TARGET' ? 'unsupported' : errorStatus(error); row.reason = error.code === 'UNSUPPORTED_TARGET' ? 'symlink-or-nonregular-target' : 'target-unavailable'; }
  }
  rejectDuplicates(row => identity(row.stat), 'duplicate-file-identity');
  for (const row of entries.filter(row => row.status === 'pending')) {
    if (row.stat.size !== BigInt(row.expectedSize)) { row.status = 'changed'; row.reason = 'size-mismatch'; continue; }
    let handle;
    try {
      // Recheck directory components and use no-follow/nonblocking where the
      // platform provides them. This is not a hostile path-replacement sandbox.
      if (snapshot(inspectTarget(row)) !== snapshot(row.stat)) throw Error('target changed');
      handle = fs.openSync(row.target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      const before = fs.fstatSync(handle, { bigint: true });
      if (!before.isFile() || snapshot(before) !== snapshot(row.stat)) throw Error('target changed');
      const hash = crypto.createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
      let count = 0, bytes;
      while ((bytes = fs.readSync(handle, buffer, 0, buffer.length, null)) > 0) { hash.update(buffer.subarray(0, bytes)); count += bytes; }
      const after = fs.fstatSync(handle, { bigint: true });
      const digest = hash.digest('hex');
      row.status = snapshot(before) === snapshot(after) && count === row.expectedSize && digest === row.expectedSha256 ? 'verified' : 'changed';
      if (row.status !== 'verified') row.reason = 'content-or-read-snapshot-mismatch';
    } catch (error) { row.status = errorStatus(error); row.reason = 'cannot-read-stable-regular-file'; }
    finally { if (handle !== undefined) { try { fs.closeSync(handle); } catch { row.status = 'unreadable'; row.reason = 'cannot-close-read-handle'; } } }
  }
  for (const row of entries) { delete row.target; delete row.parts; delete row.stat; }
  const counts = { receipts: entries.length, verified: 0, missing: 0, changed: 0, unreadable: 0, unsupported: 0, checkpointIssues: issues.length };
  for (const row of entries) counts[row.status] += 1;
  const failed = issues.length > 0 || entries.some(row => row.status !== 'verified');
  return {
    format: 'pdf-feishu-download-verification', version: 1, readOnly: true,
    checkpointBytes: raw.length, checkpointSha256: crypto.createHash('sha256').update(raw).digest('hex'),
    authorizedDownloadRoot: realRoot, scopeVerified: false, sourcePlanVerified: false,
    remoteVerified: false, resumeEligibilityChecked: false, migrationComplete: null,
    status: failed ? 'needs-review' : entries.length ? 'recorded-files-verified' : 'no-download-receipts',
    allRecordedDownloadsVerified: entries.length ? !failed : null,
    unrecognizedTopLevelFields: unknownFields, counts, issues, downloads: entries, exitCode: failed ? 2 : 0,
  };
}
module.exports = { verifyDownloads };
