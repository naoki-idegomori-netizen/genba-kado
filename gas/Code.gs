/**
 * アールホームリビング現場稼働記録アプリ — サーバー（Google Apps Script）
 *
 * このファイルを、記録用スプレッドシートの「拡張機能 → Apps Script」に貼り付けて使う。
 * 初回だけ setup を実行し、ウェブアプリとして公開する（手順は docs/セットアップ手順.md）。
 */

var APP_NAME = 'アールホームリビング現場稼働記録アプリ';
var COMPANY = 'アールホームリビング株式会社';
var TZ = 'Asia/Tokyo';
var BREAK_OVER_HOURS = 6;   // 1日の稼働がこの時間を超えたら
var BREAK_HOURS = 1;        // この時間の休憩を引く（時給の人の支払いに使う）
var TAX_RATE = 0.1;
var RECENT_USE_DAYS = 30;   // この日数のうちに誰かが打刻した現場は、職人さんの一覧に出す
var NEW_SITE_DAYS = 7;      // 作ってからこの日数の現場も出す（それ以外は「さがす」で出る）

var SHEET_NAMES = {
  workers: '職人',
  sites: '現場',
  punches: '打刻',
  sessions: 'ログイン',
  invoices: '請求書',
  summary: '月集計'
};

var COLUMNS = {
  workers: ['ID', '名前', 'メール', '区分', '単価', '交通費', '請求者氏名', '住所', 'インボイス登録番号', '振込先', '登録日時', '交通費別途'],
  sites: ['ID', '現場名', '作成者', '作成日時', '統合先ID', '現場台帳', '状態'],
  punches: ['ID', '時刻', '日時', '職人ID', '現場ID', '種別', '緯度', '経度', '精度m', '記録元', '更新日時', '削除'],
  sessions: ['トークン', '職人ID', 'メール', '作成日時'],
  invoices: ['請求書番号', '職人ID', '対象月', '金額', 'PDF', '作成日時'],
  summary: ['対象月', '職人', '現場', '現場台帳', '日数', '時間', '報酬', '交通費', '合計', '出力日時']
};

/* ============================================================
 * 初回セットアップ（Apps Script の画面で1回だけ実行する）
 * ============================================================ */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEET_NAMES).forEach(function (key) {
    var sh = ss.getSheetByName(SHEET_NAMES[key]);
    if (!sh) sh = ss.insertSheet(SHEET_NAMES[key]);
    var cols = COLUMNS[key];
    var head = sh.getRange(1, 1, 1, cols.length);
    head.setValues([cols]);
    head.setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ADMIN_EMAIL')) {
    var me = Session.getActiveUser().getEmail();
    if (me) props.setProperty('ADMIN_EMAIL', me.toLowerCase());
  }
  return '準備ができました。管理者メール：' + props.getProperty('ADMIN_EMAIL');
}

/* ============================================================
 * 入口
 * ============================================================ */
function doGet() {
  return ContentService.createTextOutput(APP_NAME + ' のサーバーは動いています。');
}

