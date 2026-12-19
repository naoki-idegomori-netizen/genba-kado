// ブラウザでの通しテスト（スマホ表示・GPS）：node test/e2e.js [スクリーンショットの保存先]
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { chromium, devices } = require('playwright');
const { start } = require('./server');

const shots = process.argv[2] || path.join(__dirname, 'out', 'shots');
fs.mkdirSync(shots, { recursive: true });
const step = async (name, fn) => { await fn(); console.log('✔ ' + name); };

(async () => {
  const { server, g, url } = await start(8787);
  const browser = await chromium.launch();
  const errors = [];
  const watch = (page, who) => {
    page.on('pageerror', (e) => errors.push(who + ': ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(who + ' console: ' + m.text()); });
  };
  const codeFor = (email) => {
    const m = [...g.mails].reverse().find((x) => x.to === email);
    return m.subject.match(/(\d{6})/)[1];
  };
  async function login(page, email) {
    g.ctx.CacheService.getScriptCache().remove('otp-wait:' + email); // 1分待ちを飛ばす
    await page.goto(url);
    await page.fill('input[name=email]', email);
    await page.click('#go');
    await page.waitForSelector('input[name=code]');
    await page.fill('input[name=code]', codeFor(email));
    await page.click('#go');
    await page.waitForSelector('#tabs:not([hidden])');
  }

  try {
    // ---------- 管理者（パソコン）----------
    const adminCtx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    const admin = await adminCtx.newPage(); watch(admin, '管理者');

    await step('管理者がログインして職人を登録', async () => {
      await login(admin, 'boss@example.com');
      await admin.click('button[data-tab=a-workers]');
      await admin.click('#add');
      await admin.fill('dialog input[name=name]', '山田太郎');
      await admin.fill('dialog input[name=email]', 'taro@example.com');
      await admin.selectOption('dialog select[name=payType]', '日当');
      await admin.fill('dialog input[name=rate]', '20000');
      await admin.fill('dialog input[name=transport]', '1000');
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('text=taro@example.com');
    });

    // ---------- 職人（iPhone・GPSあり）----------
    const phoneCtx = await browser.newContext({ ...devices['iPhone 13'], geolocation: { latitude: 35.6519, longitude: 139.5446, accuracy: 15 }, permissions: ['geolocation'] });
    const phone = await phoneCtx.newPage(); watch(phone, '職人');

    await step('職人がスマホでログイン', async () => {
      await login(phone, 'taro@example.com');
      await phone.waitForSelector('text=まだ現場がありません');
      await phone.screenshot({ path: path.join(shots, '01_職人_最初の画面.png') });
    });

    await step('職人が現場を作って選ぶ', async () => {
      await phone.click('#newSite');
      await phone.fill('dialog input[name=name]', '田中様邸 浴室リフォーム');
      await phone.click('dialog button[value=ok]');
      await phone.waitForSelector('.site-item.sel:has-text("田中様邸 浴室リフォーム")');
    });

    await step('出勤（GPSつき）', async () => {
      await phone.click('#pin');
      await phone.waitForSelector('.status.on:has-text("田中様邸 浴室リフォーム")');
      const row = g.sheets['打刻'].rows[1];
      assert.strictEqual(row[5], '出勤');
      assert.strictEqual(row[6], 35.6519); assert.strictEqual(row[7], 139.5446); assert.strictEqual(row[8], 15);
      await phone.waitForTimeout(300);
      await phone.screenshot({ path: path.join(shots, '02_職人_出勤中.png') });
    });

    await step('閉じて開き直してもログインしたまま', async () => {
      const p2 = await phoneCtx.newPage(); watch(p2, '職人2');
      await p2.goto(url);
      await p2.waitForSelector('.status.on');
      await p2.close();
    });

    await step('2回目からは、通信を待たずにすぐ画面が出る', async () => {
      const p3 = await phoneCtx.newPage(); watch(p3, '職人3');
      let release;
      const gate = new Promise((r) => (release = r));
      await p3.route('**/api', async (route) => { await gate; await route.continue(); });
      const t0 = Date.now();
      await p3.goto(url);
      await p3.waitForSelector('.status.on:has-text("田中様邸 浴室リフォーム")', { timeout: 3000 });
      const ms = Date.now() - t0;
      assert.ok(await p3.$('body.syncing'), '更新中の表示が出ている');
      release();
      await p3.waitForSelector('body:not(.syncing)');
      console.log('   （通信を止めたまま ' + ms + 'ms で表示）');
      await p3.close();
    });

    await step('退勤（出勤した現場で記録）', async () => {
      // 出勤を8時間前にずらして、時間が出るようにする
      const r = g.sheets['打刻'].rows[1]; r[1] = r[1] - 8 * 3600000;
      await phone.click('#pout');
      await phone.waitForSelector('.status.off');
      assert.strictEqual(g.sheets['打刻'].rows[2][5], '退勤');
      assert.strictEqual(g.sheets['打刻'].rows[2][4], g.sheets['打刻'].rows[1][4]);
    });

    await step('退勤中にもう一度退勤を押すと確認が出る', async () => {
      await phone.click('#pout');
      await phone.waitForSelector('dialog[open] >> text=出勤が押されていません');
      await phone.click('dialog button[value=cancel]');
      assert.strictEqual(g.sheets['打刻'].rows.length, 3);
    });

    await step('履歴に出る', async () => {
      await phone.click('button[data-tab=history]');
      await phone.waitForSelector('text=田中様邸 浴室リフォーム');
      await phone.waitForSelector('.stat:has-text("1日")');
      await phone.screenshot({ path: path.join(shots, '03_職人_履歴.png'), fullPage: true });
    });

    await step('マイページに請求書の情報を入れる', async () => {
      await phone.click('button[data-tab=mypage]');
      await phone.fill('input[name=name]', '山田工務 山田太郎');
      await phone.fill('textarea[name=address]', '東京都調布市布田1-2-3');
      await phone.fill('input[name=invoiceNo]', 'T1234567890123');
      await phone.fill('textarea[name=bank]', '〇〇銀行 調布支店 普通 1234567 ヤマダ タロウ');
      await phone.click('#save');
      await phone.waitForSelector('.toast.ok');
      await phone.screenshot({ path: path.join(shots, '04_職人_マイページ.png'), fullPage: true });
    });

    await step('使っていない現場はかくれて、さがすと出る', async () => {
      g.setNow(Date.now() - 60 * 86400000);
      g.ctx.createSite_({ role: 'admin' }, '昔の現場 佐藤様邸');
      g.setNow(null);
      await phone.click('button[data-tab=punch]');
      await phone.waitForSelector('text=はかくしています');
      assert.strictEqual(await phone.$('.site-item:has-text("昔の現場")'), null);
      await phone.fill('#filter', '佐藤');
      await phone.waitForSelector('.site-item:has-text("昔の現場 佐藤様邸")');
      await phone.screenshot({ path: path.join(shots, '12_職人_さがす.png') });
      await phone.fill('#filter', '');
      await phone.waitForSelector('text=はかくしています');
    });

    await step('似た名前の現場を作ろうとすると「この現場ではありませんか？」が出る', async () => {
      const before = g.sheets['現場'].rows.length;
      await phone.click('#newSite');
      await phone.fill('dialog input[name=name]', '田中邸 浴室');
      await phone.click('dialog button[value=ok]');
      await phone.waitForSelector('dialog[open] >> text=この現場ではありませんか');
      await phone.screenshot({ path: path.join(shots, '13_職人_似た現場.png') });
      await phone.click('dialog [data-pick]');
      await phone.waitForSelector('.site-item.sel:has-text("田中様邸 浴室リフォーム")');
      assert.strictEqual(g.sheets['現場'].rows.length, before, '現場は増えない');
      // 「それでも新しく作る」なら作れる
      await phone.click('#newSite');
      await phone.fill('dialog input[name=name]', '田中様邸 浴室 2階');
      await phone.click('dialog button[value=ok]');
      await phone.waitForSelector('dialog[open] >> text=それでも新しく作る');
      await phone.click('dialog button[value=ok]');
      await phone.waitForSelector('.site-item.sel:has-text("田中様邸 浴室 2階")');
      assert.strictEqual(g.sheets['現場'].rows.length, before + 1);
    });

    // ---------- 職人（GPSを許可していないスマホ）----------
    await step('GPSが取れないときは「位置なしで記録」を選べる', async () => {
      const ctx2 = await browser.newContext({ ...devices['iPhone 13'] }); // 位置情報の許可なし
      const p = await ctx2.newPage(); watch(p, '職人(GPSなし)');
      await login(p, 'taro@example.com');
      await p.click('#pin');
      await p.waitForSelector('dialog[open] >> text=位置情報が取れません', { timeout: 20000 });
      await p.screenshot({ path: path.join(shots, '05_職人_GPSなしの確認.png') });
      await p.click('dialog button[value=ok]');
      await p.waitForSelector('.status.on');
      const last = g.sheets['打刻'].rows[g.sheets['打刻'].rows.length - 1];
      assert.strictEqual(last[6], '');
      await ctx2.close();
    });

    // ---------- 管理者の画面 ----------
    await step('管理者：打刻一覧に地図リンクと位置なし', async () => {
      await admin.click('button[data-tab=a-punches]');
      await admin.waitForSelector('a[href*="google.com/maps?q=35.6519,139.5446"]');
      await admin.waitForSelector('text=位置なし');
      await admin.screenshot({ path: path.join(shots, '06_管理者_打刻.png'), fullPage: true });
    });

    await step('管理者：打刻を追加するときは今の日時が入っている', async () => {
      await admin.click('#add');
      const v = await admin.inputValue('dialog input[name=local]');
      const now = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16);
      assert.ok(Math.abs(Date.parse(v + 'Z') - Date.parse(now + 'Z')) <= 120000, v + ' / ' + now);
      await admin.screenshot({ path: path.join(shots, '10_管理者_打刻追加.png') });
      await admin.click('dialog button[value=cancel]');
    });

    await step('管理者：現場に台帳名を付ける', async () => {
      await admin.click('button[data-tab=a-sites]');
      await admin.click('button[data-site]');
      await admin.fill('dialog input[name=ledger]', 'R-2612 田中様邸');
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('text=現場台帳：R-2612 田中様邸');
    });

    await step('管理者：集計と請求書PDF（打刻もれがあるので確認 → 作る）', async () => {
      await admin.click('button[data-tab=a-summary]');
      await admin.waitForSelector('.total-big');
      assert.match(await admin.textContent('.total-big'), /¥21,000/);
      await admin.screenshot({ path: path.join(shots, '07_管理者_集計.png'), fullPage: true });
      const popup = admin.waitForEvent('popup');
      await admin.click('button[data-inv]');
      await admin.waitForSelector('dialog[open] >> text=打刻もれ');
      await admin.click('dialog button[value=ok]');
      const pdf = await popup;
      await pdf.waitForLoadState();
      assert.match(await pdf.textContent('body'), /アールホームリビング株式会社　御中/);
      await pdf.setViewportSize({ width: 794, height: 1123 });
      await pdf.screenshot({ path: path.join(shots, '08_請求書.png') });
      await admin.waitForSelector('text=RHL-');
    });

    await step('管理者：月集計シートに出力', async () => {
      await admin.click('#export');
      await admin.waitForSelector('.toast.ok:has-text("月集計")');
      assert.strictEqual(g.sheets['月集計'].rows.length, 2);
    });

    await step('管理者：ログインを切ると職人は再ログインになる', async () => {
      await admin.click('button[data-tab=a-workers]');
      await admin.click('button[data-revoke]');
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('.toast.ok');
      await phone.reload();
      await phone.waitForSelector('input[name=email]');
    });

    await step('管理者：職人の画面をお試しで見る（記録は残らない）', async () => {
      await admin.click('button[data-tab=a-workers]');
      const before = g.sheets['打刻'].rows.length, sitesBefore = g.sheets['現場'].rows.length;
      await admin.click('#demo');
      await admin.waitForSelector('#demoBanner:has-text("お試し中")');
      await admin.waitForSelector('.site-item:has-text("田中様邸 浴室リフォーム")'); // 本物の現場が出る
      await admin.click('#newSite');
      await admin.fill('dialog input[name=name]', 'お試しの現場');
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('.site-item.sel:has-text("お試しの現場")');
      await admin.click('#pin');
      await admin.waitForSelector('dialog[open] >> text=位置情報が取れません', { timeout: 20000 });
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('.status.on:has-text("お試しの現場")');
      await admin.screenshot({ path: path.join(shots, '11_管理者_お試し.png') });
      await admin.click('#pout');
      await admin.waitForSelector('dialog[open] >> text=位置情報が取れません', { timeout: 20000 });
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('.status.off');
      await admin.click('button[data-tab=history]');
      await admin.waitForSelector('text=お試しの現場');
      assert.strictEqual(g.sheets['打刻'].rows.length, before, '打刻は増えない');
      assert.strictEqual(g.sheets['現場'].rows.length, sitesBefore, '現場は増えない');
      await admin.click('#demoExit');
      await admin.waitForSelector('#add:has-text("職人を登録")');
      assert.strictEqual(await admin.$('#demoBanner'), null);
    });

    await step('管理者：交通費「別途計算」にチェックすると入力欄が止まり、保存される', async () => {
      await admin.click('button[data-edit]');
      await admin.check('dialog input[name=transportSeparate]');
      assert.strictEqual(await admin.isDisabled('dialog input[name=transport]'), true);
      await admin.screenshot({ path: path.join(shots, '09_管理者_交通費別途.png') });
      await admin.click('dialog button[value=ok]');
      await admin.waitForSelector('text=交通費 別途');
      assert.strictEqual(g.sheets['職人'].rows[1][11], '別途');
      assert.strictEqual(g.sheets['職人'].rows[1][5], 1000); // 入れてあった額は消さない
    });

    assert.deepStrictEqual(errors, [], '画面のエラー：\n' + errors.join('\n'));
    console.log('\nブラウザのテストもすべて通りました。スクリーンショット：' + shots);
  } catch (e) {
    console.error('✘ 失敗：', e.message);
    if (errors.length) console.error(errors.join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
