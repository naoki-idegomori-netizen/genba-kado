// サーバー（Code.gs）の通しテスト：node test/api.test.js
const assert = require('assert');
const { createGas } = require('./fake-gas');

const g = createGas({ ownerEmail: 'Boss@Example.com' });
const ok = (body) => { const r = g.call(body); if (!r.ok) throw new Error(body.action + ': ' + r.error); return r.data; };
const ng = (body) => { const r = g.call(body); assert.strictEqual(r.ok, false, body.action + ' は失敗するはず'); return r.error; };
const jst = (s) => Date.parse(s + ':00+09:00'); // '2026-12-01T08:00' → ms
const step = (name, fn) => { fn(); console.log('✔ ' + name); };

function login(email) {
  g.mails.length = 0;
  g.ctx.CacheService.getScriptCache().remove('otp-wait:' + email); // 1分待ちを飛ばす
  ok({ action: 'requestCode', email });
  const code = (g.mails[0].subject.match(/(\d{6})/) || [])[1];
  return ok({ action: 'verifyCode', email, code });
}

step('setup でシートと管理者メールができる', () => {
  const msg = g.ctx.setup();
  assert.match(msg, /boss@example.com/);
  ['職人', '現場', '打刻', 'ログイン', '請求書', '月集計'].forEach((n) => assert.ok(g.sheets[n], n));
});

let admin, taro, hana;
step('管理者がメールのコードでログインできる', () => {
  const r = login('boss@example.com');
  assert.strictEqual(r.me.role, 'admin');
  admin = r.token;
});

step('登録していないメールにはコードを送らない・ログインできない', () => {
  g.mails.length = 0;
  ok({ action: 'requestCode', email: 'nobody@example.com' });
  assert.strictEqual(g.mails.length, 0);
  assert.match(ng({ action: 'verifyCode', email: 'nobody@example.com', code: '123456' }), /期限/);
});

let taroId, hanaId;
step('職人を登録できる（メール重複・管理者メールは不可）', () => {
  taroId = ok({ action: 'admin.saveWorker', token: admin, worker: { name: '山田太郎', email: 'taro@example.com', payType: '日当', rate: 20000, transport: 1000 } }).worker.id;
  hanaId = ok({ action: 'admin.saveWorker', token: admin, worker: { name: '佐藤花子', email: 'hana@example.com', payType: '時給', rate: 1500, transport: 0 } }).worker.id;
  assert.match(ng({ action: 'admin.saveWorker', token: admin, worker: { name: 'x', email: 'TARO@example.com' } }), /登録済み/);
  assert.match(ng({ action: 'admin.saveWorker', token: admin, worker: { name: 'x', email: 'boss@example.com' } }), /管理者/);
});

step('職人がログインでき、職人は管理者の操作ができない', () => {
  taro = login('taro@example.com').token;
  hana = login('hana@example.com').token;
  assert.strictEqual(ok({ action: 'me', token: taro }).role, 'worker');
  assert.match(ng({ action: 'admin.workers', token: taro }), /できません/);
  assert.match(ng({ action: 'me', token: 'wrong' }), /ログインしてください/);
});

step('コードを5回まちがえると無効になる', () => {
  g.mails.length = 0;
  g.ctx.CacheService.getScriptCache().remove('otp-wait:taro@example.com');
  ok({ action: 'requestCode', email: 'taro@example.com' });
  for (let i = 0; i < 4; i++) assert.match(ng({ action: 'verifyCode', email: 'taro@example.com', code: '000000' }), /ちがいます/);
  assert.match(ng({ action: 'verifyCode', email: 'taro@example.com', code: '000000' }), /無効/);
});

let s1, s2, s1dup;
step('職人が現場を作れる（同じ名前は同じ現場になる）', () => {
  s1 = ok({ action: 'createSite', token: taro, name: '田中様邸 浴室' }).site.id;
  const again = ok({ action: 'createSite', token: hana, name: '田中様邸浴室' });
  assert.strictEqual(again.existed, true); assert.strictEqual(again.site.id, s1);
  s2 = ok({ action: 'createSite', token: hana, name: '鈴木様邸 キッチン' }).site.id;
  s1dup = ok({ action: 'createSite', token: hana, name: '田中邸 浴室' }).site.id; // 表記ゆれ（あとでまとめる）
  assert.strictEqual(ok({ action: 'sites', token: taro }).sites.length, 3);
});