function doPost(e) {
  var res;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    res = { ok: true, data: route_(req) };
  } catch (err) {
    res = { ok: false, error: (err && err.message) || String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

function route_(req) {
  memo_ = {};
  var a = req.action;
  // ログイン前でも呼べるもの
  if (a === 'requestCode') return requestCode_(req.email);
  if (a === 'verifyCode') return verifyCode_(req.email, req.code);

  var user = auth_(req.token);
  if (a === 'me') return meInfo_(user);
  if (a === 'logout') return logout_(req.token);

  if (user.role === 'worker') {
    switch (a) {
      case 'sites': var ws = workerSites_(user); ws.me = meInfo_(user); return ws;
      case 'createSite': return withLock_(function () { return createSite_(user, req.name); });
      case 'punch': return withLock_(function () { return punch_(user, req); });
      case 'history': return history_(user, req.month);
      case 'saveProfile': return withLock_(function () { return saveProfile_(user, req.profile); });
    }
  }
  if (user.role === 'admin') {
    switch (a) {
      case 'admin.workers': return adminWorkers_();
      case 'admin.refs': return adminRefs_();
      case 'admin.saveWorker': return withLock_(function () { return adminSaveWorker_(req.worker); });
      case 'admin.revoke': return withLock_(function () { return adminRevoke_(req.workerId); });
      case 'admin.sites': return adminSites_();
      case 'admin.createSite': return withLock_(function () { return createSite_(user, req.name); });
      case 'admin.saveSite': return withLock_(function () { return adminSaveSite_(req.site); });
      case 'admin.mergeSite': return withLock_(function () { return adminMergeSite_(req.fromId, req.toId); });
      case 'admin.punches': var ap = adminPunches_(req.month, req.workerId); if (req.withRefs) { var rf = adminRefs_(); ap.workers = rf.workers; ap.sites = rf.sites; ap.adminEmail = rf.adminEmail; } return ap;
      case 'admin.savePunch': return withLock_(function () { return adminSavePunch_(req.punch); });
      case 'admin.deletePunch': return withLock_(function () { return adminDeletePunch_(req.id); });
      case 'admin.summary': return adminSummary_(req.month);
      case 'admin.exportSummary': return withLock_(function () { return adminExportSummary_(req.month); });
      case 'admin.createInvoice': return withLock_(function () { return adminCreateInvoice_(req); });
      case 'admin.invoices': return adminInvoices_(req.month);
    }
  }
  throw new Error('この操作はできません：' + a);
}

/* ============================================================
 * ログイン（メールに6桁のコード → 長く使えるトークン）
 * ============================================================ */
function normEmail_(s) { return String(s || '').trim().toLowerCase(); }
function adminEmail_() { return normEmail_(PropertiesService.getScriptProperties().getProperty('ADMIN_EMAIL')); }
function findWorkerByEmail_(email) {
  return readAll_('workers').filter(function (w) { return normEmail_(w['メール']) === email; })[0] || null;
}

function requestCode_(emailIn) {
  var email = normEmail_(emailIn);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('メールアドレスの形が正しくありません');
  var isAdmin = email === adminEmail_();
  var worker = findWorkerByEmail_(email);
  // 登録されていないメールには送らない（登録の有無は相手に分からないよう同じ返事にする）
  if (!isAdmin && !worker) return { sent: true };
  var cache = CacheService.getScriptCache();
  if (cache.get('otp-wait:' + email)) throw new Error('少し待ってから、もう一度送ってください（1分に1回まで）');
  var code = String(Math.floor(100000 + Math.random() * 900000));
  cache.put('otp:' + email, JSON.stringify({ code: code, tries: 0 }), 600);
  cache.put('otp-wait:' + email, '1', 60);
  MailApp.sendEmail({
    to: email,
    subject: '【' + APP_NAME + '】ログインコード ' + code,
    body: 'ログインコード： ' + code + '\n\n10分以内にアプリの画面に入力してください。\n心当たりがない場合は、このメールを無視してください。\n\n' + COMPANY
  });
  return { sent: true };
}

function verifyCode_(emailIn, codeIn) {
  var email = normEmail_(emailIn);
  var code = String(codeIn || '').replace(/\D/g, '');
  var cache = CacheService.getScriptCache();
  var raw = cache.get('otp:' + email);
  if (!raw) throw new Error('コードの期限が切れています。もう一度送ってください');
  var st = JSON.parse(raw);
  if (st.code !== code) {
    st.tries++;
    if (st.tries >= 5) { cache.remove('otp:' + email); throw new Error('5回まちがえたので、コードを無効にしました。もう一度送ってください'); }
    cache.put('otp:' + email, JSON.stringify(st), 600);
    throw new Error('コードがちがいます');
  }
  cache.remove('otp:' + email);
  var worker = findWorkerByEmail_(email);
  var isAdmin = email === adminEmail_();
  if (!worker && !isAdmin) throw new Error('このメールアドレスは登録されていません');
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  withLock_(function () {
    append_('sessions', { 'トークン': hash_(token), '職人ID': isAdmin ? '' : worker['ID'], 'メール': email, '作成日時': fmt_(Date.now()) });
  });
  return { token: token, me: meInfo_(auth_(token)) };
}

function auth_(token) {
  if (!token) throw new Error('ログインしてください');
  var h = hash_(token);
  var s = readAll_('sessions').filter(function (r) { return r['トークン'] === h; })[0];
  if (!s) throw new Error('ログインしてください');
  if (s['メール'] === adminEmail_() && !s['職人ID']) return { role: 'admin', email: s['メール'] };
  var w = readAll_('workers').filter(function (r) { return r['ID'] === s['職人ID']; })[0];
  if (!w) throw new Error('ログインしてください');
  return { role: 'worker', email: s['メール'], workerId: w['ID'], worker: w };
}

function logout_(token) {
  var h = hash_(token);
  withLock_(function () { deleteWhere_('sessions', function (r) { return r['トークン'] === h; }); });
  return { done: true };
}

function meInfo_(user) {
  if (user.role === 'admin') return { role: 'admin', email: user.email, name: '管理者' };
  var w = user.worker;
  return {
    role: 'worker', email: user.email, name: w['名前'], workerId: w['ID'],
    profile: profileOf_(w),
    status: currentStatus_(w['ID'])
  };
}

function hash_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
}

/* ============================================================
 * 職人さんの操作
 * ============================================================ */
function profileOf_(w) {
  return { name: w['請求者氏名'], address: w['住所'], invoiceNo: w['インボイス登録番号'], bank: w['振込先'] };
}

function saveProfile_(user, p) {
  p = p || {};
  var w = readAll_('workers').filter(function (r) { return r['ID'] === user.workerId; })[0];
  w['請求者氏名'] = clip_(p.name, 60);
  w['住所'] = clip_(p.address, 120);
  w['インボイス登録番号'] = clip_(p.invoiceNo, 20);
  w['振込先'] = clip_(p.bank, 200);
  update_('workers', w._row, w);
  return { profile: profileOf_(w) };
}

function workerSites_(user) {
  var sites = readAll_('sites').filter(isActiveSite_);
  var punches = readAll_('punches').filter(function (p) { return !p['削除']; });
  var lastUse = {}, lastUseAny = {};
  punches.forEach(function (p) {
    var t = Number(p['時刻']), id = p['現場ID'];
    lastUseAny[id] = Math.max(lastUseAny[id] || 0, t);
    if (p['職人ID'] === user.workerId) lastUse[id] = Math.max(lastUse[id] || 0, t);
  });
  sites.sort(function (a, b) {
    var d = (lastUse[b['ID']] || 0) - (lastUse[a['ID']] || 0);
    if (d !== 0) return d;
    d = (lastUseAny[b['ID']] || 0) - (lastUseAny[a['ID']] || 0);
    return d !== 0 ? d : String(b['作成日時']).localeCompare(String(a['作成日時']));
  });
  var now = Date.now(), day = 86400000;
  var status = currentStatus_(user.workerId);
  return {
    sites: sites.map(function (x) {
      var o = siteOut_(x);
      var created = parseFmt_(x['作成日時']);
      o.recent = (lastUseAny[x['ID']] || 0) >= now - RECENT_USE_DAYS * day || created >= now - NEW_SITE_DAYS * day || (status.working && status.siteId === x['ID']);
      return o;
    }),
    status: status,
    hideRule: { useDays: RECENT_USE_DAYS, newDays: NEW_SITE_DAYS }
  };
}

function isActiveSite_(s) { return s['状態'] !== '統合済' && s['状態'] !== '終了'; }
function siteOut_(s) { return { id: s['ID'], name: s['現場名'], ledger: s['現場台帳'], state: s['状態'] || '稼働中', mergedTo: s['統合先ID'], createdBy: s['作成者'], createdAt: s['作成日時'] }; }
function normSiteName_(s) { return String(s || '').replace(/[\s　]+/g, '').toLowerCase(); }

function createSite_(user, nameIn) {
  var name = String(nameIn || '').trim().replace(/[\s　]+/g, ' ');
  if (!name) throw new Error('現場名を入れてください');
  if (name.length > 40) throw new Error('現場名は40文字までにしてください');
  var same = readAll_('sites').filter(function (s) { return isActiveSite_(s) && normSiteName_(s['現場名']) === normSiteName_(name); })[0];
  if (same) return { site: siteOut_(same), existed: true };
  var s = { 'ID': newId_('S'), '現場名': name, '作成者': user.role === 'admin' ? '管理者' : user.worker['名前'], '作成日時': fmt_(Date.now()), '統合先ID': '', '現場台帳': '', '状態': '稼働中' };
  append_('sites', s);
  return { site: siteOut_(s), existed: false };
}

function punch_(user, req) {
  var type = req.type;
  if (type !== '出勤' && type !== '退勤') throw new Error('出勤か退勤を選んでください');
  var site = readAll_('sites').filter(function (s) { return s['ID'] === req.siteId; })[0];
  if (!site || !isActiveSite_(site)) throw new Error('現場を選び直してください');
  var now = Date.now();
  var lat = numOrBlank_(req.lat), lng = numOrBlank_(req.lng), acc = numOrBlank_(req.accuracy);
  var p = {
    'ID': newId_('P'), '時刻': now, '日時': fmt_(now), '職人ID': user.workerId, '現場ID': site['ID'], '種別': type,
    '緯度': lat, '経度': lng, '精度m': acc === '' ? '' : Math.round(acc), '記録元': 'スマホ', '更新日時': '', '削除': ''
  };
  append_('punches', p);
  return { punch: punchOut_(p, { siteName: site['現場名'] }), status: currentStatus_(user.workerId) };
}

function currentStatus_(workerId) {
  var ps = readAll_('punches').filter(function (p) { return p['職人ID'] === workerId && !p['削除']; });
  if (!ps.length) return { working: false };
  ps.sort(function (a, b) { return Number(a['時刻']) - Number(b['時刻']); });
  var last = ps[ps.length - 1];
  if (last['種別'] !== '出勤') return { working: false, lastOut: fmt_(Number(last['時刻'])) };
  var site = readAll_('sites').filter(function (s) { return s['ID'] === last['現場ID']; })[0];
  return { working: true, siteId: last['現場ID'], siteName: site ? site['現場名'] : '', since: Number(last['時刻']), sinceText: fmt_(Number(last['時刻'])) };
}

function history_(user, month) {
  month = checkMonth_(month);
  var data = loadAll_();
  var calc = calcMonth_(data, month, user.workerId);
  var w = calc.workers[user.workerId] || { segments: [], issues: [], totalDays: 0, totalHours: 0 };
  return {
    month: month,
    segments: w.segments.map(function (g) { return { date: g.date, siteName: g.siteName, inText: hm_(g.inAt), outText: hm_(g.outAt), outDate: ymd_(g.outAt), hours: round2_(g.workedHours) }; }),
    issues: w.issues,
    totalDays: w.totalDays,
    totalHours: round2_(w.totalHours)
  };
}

/* ============================================================
 * 管理者の操作
 * ============================================================ */
function adminWorkers_() {
  var sessions = readAll_('sessions');
  return {
    adminEmail: adminEmail_(),
    workers: readAll_('workers').map(function (w) {
      var n = sessions.filter(function (s) { return s['職人ID'] === w['ID']; }).length;
      return workerOut_(w, n);
    })
  };
}

function workerOut_(w, loginCount) {
  return {
    id: w['ID'], name: w['名前'], email: w['メール'], payType: w['区分'] || '日当', rate: Number(w['単価']) || 0,
    transport: Number(w['交通費']) || 0, transportSeparate: !!w['交通費別途'], profile: profileOf_(w), createdAt: w['登録日時'], logins: loginCount || 0
  };
}

function adminSaveWorker_(x) {
  x = x || {};
  var name = clip_(x.name, 40), email = normEmail_(x.email);
  if (!name) throw new Error('名前を入れてください');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('メールアドレスの形が正しくありません');
  if (email === adminEmail_()) throw new Error('管理者のメールアドレスは職人として登録できません');
  var payType = x.payType === '時給' ? '時給' : '日当';
  var rate = Math.max(0, Math.round(Number(x.rate) || 0));
  var transport = Math.max(0, Math.round(Number(x.transport) || 0));
  var separate = x.transportSeparate ? '別途' : '';
  var all = readAll_('workers');
  var dup = all.filter(function (w) { return normEmail_(w['メール']) === email && w['ID'] !== x.id; })[0];
  if (dup) throw new Error('このメールアドレスは「' + dup['名前'] + '」さんで登録済みです');
  if (x.id) {
    var w = all.filter(function (r) { return r['ID'] === x.id; })[0];
    if (!w) throw new Error('職人さんが見つかりません');
    var emailChanged = normEmail_(w['メール']) !== email;
    w['名前'] = name; w['メール'] = email; w['区分'] = payType; w['単価'] = rate; w['交通費'] = transport; w['交通費別途'] = separate;
    update_('workers', w._row, w);
    if (emailChanged) deleteWhere_('sessions', function (s) { return s['職人ID'] === w['ID']; });
    return { worker: workerOut_(w) };
  }
  var nw = { 'ID': newId_('W'), '名前': name, 'メール': email, '区分': payType, '単価': rate, '交通費': transport, '請求者氏名': '', '住所': '', 'インボイス登録番号': '', '振込先': '', '登録日時': fmt_(Date.now()), '交通費別途': separate };
  append_('workers', nw);
  return { worker: workerOut_(nw) };
}

function adminRefs_() {
  var w = adminWorkers_();
  return { workers: w.workers, adminEmail: w.adminEmail, sites: adminSites_().sites };
}

function adminRevoke_(workerId) {
  var n = deleteWhere_('sessions', function (s) { return s['職人ID'] === workerId; });
  return { revoked: n };
}

function adminSites_() {
  var punches = readAll_('punches').filter(function (p) { return !p['削除']; });
  var count = {}, last = {};
  punches.forEach(function (p) {
    count[p['現場ID']] = (count[p['現場ID']] || 0) + 1;
    last[p['現場ID']] = Math.max(last[p['現場ID']] || 0, Number(p['時刻']));
  });
  var sites = readAll_('sites').map(function (s) {
    var o = siteOut_(s); o.punches = count[s['ID']] || 0; o.lastUsed = last[s['ID']] ? fmt_(last[s['ID']]) : ''; return o;
  });
  return { sites: sites };
}

function adminSaveSite_(x) {
  x = x || {};
  var s = readAll_('sites').filter(function (r) { return r['ID'] === x.id; })[0];
  if (!s) throw new Error('現場が見つかりません');
  if (x.name !== undefined) {
    var name = String(x.name).trim();
    if (!name) throw new Error('現場名を入れてください');
    s['現場名'] = clip_(name, 40);
  }
  if (x.ledger !== undefined) s['現場台帳'] = clip_(x.ledger, 200);
  if (x.state !== undefined && s['状態'] !== '統合済') s['状態'] = x.state === '終了' ? '終了' : '稼働中';
  update_('sites', s._row, s);
  return { site: siteOut_(s) };
}

function adminMergeSite_(fromId, toId) {
  if (!fromId || !toId || fromId === toId) throw new Error('まとめる現場を2つ選んでください');
  var sites = readAll_('sites');
  var from = sites.filter(function (s) { return s['ID'] === fromId; })[0];
  var to = sites.filter(function (s) { return s['ID'] === toId; })[0];
  if (!from || !to) throw new Error('現場が見つかりません');
  if (to['状態'] === '統合済') throw new Error('まとめ先の現場は、すでに別の現場にまとめられています');
  var moved = 0;
  readAll_('punches').forEach(function (p) {
    if (p['現場ID'] === fromId) { p['現場ID'] = toId; p['更新日時'] = fmt_(Date.now()); update_('punches', p._row, p); moved++; }
  });
  // 以前にこの現場へまとめた現場も、まとめ先を付け替える
  sites.forEach(function (s) {
    if (s['統合先ID'] === fromId) { s['統合先ID'] = toId; update_('sites', s._row, s); }
  });
  from['状態'] = '統合済'; from['統合先ID'] = toId;
  update_('sites', from._row, from);
  if (!to['現場台帳'] && from['現場台帳']) { to['現場台帳'] = from['現場台帳']; update_('sites', to._row, to); }
  return { moved: moved };
}

function adminPunches_(month, workerId) {
  month = checkMonth_(month);
  var data = loadAll_();
  var list = data.punches.filter(function (p) { return !p['削除'] && ym_(Number(p['時刻'])) === month && (!workerId || p['職人ID'] === workerId); });
  list.sort(function (a, b) { return Number(b['時刻']) - Number(a['時刻']); });
  var calc = calcMonth_(data, month, workerId || null);
  var issues = [];
  Object.keys(calc.workers).forEach(function (k) { issues = issues.concat(calc.workers[k].issues); });
  return {
    month: month,
    punches: list.map(function (p) { return punchOut_(p, { siteName: siteName_(data, p['現場ID']), workerName: workerName_(data, p['職人ID']) }); }),
    issues: issues
  };
}

function punchOut_(p, extra) {
  var o = {
    id: p['ID'], at: Number(p['時刻']), atText: fmt_(Number(p['時刻'])), local: localInput_(Number(p['時刻'])),
    workerId: p['職人ID'], siteId: p['現場ID'], type: p['種別'], lat: p['緯度'], lng: p['経度'], accuracy: p['精度m'],
    source: p['記録元'], updatedAt: p['更新日時']
  };
  Object.keys(extra || {}).forEach(function (k) { o[k] = extra[k]; });
  return o;
}

function adminSavePunch_(x) {
  x = x || {};
  var at = parseLocal_(x.local);
  if (x.type !== '出勤' && x.type !== '退勤') throw new Error('出勤か退勤を選んでください');
  var site = readAll_('sites').filter(function (s) { return s['ID'] === x.siteId; })[0];
  if (!site) throw new Error('現場を選んでください');
  if (x.id) {
    var p = readAll_('punches').filter(function (r) { return r['ID'] === x.id; })[0];
    if (!p) throw new Error('打刻が見つかりません');
    p['時刻'] = at; p['日時'] = fmt_(at); p['種別'] = x.type; p['現場ID'] = site['ID'];
    p['記録元'] = p['記録元'] === 'スマホ' ? 'スマホ（管理者が修正）' : p['記録元'];
    p['更新日時'] = fmt_(Date.now());
    update_('punches', p._row, p);
    return { id: p['ID'] };
  }
  var w = readAll_('workers').filter(function (r) { return r['ID'] === x.workerId; })[0];
  if (!w) throw new Error('職人さんを選んでください');
  var np = { 'ID': newId_('P'), '時刻': at, '日時': fmt_(at), '職人ID': w['ID'], '現場ID': site['ID'], '種別': x.type, '緯度': '', '経度': '', '精度m': '', '記録元': '管理者が追加', '更新日時': fmt_(Date.now()), '削除': '' };
  append_('punches', np);
  return { id: np['ID'] };
}

function adminDeletePunch_(id) {
  var p = readAll_('punches').filter(function (r) { return r['ID'] === id; })[0];
  if (!p) throw new Error('打刻が見つかりません');
  p['削除'] = '削除'; p['更新日時'] = fmt_(Date.now());
  update_('punches', p._row, p);
  return { id: id };
}

function adminSummary_(month) {
  month = checkMonth_(month);
  var data = loadAll_();
  var calc = calcMonth_(data, month, null);
  var invoices = readAll_('invoices').filter(function (r) { return r['対象月'] === month; });
  var out = data.workers.map(function (w) {
    var c = calc.workers[w['ID']] || { sites: {}, issues: [], totalDays: 0, totalHours: 0, totalPay: 0, totalTransport: 0 };
    return {
      workerId: w['ID'], name: w['名前'], payType: w['区分'] || '日当', rate: Number(w['単価']) || 0, transport: Number(w['交通費']) || 0, transportSeparate: !!w['交通費別途'],
      hasInvoiceNo: !!w['インボイス登録番号'], profileMissing: profileMissing_(w),
      sites: Object.keys(c.sites).map(function (k) { var s = c.sites[k]; return { siteId: k, siteName: s.siteName, ledger: s.ledger, days: s.days, hours: round2_(s.hours), pay: s.pay, transport: s.transport, total: s.pay + s.transport }; }),
      issues: c.issues, totalDays: c.totalDays, totalHours: round2_(c.totalHours), totalPay: c.totalPay, totalTransport: c.totalTransport,
      total: c.totalPay + c.totalTransport,
      invoices: invoices.filter(function (r) { return r['職人ID'] === w['ID']; }).map(invoiceOut_)
    };
  });
  return { month: month, workers: out };
}

function adminExportSummary_(month) {
  month = checkMonth_(month);
  var sum = adminSummary_(month);
  deleteWhere_('summary', function (r) { return r['対象月'] === month; });
  var now = fmt_(Date.now()), n = 0;
  sum.workers.forEach(function (w) {
    w.sites.forEach(function (s) {
      append_('summary', { '対象月': month, '職人': w.name, '現場': s.siteName, '現場台帳': s.ledger, '日数': s.days, '時間': s.hours, '報酬': s.pay, '交通費': s.transport, '合計': s.total, '出力日時': now });
      n++;
    });
  });
  return { rows: n, sheetName: SHEET_NAMES.summary };
}

function profileMissing_(w) {
  var miss = [];
  if (!w['請求者氏名']) miss.push('氏名');
  if (!w['住所']) miss.push('住所');
  if (!w['振込先']) miss.push('振込先');
  return miss;
}

function invoiceOut_(r) { return { no: r['請求書番号'], workerId: r['職人ID'], month: r['対象月'], amount: Number(r['金額']) || 0, url: r['PDF'], createdAt: r['作成日時'] }; }

function adminInvoices_(month) {
  var list = readAll_('invoices').filter(function (r) { return !month || r['対象月'] === month; }).map(invoiceOut_);
  return { invoices: list };
}

/* ============================================================
 * 請求書（職人さん → アールホームリビング株式会社）
 * ============================================================ */
function adminCreateInvoice_(req) {
  var month = checkMonth_(req.month);
  var data = loadAll_();
  var w = data.workers.filter(function (r) { return r['ID'] === req.workerId; })[0];
  if (!w) throw new Error('職人さんが見つかりません');
  var calc = calcMonth_(data, month, w['ID']);
  var c = calc.workers[w['ID']];
  if (!c || !Object.keys(c.sites).length) throw new Error(w['名前'] + 'さんの ' + month + ' の稼働がありません');
  var warnings = [];
  if (c.issues.length) warnings.push('打刻もれ・要確認が ' + c.issues.length + ' 件あります（その分は請求書に入りません）');
  var miss = profileMissing_(w);
  if (miss.length) warnings.push('職人さんのマイページに未入力：' + miss.join('・'));
  if (!(Number(w['単価']) > 0)) warnings.push('単価が0円です');
  if (warnings.length && !req.force) return { needConfirm: true, warnings: warnings };

  var addTax = !!req.addTax;
  var lines = [];
  Object.keys(c.sites).forEach(function (k) {
    var s = c.sites[k];
    var qty = (w['区分'] === '時給') ? (round2_(s.hours) + '時間') : (s.days + '日');
    lines.push({ name: s.siteName, detail: (w['区分'] || '日当') + ' ' + yen_(Number(w['単価']) || 0) + ' × ' + qty, amount: s.pay });
    if (s.transport) lines.push({ name: s.siteName + '（交通費）', detail: yen_(Number(w['交通費']) || 0) + ' × ' + s.days + '日', amount: s.transport });
  });
  var subtotal = lines.reduce(function (a, l) { return a + l.amount; }, 0);
  var tax = addTax ? Math.floor(subtotal * TAX_RATE) : 0;
  var total = subtotal + tax;

  var ym = month.replace('-', '');
  var existing = readAll_('invoices').filter(function (r) { return String(r['請求書番号']).indexOf('RHL-' + ym + '-' + w['ID']) === 0; }).length;
  var no = 'RHL-' + ym + '-' + w['ID'] + (existing ? '-' + (existing + 1) : '');
  var y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7));
  var issueDate = new Date(Date.UTC(y, m, 0, 3));        // 対象月の末日（日本時間の正午）
  var dueDate = new Date(Date.UTC(y, m + 1, 0, 3));      // 翌月末日

  var html = invoiceHtml_({
    no: no, month: month, issueDate: jpDate_(issueDate), dueDate: jpDate_(dueDate),
    w: w, lines: lines, transportSeparate: !!w['交通費別途'], subtotal: subtotal, tax: tax, total: total, addTax: addTax
  });
  var fileName = '請求書_' + w['名前'] + '_' + month + (existing ? '_' + (existing + 1) : '') + '.pdf';
  var pdf = Utilities.newBlob(html, 'text/html', 'invoice.html').getAs('application/pdf').setName(fileName);
  var file = invoiceFolder_().createFile(pdf);
  var url = file.getUrl();
  append_('invoices', { '請求書番号': no, '職人ID': w['ID'], '対象月': month, '金額': total, 'PDF': url, '作成日時': fmt_(Date.now()) });
  return { invoice: { no: no, url: url, amount: total, fileName: fileName } };
}

function invoiceFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('INVOICE_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* 消されていたら作り直す */ } }
  var f = DriveApp.createFolder('現場稼働記録_請求書');
  props.setProperty('INVOICE_FOLDER_ID', f.getId());
  return f;
}

function invoiceHtml_(d) {
  var w = d.w;
  var rows = d.lines.map(function (l) {
    return '<tr><td>' + esc_(l.name) + '</td><td>' + esc_(l.detail) + '</td><td class="r">' + yen_(l.amount) + '</td></tr>';
  }).join('');
  var nl2br = function (s) { return esc_(s).replace(/\n/g, '<br>'); };
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' +
    'body{font-family:"Noto Sans JP","Noto Sans CJK JP",sans-serif;font-size:10.5pt;color:#222;margin:28px 36px}' +
    'h1{text-align:center;font-size:20pt;letter-spacing:12px;margin:0 0 24px}' +
    '.top{display:flex;justify-content:space-between}.to{font-size:14pt;border-bottom:1px solid #222;padding-bottom:4px;display:inline-block;white-space:nowrap}' +
    '.meta{text-align:right;font-size:9.5pt;line-height:1.7}.from{margin-top:18px;text-align:right;line-height:1.7}' +
    '.total{margin:22px 0 14px;font-size:14pt;border-bottom:2px solid #222;display:inline-block;padding:0 6px 4px}' +
    'table{width:100%;border-collapse:collapse;margin-top:6px}th,td{border:1px solid #888;padding:6px 8px}th{background:#eee;font-weight:bold}' +
    '.r{text-align:right;white-space:nowrap}.sum td{border:none}.sum .k{text-align:right}.box{margin-top:18px;border:1px solid #888;padding:8px 10px;line-height:1.7}' +
    '</style></head><body>' +
    '<h1>請 求 書</h1>' +
    '<table style="border:none;margin:0"><tr>' +
    '<td style="border:none;vertical-align:top;width:58%"><div class="to">' + esc_(COMPANY) + '　御中</div>' +
    '<p>下記のとおりご請求申し上げます。</p>' +
    '<div class="total">ご請求金額　' + yen_(d.total) + (d.addTax ? '（税込）' : '') + '</div></td>' +
    '<td style="border:none;vertical-align:top"><div class="meta">請求書番号：' + esc_(d.no) + '<br>請求日：' + esc_(d.issueDate) + '<br>対象期間：' + esc_(d.month.replace('-', '年')) + '月分</div>' +
    '<div class="from">' + esc_(w['請求者氏名'] || w['名前']) + '<br>' + nl2br(w['住所']) +
    (w['インボイス登録番号'] ? '<br>登録番号：' + esc_(w['インボイス登録番号']) : '') + '</div></td></tr></table>' +
    '<table><tr><th>現場</th><th>内容</th><th>金額</th></tr>' + rows + '</table>' +
    '<table class="sum" style="width:45%;margin-left:55%"><tr><td class="k">小計</td><td class="r">' + yen_(d.subtotal) + '</td></tr>' +
    (d.addTax ? '<tr><td class="k">消費税（10%）</td><td class="r">' + yen_(d.tax) + '</td></tr>' : '') +
    '<tr><td class="k"><b>合計</b></td><td class="r"><b>' + yen_(d.total) + '</b></td></tr></table>' +
    (d.transportSeparate ? '<p style="font-size:9.5pt">※ 交通費は別途精算します。</p>' : '') +
    '<div class="box">お支払期限：' + esc_(d.dueDate) + '<br>お振込先：' + nl2br(w['振込先'] || '') + '</div>' +
    '</body></html>';
}

