#!/usr/bin/env node

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const readline = require("readline");
const { spawnSync } = require("child_process");
const { TextDecoder } = require("util");
const { prepareState, saveState, fileReceipt, downloadIsCurrent, withStateLock } = require("./migration-state");

const { inspectCheckpoint } = require("./checkpoint-inspection");
const { parseCheckpointJson } = require("./checkpoint-json");
const { writeDownloadIndex } = require("./download-index");
const { verifyDownloads } = require("./download-verification");

let commandTimeoutSeconds = 300;

function usage() {
  return `
Usage:
  node src/migrate-invoice-attachments.js --sheet-url <url> --base-url <url>

  node src/migrate-invoice-attachments.js --direction base-to-sheet --base-url <url> --sheet-url <url>

  node src/migrate-invoice-attachments.js \\
    --sheet-url <url> --sheet-id <sheetId> --range A2:D100 \\
    --attachment-col D \\
    --base-token <baseToken> --table-id <tbl...|tableName> \\
    --base-attachment-field 附件 \\
    --title-field 标题 \\
    --field-map '{"A":"发票号码","B":"开票日期","C":"金额"}'

Options:
  --version                          Print this CLI package name/version offline; standalone, no other options.
  --direction                        sheet-to-base (default) | base-to-sheet.
  --sheet-url, --spreadsheet-token   Spreadsheet URL or token (source forward, target reverse).
  --base-url                         Base URL (target forward, source reverse).
  --sheet-id                         Sheet tab ID.
  --range                            Source range, e.g. A2:D100 or sheetId!A2:D100.
  --header-range                     Interactive mode header range. Default: A1:Z1.
  --attachment-col                   Attachment column as an absolute letter (D) or 1-based index in range.
  --base-token                       Base token, alternative to --base-url.
  --table-id                         Target Base table ID or table name.
  --base-attachment-field            Target Base attachment field ID or name.
  --field-map                        JSON object mapping source columns to Base fields.
  --title-field                      Optional Base text field used when creating records.
  --title-template                   Template for title field. Default: 发票 {{row}}.
  --record-id-col                    Upload to existing Base records using record_id from this source column.
  --inspect-state                    Read a checkpoint and print local progress JSON; no lark-cli, migration locks or writes.
  --verify-downloads                 Read-only local receipt size/SHA audit; requires explicit --download-dir, no account or migration.
  --state-file                       Resume checkpoint file. Default: auto-generated under ./.migration-state/.
  --download-dir                     Reverse mode local attachment output directory.
  --write-download-index             After reverse migration, write an offline HTML index of verified local attachments.
  --sheet-start-row                  Reverse mode first target row. Default: 2.
  --sheet-attachment-col             Reverse mode target Sheet column for attachment file names.
  --base-view-id                     Reverse mode optional Base view ID or name.
  --base-filter-json                 Reverse mode inline Base tuple filter; overrides the view filter.
  --base-sort-json                   Reverse mode inline sort array or {"sort_config":[...]}; overrides the view sort when nonempty.
  --identity                         lark-cli identity: user or bot. Default: user.
  --temp-dir                         Download cache directory. Default: OS temp dir.
  --command-timeout-seconds          Per lark-cli call SIGTERM budget, integer 1..2147483. Default: 300.
  --dry-run                          Read source data and print the migration plan without writes.
  --dry-run-json                     Full-parameter preview: print one versioned JSON document; never execute or prompt.
  --yes                              In interactive mode, skip execution confirmation unless --dry-run is set.
`;
}

function parseArgs(argv) {
  if (argv.some(value => value === "--version" || value.startsWith("--version="))) {
    if (argv.length !== 1 || argv[0] !== "--version") throw new Error("--version must be used alone, exactly once, without a value.");
    return { version: true };
  }
  const inspecting = argv.some(value => ["--inspect-state", "--verify-downloads"].some(option => value === option || value.startsWith(`${option}=`)));
  const booleanOptions = new Set(["dry-run", "dry-run-json", "write-download-index", "help", "yes"]);
  const valueOptions = new Set([
    "direction", "sheet-url", "spreadsheet-token", "base-url", "sheet-id",
    "range", "header-range", "attachment-col", "base-token", "table-id",
    "base-attachment-field", "field-map", "title-field", "title-template",
    "record-id-col", "state-file", "download-dir", "sheet-start-row",
    "sheet-attachment-col", "base-view-id", "base-filter-json", "base-sort-json", "identity", "temp-dir", "command-timeout-seconds", "inspect-state", "verify-downloads",
  ]);
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("--")) {
      throw new Error(inspecting ? "Invalid standalone inspection arguments. Use --help for supported options." : `Unexpected argument: ${item}`);
    }
    const key = item.slice(2);
    if (booleanOptions.has(key)) {
      args[key] = true;
      continue;
    }
    if (!valueOptions.has(key)) {
      throw new Error(inspecting ? "Invalid standalone inspection arguments. Use --help for supported options." : `Unknown option: --${key}. Use --help for supported options.`);
    }
    const value = argv[i + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    if (["inspect-state", "verify-downloads", "download-dir"].includes(key) && Object.hasOwn(args, key) && (key !== "download-dir" || inspecting)) throw new Error(`--${key} must be provided exactly once.`);
    args[key] = value;
    i += 1;
  }
  if (args["inspect-state"] !== undefined && Object.keys(args).some(key => !["inspect-state", "help"].includes(key))) {
    throw new Error("--inspect-state is a standalone read-only mode; do not combine it with migration options.");
  }
  if (args["verify-downloads"] !== undefined) {
    if (Object.keys(args).some(key => !["verify-downloads", "download-dir", "help"].includes(key))) throw new Error("--verify-downloads is a standalone read-only mode; only --download-dir and --help may be combined.");
    if (!args["download-dir"] && !args.help) throw new Error("--verify-downloads requires an explicit --download-dir authorization.");
  }
  if (args.direction !== undefined && !["sheet-to-base", "base-to-sheet", "reverse"].includes(args.direction)) {
    throw new Error(`Invalid --direction: ${args.direction}. Expected sheet-to-base, base-to-sheet or reverse.`);
  }
  if (args.identity !== undefined && !["user", "bot"].includes(args.identity)) {
    throw new Error(`Invalid --identity: ${args.identity}. Expected user or bot.`);
  }
  if (args["command-timeout-seconds"] !== undefined) {
    const value = args["command-timeout-seconds"];
    const seconds = Number(value);
    if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 2147483) {
      throw new Error("--command-timeout-seconds must be an integer between 1 and 2147483");
    }
  }
  return args;
}

function normalizeBaseQuery(args) {
  const hasFilter = Object.hasOwn(args, "base-filter-json"), hasSort = Object.hasOwn(args, "base-sort-json");
  if (!hasFilter && !hasSort) return;
  if (args.direction !== "base-to-sheet") throw new Error("--base-filter-json and --base-sort-json are only supported for base-to-sheet migrations.");
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const text = value => typeof value === "string" && value.trim().length > 0;
  const parse = name => {
    let value;
    try {
      value = parseCheckpointJson(Buffer.from(args[name], "utf8"), { operation: "read query", allowBom: false });
      // Do not silently alter a numeric predicate while compacting JSON.
      JSON.stringify(value, (_key, item) => {
        if (typeof item === "number" && (!Number.isFinite(item) || (Number.isInteger(item) && !Number.isSafeInteger(item)))) throw new Error();
        return item;
      });
    } catch (error) {
      if (error.message.includes("duplicate JSON key")) throw new Error(`--${name} must not contain duplicate JSON keys.`);
      if (error.message.includes("deeply nested")) throw new Error(`--${name} JSON is too deeply nested.`);
      throw new Error(`--${name} must contain inline JSON with finite, safely represented numbers.`);
    }
    return value;
  };
  const query = {};
  if (hasFilter) {
    const filter = parse("base-filter-json"), operators = new Set(["==", "!=", ">", ">=", "<", "<=", "intersects", "disjoint", "empty", "non_empty"]);
    const validCondition = condition => Array.isArray(condition) && text(condition[0]) && operators.has(condition[1])
      && condition.length === (["empty", "non_empty"].includes(condition[1]) ? 2 : 3);
    if (!object(filter) || Object.keys(filter).some(key => !["logic", "conditions"].includes(key))
      || (Object.hasOwn(filter, "logic") && !["and", "or"].includes(filter.logic))
      || (Object.hasOwn(filter, "conditions") && (!Array.isArray(filter.conditions) || !filter.conditions.every(validCondition)))) {
      throw new Error("--base-filter-json must be a Base filter object with and/or logic and tuple conditions.");
    }
    query.filter = filter; args["base-filter-json"] = JSON.stringify(filter);
  }
  if (hasSort) {
    const raw = parse("base-sort-json");
    if (object(raw) && Object.keys(raw).some(key => key !== "sort_config")) {
      throw new Error("--base-sort-json wrapper must contain only sort_config.");
    }
    const sort = object(raw) ? raw.sort_config : raw;
    if (!Array.isArray(sort) || sort.length > 10 || sort.some(item => !object(item) || !text(item.field)
      || Object.keys(item).some(key => !["field", "desc"].includes(key))
      || (Object.hasOwn(item, "desc") && typeof item.desc !== "boolean"))) {
      throw new Error("--base-sort-json must contain at most 10 field/boolean-desc sort objects, as an array or sort_config array.");
    }
    query.sort = sort; args["base-sort-json"] = JSON.stringify(sort);
  }
  args.baseQuery = query;
}

function createPrompter() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  let closed = Boolean(rl.closed || process.stdin.readableEnded || process.stdin.destroyed);
  let inputFailed = Boolean(process.stdin.errored), pendingReject;
  const inputError = () => new Error(`${inputFailed ? "Input failed" : "Input closed"} before the migration wizard was completed; no migration writes were performed. Rerun with interactive input or provide complete migration parameters.`);
  const interrupted = () => {
    closed = true;
    const reject = pendingReject;
    pendingReject = undefined;
    if (reject) reject(inputError());
  };
  rl.on("close", interrupted);
  rl.on("error", () => { inputFailed = true; interrupted(); });
  return {
    ask(question) {
      return new Promise((resolve, reject) => {
        if (closed) { reject(inputError()); return; }
        pendingReject = reject;
        try {
          rl.question(question, answer => {
            pendingReject = undefined;
            resolve(answer.trim());
          });
        } catch (error) {
          pendingReject = undefined;
          reject(error);
        }
      });
    },
    close() {
      rl.close();
    },
  };
}

async function askText(prompter, label, defaultValue = "") {
  const suffix = defaultValue ? ` [${defaultValue}]` : "";
  const answer = await prompter.ask(`${label}${suffix}: `);
  return answer || defaultValue;
}

