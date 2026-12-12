'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const number = value => Number.isSafeInteger(value) && value > 0;
const identifier = value => typeof value === 'string' && value.trim() && value === value.trim()
  && !/[\u0000-\u001f\u007f-\u009f]/.test(value) && Buffer.from(value, 'utf8').toString('utf8') === value;
const timestamp = value => typeof value === 'string' && identifier(value) && Number.isFinite(Date.parse(value));
const ordered = entries => entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const invalid = () => { throw new Error('Cannot inspect checkpoint: invalid progress structure; original file was not changed.'); };

// JSON.parse validates syntax first. Walk its source to reject repeated keys,
// including escaped spellings, before an overwritten marker can hide a hold.
function uniqueKeys(text) {
  let index = 0;
  const space = () => { while (/[\x20\t\r\n]/.test(text[index] || '') && index < text.length) index += 1; };
  const string = () => {
    const start = index++;
    while (index < text.length) {
      if (text[index] === '\\') index += 2;
      else if (text[index++] === '"') break;
    }
    return JSON.parse(text.slice(start, index));
  };
  const walk = depth => {
    if (depth > 256) throw new Error('Cannot inspect checkpoint: JSON is too deeply nested; original file was not changed.');
    space();
    if (text[index] === '{') {
      index += 1; space(); const keys = new Set();
      if (text[index] === '}') { index += 1; return; }
      while (true) {
        space(); const key = string();
        if (keys.has(key)) throw new Error('Cannot inspect checkpoint: duplicate JSON key; original file was not changed.');
        keys.add(key); space(); index += 1; walk(depth + 1); space();
        if (text[index++] === '}') return;
      }
    }
    if (text[index] === '[') {
      index += 1; space();
      if (text[index] === ']') { index += 1; return; }
      while (true) { walk(depth + 1); space(); if (text[index++] === ']') return; }
    }
    if (text[index] === '"') { string(); return; }
    while (index < text.length && !/[\x20\t\r\n,\]}]/.test(text[index])) index += 1;
  };
  walk(0);
}

function bytes(receipt) {
  if (!own(receipt, 'size') && !own(receipt, 'sha256')) return { byteEvidence: 'not-recorded' };
  if (!number(receipt.size) || !hash(receipt.sha256)) return { byteEvidence: 'malformed' };
  return { byteEvidence: 'recorded', size: receipt.size, sha256: receipt.sha256 };
}

function dictionary(value) {
  if (value === undefined) return {};
  if (!object(value)) invalid();
  return value;
}

function receipts(value, reverse) {
  return ordered(Object.entries(dictionary(value))).map(([sourceToken, receipt]) => {
    if (!identifier(sourceToken) || !object(receipt)) invalid();
    const field = reverse ? 'downloadedAt' : 'uploadedAt';
    if (own(receipt, field) && !timestamp(receipt[field])) invalid();
    if (own(receipt, 'name') && typeof receipt.name !== 'string') invalid();
    return {
      sourceToken, recordedAt: receipt[field] ?? null, ...bytes(receipt),
      ...(reverse ? { hasRecordedPath: identifier(receipt.path) === true } : {}),
    };
  });
}