const punch = (token, type, siteId, at, gps = { lat: 35.65, lng: 139.54, accuracy: 12 }) => { g.setNow(jst(at)); return ok(Object.assign({ action: 'punch', token, type, siteId }, gps)); };

step('打刻：出勤・退勤とGPSが記録され、状態が変わる', () => {
  // 太郎（日当2万・交通費千円）
  let r = punch(taro, '出勤', s1, '2026-12-01T08:00');
  assert.strictEqual(r.status.working, true); assert.strictEqual(r.status.siteName, '田中様邸 浴室');
  r = punch(taro, '退勤', s1, '2026-12-01T12:00');
  assert.strictEqual(r.status.working, false);
  punch(taro, '出勤', s2, '2026-12-01T13:00');
  punch(taro, '退勤', s2, '2026-12-01T17:00');   // 12/1 は2現場で4h+4h
  punch(taro, '出勤', s1dup, '2026-12-02T08:00', {});  // 位置なし
  punch(taro, '退勤', s1dup, '2026-12-02T17:00', {});
  punch(taro, '出勤', s1, '2026-12-03T08:00');     // 退勤の押し忘れ
  punch(taro, '出勤', s1, '2026-12-04T08:00');
  punch(taro, '退勤', s1, '2026-12-04T16:00');
  const row = g.sheets['打刻'].rows[1];
  assert.strictEqual(row[6], 35.65); assert.strictEqual(row[8], 12);
  assert.strictEqual(g.sheets['打刻'].rows[5][6], '');
  // 花子（時給1500）：12/1 22:00〜12/2 06:00（日またぎ8h）、12/5 9:00〜14:00（5h）
  punch(hana, '出勤', s2, '2026-12-01T22:00');
  punch(hana, '退勤', s2, '2026-12-02T06:00');
  punch(hana, '出勤', s2, '2026-12-05T09:00');
  punch(hana, '退勤', s2, '2026-12-05T14:00');
  punch(hana, '退勤', s2, '2026-12-06T14:00');     // 出勤なしの退勤
});

step('現場の一覧は最近使った順', () => {
  g.setNow(jst('2026-12-10T08:00'));
  const r = ok({ action: 'sites', token: hana });
  assert.strictEqual(r.sites[0].id, s2);
});

step('集計：日当の分け方・休憩・交通費・打刻もれ', () => {
  const sum = ok({ action: 'admin.summary', token: admin, month: '2026-12' });
  const t = sum.workers.find((w) => w.workerId === taroId);
  const bySite = Object.fromEntries(t.sites.map((s) => [s.siteName, s]));
  // 12/1：8h（4+4）→ 6h超なので休憩1h、日当2万と交通費千円を半分ずつ
  // 12/2：9h（表記ゆれ現場）／12/4：8h
  assert.strictEqual(bySite['鈴木様邸 キッチン'].pay, 10000);
  assert.strictEqual(bySite['鈴木様邸 キッチン'].transport, 500);
  assert.strictEqual(bySite['鈴木様邸 キッチン'].hours, 3.5);
  assert.strictEqual(bySite['田中様邸 浴室'].days, 2);
  assert.strictEqual(bySite['田中様邸 浴室'].pay, 30000);
  assert.strictEqual(bySite['田中邸 浴室'].pay, 20000);
  assert.strictEqual(t.totalDays, 3);
  assert.strictEqual(t.total, 60000 + 3000);
  assert.strictEqual(t.issues.length, 1);
  assert.match(t.issues[0].kind, /退勤の打刻がありません/);

  const h = sum.workers.find((w) => w.workerId === hanaId);
  // 日またぎ 8h → 休憩1h → 7h、12/5 5h → 休憩なし。計12h × 1500 = 18000
  assert.strictEqual(h.totalHours, 12);
  assert.strictEqual(h.totalPay, 18000);
  assert.strictEqual(h.issues.length, 1);
  assert.match(h.issues[0].kind, /出勤の打刻がありません/);
});

step('しばらく使っていない現場は recent=false（職人の一覧でかくす）', () => {
  g.setNow(jst('2026-10-01T09:00'));
  const old = ok({ action: 'createSite', token: taro, name: '古い現場' }).site.id;
  g.setNow(jst('2026-12-10T08:00'));
  const r = ok({ action: 'sites', token: taro });
  const by = Object.fromEntries(r.sites.map((x) => [x.id, x]));
  assert.strictEqual(by[old].recent, false);
  assert.strictEqual(by[s1].recent, true);   // 12/4 に打刻あり
  assert.strictEqual(r.hideRule.useDays, 30);
  g.setNow(jst('2027-01-20T08:00'));        // 最後の打刻から30日を過ぎた
  assert.strictEqual(ok({ action: 'sites', token: taro }).sites.find((x) => x.id === s1).recent, false);
  g.setNow(jst('2026-12-10T08:00'));
  ok({ action: 'admin.saveSite', token: admin, site: { id: old, state: '終了' } });
});