async function askChoice(prompter, label, choices, options = {}) {
  if (!choices.length) throw new Error(`No choices available for ${label}`);
  console.log(`\n${label}`);
  choices.forEach((choice, index) => {
    const extra = choice.detail ? ` - ${choice.detail}` : "";
    console.log(`  ${index + 1}. ${choice.label}${extra}`);
  });
  const defaultIndex = options.defaultIndex ?? 0;
  while (true) {
    const answer = await prompter.ask(`请选择编号 [${defaultIndex + 1}]: `);
    if (answer) {
      const matched = choices.find((choice) => {
        const value = String(choice.value || "").toLowerCase();
        const choiceLabel = String(choice.label || "").toLowerCase();
        const needle = answer.toLowerCase();
        return value === needle || choiceLabel === needle || choiceLabel.startsWith(`${needle}:`);
      });
      if (matched) return matched.value;
      const parsed = options.parseAnswer?.(answer);
      if (parsed !== undefined) return parsed;
    }
    const index = answer ? Number(answer) - 1 : defaultIndex;
    if (Number.isInteger(index) && index >= 0 && index < choices.length) {
      return choices[index].value;
    }
    console.log("输入无效，请重新选择。");
  }
}

async function askYesNo(prompter, label, defaultValue = false) {
  const suffix = defaultValue ? "Y/n" : "y/N";
  const answer = (await prompter.ask(`${label} [${suffix}]: `)).toLowerCase();
  if (!answer) return defaultValue;
  return answer === "y" || answer === "yes";
}

function runLark(args, options = {}) {
  const command = `lark-cli ${args.slice(0, 2).join(" ")}`;
  const result = spawnSync("lark-cli", args, {
    cwd: options.cwd || process.cwd(),
    encoding: null,
    maxBuffer: 50 * 1024 * 1024,
    timeout: commandTimeoutSeconds * 1000,
    killSignal: "SIGTERM",
  });

  if (result.error?.code === "ETIMEDOUT") {
    throw new Error(`${command} timed out after ${commandTimeoutSeconds}s; inspect migration progress before retrying writes`);
  }

  if (result.error) {
    // Error messages and CLI output may echo arguments, field values or paths.
    const code = ["ENOENT", "EACCES", "ENOBUFS"].includes(result.error.code)
      ? result.error.code : "execution error";
    throw new Error(`${command} failed (${code}); inspect migration progress before retrying writes`);
  }

  const status = result.signal ? `signal ${result.signal}` : `exit ${result.status}`;
  const decode = bytes => bytes ? new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim() : "";
  let stdout, stderr;
  try {
    stdout = decode(result.stdout);
    stderr = decode(result.stderr);
  } catch {
    // Never replace malformed bytes inside an apparently successful receipt.
    // Nonzero exits retain their safe diagnostic without decoding raw output.
    if (result.status !== 0) throw new Error(`${command} failed (${status}); inspect migration progress before retrying writes`);
    throw new Error(`${command} returned invalid UTF-8 output; inspect migration progress before retrying writes`);
  }
  const parsed = parseJson(stdout) || parseJson(stderr);

  if (result.status !== 0 || parsed?.ok === false) {
    const response = parsed?.ok === false ? "; response reported ok=false" : "";
    throw new Error(`${command} failed (${status}${response}); inspect migration progress before retrying writes`);
  }

  if (!options.allowEmpty && !stdout) {
    throw new Error(`${command} returned empty output; inspect migration progress before retrying writes`);
  }

  return parsed || stdout;
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractTokenFromUrl(url, kind) {
  if (!url) return "";
  let reference;
  try { reference = new URL(String(url)); } catch { return ""; }
  const match = reference.pathname.match(kind === "base" ? /\/base\/([^/]+)/ : /\/sheets\/([^/]+)/);
  if (match) return decodeURIComponent(match[1]);
  const tokenKey = kind === "base" ? "base_token" : "spreadsheet_token";
  for (const parameter of reference.search.slice(1).split("&")) {
    const separator = parameter.indexOf("=");
    if (separator >= 0 && parameter.slice(0, separator) === tokenKey && parameter.slice(separator + 1)) {
      return decodeURIComponent(parameter.slice(separator + 1));
    }
  }
  return "";
}

function normalizeResourceReferences(args) {
  for (const [kind, urlKey, tokenKey] of [
    ["sheet", "sheet-url", "spreadsheet-token"], ["base", "base-url", "base-token"],
  ]) {
    const value = args[urlKey];
    if (!value) continue;
    let reference;
    try { reference = new URL(value); } catch { throw new Error(`Invalid --${urlKey}: expected an absolute HTTP(S) URL`); }
    if (!["http:", "https:"].includes(reference.protocol)) throw new Error(`Invalid --${urlKey}: expected an absolute HTTP(S) URL`);
    let token;
    try { token = extractTokenFromUrl(value, kind); } catch { throw new Error(`Invalid --${urlKey}: token encoding is malformed`); }
    if (args[tokenKey] && token && args[tokenKey] !== token) {
      throw new Error(`--${urlKey} conflicts with --${tokenKey}; provide references to the same resource`);
    }
    if (args[tokenKey] && !token) {
      throw new Error(`Cannot verify --${urlKey} against --${tokenKey}; provide only one resource reference`);
    }
    if (!args[tokenKey] && token) args[tokenKey] = token;
    if (kind === "base" && !args[tokenKey]) throw new Error("Unable to resolve --base-url; use a Base URL containing its token or provide --base-token alone");
  }
}

function sheetReferenceArgs(args) {
  return args["spreadsheet-token"] ? ["--spreadsheet-token", args["spreadsheet-token"]] : ["--url", args["sheet-url"]];
}

function extractQueryParam(url, key) {
  try {
    return new URL(url).searchParams.get(key) || "";
  } catch {
    return "";
  }
}

function colToNumber(col) {
  const text = String(col).trim().toUpperCase();
  let n;
  if (/^\d+$/.test(text)) n = Number(text);
  else {
    if (!/^[A-Z]+$/.test(text)) throw new Error(`Invalid column: ${col}`);
    n = 0;
    for (const ch of text) n = n * 26 + ch.charCodeAt(0) - 64;
  }
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`Invalid column: ${col}`);
  return n;
}

function numberToCol(n) {
  let value = Number(n);
  let out = "";
  while (value > 0) {
    const rem = (value - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    value = Math.floor((value - 1) / 26);
  }
  return out;
}

function parseRange(range) {
  const clean = range.includes("!") ? range.split("!").pop() : range;
  const match = clean.match(/^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!match) throw new Error(`Unsupported range: ${range}`);
  const result = { startCol: colToNumber(match[1]), startRow: Number(match[2]),
    endCol: colToNumber(match[3] || match[1]), endRow: Number(match[4] || match[2]) };
  if (![result.startRow, result.endRow].every(row => Number.isSafeInteger(row) && row > 0)
    || result.endCol < result.startCol || result.endRow < result.startRow) throw new Error(`Invalid source range: ${range}`);
  return result;
}

function sourceIndex(column, rangeInfo) {
  const n = colToNumber(column);
  const index = /^[A-Za-z]+$/.test(String(column).trim())
    ? n - rangeInfo.startCol
    : n - 1;
  if (index < 0 || index > rangeInfo.endCol - rangeInfo.startCol) throw new Error(`Column ${column} is outside the source range`);
  return index;
}

function sourceColumnLetter(index, rangeInfo) {
  return numberToCol(rangeInfo.startCol + index);
}

function headerColumnAnswer(answer, rangeInfo) {
  if (!/^[A-Za-z]+$/.test(answer)) return undefined;
  let column;
  try { column = colToNumber(answer); } catch { return undefined; }
  if (column < rangeInfo.startCol || column > rangeInfo.endCol) return undefined;
  return numberToCol(column);
}

function readFieldMap(raw) {
  let mapping;
  try { mapping = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error("Invalid --field-map JSON object"); }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) throw new Error("--field-map must be a JSON object");
  for (const [source, target] of Object.entries(mapping)) {
    if (!source.trim() || typeof target !== "string" || !target.trim()) {
      throw new Error("--field-map must map nonempty source names to nonempty strings");
    }
  }
  return mapping;
}

function validateForwardMapping(args, rangeInfo) {
  const mapping = readFieldMap(args["field-map"]);
  sourceIndex(args["attachment-col"], rangeInfo);
  if (args["record-id-col"]) sourceIndex(args["record-id-col"], rangeInfo);
  const targets = new Map();
  for (const [source, target] of Object.entries(mapping)) {
    sourceIndex(source, rangeInfo);
    if (target === args["base-attachment-field"]) throw new Error(`Field mapping cannot use the attachment field: ${target}`);
    if (targets.has(target)) throw new Error(`Field mapping conflict: ${targets.get(target)} and ${source} both target Base field ${target}`);
    targets.set(target, source);
  }
  const title = args["title-field"];
  if (title && (typeof title !== "string" || !title.trim())) throw new Error("--title-field must be a nonempty string");
  if (!args["record-id-col"] && title && title === args["base-attachment-field"]) {
    throw new Error(`Title field cannot use the attachment field: ${title}`);
  }
  return mapping;
}

function targetSheetColumn(value) {
  if (typeof value !== "string" || !/^[A-Za-z]+$/.test(value.trim())) throw new Error(`Invalid target Sheet column: ${value}`);
  const column = value.trim().toUpperCase();
  colToNumber(column);
  return column;
}

function validateReverseMapping(args) {
  const mapping = readFieldMap(args["field-map"]);
  const attachment = targetSheetColumn(args["sheet-attachment-col"]);
  const targets = new Map([[attachment, "attachment list"]]);
  const normalized = Object.create(null);
  for (const [source, target] of Object.entries(mapping)) {
    const column = targetSheetColumn(target);
    if (targets.has(column)) throw new Error(`Field mapping conflict: ${targets.get(column)} and ${source} both target Sheet column ${column}`);
    targets.set(column, source);
    normalized[source] = column;
  }
  const row = String(args["sheet-start-row"] || "2").trim();
  if (!/^\d+$/.test(row) || !Number.isSafeInteger(Number(row)) || Number(row) < 1) throw new Error(`Invalid Sheet starting row: ${row}`);
  args["sheet-attachment-col"] = attachment;
  args["field-map"] = JSON.stringify(normalized);
  return normalized;
}

function sheetCellValue(cell, numericContext) {
  if (cell.value != null) {
    validateMappedNumbers(cell.value, numericContext);
    return cell.value;
  }
  if (Array.isArray(cell.rich_text)) return cell.rich_text.map(part => {
    const text = part.text || "";
    validateMappedNumbers(text, numericContext, false);
    return text;
  }).join("");
  return null;
}

// Validate only values used by an actual output conversion, before building
// the executable plan. Do not stringify Infinity to null or round identifiers.
// Objects are ignored when String(value) would only print [object Object].
function validateMappedNumbers(value, context, includeObjects = true) {
  if (!context) return;
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new Error(`Cannot migrate non-finite source numbers at ${context}; no migration writes were performed.`);
      if (Number.isInteger(item) && !Number.isSafeInteger(item)) throw new Error(`Unsafe integer source value at ${context}; store long identifiers as source text before migrating. No migration writes were performed.`);
    } else if (Array.isArray(item)) {
      for (const child of item) pending.push(child);
    } else if (includeObjects && item !== null && typeof item === "object") {
      for (const child of Object.values(item)) pending.push(child);
    }
  }
}