function summarizeCheckpoint(state) {
  if (!object(state)) invalid();
  let version = null;
  if (own(state, 'resume')) {
    if (!object(state.resume) || ![1, 2].includes(state.resume.version)
      || !hash(state.resume.scopeHash) || !hash(state.resume.planHash)) {
      throw new Error('Cannot inspect checkpoint: unsupported or invalid resume metadata; original file was not changed.');
    }
    version = state.resume.version;
  }
  const rowEntries = Object.entries(dictionary(state.rows));
  const recordEntries = Object.entries(dictionary(state.records));
  if (rowEntries.length && recordEntries.length) invalid();
  const holds = [];
  const hasCreation = own(state, 'unconfirmedCreation');
  const hasUpload = own(state, 'unconfirmedAttachmentUpload');
  for (const [key, kind] of [['unconfirmedCreation', 'unconfirmed-creation'], ['unconfirmedAttachmentUpload', 'unconfirmed-attachment-upload']]) {
    if (!own(state, key)) continue;
    const value = object(state[key]) ? state[key] : {};
    const details = {
      rowNumber: number(value.rowNumber) ? value.rowNumber : null,
      observedAt: timestamp(value.observedAt) ? value.observedAt : null,
      ...(key === 'unconfirmedAttachmentUpload' ? {
        recordId: identifier(value.recordId) ? value.recordId : null,
        sourceToken: identifier(value.sourceToken) ? value.sourceToken : null,
        fieldId: identifier(value.fieldId) ? value.fieldId : null, ...bytes(value),
      } : {}),
    };
    holds.push({ kind, detailsComplete: Object.values(details).every(item => item !== null) && (key !== 'unconfirmedAttachmentUpload' || details.byteEvidence === 'recorded'), ...details });
  }
  const rows = rowEntries.map(([key, entry]) => {
    if (!/^[1-9][0-9]*$/.test(key) || !number(Number(key)) || !object(entry)) invalid();
    if (own(entry, 'complete') && typeof entry.complete !== 'boolean') invalid();
    if (own(entry, 'recordId') && !identifier(entry.recordId)) invalid();
    if (Object.keys(dictionary(entry.downloadedTokens)).length || Object.keys(dictionary(entry.writtenCells)).length) invalid();
    if (own(entry, 'creationIssue')) holds.push({ kind: 'partial-created-record', rowNumber: Number(key), recordId: entry.recordId ?? null });
    if (!own(entry, 'recordId')) holds.push({ kind: 'missing-record-id', rowNumber: Number(key) });
    return { rowNumber: Number(key), recordId: entry.recordId ?? null, markedComplete: entry.complete ?? null,
      hasCreationIssue: own(entry, 'creationIssue'), uploads: receipts(entry.uploadedTokens, false) };
  }).sort((a, b) => a.rowNumber - b.rowNumber);
  const records = ordered(recordEntries).map(([recordId, entry]) => {
    if (!identifier(recordId) || !object(entry)) invalid();
    if (own(entry, 'complete') && typeof entry.complete !== 'boolean') invalid();
    if (Object.keys(dictionary(entry.uploadedTokens)).length) invalid();
    const writtenCells = ordered(Object.entries(dictionary(entry.writtenCells))).map(([column, receipt]) => {
      if (!/^[A-Z]+$/.test(column) || !object(receipt) || !number(receipt.row) || !timestamp(receipt.writtenAt)) invalid();
      return { column, row: receipt.row, recordedAt: receipt.writtenAt };
    });
    return { recordId, markedComplete: entry.complete ?? null, downloads: receipts(entry.downloadedTokens, true), writtenCells };
  });
  if (version === 2 && !hasCreation && !hasUpload) holds.push({ kind: 'version-2-without-known-intent' });
  if (version === null && (rows.length || records.length)) holds.push({ kind: 'unbound-legacy-progress' });
  const forwardEvidence = rows.length > 0 || hasCreation || hasUpload;
  const reverseEvidence = records.length > 0;
  if (forwardEvidence && reverseEvidence) holds.push({ kind: 'conflicting-direction-evidence' });
  const recognized = new Set(['resume', 'rows', 'records', 'unconfirmedCreation', 'unconfirmedAttachmentUpload']);
  return {
    format: 'pdf-feishu-checkpoint-inspection', version: 1, readOnly: true,
    resumeVersion: version, binding: version === null ? null : { scopeHash: state.resume.scopeHash, planHash: state.resume.planHash },
    inferredDirection: forwardEvidence && reverseEvidence ? null : forwardEvidence ? 'sheet-to-base' : reverseEvidence ? 'base-to-sheet' : null,
    status: holds.length ? 'requires-review' : 'local-progress',
    remoteVerified: false, sourcePlanVerified: false, downloadFilesVerified: false,
    resumeEligibilityChecked: false, migrationComplete: null,
    unrecognizedTopLevelFields: Object.keys(state).filter(key => !recognized.has(key)).length,
    counts: {
      savedRows: rows.length, rowsMarkedComplete: rows.filter(row => row.markedComplete === true).length,
      savedRecords: records.length, recordsMarkedComplete: records.filter(record => record.markedComplete === true).length,
      recordedUploads: rows.reduce((total, row) => total + row.uploads.length, 0),
      recordedDownloads: records.reduce((total, record) => total + record.downloads.length, 0),
      recordedCellWrites: records.reduce((total, record) => total + record.writtenCells.length, 0), holds: holds.length,
    }, holds, rows, records,
  };
}

function inspectCheckpoint(file) {
  let descriptor, raw;
  try {
    if (!fs.statSync(file).isFile()) throw new Error('not a regular file');
    descriptor = fs.openSync(file, 'r');
    if (!fs.fstatSync(descriptor).isFile()) throw new Error('not a regular file');
    raw = fs.readFileSync(descriptor);
  } catch {
    throw new Error('Cannot read checkpoint for inspection; check the existing regular file. Nothing was created or changed.');
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  let text, state;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); state = JSON.parse(text); }
  catch { throw new Error('Cannot inspect checkpoint: expected valid UTF-8 JSON; original file was not changed.'); }
  uniqueKeys(text);
  const report = summarizeCheckpoint(state);
  return { ...report, checkpointBytes: raw.length, checkpointSha256: crypto.createHash('sha256').update(raw).digest('hex') };
}

module.exports = { inspectCheckpoint, summarizeCheckpoint };
