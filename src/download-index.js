const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { fileReceipt } = require("./migration-state");

const escape = value => Array.from(String(value ?? ""), character => {
  const code = character.codePointAt(0);
  return ((code < 0x20 && ![9, 10, 13].includes(code)) || (code >= 0x7f && code <= 0x9f) || (code >= 0xd800 && code <= 0xdfff))
    ? `\\u${code.toString(16).padStart(4, "0")}` : character;
}).join("").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);

function writeDownloadIndex(records, { downloadRoot, source, target, fieldMap, generatedAt = new Date().toISOString() }) {
  let totalBytes = 0, files = 0;
  const sections = records.map((record, index) => {
    const attachments = record.attachments.map(attachment => {
      // Paths come from this migration's computed destinations, never from
      // an arbitrary checkpoint path. Verify again after all Sheet writes.
      const relative = path.relative(downloadRoot, attachment.path);
      if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes("..")) throw new Error("An indexed attachment is outside the export directory");
      const current = fileReceipt(attachment.path);
      if (current.size !== attachment.size || current.sha256 !== attachment.sha256) throw new Error("An indexed attachment changed after download; no index was created");
      const href = `./${relative.split(path.sep).map(encodeURIComponent).join("/")}`;
      totalBytes += current.size; files += 1;
      return `<li><a href="${escape(href)}">${escape(attachment.name)}</a> <span>${current.size} 字节</span><code class="file-path">${escape(relative.split(path.sep).join("/"))}</code><details><summary>SHA-256</summary><code>${current.sha256}</code></details></li>`;
    }).join("\n");
    const values = Object.entries(fieldMap).map(([field, column]) => `<dt>${escape(field)} <small>Sheet ${escape(column)}${record.sheetRow}</small></dt><dd>${escape(record.sheetCells[column])}</dd>`).join("\n");
    return `<section class="record" id="record-${index + 1}"><h2>Sheet 第 ${record.sheetRow} 行</h2><p class="record-id">记录 <code>${escape(record.recordId)}</code></p>${values ? `<dl>${values}</dl>` : ""}${attachments ? `<ul>${attachments}</ul>` : '<p class="empty">无附件</p>'}</section>`;
  }).join("\n");
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>附件导出索引</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:960px;margin:32px auto;padding:0 20px;color:#202a35;background:#fafbfc;overflow-wrap:anywhere}h1{margin-bottom:4px}h2{font-size:1.2rem;margin:0}.summary{font-weight:600}.record{background:white;border:1px solid #dce1e7;border-radius:10px;padding:20px;margin:20px 0}a{color:#075fa9;text-underline-offset:3px}a:focus-visible,summary:focus-visible{outline:3px solid #e5a42c;outline-offset:4px}small,.record-id,li span,.empty,footer{color:#566474}dl{display:grid;grid-template-columns:minmax(120px,1fr) 3fr;gap:8px 20px}dt{font-weight:600}dt small{display:block;font-weight:400}dd{margin:0;white-space:pre-wrap}li{margin:18px 0}.file-path{display:block;font-size:.8rem;color:#566474}details code{display:block;font-size:.8rem}pre{white-space:pre-wrap;font-size:.8rem}summary{cursor:pointer}@media(max-width:480px){body{margin:20px auto;padding:0 12px}.record{padding:16px}dl{display:block}dd{margin:4px 0 12px}ul{padding-left:20px}}</style></head>
<body><header><h1>附件导出索引</h1><p class="summary">${records.length} 条记录 · ${files} 个已核验文件 · ${totalBytes} 字节</p><p>生成时间：${escape(generatedAt)}</p><p>业务字段与目标 Sheet 行对应如下。点击附件名称打开本地文件；移动或分享时，请保留整个导出目录的相对结构。</p><details><summary>来源与目标范围</summary><pre>${escape(JSON.stringify({ source, target }, null, 2))}</pre></details></header>
<main>${sections || '<p class="empty">本次导出没有记录。</p>'}</main><footer><p>仅列出本次所选范围内、生成索引时已按大小和 SHA-256 核对的本地文件。文件后续变化不会自动反映在此索引中；这里不核验远端现状。此文件包含业务数据和资源引用，分享前请检查。</p></footer></body></html>
`;
  const name = `attachment-index-${Date.now()}-${crypto.randomBytes(8).toString("hex")}.html`;
  const file = path.join(downloadRoot, name);
  let descriptor;
  try {
    descriptor = fs.openSync(file, "wx", 0o600);
    fs.writeFileSync(descriptor, html, "utf8");
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor); } finally { fs.unlinkSync(file); }
    }
    throw error;
  }
  return file;
}

module.exports = { writeDownloadIndex };