function incompleteSheetRead(value) {
  if (!value || typeof value !== "object") return false;
  if (["has_more", "truncated", "is_truncated"].some(key => value[key] === true) || value.complete === false) return true;
  return ["data", "ranges", "sheets"].some(key => Array.isArray(value[key])
    ? value[key].some(incompleteSheetRead) : incompleteSheetRead(value[key]));
}

// Only accept the current, coordinate-bearing cells-get contract. Guessing a
// 2D array somewhere in the response can treat metadata as data or move rows.
function findValues(payload, requested, { allowClipped = false } = {}) {
  const bad = detail => { throw new Error(`Malformed or incomplete Sheets coordinates: ${detail}. Narrow the range and retry.`); };
  if (incompleteSheetRead(payload)) throw new Error("Incomplete Sheets read (truncated result). Narrow --range or --header-range before retrying.");
  const data = payload?.data;
  if (payload?.ok === false || !Array.isArray(data?.ranges) || data.ranges.length !== 1) bad("expected one data.ranges entry");
  const area = data.ranges[0];
  if (!area || typeof area.actual_range !== "string") bad("missing actual_range");
  let actual;
  try { actual = parseRange(area.actual_range); } catch { bad("invalid actual_range"); }
  if (actual.startRow < requested.startRow || actual.endRow > requested.endRow || actual.startCol < requested.startCol || actual.endCol > requested.endCol) bad("actual_range is outside the request");
  if (!allowClipped && Object.keys(requested).some(key => actual[key] !== requested[key])) bad("actual_range does not cover the request");
  const { row_indices: rows, col_indices: columns, cells } = area;
  if (!Array.isArray(rows) || !Array.isArray(columns) || !Array.isArray(cells)
    || rows.length !== actual.endRow - actual.startRow + 1 || cells.length !== rows.length
    || columns.length !== actual.endCol - actual.startCol + 1) bad("missing rows or columns");
  if (new Set(rows).size !== rows.length || rows.some(row => !Number.isSafeInteger(row) || row < actual.startRow || row > actual.endRow)) bad("invalid or duplicate row coordinate");
  const colNumbers = columns.map(column => {
    if (typeof column !== "string" || !/^[A-Za-z]+$/.test(column)) bad("invalid column coordinate");
    try { return colToNumber(column); } catch { bad("invalid column coordinate"); }
  });
  if (new Set(colNumbers).size !== columns.length || colNumbers.some(col => col < actual.startCol || col > actual.endCol)) bad("invalid or duplicate column coordinate");
  return cells.map((row, index) => {
    if (!Array.isArray(row) || row.length !== columns.length) bad("ragged cells matrix");
    const aligned = [];
    row.forEach((cell, colIndex) => {
      if (!cell || typeof cell !== "object" || Array.isArray(cell)) bad("expected cell objects");
      aligned[colNumbers[colIndex] - requested.startCol] = cell;
    });
    // Fill clipped header columns explicitly so the displayed column stays true.
    for (let col = 0; col <= actual.endCol - requested.startCol; col += 1) aligned[col] ||= {};
    return { rowNumber: rows[index], cells: aligned };
  }).sort((a, b) => a.rowNumber - b.rowNumber);
}

function sheetRangeRequest(args, range) {
  const rangeInfo = parseRange(range);
  if (range.includes("!")) {
    const qualifier = range.slice(0, range.lastIndexOf("!"));
    if (qualifier !== args["sheet-id"]) throw new Error(`Sheet qualifier conflicts with --sheet-id: ${qualifier}`);
  }
  const plainRange = `${numberToCol(rangeInfo.startCol)}${rangeInfo.startRow}`
    + (rangeInfo.endCol === rangeInfo.startCol && rangeInfo.endRow === rangeInfo.startRow ? "" : `:${numberToCol(rangeInfo.endCol)}${rangeInfo.endRow}`);
  return { rangeInfo, plainRange };
}

function readSheetRows(args, range, options) {
  const { rangeInfo, plainRange } = sheetRangeRequest(args, range);
  const output = runLark([
    "sheets", "+cells-get", "--as", args.identity, "--sheet-id", args["sheet-id"],
    "--range", plainRange, "--include", "value", "--skip-hidden=false",
    ...sheetReferenceArgs(args),
  ]);
  return findValues(output, rangeInfo, options);
}

function collectObjects(payload, predicate) {
  const out = [];
  const seen = new Set();
  function visit(value) {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== "object") return;
    if (predicate(value)) {
      const key = JSON.stringify(value);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(value);
      }
    }
    Object.values(value).forEach(visit);
  }
  visit(payload);
  return out;
}

function extractSheets(info) {
  return collectObjects(info, (item) => item.sheet_id || item.sheetId).map((item) => ({
    id: item.sheet_id || item.sheetId,
    title: item.title || item.name || item.sheet_name || item.sheetName || item.sheet_id || item.sheetId,
    rowCount: item.row_count || item.rowCount || item.grid_properties?.row_count || item.gridProperties?.rowCount,
    columnCount: item.column_count || item.columnCount || item.grid_properties?.column_count || item.gridProperties?.columnCount,
  }));
}

function listBaseTables(args) {
  const tables = [], seen = new Set();
  let total;
  const bad = detail => { throw new Error(`Invalid or incomplete Base table list: ${detail}; no migration writes were performed`); };
  while (true) {
    const output = runLark(["base", "+table-list", "--as", args.identity,
      "--base-token", args["base-token"], "--offset", String(tables.length), "--limit", "100"]);
    const data = output?.data ?? output;
    if (!data || !Array.isArray(data.tables) || !Number.isSafeInteger(data.total) || data.total < 0) bad("expected tables and total");
    if (data.truncated === true || data.is_truncated === true || data.complete === false) bad("truncated response");
    if (total === undefined) total = data.total;
    if (total !== data.total || tables.length + data.tables.length > total) bad("table total changed or does not match the page");
    if (typeof data.has_more === "boolean" && data.has_more !== (tables.length + data.tables.length < total)) bad("pagination disagrees with total");
    if (!data.tables.length && tables.length < total) bad("empty unfinished page");
    for (const table of data.tables) {
      if (!table || typeof table !== "object" || Array.isArray(table)) bad("invalid table object");
      const ids = [table.id, table.table_id, table.tableId].filter(value => value !== undefined);
      if (!ids.length || ids.some(id => typeof id !== "string" || !id.trim()) || new Set(ids).size !== 1) bad("missing or conflicting table ID");
      const id = ids[0], name = table.name ?? table.table_name ?? table.tableName ?? id;
      if (typeof name !== "string" || !name.trim()) bad("invalid table name");
      if (seen.has(id)) bad("duplicate table ID across pages");
      seen.add(id);tables.push({ id, name });
    }
    if (tables.length === total) return tables;
  }
}

function defaultBaseTableIndex(tables, url) {
  const id = extractQueryParam(url, "table");
  if (!id) return 0;
  const index = tables.findIndex(table => table.id === id);
  if (index < 0) throw new Error("The Base URL table is absent from the complete table list; review the URL and access before choosing a table. No migration writes were performed.");
  return index;
}

// The current CLI returns one page plus total, despite the "all fields" label.
function listBaseFields(args) {
  const fields = [], seen = new Set();
  let total;
  while (true) {
    const output = runLark(["base", "+field-list", "--as", args.identity,
      "--base-token", args["base-token"], "--table-id", args["table-id"],
      "--offset", String(fields.length), "--limit", "300"]);
    const data = output?.data;
    const bad = detail => { throw new Error(`Invalid or incomplete Base field metadata: ${detail}`); };
    if (output?.ok === false || !data || !Array.isArray(data.fields)
      || !Number.isSafeInteger(data.total) || data.total < 0) bad("expected data.fields and total");
    if (data.truncated === true || data.is_truncated === true || data.complete === false) bad("truncated response");
    if (total === undefined) total = data.total;
    if (total !== data.total || fields.length + data.fields.length > total) bad("field total changed or does not match the page");
    if (typeof data.has_more === "boolean" && data.has_more !== (fields.length + data.fields.length < total)) bad("pagination disagrees with total");
    if (!data.fields.length && fields.length < total) bad("empty unfinished page");
    for (const field of data.fields) {
      if (!field || typeof field !== "object" || Array.isArray(field)) bad("invalid field object");
      const id = field.id || field.field_id, name = field.name || field.field_name;
      if (![id, name, field.type].every(value => typeof value === "string" && value.trim())) bad("missing field ID, name or type");
      if ((field.id && field.field_id && field.id !== field.field_id) || (field.name && field.field_name && field.name !== field.field_name)) bad("conflicting field identifiers");
      if (seen.has(id)) bad("duplicate field ID across pages");
      seen.add(id);fields.push({ id, name, type: field.type.trim().toLowerCase() });
    }
    if (fields.length === total) return fields;
  }
}

function resolveForwardFields(args, mapping) {
  const fields = listBaseFields(args), index = new Map();
  for (const field of fields) for (const ref of new Set([field.id, field.name])) {
    if (!index.has(ref)) index.set(ref, new Map());
    index.get(ref).set(field.id, field);
  }
  const resolve = ref => {
    const matches = index.get(ref);
    if (!matches?.size) throw new Error(`Base field not found: ${ref}`);
    if (matches.size !== 1) throw new Error(`Ambiguous Base field reference: ${ref}; use a unique field reference`);
    const field = [...matches.values()][0];
    if (index.get(field.id).size !== 1) throw new Error(`Ambiguous Base field ID: ${field.id}`);
    return field;
  };
  const attachment = resolve(args["base-attachment-field"]);
  if (attachment.type !== "attachment") throw new Error(`Base attachment field must have type attachment: ${attachment.name}`);
  const normalized = Object.create(null), occupied = new Map(), bindings = Object.create(null);
  for (const [source, ref] of Object.entries(mapping)) {
    const field = resolve(ref);
    if (field.id === attachment.id || occupied.has(field.id)) throw new Error(`Base field mapping conflict: ${ref} resolves to an occupied field ${field.id}`);
    if (!args["record-id-col"] && !isWritableBaseField(field)) throw new Error(`Base field is not writable: ${field.name} (${field.type})`);
    occupied.set(field.id, source);normalized[source] = field.id;
    bindings[source] = { id: field.id, type: field.type };
  }
  let title;
  if (!args["record-id-col"] && args["title-field"]) {
    title = resolve(args["title-field"]);
    if (title.id === attachment.id) throw new Error("Base title field conflicts with the attachment field");
    if (title.type !== "text") throw new Error(`Base fallback title field must have type text: ${title.name}`);
  }
  args.resolvedAttachmentField = attachment.id;
  args.resolvedTitleField = title?.id;
  args.baseFieldBindings = { attachment: { id: attachment.id, type: attachment.type }, fields: bindings,
    title: title ? { id: title.id, type: title.type } : null };
  return normalized;
}

