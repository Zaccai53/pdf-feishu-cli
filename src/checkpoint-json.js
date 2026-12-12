'use strict';
const { TextDecoder } = require('node:util');

// JSON.parse validates syntax first. Walk its source to reject repeated keys,
// including escaped spellings, before an overwritten marker can hide a hold.
function uniqueKeys(text, operation) {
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
    if (depth > 256) throw new Error(`Cannot ${operation} checkpoint: JSON is too deeply nested; original file was not changed.`);
    space();
    if (text[index] === '{') {
      index += 1; space(); const keys = new Set();
      if (text[index] === '}') { index += 1; return; }
      while (true) {
        space(); const key = string();
        if (keys.has(key)) throw new Error(`Cannot ${operation} checkpoint: duplicate JSON key; original file was not changed.`);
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

function parseCheckpointJson(raw, { operation = 'inspect', allowBom = true } = {}) {
  let text, state;
  try {
    // Inspection has always accepted a UTF-8 BOM. Resume retains its existing
    // no-BOM contract instead of silently accepting a previously rejected file.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: !allowBom }).decode(raw);
    state = JSON.parse(text);
  } catch {
    throw new Error(`Cannot ${operation} checkpoint: expected valid UTF-8 JSON; original file was not changed.`);
  }
  uniqueKeys(text, operation);
  return state;
}

module.exports = { parseCheckpointJson };