/* ============================================================
 * 集計（出勤と退勤を組にして、日数・時間・報酬を出す）
 * ============================================================ */
function loadAll_() {
  return { workers: readAll_('workers'), sites: readAll_('sites'), punches: readAll_('punches') };
}

/**
 * month（yyyy-MM）の集計。出勤日が対象月に入る組だけを数える。
 * 返り値 workers[職人ID] = { segments, issues, sites{現場ID:{days,hours,pay,transport}}, totalDays, totalHours, totalPay, totalTransport }
 */
function calcMonth_(data, month, onlyWorkerId) {
  var siteById = {};
  data.sites.forEach(function (s) { siteById[s['ID']] = s; });
  var result = { workers: {} };
  data.workers.forEach(function (w) {
    if (onlyWorkerId && w['ID'] !== onlyWorkerId) return;
    var ps = data.punches.filter(function (p) { return p['職人ID'] === w['ID'] && !p['削除']; })
      .sort(function (a, b) { return Number(a['時刻']) - Number(b['時刻']); });
    var segments = [], issues = [], open = null;
    var issue = function (p, kind) {
      if (ym_(Number(p['時刻'])) !== month) return;
      issues.push({ kind: kind, workerId: w['ID'], workerName: w['名前'], punchId: p['ID'], atText: fmt_(Number(p['時刻'])), siteName: siteName_(data, p['現場ID']) });
    };
    ps.forEach(function (p) {
      if (p['種別'] === '出勤') {
        if (open) issue(open, '退勤の打刻がありません');
        open = p;
      } else {
        if (!open) { issue(p, '出勤の打刻がありません'); return; }
        var inAt = Number(open['時刻']), outAt = Number(p['時刻']);
        var h = (outAt - inAt) / 3600000;
        if (ym_(inAt) === month) {
          var s = siteById[open['現場ID']] || {};
          segments.push({ date: ymd_(inAt), siteId: open['現場ID'], siteName: s['現場名'] || '（不明な現場）', ledger: s['現場台帳'] || '', inAt: inAt, outAt: outAt, hours: h });
          if (h > 16) issue(open, '16時間を超えています（退勤の押し忘れかも）');
        }
        open = null;
      }
    });
    if (open) {
      var isToday = ymd_(Number(open['時刻'])) === ymd_(Date.now());
      issue(open, isToday ? '出勤中（まだ退勤していません）' : '退勤の打刻がありません');
    }

    // 日ごとにまとめて休憩・日当・交通費を現場へ割り振る
    var byDate = {};
    segments.forEach(function (g) { (byDate[g.date] = byDate[g.date] || []).push(g); });
    var rate = Number(w['単価']) || 0, transport = w['交通費別途'] ? 0 : (Number(w['交通費']) || 0), hourly = w['区分'] === '時給';
    var sites = {};
    Object.keys(byDate).sort().forEach(function (date) {
      var gs = byDate[date];
      var dayHours = gs.reduce(function (a, g) { return a + g.hours; }, 0);
      var brk = dayHours > BREAK_OVER_HOURS ? BREAK_HOURS : 0;
      var daySites = {};
      gs.forEach(function (g) {
        var share = dayHours > 0 ? g.hours / dayHours : 1 / gs.length;
        g.workedHours = Math.max(0, g.hours - brk * share);
        g.share = share;
        var t = sites[g.siteId] = sites[g.siteId] || { siteName: g.siteName, ledger: g.ledger, days: 0, hours: 0, payRaw: 0, transportRaw: 0 };
        t.hours += g.workedHours;
        t.payRaw += hourly ? rate * g.workedHours : rate * share;
        t.transportRaw += transport * share;
        daySites[g.siteId] = true;
      });
      Object.keys(daySites).forEach(function (k) { sites[k].days += 1; });
    });
    var totalPay = 0, totalTransport = 0, totalHours = 0;
    Object.keys(sites).forEach(function (k) {
      var t = sites[k];
      t.pay = Math.round(t.payRaw); t.transport = Math.round(t.transportRaw);
      totalPay += t.pay; totalTransport += t.transport; totalHours += t.hours;
    });
    result.workers[w['ID']] = {
      segments: segments, issues: issues, sites: sites,
      totalDays: Object.keys(byDate).length, totalHours: totalHours, totalPay: totalPay, totalTransport: totalTransport
    };
  });
  return result;
}