function isWritableBaseField(field) {
  const type = String(field.type).trim().toLowerCase();
  return !type.includes("attachment") && ![
    "created_at", "updated_at", "created_by", "updated_by", "auto_number", "formula", "lookup", "not_support",
  ].includes(type);
}

function extractAttachments(value, { richText, label = "selected attachment cell", sheet = false } = {}) {
  const found = [];
  const seen = new Map();
  const tokenKeys = new Set(["file_token", "fileToken", "token", "fileTokenId", "attachment_token"]);
  const nameKeys = new Set(["name", "file_name", "fileName", "title", "text", "attachment_name"]);
  const wrappers = new Set(["attachments", "attachment", "files", "file", "items", "data", "value", "rich_text", "content"]);
  const bareToken = text => /^[A-Za-z][A-Za-z0-9_-]{20,}$/.test(text);
  const fail = detail => { throw new Error(`Invalid attachment data at ${label}: ${detail}; no migration writes were performed`); };
  let displayText = false;

  function add(token, name, size) {
    const existing = seen.get(token);
    if (existing) {
      if (size !== undefined) {
        if (existing.size !== undefined && existing.size !== size) fail("attachment size declarations disagree");
        existing.size = size;
      }
      return 1;
    }
    const fullName = name || `${token}.pdf`;
    const attachment = { token, name: sanitizeName(fullName) };
    const localName = localAttachmentName(fullName);
    if (localName !== attachment.name) attachment.localName = localName;
    if (size !== undefined) attachment.size = size;
    seen.set(token, attachment);
    found.push(attachment);
    return 1;
  }

  function visit(node, { listItem = false, display = false } = {}) {
    if (node == null || (typeof node === "string" && !node.trim())) {
      if (listItem) fail("an attachment list contains an empty entry");
      return 0;
    }
    if (typeof node === "string") {
      const text = node.trim();
      if (bareToken(text)) return add(text);
      if (display) { displayText = true; return 0; }
      fail("nonempty text does not identify a downloadable attachment");
    }
    if (Array.isArray(node)) {
      return node.reduce((count, item) => count + visit(item, { listItem: true }), 0);
    }
    if (typeof node === "object") {
      const tokens = [...tokenKeys].filter(key => Object.hasOwn(node, key)).map(key => node[key]);
      if (tokens.length) {
        if (tokens.some(token => typeof token !== "string" || !token.trim() || token !== token.trim() || /[\u0000-\u001f\u007f]/.test(token))) fail("attachment token must be a nonempty string");
        if (new Set(tokens).size !== 1) fail("attachment token aliases disagree");
        const name = node.attachment_name || node.name || node.file_name || node.fileName || node.title || node.text;
        if (name && (typeof name !== "string" || name.includes("\0"))) fail("attachment filename is not usable");
        const size = Object.hasOwn(node, "size") && node.size != null ? node.size : undefined;
        if (size !== undefined && (!Number.isSafeInteger(size) || size < 0)) fail("attachment size must be a nonnegative safe integer");
        return add(tokens[0], name, size);
      }
      // Sheets can return display-only text beside typed file segments. It
      // cannot establish an empty attachment cell on its own.
      if (sheet && ["text", "link"].includes(node.type) && typeof node.text === "string"
        && !["attachment_name", "file_name", "fileName", "name"].some(key => Object.hasOwn(node, key))) {
        if (node.text.trim()) displayText = true;
        return 0;
      }
      let count = 0;
      for (const [key, child] of Object.entries(node)) {
        if (nameKeys.has(key)) continue;
        if (wrappers.has(key) || (child && typeof child === "object")) count += visit(child);
      }
      if (count) return count;
      if (Object.keys(node).length && Object.keys(node).every(key => wrappers.has(key))) return 0;
      fail("an attachment object has no recognizable token");
    }
    fail("unsupported attachment value");
  }

  visit(value, { display: sheet });
  visit(richText);
  if (!found.length && displayText) fail("display text has no corresponding attachment token");
  return found;
}

function sanitizeName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, "_").slice(0, 180);
}

// Keep the historical plan/receipt name unchanged. Only physical filenames
// need a byte budget, including macOS's decomposed Unicode representation.
function localAttachmentName(name) {
  const original = String(name).replace(/[\\/:*?"<>|]/g, "_");
  let safe = Array.from(original, character => {
    const code = character.codePointAt(0);
    return code < 0x20 || (code >= 0xD800 && code <= 0xDFFF) ? "_" : character;
  }).join("").replace(/[ .]+$/g, "") || "attachment";
  // Upload staging uses this name without a row prefix. Windows reserves
  // device basenames even with an extension; trailing dots/spaces are also
  // unsafe. Keep the historical receipt name separate from the physical name.
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(safe.split(".")[0].trim())) safe = `_${safe}`;
  const bytes = text => Math.max(Buffer.byteLength(text), Buffer.byteLength(text.normalize("NFD")));
  if (safe === original && bytes(safe) <= 180) return safe;
  const extension = path.extname(safe);
  const keptExtension = bytes(extension) <= 20 ? extension : "";
  const suffix = `--${crypto.createHash("sha256").update(original).digest("hex").slice(0, 12)}${keptExtension}`;
  const stem = keptExtension ? safe.slice(0, -keptExtension.length) : safe;
  let shortened = "";
  for (const character of stem) {
    if (bytes(shortened + character + suffix) > 180) break;
    shortened += character;
  }
  return shortened + suffix;
}

function renderTemplate(template, rowNumber) {
  return template.replace(/\{\{\s*row\s*\}\}/g, String(rowNumber));
}

function buildRows(values, args, rangeInfo, fieldMap) {
  const attachmentIndex = sourceIndex(args["attachment-col"], rangeInfo);
  const recordIdIndex = args["record-id-col"] ? sourceIndex(args["record-id-col"], rangeInfo) : null;
  const createsRecords = recordIdIndex === null;
  const mappedFields = Object.values(fieldMap);
  const titleField = args.resolvedTitleField;
  const fields = [...mappedFields];
  if (createsRecords && titleField && !fields.includes(titleField)) fields.push(titleField);
  if (createsRecords && fields.length === 0) {
    throw new Error("Creating Base records requires --field-map and/or --title-field. Use --record-id-col for existing records.");
  }

  return values.map(({ cells: row, rowNumber }) => {
    const attachmentCell = row[attachmentIndex];
    const attachments = extractAttachments(attachmentCell.value, {
      richText: attachmentCell.rich_text, sheet: true, label: `Sheet ${sourceColumnLetter(attachmentIndex, rangeInfo)}${rowNumber}`,
    });
    const cells = Object.create(null);
    for (const [srcCol, baseField] of Object.entries(fieldMap)) {
      const source = sourceIndex(srcCol, rangeInfo);
      const context = createsRecords && attachments.length ? `Sheet ${sourceColumnLetter(source, rangeInfo)}${rowNumber}` : undefined;
      cells[baseField] = normalizeCell(sheetCellValue(row[source], context));
    }
    if (createsRecords && titleField && cells[titleField] == null) {
      cells[titleField] = renderTemplate(args["title-template"] || "发票 {{row}}", rowNumber);
    }
    const rawRecordId = recordIdIndex == null ? null : sheetCellValue(row[recordIdIndex]);
    // Validate every actionable row while building the plan, before taking a
    // checkpoint lock or uploading any earlier row. Identifiers are text, not
    // arbitrary cell values coerced into an accidental destination.
    if (!createsRecords && attachments.length && (typeof rawRecordId !== "string" || !rawRecordId.trim())) {
      throw new Error(`Row ${rowNumber} has attachments but no record_id string; no migration writes were performed`);
    }
    return {
      rowNumber,
      cells,
      attachments,
      recordId: typeof rawRecordId === "string" ? rawRecordId.trim() : null,
    };
  });
}

function normalizeCell(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  return JSON.stringify(value);
}

function valueToSheetText(value, numericContext) {
  if (value == null || value === "") return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    validateMappedNumbers(value, numericContext);
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => valueToSheetText(item, numericContext)).filter((item) => item !== "").join(", ");
  }
  if (typeof value === "object") {
    if (Object.hasOwn(value, "text") && value.text != null && value.text !== "") {
      validateMappedNumbers(value.text, numericContext, false);
      return String(value.text);
    }
    if (Object.hasOwn(value, "name") && value.name != null && value.name !== "") {
      validateMappedNumbers(value.name, numericContext, false);
      return String(value.name);
    }
    if (Object.hasOwn(value, "value")) return valueToSheetText(value.value, numericContext);
    validateMappedNumbers(value, numericContext);
    return JSON.stringify(value);
  }
  return String(value);
}

function createRecord(row, args) {
  if (args["record-id-col"]) {
    if (!row.recordId) throw new Error(`Row ${row.rowNumber} has attachments but no record_id`);
    return { recordId: row.recordId };
  }

  const body = {
    create_records: [row.cells || {}],
  };
  const output = runLark([
    "base",
    "+record-batch-create",
    "--as",
    args.identity,
    "--base-token",
    args["base-token"],
    "--table-id",
    args["table-id"],
    "--json",
    JSON.stringify(body),
  ], { allowEmpty: true });
  // Even an empty zero-exit reply follows creation receipt validation: the
  // command already ran, so absence of an ID must persist the same retry hold.
  let ids;
  try { ids = extractRecordIds(output); }
  catch (error) {
    // The create command already ran. Do not turn an unusable receipt into
    // either an attachment destination or permission to create again.
    error.creationOutcomeUnknown = true;
    throw error;
  }
  const data = output?.data && !Array.isArray(output.data) ? output.data : output;
  const ignored = data?.ignored_fields;
  const creationIssue = ignored == null || (Array.isArray(ignored) && ignored.length === 0)
    ? undefined
    : `${Array.isArray(ignored) ? "Ignored fields" : "Invalid ignored_fields result"}: ${JSON.stringify(ignored)}`;
  return { recordId: ids[0], creationIssue };
}

function requireCompleteCreation(rowState, rowNumber, stateFile) {
  if (Object.hasOwn(rowState, "creationIssue")) {
    throw new Error(`Row ${rowNumber}, existing Base record ${rowState.recordId}: ${rowState.creationIssue}. Review this partial record and the retained checkpoint before continuing: ${stateFile}`);
  }
}

