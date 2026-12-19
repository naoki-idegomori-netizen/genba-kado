/* アールホームリビング現場稼働記録アプリ — 画面 */
(function () {
  'use strict';

  var API_URL = (window.APP_CONFIG || {}).API_URL;
  var TOKEN_KEY = 'rhl-kado-token';
  var st = {
    token: localStorage.getItem(TOKEN_KEY),
    me: null,
    tab: null,
    month: thisMonth(),
    sites: [],
    selSite: null,
    siteFilter: '',
    admin: { workers: [], sites: [], workerFilter: '' }
  };
  var app = document.getElementById('app');

  /* ---------- 道具 ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function yen(n) { return '¥' + Math.round(Number(n) || 0).toLocaleString('ja-JP'); }
  function hours(n) { var t = Math.round((Number(n) || 0) * 60); return Math.floor(t / 60) + '時間' + (t % 60 ? (t % 60) + '分' : ''); }
  function thisMonth() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  function monthLabel(m) { return m.slice(0, 4) + '年' + Number(m.slice(5, 7)) + '月'; }
  function wdays(dateStr) { var d = new Date(dateStr + 'T00:00:00'); return '日月火水木金土'[d.getDay()]; }
  function $(sel) { return app.querySelector(sel); }
  function $$(sel) { return Array.prototype.slice.call(app.querySelectorAll(sel)); }

  var toastTimer;
  function toast(msg, kind) {
    var t = document.getElementById('toast');
    t.textContent = msg; t.className = 'toast ' + (kind || ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, kind === 'err' ? 5000 : 3000);
  }

  function api(action, data) {
    if (st.demo && DEMO[action]) {
      try { return Promise.resolve(DEMO[action](data || {})); } catch (e) { return Promise.reject(e); }
    }
    if (!API_URL || /XXXX/.test(API_URL)) return Promise.reject(new Error('config.js にサーバーのURLが入っていません'));
    var body = Object.assign({ action: action, token: st.token }, data || {});
    return fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .catch(function () { throw new Error('通信できませんでした。電波の良いところで、もう一度押してください'); })
      .then(function (j) {
        if (!j.ok) {
          if (j.error === 'ログインしてください' && action !== 'verifyCode') { forget(); render(); }
          throw new Error(j.error);
        }
        if (!READ_ACTIONS[action] && action !== 'verifyCode') cacheClear();
        return j.data;
      });
  }

  function forget() { st.token = null; st.me = null; localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ME_KEY); cacheClear(); }

  /* ---------- 前に見た画面を覚えておく（開いた瞬間に出して、裏で最新にする） ---------- */
  var ME_KEY = 'rhl-kado-me';
  var CACHE_PREFIX = 'rhl-kado-cache:';
  var READ_ACTIONS = { me: 1, sites: 1, history: 1, 'admin.workers': 1, 'admin.sites': 1, 'admin.refs': 1, 'admin.punches': 1, 'admin.summary': 1, 'admin.invoices': 1, requestCode: 1 };
  function cacheGet(k) { try { return JSON.parse(localStorage.getItem(CACHE_PREFIX + k)); } catch (e) { return null; } }
  function cacheSet(k, v) { try { localStorage.setItem(CACHE_PREFIX + k, JSON.stringify(v)); } catch (e) { /* いっぱいなら覚えない */ } }
  function cacheClear() {
    Object.keys(localStorage).forEach(function (k) { if (k.indexOf(CACHE_PREFIX) === 0) localStorage.removeItem(k); });
  }
  function saveMe() { if (st.me && !st.demo) localStorage.setItem(ME_KEY, JSON.stringify(st.me)); }
  function setSyncing(on) { document.body.classList.toggle('syncing', !!on); }
  function isTyping() {
    var a = document.activeElement;
    return a && app.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
  }
  function swr(key, fetcher, draw) {
    if (st.demo) return fetcher().then(draw);
    key = st.me.role + ':' + key;
    var seq = st.viewSeq, cached = cacheGet(key), shown = false;
    if (cached) { draw(cached); shown = true; setSyncing(true); }
    return fetcher().then(function (d) {
      setSyncing(false);
      cacheSet(key, d);
      if (seq !== st.viewSeq) return;
      if (shown && JSON.stringify(d) === JSON.stringify(cached)) return;
      if (shown && (dlg.open || isTyping())) return;
      draw(d);
    }, function (err) {
      setSyncing(false);
      if (shown && seq === st.viewSeq) { toast(err.message, 'err'); return; }
      throw err;
    });
  }

  /* ---------- ダイアログ ---------- */
  var dlg = document.getElementById('dlg');
  var dlgForm = document.getElementById('dlgForm');
  function openDialog(html, onAction) {
    dlgForm.innerHTML = html;
    dlgForm.onsubmit = function (e) {
      var v = e.submitter && e.submitter.value;
      if (!v || v === 'cancel') return; // そのまま閉じる
      e.preventDefault();
      var fd = {};
      new FormData(dlgForm).forEach(function (val, key) { fd[key] = val; });
      $$btns(true);
      Promise.resolve(onAction(v, fd)).then(function (keep) {
        $$btns(false);
        if (keep !== true) dlg.close();
      }, function (err) {
        $$btns(false);
        var box = dlgForm.querySelector('.dlg-err');
        if (box) { box.textContent = err.message; box.hidden = false; } else toast(err.message, 'err');
      });
    };
    dlg.showModal();
    var first = dlgForm.querySelector('input:not([type=hidden]),select,textarea');
    if (first && !('ontouchstart' in window)) first.focus();
  }
  function $$btns(dis) { Array.prototype.forEach.call(dlgForm.querySelectorAll('button'), function (b) { b.disabled = dis; }); }
  function confirmDialog(title, msg, okLabel) {
    return new Promise(function (resolve) {
      openDialog('<h3>' + esc(title) + '</h3><div>' + msg + '</div><div class="actions">' +
        '<button value="cancel" formnovalidate>やめる</button><button value="ok" class="btn-primary">' + esc(okLabel || 'OK') + '</button></div>',
        function () { resolve(true); });
      dlg.addEventListener('close', function onClose() { dlg.removeEventListener('close', onClose); resolve(false); });
    });
  }

  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.innerHTML; btn.disabled = true; btn.innerHTML = label || '送信中…'; }
    else { btn.disabled = false; if (btn.dataset.label) btn.innerHTML = btn.dataset.label; }
  }

  /* ---------- 画面の切り替え ---------- */
  var WORKER_TABS = [['punch', '⏱', '打刻'], ['history', '📋', '履歴'], ['mypage', '👤', 'マイページ']];
  var ADMIN_TABS = [['a-punches', '⏱', '打刻'], ['a-summary', '💴', '集計・請求書'], ['a-sites', '🏠', '現場'], ['a-workers', '👷', '職人']];

  function render() {
    var tabs = document.getElementById('tabs');
    var barUser = document.getElementById('barUser');
    if (!st.token || !st.me) {
      tabs.hidden = true; barUser.textContent = '';
      return renderLogin();
    }
    var defs = st.me.role === 'admin' ? ADMIN_TABS : WORKER_TABS;
    if (!st.tab || !defs.some(function (d) { return d[0] === st.tab; })) st.tab = defs[0][0];
    barUser.textContent = st.me.role === 'admin' ? '管理者' : st.me.name + ' さん';
    tabs.hidden = false;
    tabs.innerHTML = defs.map(function (d) {
      return '<button data-tab="' + d[0] + '" class="' + (st.tab === d[0] ? 'on' : '') + '"><span class="ic">' + d[1] + '</span>' + d[2] + '</button>';
    }).join('');
    Array.prototype.forEach.call(tabs.querySelectorAll('button'), function (b) {
      b.onclick = function () { st.tab = b.dataset.tab; render(); window.scrollTo(0, 0); };
    });
    st.viewSeq = (st.viewSeq || 0) + 1;
    var banner = document.getElementById('demoBanner');
    if (st.demo) {
      if (!banner) {
        banner = document.createElement('div'); banner.id = 'demoBanner'; banner.className = 'demo-banner';
        document.body.insertBefore(banner, app);
      }
      banner.innerHTML = '<span>お試し中：職人さんの画面です。押しても記録は残りません</span><button class="btn-sm" id="demoExit">管理者の画面に戻る</button>';
      document.getElementById('demoExit').onclick = exitDemo;
    } else if (banner) banner.remove();
    app.innerHTML = '<div class="loading">読み込み中…</div>';
    var views = {
      punch: viewPunch, history: viewHistory, mypage: viewMypage,
      'a-punches': viewAdminPunches, 'a-summary': viewAdminSummary, 'a-sites': viewAdminSites, 'a-workers': viewAdminWorkers
    };
    var mySeq = st.viewSeq;
    Promise.resolve(views[st.tab]()).catch(function (e) {
      if (mySeq !== st.viewSeq) return; // もう別の画面（ログインなど）に変わっている
      app.innerHTML = '<div class="alert err">' + esc(e.message) + '</div><button class="btn-block" id="retry">もう一度読み込む</button>';
      $('#retry').onclick = render;
    });
  }

  /* ---------- ログイン ---------- */
  function renderLogin(step, email) {
    if (step === 'code') {
      app.innerHTML = '<div class="login card"><div class="logo"><b>ログインコードを入力</b><span class="muted">' + esc(email) + ' に6桁のコードを送りました</span></div>' +
        '<form id="f"><label>ログインコード（6桁）</label><input class="code-input" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required>' +
        '<div class="spacer"></div><button class="btn-primary btn-block" id="go">ログイン</button></form>' +
        '<div class="spacer"></div><button class="btn-block" id="back">メールアドレスを入れ直す</button>' +
        '<p class="muted small">メールが届かないときは、迷惑メールのフォルダも見てください。</p></div>';
      $('#back').onclick = function () { renderLogin(); };
      $('#f').onsubmit = function (e) {
        e.preventDefault();
        var btn = $('#go'); busy(btn, true, '確認中…');
        api('verifyCode', { email: email, code: e.target.code.value }).then(function (d) {
          st.token = d.token; st.me = d.me; localStorage.setItem(TOKEN_KEY, d.token); cacheClear(); saveMe();
          st.tab = null; render(); toast('ログインしました', 'ok');
        }).catch(function (err) { busy(btn, false); toast(err.message, 'err'); });
      };
      return;
    }
    app.innerHTML = '<div class="login card"><div class="logo"><b>現場稼働記録</b><span class="muted">アールホームリビング株式会社</span></div>' +
      '<form id="f"><label>メールアドレス</label><input type="email" name="email" autocomplete="email" required value="' + esc(email || '') + '">' +
      '<div class="spacer"></div><button class="btn-primary btn-block" id="go">ログインコードを送る</button></form>' +
      '<p class="muted small">一度ログインすると、このスマホではログインしたままになります。</p></div>';
    $('#f').onsubmit = function (e) {
      e.preventDefault();
      var em = e.target.email.value.trim();
      var btn = $('#go'); busy(btn, true);
      api('requestCode', { email: em }).then(function () { renderLogin('code', em); })
        .catch(function (err) { busy(btn, false); toast(err.message, 'err'); });
    };
  }

  /* ---------- 職人：打刻 ---------- */
  function viewPunch() {
    return swr('sites', function () { return api('sites'); }, function (d) {
      if (d.me) { st.me = d.me; saveMe(); }
      st.sites = d.sites; st.me.status = d.status; st.hideRule = d.hideRule || { useDays: 30 };
      if (d.status.working) st.selSite = d.status.siteId;
      if (!st.selSite || !st.sites.some(function (s) { return s.id === st.selSite; })) st.selSite = st.sites[0] ? st.sites[0].id : null;
      drawPunch();
    });
  }

  function drawPunch() {
    var s = st.me.status || {};
    var status = s.working
      ? '<div class="status on">出勤中<div class="big">' + esc(s.siteName) + '</div><span class="small">' + esc(s.sinceText) + ' から</span></div>'
      : '<div class="status off">いまは退勤しています' + (s.lastOut ? '<div class="small">前回の退勤：' + esc(s.lastOut) + '</div>' : '') + '</div>';
    var f = normName(st.siteFilter);
    var hidden = st.sites.filter(function (x) { return x.recent === false && x.id !== st.selSite; }).length;
    // さがしているときは全部から、そうでないときは最近の現場だけ
    var list = st.sites.filter(function (x) {
      return f ? normName(x.name).indexOf(f) >= 0 : (x.recent !== false || x.id === st.selSite);
    });
    var items = list.map(function (x) {
      return '<button class="site-item ' + (x.id === st.selSite ? 'sel' : '') + '" data-id="' + esc(x.id) + '"><span class="dot"></span><span>' + esc(x.name) + '</span></button>';
    }).join('') || '<div class="muted">' + (st.sites.length ? '見つかりません' : 'まだ現場がありません。下の「新しい現場を作る」から作ってください') + '</div>';
    app.innerHTML = status +
      '<div class="card"><h3>現場を選ぶ</h3>' +
      (st.sites.length > 6 || hidden ? '<input id="filter" placeholder="' + (hidden ? '現場名でさがす（かくれている現場も出ます）' : '現場名でさがす') + '" value="' + esc(st.siteFilter) + '"><div class="spacer"></div>' : '') +
      '<div class="site-list" id="siteList">' + items + '</div>' +
      (!f && hidden ? '<p class="muted small">' + (st.hideRule || {}).useDays + '日使っていない現場（' + hidden + '件）はかくしています。上の欄で名前をさがすと出ます。</p>' : '') +
      '<div class="spacer"></div><button class="btn-block" id="newSite">＋ 新しい現場を作る</button></div>' +
      '<div class="punch-buttons">' +
      '<button class="punch punch-in ' + (s.working ? 'dim' : '') + '" id="pin">出勤<small>現場に着いた</small></button>' +
      '<button class="punch punch-out ' + (s.working ? '' : 'dim') + '" id="pout">退勤<small>作業が終わった</small></button></div>' +
      '<p class="muted small" style="text-align:center">押したときの位置（GPS）も一緒に記録します</p>';
    $$('#siteList .site-item').forEach(function (b) { b.onclick = function () { st.selSite = b.dataset.id; drawPunch(); }; });
    var filter = $('#filter');
    if (filter) filter.oninput = function () {
      st.siteFilter = filter.value; var pos = filter.selectionStart; drawPunch();
      var nf = $('#filter'); nf.focus(); nf.setSelectionRange(pos, pos);
    };
    $('#newSite').onclick = newSiteDialog;
    $('#pin').onclick = function () { doPunch('出勤', this); };
    $('#pout').onclick = function () { doPunch('退勤', this); };
  }

  function normName(n) { return String(n || '').replace(/[\s　]+/g, '').toLowerCase().normalize('NFKC'); }
  function coreName(n) { return normName(n).replace(/様邸|様宅|さん|様|邸|宅|工事|現場|改修|リフォーム|新築/g, ''); }
  function bigrams(t) { var a = []; for (var i = 0; i < t.length - 1; i++) a.push(t.slice(i, i + 2)); return a; }
  function similarName(a, b) {
    var x = coreName(a), y = coreName(b);
    if (x.length >= 2 && y.length >= 2 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0)) return true;
    var bx = bigrams(x), by = bigrams(y);
    if (!bx.length || !by.length) return false;
    var hit = 0, pool = by.slice();
    bx.forEach(function (g) { var i = pool.indexOf(g); if (i >= 0) { hit++; pool.splice(i, 1); } });
    return 2 * hit / (bx.length + by.length) >= 0.6;
  }
  function pickSite(id) {
    st.selSite = id; st.siteFilter = '';
    dlg.close(); drawPunch(); toast('現場を選びました', 'ok');
  }

  function newSiteDialog() {
    openDialog('<h3>新しい現場を作る</h3><label>現場名</label><input name="name" required maxlength="40" placeholder="例：田中様邸 浴室リフォーム">' +
      '<input type="hidden" name="force" value=""><div id="similar"></div>' +
      '<p class="muted small">似た名前の現場があるときは、先にお知らせします。</p><div class="dlg-err alert err" hidden></div>' +
      '<div class="actions"><button value="cancel" formnovalidate>やめる</button><button value="ok" class="btn-primary" id="mkSite">作る</button></div>',
      function (v, fd) {
        if (!fd.force) {
          var cands = st.sites.filter(function (x) { return similarName(x.name, fd.name); }).slice(0, 5);
          if (cands.length) {
            var box = dlgForm.querySelector('#similar');
            box.innerHTML = '<div class="alert warn"><b>この現場ではありませんか？</b><div class="site-list" style="margin-top:8px">' +
              cands.map(function (x) { return '<button type="button" class="site-item" data-pick="' + esc(x.id) + '"><span class="dot"></span><span>' + esc(x.name) + '</span></button>'; }).join('') +
              '</div><div class="small" style="margin-top:6px">ちがうときは「それでも新しく作る」を押してください。</div></div>';
            Array.prototype.forEach.call(box.querySelectorAll('[data-pick]'), function (b) { b.onclick = function () { pickSite(b.dataset.pick); }; });
            dlgForm.elements.force.value = '1';
            dlgForm.querySelector('#mkSite').textContent = 'それでも新しく作る';
            dlgForm.elements.name.oninput = function () { dlgForm.elements.force.value = ''; box.innerHTML = ''; dlgForm.querySelector('#mkSite').textContent = '作る'; };
            return true;
          }
        }
        return api('createSite', { name: fd.name }).then(function (d) {
          if (!st.sites.some(function (x) { return x.id === d.site.id; })) st.sites.unshift(d.site);
          st.selSite = d.site.id; st.siteFilter = '';
          rememberSites();
          drawPunch();
          toast(d.existed ? '同じ名前の現場を選びました' : '現場を作りました', 'ok');
        });
      });
  }

  function rememberSites() {
    if (st.demo) return;
    saveMe();
    cacheSet(st.me.role + ':sites', { sites: st.sites, status: st.me.status, hideRule: st.hideRule, me: st.me });
  }

  function getPosition() {
    return new Promise(function (resolve, reject) {
      if (!navigator.geolocation) return reject(new Error('このスマホでは位置情報が使えません'));
      navigator.geolocation.getCurrentPosition(function (p) { resolve(p.coords); }, function (err) {
        var msg = { 1: '位置情報の利用が許可されていません', 2: '位置情報が取れませんでした', 3: '位置情報の取得に時間がかかりすぎました' }[err.code] || '位置情報が取れませんでした';
        reject(new Error(msg));
      }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
    });
  }

  function doPunch(type, btn) {
    var s = st.me.status || {};
    var siteId = (type === '退勤' && s.working) ? s.siteId : st.selSite;
    if (!siteId) return toast('先に現場を選んでください', 'err');
    var siteName = (st.sites.filter(function (x) { return x.id === siteId; })[0] || {}).name || s.siteName;
    var pre = Promise.resolve(true);
    if (type === '出勤' && s.working) pre = confirmDialog('まだ退勤していません', '<p>「' + esc(s.siteName) + '」の退勤が押されていません。<br>このまま「' + esc(siteName) + '」で出勤しますか？</p><p class="muted small">押し忘れは、あとで管理者が直せます。</p>', '出勤する');
    if (type === '退勤' && !s.working) pre = confirmDialog('出勤が押されていません', '<p>出勤の記録がないまま「' + esc(siteName) + '」で退勤しますか？</p>', '退勤する');
    pre.then(function (go) {
      if (!go) return;
      busy(btn, true, '位置を確認中…');
      return getPosition().then(function (c) { return { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy }; }, function (err) {
        busy(btn, false);
        return confirmDialog('位置情報が取れません', '<p>' + esc(err.message) + '。</p><p>位置なしで記録しますか？</p><p class="muted small">iPhoneは「設定 → プライバシー → 位置情報 → Safari」で「使用中のみ許可」にしてください。</p>', '位置なしで記録').then(function (ok) {
          if (!ok) return null;
          busy(btn, true, '記録中…');
          return {};
        });
      }).then(function (pos) {
        if (!pos) return;
        btn.innerHTML = '記録中…';
        return api('punch', Object.assign({ type: type, siteId: siteId }, pos)).then(function (d) {
          st.me.status = d.status; rememberSites();
          busy(btn, false);
          toast(type + 'しました（' + d.punch.atText.slice(11) + '・' + d.punch.siteName + '）', 'ok');
          if (navigator.vibrate) navigator.vibrate(80);
          drawPunch();
        });
      });
    }).catch(function (err) { busy(btn, false); toast(err.message, 'err'); });
  }

  /* ---------- 職人：履歴 ---------- */
  function viewHistory() {
    var month = st.month;
    return swr('history:' + month, function () { return api('history', { month: month }); }, function (d) {
      var byDate = {};
      d.segments.forEach(function (g) { (byDate[g.date] = byDate[g.date] || []).push(g); });
      var rows = Object.keys(byDate).sort().reverse().map(function (date) {
        return byDate[date].map(function (g, i) {
          return '<tr><td>' + (i === 0 ? Number(date.slice(8)) + '日（' + wdays(date) + '）' : '') + '</td><td>' + esc(g.siteName) + '</td><td class="r">' + g.inText + '〜' + (g.outDate !== g.date ? '翌' : '') + g.outText + '</td><td class="r">' + hours(g.hours) + '</td></tr>';
        }).join('');
      }).join('');
      app.innerHTML = '<div class="row"><input type="month" id="month" value="' + st.month + '" class="grow"></div><div class="spacer"></div>' +
        '<div class="stats"><div class="stat"><div class="k">稼働日数</div><div class="v">' + d.totalDays + '日</div></div>' +
        '<div class="stat"><div class="k">稼働時間（休憩を引いた時間）</div><div class="v">' + hours(d.totalHours) + '</div></div></div>' +
        (d.issues.length ? '<div class="alert warn"><b>確認が必要な打刻</b><ul class="issue-list">' + d.issues.map(function (x) { return '<li>' + esc(x.atText) + ' ' + esc(x.siteName) + '：' + esc(x.kind) + '</li>'; }).join('') + '</ul><span class="small">押し忘れは管理者に連絡してください。</span></div>' : '') +
        '<div class="card scroll-x">' + (rows ? '<table class="list"><tr><th>日付</th><th>現場</th><th class="r">時間帯</th><th class="r">時間</th></tr>' + rows + '</table>' : '<div class="muted">この月の記録はありません</div>') + '</div>' +
        '<p class="muted small">1日6時間を超えたときは、休憩1時間を引いて表示しています。</p>';
      $('#month').onchange = function () { st.month = this.value || thisMonth(); render(); };
    });
  }

  /* ---------- 職人：マイページ ---------- */
  function viewMypage() {
    var p = st.me.profile || {};
    app.innerHTML = '<div class="card"><h3>請求書に載せる情報</h3><p class="muted small">月末の請求書（' + esc('アールホームリビング株式会社') + ' あて）に、そのまま載ります。</p>' +
      '<form id="f"><label>氏名（屋号があれば屋号も）</label><input name="name" maxlength="60" value="' + esc(p.name) + '" placeholder="例：山田工務 山田太郎">' +
      '<label>住所</label><textarea name="address" maxlength="120" placeholder="例：〒182-0000 東京都調布市…">' + esc(p.address) + '</textarea>' +
      '<label>インボイス登録番号（ある人だけ）</label><input name="invoiceNo" maxlength="20" value="' + esc(p.invoiceNo) + '" placeholder="T から始まる13桁の番号">' +
      '<label>振込先</label><textarea name="bank" maxlength="200" placeholder="例：〇〇銀行 〇〇支店 普通 1234567 ヤマダ タロウ">' + esc(p.bank) + '</textarea>' +
      '<div class="spacer"></div><button class="btn-primary btn-block" id="save">保存する</button></form></div>' +
      '<div class="card"><h3>ログイン</h3><p class="muted small">' + esc(st.me.email) + ' でログインしています。このスマホでは、ログアウトを押すまでログインしたままです。</p>' +
      '<p class="muted small">ホーム画面に追加しておくと、アプリのように開けます（iPhone：共有ボタン →「ホーム画面に追加」）。</p>' +
      '<button class="btn-danger btn-block" id="logout">ログアウト</button></div>';
    $('#f').onsubmit = function (e) {
      e.preventDefault();
      var f = e.target, btn = $('#save'); busy(btn, true, '保存中…');
      api('saveProfile', { profile: { name: f.name.value, address: f.address.value, invoiceNo: f.invoiceNo.value, bank: f.bank.value } })
        .then(function (d) { st.me.profile = d.profile; saveMe(); busy(btn, false); toast('保存しました', 'ok'); })
        .catch(function (err) { busy(btn, false); toast(err.message, 'err'); });
    };
    $('#logout').onclick = st.demo ? exitDemo : logoutFlow;
    if (st.demo) $('#logout').textContent = 'お試しを終わる（管理者の画面に戻る）';
  }

  function logoutFlow() {
    confirmDialog('ログアウト', '<p>ログアウトすると、次はメールのコードでログインし直しになります。</p>', 'ログアウトする').then(function (ok) {
      if (!ok) return;
      api('logout').catch(function () { }).then(function () { forget(); render(); });
    });
  }

  /* ---------- 管理者：共通 ---------- */
  // 職人と現場の一覧（新しいサーバーなら1回で、前のサーバーなら2回で取る）
  function fetchRefs() {
    return api('admin.refs').catch(function (e) {
      if (!/できません/.test(e.message)) throw e;
      return Promise.all([api('admin.workers'), api('admin.sites')]).then(function (r) {
        return { workers: r[0].workers, adminEmail: r[0].adminEmail, sites: r[1].sites };
      });
    });
  }
  function applyRefs(r) { st.admin.workers = r.workers; st.admin.sites = r.sites; st.admin.adminEmail = r.adminEmail; }
  function loadRefs() { return fetchRefs().then(applyRefs); }
  function monthBar(extra) {
    return '<div class="row"><input type="month" id="month" value="' + st.month + '" class="grow" style="max-width:220px">' + (extra || '') + '</div><div class="spacer"></div>';
  }
  function bindMonth() { $('#month').onchange = function () { st.month = this.value || thisMonth(); render(); }; }
  function siteOptions(selected, includeMerged) {
    return st.admin.sites.filter(function (s) { return includeMerged || s.state !== '統合済' || s.id === selected; })
      .map(function (s) { return '<option value="' + esc(s.id) + '"' + (s.id === selected ? ' selected' : '') + '>' + esc(s.name) + (s.state === '終了' ? '（終了）' : '') + '</option>'; }).join('');
  }
  function workerOptions(selected, withAll) {
    return (withAll ? '<option value="">全員</option>' : '') + st.admin.workers.map(function (w) {
      return '<option value="' + esc(w.id) + '"' + (w.id === selected ? ' selected' : '') + '>' + esc(w.name) + '</option>';
    }).join('');
  }

  /* ---------- 管理者：打刻 ---------- */
  function viewAdminPunches() {
    var month = st.month, wf = st.admin.workerFilter;
    return swr('punches:' + month + ':' + wf, function () {
      return api('admin.punches', { month: month, workerId: wf, withRefs: true }).then(function (d) {
        return d.workers ? d : fetchRefs().then(function (r) { return Object.assign(d, r); });
      });
    }, function (d) {
      applyRefs(d);
      var rows = d.punches.map(function (p) {
        var loc = (p.lat !== '' && p.lat != null) ? '<a href="https://www.google.com/maps?q=' + p.lat + ',' + p.lng + '" target="_blank" rel="noopener">地図</a>' + (p.accuracy !== '' ? '<div class="muted small">±' + p.accuracy + 'm</div>' : '') : '<span class="tag warn">位置なし</span>';
        return '<tr><td>' + esc(p.atText.slice(5)) + '</td><td>' + esc(p.workerName) + '</td><td>' + esc(p.siteName) + '</td>' +
          '<td><span class="tag ' + (p.type === '出勤' ? 'in' : 'out') + '">' + p.type + '</span>' + (p.source !== 'スマホ' ? '<div class="muted small">' + esc(p.source) + '</div>' : '') + '</td>' +
          '<td>' + loc + '</td><td><button class="btn-sm" data-edit="' + esc(p.id) + '">直す</button></td></tr>';
      }).join('');
      app.innerHTML = monthBar('<select id="wf" class="grow" style="max-width:200px">' + workerOptions(st.admin.workerFilter, true) + '</select><button class="btn-primary" id="add">＋ 打刻を追加</button>') +
        (d.issues.length ? '<div class="alert warn"><b>確認が必要な打刻（' + d.issues.length + '件）</b><ul class="issue-list">' + d.issues.map(function (x) {
          return '<li>' + esc(x.atText) + ' ' + esc(x.workerName) + '・' + esc(x.siteName) + '：' + esc(x.kind) + ' <a href="#" data-edit="' + esc(x.punchId) + '">直す</a></li>';
        }).join('') + '</ul></div>' : '<div class="alert ok">打刻もれはありません</div>') +
        '<div class="card scroll-x">' + (rows ? '<table class="list"><tr><th>日時</th><th>職人</th><th>現場</th><th>種別</th><th>位置</th><th></th></tr>' + rows + '</table>' : '<div class="muted">この月の打刻はありません</div>') + '</div>';
      bindMonth();
      $('#wf').onchange = function () { st.admin.workerFilter = this.value; render(); };
      $('#add').onclick = function () { punchDialog(null); };
      $$('[data-edit]').forEach(function (b) {
        b.onclick = function (e) { e.preventDefault(); punchDialog(d.punches.filter(function (p) { return p.id === b.dataset.edit; })[0] || { id: b.dataset.edit, missing: true }); };
      });
    });
  }

  function punchDialog(p) {
    if (p && p.missing) return toast('この打刻は別の月です。月を切り替えてください', 'err');
    var isNew = !p;
    // 追加のときは、今の日時（日本時間）を最初から入れておく
    var nowJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16);
    p = p || { type: '出勤', local: nowJst, siteId: '', workerId: st.admin.workerFilter };
    openDialog('<h3>' + (isNew ? '打刻を追加' : '打刻を直す') + '</h3>' +
      (isNew ? '<label>職人</label><select name="workerId" required>' + workerOptions(p.workerId, false) + '</select>' : '<p class="muted small">' + esc(p.workerName) + ' さん・最初の記録 ' + esc(p.atText) + '</p>') +
      '<label>種別</label><select name="type"><option' + (p.type === '出勤' ? ' selected' : '') + '>出勤</option><option' + (p.type === '退勤' ? ' selected' : '') + '>退勤</option></select>' +
      '<label>日時</label><input type="datetime-local" name="local" required value="' + esc(p.local) + '">' +
      '<label>現場</label><select name="siteId" required>' + siteOptions(p.siteId) + '</select>' +
      '<div class="dlg-err alert err" hidden></div>' +
      '<div class="actions">' + (isNew ? '' : '<button value="delete" class="btn-danger" formnovalidate style="margin-right:auto">削除</button>') +
      '<button value="cancel" formnovalidate>やめる</button><button value="ok" class="btn-primary">保存</button></div>',
      function (v, fd) {
        if (v === 'delete') {
          if (!window.confirm('この打刻を削除しますか？')) return true;
          return api('admin.deletePunch', { id: p.id }).then(function () { toast('削除しました', 'ok'); render(); });
        }
        return api('admin.savePunch', { punch: { id: p.id, workerId: fd.workerId, type: fd.type, local: fd.local, siteId: fd.siteId } })
          .then(function () { toast('保存しました', 'ok'); render(); });
      });
  }

  /* ---------- 管理者：集計・請求書 ---------- */
  function viewAdminSummary() {
    var month = st.month;
    return swr('summary:' + month, function () { return api('admin.summary', { month: month }); }, function (d) {
      var grand = d.workers.reduce(function (a, w) { return a + w.total; }, 0);
      var cards = d.workers.map(function (w) {
        var rows = w.sites.map(function (s) {
          return '<tr><td>' + esc(s.siteName) + (s.ledger ? '<div class="muted small">台帳：' + esc(s.ledger) + '</div>' : '') + '</td><td class="r">' + s.days + '日</td><td class="r">' + hours(s.hours) + '</td><td class="r">' + yen(s.pay) + '</td><td class="r">' + yen(s.transport) + '</td><td class="r"><b>' + yen(s.total) + '</b></td></tr>';
        }).join('');
        var inv = w.invoices.map(function (x) { return '<li><a href="' + esc(x.url) + '" target="_blank" rel="noopener">' + esc(x.no) + '</a>　' + yen(x.amount) + '　<span class="muted small">' + esc(x.createdAt) + '</span></li>'; }).join('');
        return '<div class="card"><div class="wcard-head"><h3>' + esc(w.name) + ' <span class="tag">' + esc(w.payType) + ' ' + yen(w.rate) + (w.transportSeparate ? '・交通費 別途' : w.transport ? '・交通費 ' + yen(w.transport) + '/日' : '') + '</span></h3><span class="total-big">' + yen(w.total) + '</span></div>' +
          '<div class="muted small">' + w.totalDays + '日・' + hours(w.totalHours) + '（報酬 ' + yen(w.totalPay) + ' ＋ 交通費 ' + yen(w.totalTransport) + '）</div>' +
          (w.issues.length ? '<div class="alert warn" style="margin-top:8px">打刻もれ・要確認が ' + w.issues.length + ' 件あります（その分は集計に入っていません）。「打刻」タブで直してください。</div>' : '') +
          (rows ? '<div class="scroll-x"><table class="list"><tr><th>現場</th><th class="r">日数</th><th class="r">時間</th><th class="r">報酬</th><th class="r">交通費</th><th class="r">計</th></tr>' + rows + '</table></div>' : '<div class="muted">この月の稼働はありません</div>') +
          (rows ? '<div class="spacer"></div><div class="row"><label class="row" style="margin:0;color:var(--text)"><input type="checkbox" id="tax-' + esc(w.workerId) + '"' + (w.hasInvoiceNo ? ' checked' : '') + '> 消費税10%を加える</label>' +
            '<button class="btn-primary" data-inv="' + esc(w.workerId) + '">請求書PDFを作る</button></div>' +
            (w.profileMissing.length ? '<div class="muted small">マイページ未入力：' + esc(w.profileMissing.join('・')) + '</div>' : '') : '') +
          (inv ? '<div class="spacer"></div><div class="small"><b>作った請求書</b><ul class="issue-list">' + inv + '</ul></div>' : '') +
          '</div>';
      }).join('');
      app.innerHTML = monthBar('<button id="export">月集計シートに出力</button>') +
        '<div class="stats"><div class="stat"><div class="k">' + monthLabel(d.month) + 'の合計</div><div class="v">' + yen(grand) + '</div></div></div>' +
        (cards || '<div class="card muted">職人さんが登録されていません。「職人」タブから登録してください。</div>') +
        '<p class="muted small">時給の人は、1日6時間を超えたら休憩1時間を引いて計算しています。日当と交通費は1日分を、その日の現場ごとの時間の割合で分けています。</p>';
      bindMonth();
      $('#export').onclick = function () {
        var btn = this; busy(btn, true, '出力中…');
        api('admin.exportSummary', { month: st.month }).then(function (r) { busy(btn, false); toast('「' + r.sheetName + '」シートに ' + r.rows + ' 行出力しました', 'ok'); })
          .catch(function (err) { busy(btn, false); toast(err.message, 'err'); });
      };
      $$('[data-inv]').forEach(function (b) {
        b.onclick = function () { createInvoice(b.dataset.inv, $('#tax-' + b.dataset.inv).checked, false, b); };
      });
    });
  }

  function createInvoice(workerId, addTax, force, btn) {
    busy(btn, true, '作成中…');
    api('admin.createInvoice', { workerId: workerId, month: st.month, addTax: addTax, force: force }).then(function (d) {
      busy(btn, false);
      if (d.needConfirm) {
        return confirmDialog('このまま作りますか？', '<ul class="issue-list">' + d.warnings.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>', 'このまま作る')
          .then(function (ok) { if (ok) createInvoice(workerId, addTax, true, btn); });
      }
      toast('請求書を作りました（' + yen(d.invoice.amount) + '）', 'ok');
      window.open(d.invoice.url, '_blank');
      render();
    }).catch(function (err) { busy(btn, false); toast(err.message, 'err'); });
  }

  /* ---------- 管理者：現場 ---------- */
  function viewAdminSites() {
    return swr('refs', fetchRefs, function (r) {
      applyRefs(r);
      var byId = {}; st.admin.sites.forEach(function (s) { byId[s.id] = s; });
      var order = { '稼働中': 0, '終了': 1, '統合済': 2 };
      var list = st.admin.sites.slice().sort(function (a, b) { return (order[a.state] - order[b.state]) || String(b.createdAt).localeCompare(String(a.createdAt)); });
      var rows = list.map(function (s) {
        var tag = s.state === '統合済' ? '<span class="tag">「' + esc((byId[s.mergedTo] || {}).name || '?') + '」にまとめた</span>' : s.state === '終了' ? '<span class="tag">終了</span>' : '<span class="tag in">稼働中</span>';
        return '<tr><td><b>' + esc(s.name) + '</b> ' + tag + '<div class="muted small">作成：' + esc(s.createdBy) + '・' + esc(s.createdAt) + (s.lastUsed ? '／最終打刻：' + esc(s.lastUsed) : '') + '</div>' +
          (s.ledger ? '<div class="small">現場台帳：' + esc(s.ledger) + '</div>' : '') + '</td><td class="r">' + s.punches + '件</td>' +
          '<td class="r">' + (s.state === '統合済' ? '' : '<button class="btn-sm" data-site="' + esc(s.id) + '">直す</button>') + '</td></tr>';
      }).join('');
      app.innerHTML = '<div class="row"><button class="btn-primary" id="add">＋ 現場を作る</button></div><div class="spacer"></div>' +
        '<p class="muted small">職人さんが作った現場もここに出ます。同じ現場が2つできたら「直す →ほかの現場にまとめる」で1つにできます。</p>' +
        '<div class="card scroll-x">' + (rows ? '<table class="list"><tr><th>現場</th><th class="r">打刻</th><th></th></tr>' + rows + '</table>' : '<div class="muted">まだ現場がありません</div>') + '</div>';
      $('#add').onclick = function () {
        openDialog('<h3>現場を作る</h3><label>現場名</label><input name="name" required maxlength="40"><div class="dlg-err alert err" hidden></div><div class="actions"><button value="cancel" formnovalidate>やめる</button><button value="ok" class="btn-primary">作る</button></div>',
          function (v, fd) { return api('admin.createSite', { name: fd.name }).then(function (d) { toast(d.existed ? '同じ名前の現場がすでにあります' : '作りました', d.existed ? '' : 'ok'); render(); }); });
      };
      $$('[data-site]').forEach(function (b) { b.onclick = function () { siteDialog(byId[b.dataset.site]); }; });
    });
  }

  function siteDialog(s) {
    var others = st.admin.sites.filter(function (x) { return x.id !== s.id && x.state !== '統合済'; });
    openDialog('<h3>現場を直す</h3>' +
      '<label>現場名</label><input name="name" required maxlength="40" value="' + esc(s.name) + '">' +
      '<label>現場台帳（台帳の現場名や番号）</label><input name="ledger" maxlength="200" value="' + esc(s.ledger) + '" placeholder="例：田中様邸 浴室改修">' +
      '<label>状態</label><select name="state"><option' + (s.state !== '終了' ? ' selected' : '') + '>稼働中</option><option' + (s.state === '終了' ? ' selected' : '') + '>終了</option></select>' +
      '<p class="muted small">「終了」にすると、職人さんの現場の一覧に出なくなります。</p>' +
      '<label>ほかの現場にまとめる（同じ現場が2つあるとき）</label><select name="mergeTo"><option value="">まとめない</option>' +
      others.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>'; }).join('') + '</select>' +
      '<p class="muted small">まとめると、この現場の打刻はすべて選んだ現場に移ります。</p>' +
      '<div class="dlg-err alert err" hidden></div>' +
      '<div class="actions"><button value="cancel" formnovalidate>やめる</button><button value="ok" class="btn-primary">保存</button></div>',
      function (v, fd) {
        if (fd.mergeTo) {
          var to = others.filter(function (x) { return x.id === fd.mergeTo; })[0];
          if (!window.confirm('「' + s.name + '」の打刻を、すべて「' + to.name + '」に移して1つにまとめます。よろしいですか？')) return true;
          return api('admin.mergeSite', { fromId: s.id, toId: fd.mergeTo }).then(function (r) { toast('まとめました（打刻 ' + r.moved + ' 件を移動）', 'ok'); render(); });
        }
        return api('admin.saveSite', { site: { id: s.id, name: fd.name, ledger: fd.ledger, state: fd.state } }).then(function () { toast('保存しました', 'ok'); render(); });
      });
  }

  /* ---------- 管理者：職人 ---------- */
  function viewAdminWorkers() {
    return swr('refs', fetchRefs, function (r) {
      applyRefs(r);
      var cards = st.admin.workers.map(function (w) {
        var p = w.profile || {};
        return '<div class="card"><div class="wcard-head"><h3>' + esc(w.name) + '</h3><span class="tag">' + esc(w.payType) + ' ' + yen(w.rate) + (w.transportSeparate ? '・交通費 別途' : w.transport ? '・交通費 ' + yen(w.transport) + '/日' : '') + '</span></div>' +
          '<div class="muted small">' + esc(w.email) + '・ログイン中の端末 ' + w.logins + '台</div>' +
          '<div class="small" style="margin-top:6px">請求者：' + esc(p.name || '未入力') + (p.invoiceNo ? '（' + esc(p.invoiceNo) + '）' : '') + '<br>住所：' + esc(p.address || '未入力') + '<br>振込先：' + esc(p.bank || '未入力') + '</div>' +
          '<div class="spacer"></div><div class="row"><button class="btn-sm" data-edit="' + esc(w.id) + '">直す</button>' +
          (w.logins ? '<button class="btn-sm btn-danger" data-revoke="' + esc(w.id) + '">ログインを切る</button>' : '') + '</div></div>';
      }).join('');
      app.innerHTML = '<div class="row"><button class="btn-primary" id="add">＋ 職人を登録</button><button id="demo">職人の画面を見る（お試し）</button></div><div class="spacer"></div>' +
        '<p class="muted small">ここに登録したメールアドレスの人だけがログインできます。管理者（' + esc(st.admin.adminEmail) + '）は職人として登録できません。</p>' +
        (cards || '<div class="card muted">まだ登録されていません</div>');
      $('#add').onclick = function () { workerDialog(null); };
      $('#demo').onclick = startDemo;
      $$('[data-edit]').forEach(function (b) { b.onclick = function () { workerDialog(st.admin.workers.filter(function (w) { return w.id === b.dataset.edit; })[0]); }; });
      $$('[data-revoke]').forEach(function (b) {
        b.onclick = function () {
          var w = st.admin.workers.filter(function (x) { return x.id === b.dataset.revoke; })[0];
          confirmDialog('ログインを切る', '<p>' + esc(w.name) + ' さんのすべてのスマホでログインを切ります。<br>もう一度使うときは、メールのコードでログインし直しです。</p><p class="muted small">スマホをなくしたときや、使わなくなったときに使います。</p>', 'ログインを切る').then(function (ok) {
            if (!ok) return;
            api('admin.revoke', { workerId: w.id }).then(function () { toast('ログインを切りました', 'ok'); render(); }).catch(function (err) { toast(err.message, 'err'); });
          });
        };
      });
    });
  }

  function workerDialog(w) {
    var isNew = !w;
    w = w || { name: '', email: '', payType: '日当', rate: '', transport: '', transportSeparate: false };
    openDialog('<h3>' + (isNew ? '職人を登録' : '職人を直す') + '</h3>' +
      '<label>名前</label><input name="name" required maxlength="40" value="' + esc(w.name) + '">' +
      '<label>メールアドレス（ログインに使う）</label><input type="email" name="email" required value="' + esc(w.email) + '">' +
      '<label>日当か時給か</label><select name="payType"><option' + (w.payType !== '時給' ? ' selected' : '') + '>日当</option><option' + (w.payType === '時給' ? ' selected' : '') + '>時給</option></select>' +
      '<label>単価（円）</label><input type="number" name="rate" min="0" step="1" inputmode="numeric" value="' + esc(w.rate) + '">' +
      '<label>交通費（1日あたり・円）</label><input type="number" name="transport" min="0" step="1" inputmode="numeric" value="' + esc(w.transport) + '"' + (w.transportSeparate ? ' disabled' : '') + '>' +
      '<label class="row" style="color:var(--text)"><input type="checkbox" name="transportSeparate"' + (w.transportSeparate ? ' checked' : '') + '> 別途計算（アプリの計算に入れない）</label>' +
      (isNew ? '' : '<p class="muted small">メールアドレスを変えると、今のスマホのログインは切れます。</p>') +
      '<div class="dlg-err alert err" hidden></div>' +
      '<div class="actions"><button value="cancel" formnovalidate>やめる</button><button value="ok" class="btn-primary">保存</button></div>',
      function (v, fd) {
        return api('admin.saveWorker', { worker: { id: w.id, name: fd.name, email: fd.email, payType: fd.payType, rate: fd.rate, transport: fd.transport != null ? fd.transport : w.transport, transportSeparate: !!fd.transportSeparate } })
          .then(function () { toast('保存しました', 'ok'); render(); });
      });
    var sep = dlgForm.querySelector('input[name=transportSeparate]');
    sep.onchange = function () { dlgForm.transport.disabled = sep.checked; };
  }

  /* ---------- お試し（管理者が職人の画面を見る。記録は残らない） ---------- */
  var DEMO = {
    sites: function () {
      return api_real('admin.sites').then(function (d) {
        var real = d.sites.filter(function (x) { return x.state !== '統合済' && x.state !== '終了'; });
        return { sites: st.demoData.sites.concat(real), status: st.demoData.status };
      });
    },
    createSite: function (d) {
      var name = String(d.name || '').trim();
      if (!name) throw new Error('現場名を入れてください');
      var site = { id: 'DEMO' + Date.now(), name: name };
      st.demoData.sites.unshift(site);
      return { site: site, existed: false };
    },
    punch: function (d) {
      var now = Date.now(), text = jstText(now);
      var site = st.sites.filter(function (x) { return x.id === d.siteId; })[0] || {};
      st.demoData.punches.push({ at: now, type: d.type, siteName: site.name, lat: d.lat });
      st.demoData.status = d.type === '出勤'
        ? { working: true, siteId: d.siteId, siteName: site.name, since: now, sinceText: text }
        : { working: false, lastOut: text };
      return { punch: { atText: text, siteName: site.name }, status: st.demoData.status };
    },
    history: function () {
      var segs = [], open = null;
      st.demoData.punches.forEach(function (p) {
        if (p.type === '出勤') open = p;
        else if (open) {
          var h = (p.at - open.at) / 3600000;
          var date = jstText(open.at).slice(0, 10).replace(/\//g, '-');
          segs.push({ date: date, siteName: open.siteName, inText: jstText(open.at).slice(11), outText: jstText(p.at).slice(11), outDate: jstText(p.at).slice(0, 10).replace(/\//g, '-'), hours: h > 6 ? h - 1 : h });
          open = null;
        }
      });
      var days = {}; segs.forEach(function (g) { days[g.date] = 1; });
      return { segments: segs, issues: [], totalDays: Object.keys(days).length, totalHours: segs.reduce(function (a, g) { return a + g.hours; }, 0) };
    },
    saveProfile: function (d) { st.demoData.profile = d.profile; return { profile: d.profile }; },
    logout: function () { return {}; }
  };
  function api_real(action, data) { var keep = st.demo; st.demo = false; var pr = api(action, data); st.demo = keep; return pr; }
  function jstText(ms) { var j = new Date(ms + 9 * 3600000).toISOString(); return j.slice(0, 10).replace(/-/g, '/') + ' ' + j.slice(11, 16); }

  function startDemo() {
    st.adminMe = st.me; st.adminTab = st.tab;
    st.demoData = { sites: [], punches: [], status: { working: false }, profile: {} };
    st.me = { role: 'worker', name: 'お試し', email: st.adminMe.email, profile: st.demoData.profile, status: st.demoData.status };
    st.demo = true; st.tab = 'punch'; st.selSite = null; st.siteFilter = '';
    render(); window.scrollTo(0, 0);
  }
  function exitDemo() {
    st.demo = false; st.me = st.adminMe; st.tab = st.adminTab || 'a-workers'; st.demoData = null;
    render(); window.scrollTo(0, 0); toast('管理者の画面に戻りました');
  }

  /* ---------- 起動 ---------- */
  function boot() {
    if (!st.token) return render();
    var cachedMe = null;
    try { cachedMe = JSON.parse(localStorage.getItem(ME_KEY)); } catch (e) { /* 読めなければ聞き直す */ }
    if (cachedMe) { st.me = cachedMe; return render(); }
    api('me').then(function (me) { st.me = me; saveMe(); render(); }).catch(function (err) {
      if (st.token) {
        app.innerHTML = '<div class="alert err">' + esc(err.message) + '</div><button class="btn-block" id="retry">もう一度読み込む</button>';
        $('#retry').onclick = boot;
      } else render();
    });
  }
  // 管理者画面にもログアウトを置く（バーの名前を押す）
  document.getElementById('barUser').onclick = function () { if (st.demo) exitDemo(); else if (st.me) logoutFlow(); };
  boot();
})();