/* ============================================================
 * シートの読み書き
 * ============================================================ */
function sheet_(key) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES[key]);
  if (!sh) throw new Error('シート「' + SHEET_NAMES[key] + '」がありません。setup を実行してください');
  return sh;
}

// 1回のやりとりの中では、同じシートを読むのは1回だけ（書いたらそのシートは読み直す）
var memo_ = {};
function readAll_(key) {
  if (!memo_[key]) {
    var sh = sheet_(key), cols = COLUMNS[key], last = sh.getLastRow();
    memo_[key] = last < 2 ? [] : sh.getRange(2, 1, last - 1, cols.length).getValues();
  }
  var cols2 = COLUMNS[key];
  return memo_[key].map(function (r, i) {
    var o = { _row: i + 2 };
    cols2.forEach(function (c, j) { o[c] = r[j]; });
    return o;
  });
}

function append_(key, obj) {
  ensureHeader_(key);
  delete memo_[key];
  sheet_(key).appendRow(COLUMNS[key].map(function (c) { return cell_(obj[c]); }));
}

function update_(key, row, obj) {
  ensureHeader_(key);
  delete memo_[key];
  var cols = COLUMNS[key];
  sheet_(key).getRange(row, 1, 1, cols.length).setValues([cols.map(function (c) { return cell_(obj[c]); })]);
}