function extractRecordIds(output) {
  const candidates = [];
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const fail = detail => { throw new Error(`Invalid creation result: ${detail}`); };
  const rows = value => {
    if (!Array.isArray(value)) fail("record collection is not an array");
    return value.map(record => object(record) && Object.hasOwn(record, "record_id") ? record.record_id : undefined);
  };
  const collect = value => {
    if (Array.isArray(value)) { candidates.push(rows(value)); return; }
    if (!object(value)) return;
    if (Object.hasOwn(value, "record_id_list")) {
      if (!Array.isArray(value.record_id_list)) fail("record_id_list is not an array");
      candidates.push(value.record_id_list);
    }
    for (const key of ["records", "items"]) if (Object.hasOwn(value, key)) candidates.push(rows(value[key]));
    if (Object.hasOwn(value, "record_id")) candidates.push([value.record_id]);
  };
  collect(output);
  if (object(output)) collect(output.data);
  if (!candidates.length) fail("no explicit created-record identifier");
  for (const ids of candidates) {
    if (ids.length !== 1 || typeof ids[0] !== "string" || !ids[0].trim() || ids[0] !== ids[0].trim()
      || /[\u0000-\u001f\u007f]/.test(ids[0])) fail("expected exactly one nonempty record ID string");
    if (ids[0] !== candidates[0][0]) fail("created-record identifier locations disagree");
  }
  return candidates[0];
}

function defaultStateFile(args) {
  const key = [
    args["sheet-url"] || args["spreadsheet-token"],
    args["sheet-id"],
    args.range,
    args["base-token"],
    args["table-id"],
    args["base-attachment-field"],
  ].join("|");
  const digest = crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
  return path.resolve(".migration-state", `invoice-migration-${digest}.json`);
}

function defaultReverseStateFile(args) {
  const key = [
    "base-to-sheet",
    args["base-token"],
    args["table-id"],
    args["base-attachment-field"],
    args["sheet-url"] || args["spreadsheet-token"],
    args["sheet-id"],
    args["sheet-attachment-col"],
    args["sheet-start-row"],
  ].join("|");
  const digest = crypto.createHash("sha1").update(key).digest("hex").slice(0, 12);
  return path.resolve(".migration-state", `invoice-reverse-${digest}.json`);
}

function migrationScope(args) {
  const names = ["identity", "direction", "base-token", "table-id", "base-attachment-field", "sheet-id"];
  if (args.direction === "base-to-sheet") names.push("base-view-id", "sheet-start-row", "sheet-attachment-col");
  else names.push("range", "attachment-col", "record-id-col", "title-field", "title-template");
  return {
    parameters: Object.fromEntries(names.map(name => [name, args[name] || ""])),
    spreadsheet: args["spreadsheet-token"] || extractTokenFromUrl(args["sheet-url"], "sheet") || args["sheet-url"],
    fieldMap: args["field-map"] ? JSON.parse(args["field-map"]) : {},
    ...(args.direction === "base-to-sheet" ? {} : { baseFieldBindings: args.baseFieldBindings }),
    downloadRoot: args.direction === "base-to-sheet" ? path.resolve(args["download-dir"] || "base-attachments-export") : null,
    ...(args.baseQuery ? { baseQuery: args.baseQuery } : {}),
  };
}

// Size is validation metadata, not a change to the attachment identity. Keep
// existing checkpoints bound to their original token/name plan and compare
// explicit sizes with byte evidence before trusting any completed transfer.
function checkpointPlan(rows) {
  return rows.map(row => ({ ...row, attachments: row.attachments.map(({ token, name }) => ({ token, name })) }));
}

// External identifiers are data keys. Rebuild parsed JSON tables without a
// prototype so inherited methods cannot masquerade as receipts, and an own
// __proto__ entry remains ordinary enumerable data when saved again.
function resumeDictionary(value) {
  return Object.assign(Object.create(null), value);
}

function validateUploadedSizes(rows, state, stateFile) {
  for (const row of rows) {
    const uploaded = state.rows?.[String(row.rowNumber)]?.uploadedTokens || {};
    for (const attachment of row.attachments) {
      if (attachment.size === undefined || !Object.hasOwn(uploaded, attachment.token)) continue;
      const saved = uploaded[attachment.token];
      if (!Number.isSafeInteger(saved.size) || !/^[a-f0-9]{64}$/.test(saved.sha256 || "")) {
        throw new Error(`Cannot verify previously uploaded bytes for row ${row.rowNumber}, attachment ${attachment.name}. Review the target and retained checkpoint before continuing; no attachments were uploaded again: ${stateFile}`);
      }
      if (saved.size !== attachment.size) {
        throw new Error(`Confirmed upload size differs from the source at row ${row.rowNumber}, attachment ${attachment.name}. Review the target and retained checkpoint; no attachments were uploaded again: ${stateFile}`);
      }
    }
  }
}

function migrateRows(rows, args) {
  const stateFile = path.resolve(args["state-file"] || defaultStateFile(args));
  return withStateLock(stateFile, canonicalFile => migrateRowsLocked(rows, args, canonicalFile));
}

function migrateRowsLocked(rows, args, stateFile) {
  const plan = rows.filter(row => row.attachments.length).map(({ rowNumber, cells, attachments, recordId }) => ({ rowNumber, cells, attachments, recordId }));
  const state = prepareState(stateFile, migrationScope(args), checkpointPlan(plan));
  validateUploadedSizes(plan, state, stateFile);
  state.rows = resumeDictionary(state.rows);
  const tempRoot = path.resolve(args["temp-dir"] || fs.mkdtempSync(path.join(os.tmpdir(), "feishu-invoices-")));
  fs.mkdirSync(tempRoot, { recursive: true });

  console.log(`Resume state: ${stateFile}`);

  for (const row of rows) {
    if (!row.attachments.length) continue;
    const rowKey = String(row.rowNumber);
    const rowState = Object.hasOwn(state.rows, rowKey) ? state.rows[rowKey] : { uploadedTokens: {} };
    rowState.uploadedTokens = resumeDictionary(rowState.uploadedTokens);
    requireCompleteCreation(rowState, row.rowNumber, stateFile);

    if (rowState.complete) {
      console.log(`Row ${row.rowNumber}: already complete, skipping`);
      continue;
    }

    if (!rowState.recordId) {
      if (!args["record-id-col"]) {
        // The command may create remotely and then exit or lose its receipt.
        // Persist a retry hold before it can run, not after it returns.
        state.unconfirmedCreation = {
          rowNumber: row.rowNumber,
          reason: "Creation command is starting; no receipt has been durably saved",
          observedAt: new Date().toISOString(),
        };
        state.resume.version = 2;
        saveState(stateFile, state);
      }
      let creation;
      try { creation = createRecord(row, args); }
      catch (error) {
        if (error.creationOutcomeUnknown) {
          state.unconfirmedCreation = { rowNumber: row.rowNumber, reason: error.message, observedAt: new Date().toISOString() };
          // Old versions must also refuse this checkpoint rather than ignore
          // the hold and create another record after an unknown result.
          state.resume.version = 2;
          try { saveState(stateFile, state); }
          catch (failure) {
            throw new Error(`Could not save unconfirmed creation hold: ${failure.message}. ${error.message}. Stop and review Base row ${row.rowNumber} before any retry: ${stateFile}`);
          }
          throw new Error(`Base record creation is unconfirmed for row ${row.rowNumber}: ${error.message}. Review the target and retained checkpoint before continuing: ${stateFile}`);
        }
        throw error;
      }
      rowState.recordId = creation.recordId;
      if (creation.creationIssue !== undefined) rowState.creationIssue = creation.creationIssue;
      state.rows[rowKey] = rowState;
      delete state.unconfirmedCreation;
      state.resume.version = 1;
      saveState(stateFile, state);
      console.log(`Row ${row.rowNumber}: created record ${rowState.recordId}`);
      requireCompleteCreation(rowState, row.rowNumber, stateFile);
    } else {
      console.log(`Row ${row.rowNumber}: reusing record ${rowState.recordId}`);
    }
    row.recordId = rowState.recordId;

    for (let index = 0; index < row.attachments.length; index += 1) {
      const attachment = row.attachments[index];
      if (rowState.uploadedTokens[attachment.token]) {
        console.log(`Row ${row.rowNumber} attachment ${index + 1}/${row.attachments.length}: already uploaded, skipping`);
        continue;
      }
      const localFile = `${row.rowNumber}-${attachment.localName || attachment.name}`;
      const destination = path.join(tempRoot, localFile);
      const temporary = `.${localFile}.partial-${crypto.randomBytes(8).toString("hex")}`;
      const temporaryPath = path.join(tempRoot, temporary);
      const progress = `${index + 1}/${row.attachments.length}`;
      console.log(`Row ${row.rowNumber} attachment ${progress}: downloading ${attachment.name}`);
      let uploadDirectory;
      try {
        runLark([
          "docs",
          "+media-download",
          "--as",
          args.identity,
          "--token",
          attachment.token,
          "--output",
          `./${temporary}`,
          "--overwrite",
        ], { cwd: tempRoot });
        const downloaded = fileReceipt(temporaryPath, attachment.size);
        // Link from this process's unique download before publishing the shared
        // cache name, which another independent migration may replace.
        uploadDirectory = fs.mkdtempSync(path.join(tempRoot, ".upload-"));
        const trimmedName = (attachment.localName || attachment.name).trim();
        const sourceName = attachment.name.trim();
        // Preserve the established upload fallback for nameless/dot names,
        // even when their download/cache component was made portable above.
        const uploadName = !sourceName || sourceName === "." || sourceName === ".."
          ? `attachment-${index + 1}.pdf` : trimmedName;
        const uploadFile = path.join(uploadDirectory, uploadName);
        try { fs.linkSync(temporaryPath, uploadFile); }
        catch { fs.copyFileSync(temporaryPath, uploadFile, fs.constants.COPYFILE_EXCL); }
        fs.renameSync(temporaryPath, destination);
        console.log(`Row ${row.rowNumber} attachment ${progress}: uploading to record ${row.recordId}`);
        // The CLI appends to the cell. A failure or lost local receipt must
        // not grant permission to append the same source attachment again.
        state.unconfirmedAttachmentUpload = {
          rowNumber: row.rowNumber, recordId: row.recordId,
          sourceToken: attachment.token, name: attachment.name,
          fieldId: args.resolvedAttachmentField, ...downloaded,
          observedAt: new Date().toISOString(),
        };
        state.resume.version = 2;
        saveState(stateFile, state);
        runLark([
          "base",
          "+record-upload-attachment",
          "--as",
          args.identity,
          "--base-token",
          args["base-token"],
          "--table-id",
          args["table-id"],
          "--record-id",
          row.recordId,
          "--field-id",
          args.resolvedAttachmentField,
          "--file",
          `./${uploadName}`,
        ], { allowEmpty: true, cwd: uploadDirectory });
        rowState.uploadedTokens[attachment.token] = {
          name: attachment.name,
          ...downloaded,
          uploadedAt: new Date().toISOString(),
        };
        delete state.unconfirmedAttachmentUpload;
        state.resume.version = 1;
        saveState(stateFile, state);
      } finally {
        try {
          try { fs.unlinkSync(temporaryPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
        } finally {
          if (uploadDirectory) fs.rmSync(uploadDirectory, { recursive: true, force: true });
        }
      }
    }
    rowState.complete = true;
    saveState(stateFile, state);
  }
}

function recordListData(payload) {
  // Inline matrices also have a `data` key, but that key is the row array,
  // not an output envelope. Keep the adjacent fields/IDs/pagination metadata.
  const data = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data)
    ? payload.data : payload;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Invalid record-list response: expected a page object");
  }
  return data;
}

