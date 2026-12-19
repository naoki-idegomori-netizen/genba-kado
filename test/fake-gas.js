// 手元テスト用：Google Apps Script のしくみを最小限まねして Code.gs を動かす
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

function makeSheet(name) {
  const rows = [];
  const norm = (v) => (typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v);
  const sheet = {
    rows,
    getName: () => name,
    getLastRow: () => rows.length,
    appendRow: (r) => { rows.push(r.map(norm)); },
    deleteRow: (n) => { rows.splice(n - 1, 1); },
    setFrozenRows: () => {},
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = rows[r - 1 + i] || [];
          const o = [];
          for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]);
          out.push(o);
        }
        return out;
      },
      setValues: (vals) => {
        for (let i = 0; i < nr; i++) {
          while (rows.length < r + i) rows.push([]);
          const row = rows[r - 1 + i];
          for (let j = 0; j < nc; j++) row[c - 1 + j] = norm(vals[i][j]);
        }
      },
      setFontWeight: () => {},
    }),
  };
  return sheet;
}

function createGas(opts = {}) {
  const sheets = {};
  const cache = new Map();
  const props = new Map(Object.entries(opts.props || {}));
  const mails = [];
  const files = [];
  const outDir = opts.outDir || path.join(__dirname, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  let now = null; // テストで時刻を固定するとき

  const pad = (n) => String(n).padStart(2, '0');
  const ctx = {
    console,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (n) => sheets[n] || null,
        insertSheet: (n) => (sheets[n] = makeSheet(n)),
      }),
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, v) }) },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => { const e = cache.get(k); if (!e || e.exp < Date.now()) return null; return e.v; },
        put: (k, v, sec) => cache.set(k, { v, exp: Date.now() + (sec || 600) * 1000 }),
        remove: (k) => cache.delete(k),
      }),
    },
    MailApp: { sendEmail: (m) => mails.push(m) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    Session: { getActiveUser: () => ({ getEmail: () => opts.ownerEmail || 'owner@example.com' }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => Array.from(crypto.createHash('sha256').update(s, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      formatDate: (d, tz, fmt) => {
        const j = new Date(d.getTime() + 9 * 3600000); // Asia/Tokyo 固定
        const map = { yyyy: j.getUTCFullYear(), MM: pad(j.getUTCMonth() + 1), dd: pad(j.getUTCDate()), HH: pad(j.getUTCHours()), mm: pad(j.getUTCMinutes()), M: j.getUTCMonth() + 1, d: j.getUTCDate() };
        return fmt.replace(/'([^']*)'|yyyy|MM|dd|HH|mm|M|d/g, (t, lit) => (lit !== undefined ? lit : map[t]));
      },
      newBlob: (data, type, name) => {
        const blob = { data, type, name, getAs: () => blob, setName: (n) => { blob.name = n; return blob; } };
        return blob;
      },
    },
    DriveApp: {
      createFolder: (n) => folder('F1'),
      getFolderById: (id) => folder(id),
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => { const o = { content: s, setMimeType: () => o, getContent: () => s }; return o; },
    },
  };
  function folder(id) {
    return {
      getId: () => id,
      createFile: (blob) => {
        const fn = path.join(outDir, blob.name.replace(/\.pdf$/, '.html'));
        fs.writeFileSync(fn, blob.data);
        files.push(fn);
        return { getUrl: () => '/out/' + encodeURIComponent(path.basename(fn)) };
      },
    };
  }
  vm.createContext(ctx);
  const code = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.gs'), 'utf8');
  vm.runInContext(code, ctx, { filename: 'Code.gs' });

  // 時刻を固定できるよう Date.now を差し替え
  vm.runInContext('var __realNow = Date.now; Date.now = function(){ return __fakeNow != null ? __fakeNow : __realNow(); }; var __fakeNow = null;', ctx);

  return {
    ctx, sheets, mails, files, props,
    setNow: (ms) => { ctx.__fakeNow = ms; },
    call: (body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).getContent()),
  };
}

module.exports = { createGas };