step('職人の履歴（日またぎの表示）', () => {
  const r = ok({ action: 'history', token: hana, month: '2026-12' });
  assert.strictEqual(r.totalDays, 2);
  const night = r.segments.find((x) => x.date === '2026-12-01');
  assert.strictEqual(night.outDate, '2026-12-02'); assert.strictEqual(night.hours, 7);
});

step('管理者が打刻もれを直す・追加・削除できる', () => {
  const list = ok({ action: 'admin.punches', token: admin, month: '2026-12', workerId: taroId });
  assert.strictEqual(list.issues.length, 1);
  ok({ action: 'admin.savePunch', token: admin, punch: { workerId: taroId, type: '退勤', local: '2026-12-03T17:00', siteId: s1 } });
  const after = ok({ action: 'admin.punches', token: admin, month: '2026-12', workerId: taroId });
  assert.strictEqual(after.issues.length, 0);
  const added = after.punches.find((p) => p.source === '管理者が追加');
  assert.strictEqual(added.atText, '2026/12/03 17:00');
  // 時刻を直す
  ok({ action: 'admin.savePunch', token: admin, punch: { id: added.id, type: '退勤', local: '2026-12-03T18:00', siteId: s1 } });
  assert.strictEqual(ok({ action: 'admin.punches', token: admin, month: '2026-12', workerId: taroId }).punches.find((p) => p.id === added.id).atText, '2026/12/03 18:00');
  // 花子の出勤なし退勤を削除
  const hp = ok({ action: 'admin.punches', token: admin, month: '2026-12', workerId: hanaId });
  ok({ action: 'admin.deletePunch', token: admin, id: hp.issues[0].punchId });
  assert.strictEqual(ok({ action: 'admin.punches', token: admin, month: '2026-12', workerId: hanaId }).issues.length, 0);
});

step('表記ゆれの現場を1つにまとめる', () => {
  ok({ action: 'admin.saveSite', token: admin, site: { id: s1, ledger: '台帳#R-2612 田中様邸' } });
  const r = ok({ action: 'admin.mergeSite', token: admin, fromId: s1dup, toId: s1 });
  assert.strictEqual(r.moved, 2);
  const sum = ok({ action: 'admin.summary', token: admin, month: '2026-12' });
  const t = sum.workers.find((w) => w.workerId === taroId);
  const tanaka = t.sites.find((s) => s.siteId === s1);
  assert.strictEqual(tanaka.days, 4);  // 12/1,2,3,4
  assert.strictEqual(tanaka.ledger, '台帳#R-2612 田中様邸');
  assert.ok(!ok({ action: 'sites', token: taro }).sites.some((s) => s.id === s1dup), 'まとめた現場は職人の一覧に出ない');
});

step('職人がマイページを保存できる', () => {
  ok({ action: 'saveProfile', token: taro, profile: { name: '山田工務 山田太郎', address: '東京都調布市1-2-3', invoiceNo: 'T1234567890123', bank: '〇〇銀行 調布支店 普通 1234567' } });
  assert.strictEqual(ok({ action: 'me', token: taro }).profile.invoiceNo, 'T1234567890123');
});

step('請求書PDF：未入力・打刻もれがあれば確認を求め、force で作れる', () => {
  const r1 = ok({ action: 'admin.createInvoice', token: admin, workerId: hanaId, month: '2026-12', addTax: false });
  assert.strictEqual(r1.needConfirm, true);
  assert.match(r1.warnings.join(), /未入力/);
  const r2 = ok({ action: 'admin.createInvoice', token: admin, workerId: taroId, month: '2026-12', addTax: true });
  assert.ok(r2.invoice, JSON.stringify(r2));
  // 太郎：日当 4日（12/1は半日分ずつ）= 20000*0.5 + 20000*3 = 70000、鈴木 10000、交通費 4000 → 小計84000、税8400
  assert.strictEqual(r2.invoice.amount, 92400);
  assert.strictEqual(r2.invoice.no, 'RHL-202612-' + taroId);
  const html = require('fs').readFileSync(g.files[0], 'utf8');
  assert.match(html, /アールホームリビング株式会社　御中/);
  assert.match(html, /T1234567890123/);
  assert.match(html, /2026年12月31日/);
  assert.match(html, /2027年1月31日/);
  const r3 = ok({ action: 'admin.createInvoice', token: admin, workerId: taroId, month: '2026-12', addTax: true });
  assert.strictEqual(r3.invoice.no, 'RHL-202612-' + taroId + '-2');
  const r4 = ok({ action: 'admin.createInvoice', token: admin, workerId: hanaId, month: '2026-12', addTax: false, force: true });
  assert.strictEqual(r4.invoice.amount, 18000);
});