function extractBaseRows(payload, requestedFields, attachmentField) {
  const data = recordListData(payload);
  const rows = data.data ?? data.records ?? data.items;
  if (!Array.isArray(rows)) throw new Error("Invalid record-list response: missing record rows");
  if (data.ignored_fields != null && (!Array.isArray(data.ignored_fields) || data.ignored_fields.length)) {
    throw new Error("Incomplete record-list response: ignored_fields must be empty; no migration writes were performed");
  }
  const fields = data.fields;
  const recordIds = data?.record_id_list || [];
  if (data.record_id_list !== undefined && (!Array.isArray(data.record_id_list) || recordIds.length !== rows.length)) {
    throw new Error("Invalid record-list response: record IDs do not match the record rows");
  }
  const matrix = rows.some(Array.isArray) || (rows.length === 0 && Object.hasOwn(data, "data"));
  let projection, bindings = null;
  if (matrix || fields !== undefined || data.field_id_list !== undefined || data.field_type_list !== undefined) {
    if (!Array.isArray(fields) || fields.some(field => typeof field !== "string" || !field.trim())) {
      throw new Error("Invalid record-list response: matrix fields must be non-empty strings");
    }
    const ids = data.field_id_list;
    const types = data.field_type_list;
    for (const [label, values] of [["field_id_list", ids], ["field_type_list", types]]) {
      if (values !== undefined && (!Array.isArray(values) || values.length !== fields.length
        || values.some(value => typeof value !== "string" || !value.trim()))) {
        throw new Error(`Invalid record-list response: ${label} must match the field columns`);
      }
    }
    if (ids && new Set(ids).size !== ids.length) throw new Error("Invalid record-list response: duplicate field IDs");
    // Empty pages may omit their projected columns. They contribute no cells
    // and must not invent or replace bindings for earlier populated pages.
    if (rows.length) {
      projection = [...new Set(requestedFields)].map(reference => {
        const matches = fields.flatMap((name, index) => name === reference || ids?.[index] === reference ? [index] : []);
        if (matches.length !== 1) throw new Error(`Invalid record-list response: ${matches.length ? "ambiguous" : "missing"} requested field ${JSON.stringify(reference)}`);
        const index = matches[0];
        if (reference === attachmentField && types && types[index] !== "attachment") {
          throw new Error(`Invalid record-list response: attachment field ${JSON.stringify(reference)} is not an attachment column`);
        }
        return { reference, index, name: fields[index], id: ids?.[index] ?? null, type: types?.[index] ?? null };
      });
      bindings = projection.map(({ reference, name, id, type }) => ({ reference, name, id, type }));
    }
  }
  let records;

  if (matrix) {
    if (!Array.isArray(recordIds) || recordIds.length !== rows.length) {
      throw new Error("Invalid record-list response: matrix fields or record IDs are missing");
    }
    records = rows.map((row, index) => {
      if (!Array.isArray(row) || row.length !== fields.length) throw new Error(`Invalid record-list response: matrix row ${index + 1} does not match its field columns`);
      return { recordId: recordIds[index], cells: Object.fromEntries(projection.map(({ reference, index }) => [reference, row[index]])) };
    });
  } else {
    records = rows.map((record, index) => {
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error("Invalid record-list response: record must be an object");
      }
      const cells = Object.hasOwn(record, "fields") ? record.fields : Object.hasOwn(record, "cell_values") ? record.cell_values : record;
      if (!cells || typeof cells !== "object" || Array.isArray(cells)) throw new Error("Invalid record-list response: invalid record fields");
      const recordId = record.record_id || record.recordId || recordIds[index];
      if (recordIds[index] !== undefined && recordId !== recordIds[index]) throw new Error("Invalid record-list response: conflicting record IDs");
      return {
        recordId,
        cells: projection ? Object.fromEntries(projection.map(({ reference, name, id }) => {
          const keys = [...new Set([name, id].filter(value => value !== null))].filter(key => Object.hasOwn(cells, key));
          if (keys.length > 1 && JSON.stringify(cells[keys[0]]) !== JSON.stringify(cells[keys[1]])) {
            throw new Error(`Invalid record-list response: conflicting values for requested field ${JSON.stringify(reference)}`);
          }
          return [reference, keys.length ? cells[keys[0]] : null];
        })) : cells,
      };
    });
  }
  if (records.some(record => typeof record.recordId !== "string" || !record.recordId.trim()
    || !record.cells || typeof record.cells !== "object" || Array.isArray(record.cells))) {
    throw new Error("Invalid record-list response: missing record ID or invalid fields");
  }
  return { records, bindings };
}

function listBaseRows(args, fields) {
  const rows = [];
  const recordIds = new Set();
  let offset = 0;
  let revision;
  let columnBindings;
  while (true) {
    const command = [
      "base",
      "+record-list",
      "--as",
      args.identity,
      "--base-token",
      args["base-token"],
      "--table-id",
      args["table-id"],
      "--format",
      "json",
      "--limit",
      "200",
      "--offset",
      String(offset),
    ];
    if (args["base-view-id"]) command.push("--view-id", args["base-view-id"]);
    for (const name of ["base-filter-json", "base-sort-json"]) {
      if (Object.hasOwn(args, name)) command.push(`--${name.slice(5)}`, args[name]);
    }
    fields.forEach((field) => command.push("--field-id", field));

    const output = runLark(command);
    const data = recordListData(output);
    if (typeof data.has_more !== "boolean") {
      throw new Error("Invalid record-list response: missing has_more pagination metadata");
    }
    if (data.rev !== undefined && data.rev !== null) {
      const currentRevision = JSON.stringify(data.rev);
      if (revision !== undefined && revision !== currentRevision) {
        throw new Error("Base source revision changed between pages; rerun after the source is stable");
      }
      revision = currentRevision;
    }
    const { records: pageRows, bindings } = extractBaseRows(data, fields, args["base-attachment-field"]);
    if (pageRows.length) {
      const currentBindings = JSON.stringify(bindings);
      if (columnBindings !== undefined && columnBindings !== currentBindings) {
        throw new Error("Base source field bindings changed between pages; rerun after the source is stable");
      }
      columnBindings = currentBindings;
    }
    for (const row of pageRows) {
      if (recordIds.has(row.recordId)) throw new Error(`Duplicate Base record ID across pages: ${row.recordId}`);
      recordIds.add(row.recordId);
    }
    rows.push(...pageRows);
    if (!data.has_more) break;
    if (!pageRows.length) throw new Error("Base pagination returned no records while has_more is true");
    offset += pageRows.length;
  }
  return rows;
}

function buildReverseRows(baseRows, args, fieldMap) {
  const firstRow = Number(args["sheet-start-row"] || 2);
  if (baseRows.length && !Number.isSafeInteger(firstRow + baseRows.length - 1)) throw new Error("Sheet starting row exceeds safe row arithmetic");
  return baseRows.map((record, index) => {
    const sourceCell = field => Object.hasOwn(record.cells, field) ? record.cells[field] : null;
    const attachments = extractAttachments(sourceCell(args["base-attachment-field"]), {
      label: `Record ${record.recordId} field ${args["base-attachment-field"]}`,
    });
    const sheetCells = {};
    for (const [baseField, sheetCol] of Object.entries(fieldMap)) {
      sheetCells[sheetCol] = valueToSheetText(sourceCell(baseField), `Base record ${record.recordId}, field ${baseField}`);
    }
    sheetCells[args["sheet-attachment-col"]] = attachments.map((item) => item.name).join("\n");
    return {
      recordId: record.recordId,
      sheetRow: firstRow + index,
      attachments,
      sheetCells,
    };
  });
}

function writeSheetCell(args, col, rowNumber, value) {
  runLark([
    "sheets",
    "+cells-set",
    "--as",
    args.identity,
    "--sheet-id",
    args["sheet-id"],
    "--range",
    `${col}${rowNumber}`,
    "--cells",
    JSON.stringify([[{ value }]]),
    ...sheetReferenceArgs(args),
  ], { allowEmpty: true });
  const readback = readSheetRows(args, `${col}${rowNumber}`);
  const actual = sheetCellValue(readback[0].cells[0]) ?? "";
  if (actual !== value) throw new Error(`Sheet readback mismatch at ${col}${rowNumber}; this cell was not checkpointed. Review the target before retrying.`);
}

function reverseRecordDirectory(args, recordId) {
  const source = [args["base-token"], args["table-id"], args["base-attachment-field"], recordId];
  const identity = crypto.createHash("sha256").update(JSON.stringify(source)).digest("hex");
  // Preserve a recognizable label, but let the exact source identity determine
  // uniqueness even on case-insensitive or Unicode-normalizing filesystems.
  const label = recordId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "record";
  return `${label}--${identity}`;
}

function migrateReverseRows(rows, args) {
  const stateFile = path.resolve(args["state-file"] || defaultReverseStateFile(args));
  return withStateLock(stateFile, canonicalFile => migrateReverseRowsLocked(rows, args, canonicalFile));
}