// あとから足した列の見出しが無ければ書き足す（作り直し不要にするため）
var headerOk_ = {};
function ensureHeader_(key) {
  if (headerOk_[key]) return;
  var cols = COLUMNS[key], sh = sheet_(key);
  var head = sh.getRange(1, 1, 1, cols.length).getValues()[0];
  if (head.join('|') !== cols.join('|')) sh.getRange(1, 1, 1, cols.length).setValues([cols]);
  headerOk_[key] = true;
}

function deleteWhere_(key, pred) {
  var sh = sheet_(key), rows = readAll_(key).filter(pred).map(function (r) { return r._row; });
  rows.sort(function (a, b) { return b - a; }).forEach(function (r) { sh.deleteRow(r); });
  delete memo_[key];
  return rows.length;
}

// 文字は先頭に ' を付けて、日付や数式に化けないようにする
function cell_(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v === '' ? '' : "'" + v;
  return v;
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ============================================================
 * 小さな道具
 * ============================================================ */
function newId_(prefix) { return prefix + Utilities.getUuid().replace(/-/g, '').slice(0, 10).toUpperCase(); }
function fmt_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'yyyy/MM/dd HH:mm'); }
function ymd_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd'); }
function ym_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM'); }
function hm_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'HH:mm'); }
function localInput_(ms) { return Utilities.formatDate(new Date(ms), TZ, "yyyy-MM-dd'T'HH:mm"); }
function jpDate_(d) { return Utilities.formatDate(d, TZ, 'yyyy年M月d日'); }
// 'yyyy/MM/dd HH:mm'（日本時間）→ ms。読めなければ 0
function parseFmt_(s) {
  var m = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})/.exec(String(s || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]) : 0;
}
function parseLocal_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m) throw new Error('日時を正しく入れてください');
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]);
}
function checkMonth_(m) {
  m = String(m || '');
  if (!/^\d{4}-\d{2}$/.test(m)) return ym_(Date.now());
  return m;
}
function numOrBlank_(v) { var n = Number(v); return (v === '' || v === null || v === undefined || !isFinite(n)) ? '' : n; }
function clip_(s, n) { return String(s == null ? '' : s).trim().slice(0, n); }
function round2_(n) { return Math.round(n * 100) / 100; }
function yen_(n) { return '¥' + Math.round(n).toLocaleString('ja-JP'); }
function esc_(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function siteName_(data, id) { var s = data.sites.filter(function (x) { return x['ID'] === id; })[0]; return s ? s['現場名'] : '（不明な現場）'; }
function workerName_(data, id) { var w = data.workers.filter(function (x) { return x['ID'] === id; })[0]; return w ? w['名前'] : '（不明）'; }