step('月集計シートに出力（2回出しても重ならない）', () => {
  ok({ action: 'admin.exportSummary', token: admin, month: '2026-12' });
  const r = ok({ action: 'admin.exportSummary', token: admin, month: '2026-12' });
  assert.strictEqual(g.sheets['月集計'].rows.length - 1, r.rows);
  assert.strictEqual(r.rows, 3);
});

step('ログインを切ると、そのスマホは使えなくなる', () => {
  const extra = login('taro@example.com').token;
  assert.strictEqual(ok({ action: 'admin.workers', token: admin }).workers.find((w) => w.id === taroId).logins, 2);
  ok({ action: 'admin.revoke', token: admin, workerId: taroId });
  assert.match(ng({ action: 'me', token: taro }), /ログインしてください/);
  assert.match(ng({ action: 'me', token: extra }), /ログインしてください/);
  assert.strictEqual(ok({ action: 'me', token: hana }).role, 'worker');
});

step('ログアウト', () => {
  ok({ action: 'logout', token: hana });
  assert.match(ng({ action: 'me', token: hana }), /ログインしてください/);
});

step('シートの文字が日付や数式に化けないよう先頭に \' を付けている', () => {
  assert.strictEqual(g.ctx.cell_('2026-12-01'), "'2026-12-01");
  assert.strictEqual(g.ctx.cell_('=SUM(A1)'), "'=SUM(A1)");
  assert.strictEqual(g.ctx.cell_(12), 12);
});

step('交通費「別途計算」の人は交通費を計算に入れず、請求書に注記が出る', () => {
  // 前の版で作ったシート（交通費別途の列なし）でも動くか
  const head = g.sheets['職人'].rows[0]; head.length = 11; g.ctx.headerOk_ = {}; // 本番は毎回まっさらで動く
  const id = ok({ action: 'admin.saveWorker', token: admin, worker: { name: '別途次郎', email: 'jiro@example.com', payType: '日当', rate: 15000, transport: 2000, transportSeparate: true } }).worker.id;
  assert.strictEqual(g.sheets['職人'].rows[0][11], '交通費別途');
  const w = ok({ action: 'admin.workers', token: admin }).workers.find((x) => x.id === id);
  assert.strictEqual(w.transportSeparate, true); assert.strictEqual(w.transport, 2000);
  const jiro = login('jiro@example.com').token;
  ok({ action: 'saveProfile', token: jiro, profile: { name: '別途次郎', address: '東京都', bank: '銀行' } });
  punch(jiro, '出勤', s2, '2026-12-08T08:00'); punch(jiro, '退勤', s2, '2026-12-08T17:00');
  const sw = ok({ action: 'admin.summary', token: admin, month: '2026-12' }).workers.find((x) => x.workerId === id);
  assert.strictEqual(sw.totalTransport, 0); assert.strictEqual(sw.total, 15000); assert.strictEqual(sw.transportSeparate, true);
  const inv = ok({ action: 'admin.createInvoice', token: admin, workerId: id, month: '2026-12', addTax: false });
  assert.strictEqual(inv.invoice.amount, 15000);
  assert.match(require('fs').readFileSync(g.files[g.files.length - 1], 'utf8'), /交通費は別途精算/);
  // チェックを外すと計算に入る
  ok({ action: 'admin.saveWorker', token: admin, worker: { id, name: '別途次郎', email: 'jiro@example.com', payType: '日当', rate: 15000, transport: 2000, transportSeparate: false } });
  assert.strictEqual(ok({ action: 'admin.summary', token: admin, month: '2026-12' }).workers.find((x) => x.workerId === id).total, 17000);
});

console.log('\nすべてのテストに通りました');