function migrateReverseRowsLocked(rows, args, stateFile) {
  const downloadRoot = path.resolve(args["download-dir"] || path.join(process.cwd(), "base-attachments-export"));
  const state = prepareState(stateFile, migrationScope(args), checkpointPlan(rows));
  state.records = resumeDictionary(state.records);
  fs.mkdirSync(downloadRoot, { recursive: true });
  console.log(`Resume state: ${stateFile}`);
  console.log(`Attachment files: ${downloadRoot}`);
  const indexRecords = [];

  for (const row of rows) {
    const indexAttachments = [];
    const recordState = Object.hasOwn(state.records, row.recordId) ? state.records[row.recordId] : { downloadedTokens: {}, writtenCells: {} };
    recordState.downloadedTokens = resumeDictionary(recordState.downloadedTokens);
    recordState.writtenCells ||= {};
    const recordDir = path.join(downloadRoot, reverseRecordDirectory(args, row.recordId));
    const legacyName = sanitizeName(row.recordId);
    const legacyDir = legacyName && ![".", ".."].includes(legacyName.trim()) && !legacyName.includes("\0")
      ? path.join(downloadRoot, legacyName) : null;

    for (let index = 0; index < row.attachments.length; index += 1) {
      const attachment = row.attachments[index];
      const localFile = `${index + 1}-${attachment.localName || attachment.name}`;
      const destination = path.join(recordDir, localFile);
      const saved = recordState.downloadedTokens[attachment.token];
      if (downloadIsCurrent(saved, destination, attachment.size)) {
        console.log(`Record ${row.recordId} attachment ${index + 1}/${row.attachments.length}: already downloaded, skipping`);
        if (args["write-download-index"]) indexAttachments.push({ name: attachment.name, path: destination, size: saved.size, sha256: saved.sha256 });
        continue;
      }
      fs.mkdirSync(recordDir, { recursive: true });
      const temporary = `.${localFile}.partial-${crypto.randomBytes(8).toString("hex")}`;
      const temporaryPath = path.join(recordDir, temporary);
      let receipt;
      let reused = false;
      try {
        const historicalFile = `${index + 1}-${attachment.name}`;
        const legacy = [path.join(recordDir, historicalFile), legacyDir && path.join(legacyDir, historicalFile)]
          .find(file => file && downloadIsCurrent(saved, file, attachment.size));
        if (legacy) {
          console.log(`Record ${row.recordId} attachment ${index + 1}/${row.attachments.length}: copying verified legacy download ${attachment.name}`);
          fs.copyFileSync(legacy, temporaryPath, fs.constants.COPYFILE_EXCL);
          receipt = fileReceipt(temporaryPath, attachment.size);
          reused = receipt.size === saved.size && receipt.sha256 === saved.sha256;
          // An older process may replace the legacy path between validation
          // and copying. Only the verified copy can become the new receipt.
          if (!reused) { fs.unlinkSync(temporaryPath); receipt = undefined; }
        }
        if (!receipt) {
          console.log(`Record ${row.recordId} attachment ${index + 1}/${row.attachments.length}: downloading ${attachment.name}`);
          runLark([
            "base",
            "+record-download-attachment",
            "--as",
            args.identity,
            "--base-token",
            args["base-token"],
            "--table-id",
            args["table-id"],
            "--record-id",
            row.recordId,
            "--file-token",
            attachment.token,
            "--output",
            `./${temporary}`,
            "--overwrite",
          ], { cwd: recordDir });
          receipt = fileReceipt(temporaryPath, attachment.size);
        }
        fs.renameSync(temporaryPath, destination);
      } finally {
        try { fs.unlinkSync(temporaryPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
      }
      recordState.downloadedTokens[attachment.token] = {
        ...(reused ? saved : {}),
        name: attachment.name,
        path: destination,
        ...receipt,
        downloadedAt: reused && saved.downloadedAt ? saved.downloadedAt : new Date().toISOString(),
      };
      state.records[row.recordId] = recordState;
      saveState(stateFile, state);
      if (args["write-download-index"]) indexAttachments.push({ name: attachment.name, path: destination, ...receipt });
    }

    for (const [col, value] of Object.entries(row.sheetCells)) {
      if (recordState.writtenCells[col]) continue;
      console.log(`Record ${row.recordId}: writing ${col}${row.sheetRow}`);
      writeSheetCell(args, col, row.sheetRow, value);
      recordState.writtenCells[col] = { row: row.sheetRow, writtenAt: new Date().toISOString() };
      state.records[row.recordId] = recordState;
      saveState(stateFile, state);
    }
    recordState.complete = true;
    saveState(stateFile, state);
    if (args["write-download-index"]) indexRecords.push({ recordId: row.recordId, sheetRow: row.sheetRow, sheetCells: row.sheetCells, attachments: indexAttachments });
  }
  if (args["write-download-index"]) {
    try {
      const file = writeDownloadIndex(indexRecords, {
        downloadRoot,
        source: { base: args["base-token"], table: args["table-id"], attachmentField: args["base-attachment-field"], ...(args["base-view-id"] ? { view: args["base-view-id"] } : {}), ...(args.baseQuery || {}) },
        target: { spreadsheet: migrationScope(args).spreadsheet, sheet: args["sheet-id"], attachmentColumn: args["sheet-attachment-col"] },
        fieldMap: readFieldMap(args["field-map"]),
      });
      console.log(`Download index: ${file}`);
    } catch (error) {
      throw new Error(`Attachment downloads and Sheet writes completed, but the download index was not created: ${error.message}. The checkpoint was retained; retry the same command after correcting the local file or output problem.`);
    }
  }
}

function required(args, names) {
  for (const name of names) {
    if (!args[name]) throw new Error(`Missing --${name}`);
  }
}

async function interactiveSetup(args) {
  const prompter = createPrompter();
  try {
    if (!args["sheet-url"] && !args["spreadsheet-token"]) {
      args["sheet-url"] = await askText(prompter, "源 Sheet URL");
    }
    if (!args["base-url"] && !args["base-token"]) {
      args["base-url"] = await askText(prompter, "目标 Base URL");
    }
    normalizeResourceReferences(args);
    if (!args["base-token"]) throw new Error("无法从 Base URL 解析 base token，请改用 --base-token。");

    const sheetInfo = runLark([
      "sheets",
      "+workbook-info",
      "--as",
      args.identity,
      ...sheetReferenceArgs(args),
    ]);
    const sheets = extractSheets(sheetInfo);
    const urlSheetId = extractQueryParam(args["sheet-url"], "sheet");
    const defaultSheetIndex = Math.max(0, sheets.findIndex((sheet) => sheet.id === urlSheetId));
    const sheet = await askChoice(prompter, "选择源工作表", sheets.map((item) => ({
      label: item.title,
      detail: item.id,
      value: item,
    })), { defaultIndex: defaultSheetIndex });
    args["sheet-id"] = sheet.id;

    const headerRange = await askText(prompter, "表头范围", args["header-range"] || "A1:Z1");
    const headerRows = readSheetRows(args, headerRange, { allowClipped: true });
    const headerValues = headerRows.find(row => row.rowNumber === parseRange(headerRange).startRow)?.cells.map(cell => sheetCellValue(cell)) || [];
    const headerInfo = parseRange(headerRange);
    const sourceColumns = headerValues.map((value, index) => ({
      col: sourceColumnLetter(index, headerInfo),
      label: `${sourceColumnLetter(index, headerInfo)}: ${String(value || "(空表头)")}`,
      header: String(value || "").trim(),
    })).filter((item) => item.header);
    if (!sourceColumns.length) throw new Error("表头范围里没有读到任何表头。");

    const startRow = await askText(prompter, "数据开始行", String(headerInfo.startRow + 1));
    const endRowDefault = sheet.rowCount ? String(sheet.rowCount) : "";
    const endRow = await askText(prompter, "数据结束行", endRowDefault);
    if (!endRow) throw new Error("数据结束行不能为空。");
    console.log(`附件列也可直接输入 ${numberToCol(headerInfo.startCol)} 到 ${numberToCol(headerInfo.endCol)} 范围内的列字母，包括空表头列。`);
    args["attachment-col"] = await askChoice(prompter, "选择源附件列", sourceColumns.map((item) => ({
      label: item.label,
      value: item.col,
    })), { parseAnswer: answer => headerColumnAnswer(answer, headerInfo) });
    const selectedColumn = colToNumber(args["attachment-col"]);
    let startColumn = Math.min(colToNumber(sourceColumns[0].col), selectedColumn);
    let endColumn = Math.max(colToNumber(sourceColumns[sourceColumns.length - 1].col), selectedColumn);
    if (args["record-id-col"] && /^[A-Za-z]+$/.test(String(args["record-id-col"]).trim())) {
      const column = colToNumber(args["record-id-col"]);
      if (column < headerInfo.startCol || column > headerInfo.endCol) {
        throw new Error("Record ID column is outside the declared header range");
      }
      startColumn = Math.min(startColumn, column);
      endColumn = Math.max(endColumn, column);
    }
    args.range = `${numberToCol(startColumn)}${startRow}:${numberToCol(endColumn)}${endRow}`;
    if (args["record-id-col"]) sourceIndex(args["record-id-col"], parseRange(args.range));

    const tables = listBaseTables(args);
    const defaultTableIndex = defaultBaseTableIndex(tables, args["base-url"]);
    const table = await askChoice(prompter, "选择目标 Base 数据表", tables.map((item) => ({
      label: item.name,
      detail: item.id,
      value: item,
    })), { defaultIndex: defaultTableIndex });
    args["table-id"] = table.id;

    const fields = listBaseFields(args);
    const attachmentFields = fields.filter((field) => String(field.type).toLowerCase().includes("attachment"));
    const attachmentChoices = attachmentFields.map((field) => ({
      label: field.name,
      detail: field.type || field.id,
      value: field.name,
    }));
    args["base-attachment-field"] = await askChoice(prompter, "选择目标附件字段", attachmentChoices);

    if (args["record-id-col"]) {
      console.log("\n已指定现有记录 ID 列：仅向对应记录追加附件，不写入普通字段或兜底标题。");
    } else {
      const normalSourceColumns = sourceColumns.filter((item) => item.col !== args["attachment-col"]);
      const writableFields = fields.filter(field => isWritableBaseField(field) && field.name !== args["base-attachment-field"]);
      const fieldMap = Object.create(null);
      console.log("\n字段映射：每个目标字段只分配一次；直接回车跳过。");
      for (const source of normalSourceColumns) {
        const available = writableFields.filter(field => !Object.values(fieldMap).includes(field.name));
        const autoIndex = available.findIndex((field) => field.name === source.header);
        const choices = [
          { label: "跳过", value: "" },
          ...available.map((field) => ({
            label: field.name,
            detail: field.type || field.id,
            value: field.name,
          })),
        ];
        const selected = await askChoice(prompter, `源列 ${source.label}`, choices, {
          defaultIndex: autoIndex >= 0 ? autoIndex + 1 : 0,
        });
        if (selected) fieldMap[source.col] = selected;
      }
      args["field-map"] = JSON.stringify(fieldMap);

      const textLikeFields = writableFields.filter((field) => {
        const type = String(field.type).toLowerCase();
        return !type || type.includes("text");
      });
      const titleChoices = [
        { label: "不使用标题字段", value: "" },
        ...textLikeFields.map((field) => ({ label: field.name, detail: field.type || field.id, value: field.name })),
      ];
      args["title-field"] = await askChoice(prompter, "选择兜底标题字段", titleChoices);

      if (!Object.keys(fieldMap).length && !args["title-field"]) {
        throw new Error("至少需要映射一个普通字段，或选择一个兜底标题字段来创建 Base 记录。");
      }
    }

    if (!args["dry-run"]) {
      args["dry-run"] = !args.yes && !(await askYesNo(prompter, "现在直接执行真实迁移吗？默认只预览", false));
    }
    return args;
  } finally {
    prompter.close();
  }
}

async function reverseInteractiveSetup(args) {
  const prompter = createPrompter();
  try {
    if (!args["base-url"] && !args["base-token"]) {
      args["base-url"] = await askText(prompter, "源 Base URL");
    }
    if (!args["sheet-url"] && !args["spreadsheet-token"]) {
      args["sheet-url"] = await askText(prompter, "目标 Sheet URL");
    }
    normalizeResourceReferences(args);
    if (!args["base-token"]) throw new Error("无法从 Base URL 解析 base token，请改用 --base-token。");

    const tables = listBaseTables(args);
    const defaultTableIndex = defaultBaseTableIndex(tables, args["base-url"]);
    const table = await askChoice(prompter, "选择源 Base 数据表", tables.map((item) => ({
      label: item.name,
      detail: item.id,
      value: item,
    })), { defaultIndex: defaultTableIndex });
    args["table-id"] = table.id;

    const fields = listBaseFields(args);
    const attachmentFields = fields.filter((field) => String(field.type).toLowerCase().includes("attachment"));
    args["base-attachment-field"] = await askChoice(prompter, "选择源附件字段", attachmentFields.map((field) => ({
      label: field.name,
      detail: field.type || field.id,
      value: field.name,
    })));

    const sheetInfo = runLark([
      "sheets",
      "+workbook-info",
      "--as",
      args.identity,
      ...sheetReferenceArgs(args),
    ]);
    const sheets = extractSheets(sheetInfo);
    const urlSheetId = extractQueryParam(args["sheet-url"], "sheet");
    const defaultSheetIndex = Math.max(0, sheets.findIndex((sheet) => sheet.id === urlSheetId));
    const sheet = await askChoice(prompter, "选择目标工作表", sheets.map((item) => ({
      label: item.title,
      detail: item.id,
      value: item,
    })), { defaultIndex: defaultSheetIndex });
    args["sheet-id"] = sheet.id;

    const headerRange = await askText(prompter, "目标表头范围", args["header-range"] || "A1:Z1");
    const headerRows = readSheetRows(args, headerRange, { allowClipped: true });
    const headerValues = headerRows.find(row => row.rowNumber === parseRange(headerRange).startRow)?.cells.map(cell => sheetCellValue(cell)) || [];
    const headerInfo = parseRange(headerRange);
    const sheetColumns = headerValues.map((value, index) => ({
      col: sourceColumnLetter(index, headerInfo),
      label: `${sourceColumnLetter(index, headerInfo)}: ${String(value || "(空表头)")}`,
      header: String(value || "").trim(),
    })).filter((item) => item.header);
    if (!sheetColumns.length) throw new Error("目标表头范围里没有读到任何表头。");

    args["sheet-start-row"] = await askText(prompter, "目标数据开始行", args["sheet-start-row"] || "2");
    console.log(`附件清单列也可直接输入 ${numberToCol(headerInfo.startCol)} 到 ${numberToCol(headerInfo.endCol)} 范围内的列字母，包括空表头列。`);
    args["sheet-attachment-col"] = await askChoice(prompter, "选择目标附件清单列", sheetColumns.map((item) => ({
      label: item.label,
      value: item.col,
    })), { parseAnswer: answer => headerColumnAnswer(answer, headerInfo) });

    const normalFields = fields.filter((field) => field.name !== args["base-attachment-field"]);
    const fieldMap = Object.create(null);
    console.log("\n字段映射：每个目标列只分配一次，附件清单列已保留；直接回车跳过。");
    for (const field of normalFields) {
      const available = sheetColumns.filter(column => column.col !== args["sheet-attachment-col"] && !Object.values(fieldMap).includes(column.col));
      const autoIndex = available.findIndex((column) => column.header === field.name);
      const choices = [
        { label: "跳过", value: "" },
        ...available.map((column) => ({ label: column.label, value: column.col })),
      ];
      const selected = await askChoice(prompter, `Base 字段 ${field.name}`, choices, {
        defaultIndex: autoIndex >= 0 ? autoIndex + 1 : 0,
      });
      if (selected) fieldMap[field.name] = selected;
    }
    args["field-map"] = JSON.stringify(fieldMap);

    if (!args["dry-run"]) {
      args["dry-run"] = !args.yes && !(await askYesNo(prompter, "现在直接执行真实反向迁移吗？默认只预览", false));
    }
    return args;
  } finally {
    prompter.close();
  }
}

// A machine-readable preview has no interactive stdout and describes only
// planned effects. It is evidence for review, never an executable checkpoint.
function jsonPreview(rows, args) {
  const forward = args.direction === "sheet-to-base";
  const selected = forward ? rows.filter(row => row.attachments.length > 0) : rows;
  const attachments = selected.reduce((count, row) => count + row.attachments.length, 0);
  return {
    format: "pdf-feishu-migration-preview", version: 1, dryRun: true,
    generatedAt: new Date().toISOString(), direction: args.direction,
    scope: migrationScope(args),
    countsBasis: "full-plan-before-resume",
    counts: {
      sourceRows: rows.length, plannedRows: selected.length,
      rowsWithAttachments: selected.filter(row => row.attachments.length > 0).length,
      attachments,
      recordsToCreate: forward ? selected.filter(row => !row.recordId).length : 0,
      attachmentsToUpload: forward ? attachments : 0,
      attachmentsToDownload: attachments,
      cellsToWrite: forward ? 0 : selected.reduce((count, row) => count + Object.keys(row.sheetCells).length, 0),
    },
    verification: { sourceRead: true, downloadAccessChecked: false, targetWriteAccessChecked: false, resumeEligibilityChecked: false },
    plan: selected.map(row => forward ? {
      row: row.rowNumber, record_id: row.recordId || null,
      operation: row.recordId ? "append-attachments" : "create-record-and-append",
      fields: row.recordId ? {} : row.cells, attachments: row.attachments,
    } : {
      record_id: row.recordId, sheet_row: row.sheetRow,
      sheet_cells: row.sheetCells, attachments: row.attachments,
    }),
  };
}

function writeJsonPreview(rows, args) {
  const text = JSON.stringify(jsonPreview(rows, args), (_key, value) => {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Cannot preview non-finite source numbers as JSON; no migration writes were performed.");
    return value;
  }, 2);
  process.stdout.write(`${text}\n`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) {
    const { name, version } = require("../package.json");
    const valid = value => typeof value === "string" && value.length > 0 && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
    if (!valid(name) || !valid(version)) throw new Error("Cannot read this CLI package name/version metadata.");
    process.stdout.write(`${name} ${version}\n`);
    return;
  }
  if (args.help) {
    process.stdout.write(usage());
    return;
  }
  if (args["inspect-state"] !== undefined) {
    process.stdout.write(`${JSON.stringify(inspectCheckpoint(args["inspect-state"]), null, 2)}\n`);
    return;
  }
  if (args["verify-downloads"] !== undefined) {
    const report = verifyDownloads(args["verify-downloads"], args["download-dir"]);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = report.exitCode;
    return;
  }
  if (args["dry-run-json"]) args["dry-run"] = true;
  commandTimeoutSeconds = Number(args["command-timeout-seconds"] || 300);
  args.identity ||= "user";
  args.direction ||= "sheet-to-base";
  if (args.direction === "reverse") args.direction = "base-to-sheet";
  if (args["write-download-index"] && args.direction !== "base-to-sheet") throw new Error("--write-download-index is only supported for base-to-sheet migrations.");
  normalizeBaseQuery(args);
  normalizeResourceReferences(args);
  if (args["dry-run-json"]) {
    const names = args.direction === "base-to-sheet"
      ? ["base-token", "table-id", "base-attachment-field", "sheet-id", "sheet-attachment-col"]
      : ["base-token", "table-id", "base-attachment-field", "sheet-id", "range", "attachment-col"];
    const missingCreationFields = args.direction === "sheet-to-base" && !args["record-id-col"]
      && !args["title-field"] && !Object.keys(readFieldMap(args["field-map"])).length;
    if (names.some(name => !args[name]) || (!args["sheet-url"] && !args["spreadsheet-token"]) || missingCreationFields) {
      throw new Error("--dry-run-json requires complete migration parameters; use ordinary --dry-run for the interactive wizard.");
    }
  }
  if (args.direction === "base-to-sheet") {
    const wantsReverseInteractive = !args["table-id"] || !args["base-attachment-field"] || !args["sheet-id"] || !args["sheet-attachment-col"];
    if (wantsReverseInteractive) {
      await reverseInteractiveSetup(args);
    }
    required(args, ["base-token", "table-id", "base-attachment-field", "sheet-id", "sheet-attachment-col"]);
    if (!args["sheet-url"] && !args["spreadsheet-token"]) {
      throw new Error("Missing --sheet-url or --spreadsheet-token");
    }
    args["sheet-start-row"] ||= "2";
    const fieldMap = validateReverseMapping(args);
    const fields = [args["base-attachment-field"], ...Object.keys(fieldMap)];
    const baseRows = listBaseRows(args, fields);
    const rows = buildReverseRows(baseRows, args, fieldMap);
    const actionable = rows.filter((row) => row.attachments.length > 0);
    const progress = `Read ${rows.length} Base records; ${actionable.length} records contain attachments.`;
    if (args["dry-run-json"]) {
      // Serialize before printing progress so failures leave stdout empty.
      writeJsonPreview(rows, args);
      console.error(progress);
      return;
    }
    if (args.baseQuery) console.error(`Base query overrides: ${JSON.stringify(args.baseQuery)}`);
    console.log(progress);
    if (args["dry-run"]) {
      console.log(JSON.stringify(rows.map((row) => ({
        record_id: row.recordId,
        sheet_row: row.sheetRow,
        sheet_cells: row.sheetCells,
        attachments: row.attachments,
      })), null, 2));
      return;
    }
    migrateReverseRows(rows, args);
    console.log(`Done. Exported attachments for ${actionable.length} Base records.`);
    return;
  }

  const wantsInteractive = !args["sheet-id"] || !args.range || !args["attachment-col"] || !args["table-id"] || !args["base-attachment-field"];
  if (wantsInteractive) {
    await interactiveSetup(args);
  }
  required(args, ["sheet-id", "range", "attachment-col", "base-token", "table-id", "base-attachment-field"]);
  if (!args["sheet-url"] && !args["spreadsheet-token"]) {
    throw new Error("Missing --sheet-url or --spreadsheet-token");
  }

  const { rangeInfo } = sheetRangeRequest(args, args.range);
  const rawFieldMap = validateForwardMapping(args, rangeInfo);
  const fieldMap = resolveForwardFields(args, rawFieldMap);
  const values = readSheetRows(args, args.range);
  const rows = buildRows(values, args, rangeInfo, fieldMap);
  const actionable = rows.filter((row) => row.attachments.length > 0);

  const progress = `Read ${rows.length} rows; ${actionable.length} rows contain attachments.`;
  if (args["dry-run-json"]) {
    writeJsonPreview(rows, args);
    console.error(progress);
    return;
  }
  console.log(progress);
  if (args["dry-run"]) {
    console.log(JSON.stringify(actionable.map((row) => ({
      row: row.rowNumber,
      record_id: row.recordId || null,
      fields: row.cells,
      attachments: row.attachments,
    })), null, 2));
    return;
  }

  migrateRows(rows, args);
  console.log(`Done. Uploaded attachments for ${actionable.length} rows.`);
}

try {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
