/* صفحهٔ فروشنده: انتخاب سریع محصول، ویرایش قیمت/ارسال، ساخت فاکتور و خروجی (متن، لینک، عکس، PDF) */
(function () {
  'use strict';
  var G = window.GInvoice;
  var $ = function (id) { return document.getElementById(id); };
  var DKEY = 'gharibii_seller_v1', HKEY = 'gharibii_seller_hist_v1';
  var PAGE = (window.matchMedia && window.matchMedia('(max-width:767px)').matches) ? 20 : 40;   /* موبایل: لیست کوتاه‌تر، با «نمایش بیشتر» ادامه می‌یابد */

  var histOpen = false;
  var historyQuery = '', historySearchRows = null, historySearchTimer = null, historySearchSeq = 0;
  var viewedInvoice = null, viewerBusy = false;
  var pickerSearchTimer = null;
  var feed = null, built = null, seq = 0, shown = PAGE, cat = '', query = '', busy = false, undoSnap = '', remote = Promise.resolve();
  var feedSyncing = null, lastFeedSyncAt = 0;
  var st = loadState();

  /* ---------- فرم inline ابطال + تقویم شمسی ---------- */
  var cancelFormState = null;
  var jalaliFmt = new Intl.DateTimeFormat('en-u-ca-persian-nu-latn', { timeZone: 'Asia/Tehran', year: 'numeric', month: 'numeric', day: 'numeric' });
  var jalaliMonthNames = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
  var jalaliWeekNames = ['ش','ی','د','س','چ','پ','ج'];
  function isoDate(d) { return d.getUTCFullYear() + '-' + String(d.getUTCMonth()+1).padStart(2,'0') + '-' + String(d.getUTCDate()).padStart(2,'0'); }
  function isoParts(s) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); return m ? {y:+m[1],m:+m[2],d:+m[3]} : null; }
  function dateFromIso(s) { var p = isoParts(s); return p ? new Date(Date.UTC(p.y,p.m-1,p.d,12)) : new Date(Date.now()+12600000); }
  function jalaliParts(d) {
    var p = {}; jalaliFmt.formatToParts(d).forEach(function(x){ if(x.type==='year')p.y=+x.value; if(x.type==='month')p.m=+x.value; if(x.type==='day')p.d=+x.value; }); return p;
  }
  function jalaliLabel(s) { var p=jalaliParts(dateFromIso(s)); return G.nf(p.y)+'/'+G.nf(String(p.m).padStart(2,'0'))+'/'+G.nf(String(p.d).padStart(2,'0')); }
  function monthStart(d) {
    var x=new Date(d.getTime()), p=jalaliParts(x);
    for(var n=0;n<32;n++){ var prev=new Date(x.getTime()-86400000); var q=jalaliParts(prev); if(q.y!==p.y||q.m!==p.m) break; x=prev; }
    return x;
  }
  function shiftJMonth(d, delta) {
    var x=new Date(d.getTime()), dir=delta<0?-1:1;
    for(var z=0;z<Math.abs(delta);z++){ var p=jalaliParts(x), found=null; for(var k=1;k<=40;k++){ var t=new Date(x.getTime()+dir*k*86400000), q=jalaliParts(t); if(q.y!==p.y||q.m!==p.m){ found=t; break; } } if(found) x=found; }
    return x;
  }
  function renderJCalendar() {
    var stt=cancelFormState, host=$('history').querySelector('[data-jcalendar]');
    if(!stt||!host)return;
    var cur=dateFromIso(stt.view), p=jalaliParts(cur), first=monthStart(cur);
    var offset=(first.getUTCDay()+1)%7, html='<div class="jcal-head"><button type="button" data-jprev aria-label="ماه قبل">‹</button><b>'+jalaliMonthNames[p.m-1]+' '+G.nf(p.y)+'</b><button type="button" data-jnext aria-label="ماه بعد">›</button></div><div class="jcal-grid">';
    jalaliWeekNames.forEach(function(n){html+='<span class="jcal-week">'+n+'</span>';});
    for(var i=0;i<42;i++){
      var day=new Date(first.getTime()+(i-offset)*86400000), dp=jalaliParts(day), same=dp.y===p.y&&dp.m===p.m, val=isoDate(day);
      html+='<button type="button" class="jcal-day'+(same?'':' outside')+(val===stt.date?' selected':'')+'" data-jdate="'+val+'"'+(same?'':' disabled')+'>'+G.nf(dp.d)+'</button>';
    }
    host.innerHTML=html+'</div>';
  }
  function openCancelForm(index, edit) {
    var h=readHist(), x=h[index]; if(!x||!x.code||!G.apiOn())return;
    var base=x.cancelAt?isoDate(new Date((Number(x.cancelAt)+12600)*1000)):isoDate(new Date(Date.now()+12600000));
    cancelFormState={index:index,edit:!!edit,date:base,view:base,reason:x.cancelReason||''};
    renderHistory();
    var form=$('history').querySelector('[data-cancel-form]');
    if(form){form.scrollIntoView({block:'nearest',behavior:'smooth'});var inp=form.querySelector('[data-cancel-reason]');if(inp)inp.focus();}
  }
  function cancelFormHtml(x,i) {
    if(!cancelFormState||cancelFormState.index!==i)return '';
    var s=cancelFormState;
    return '<div class="h-cancel-form" data-cancel-form><div class="h-cancel-title">'+(s.edit?'ویرایش اطلاعات ابطال':'ثبت ابطال فاکتور')+'</div>'+
      '<label class="h-cancel-field"><span>علت ابطال <small>(اختیاری)</small></span><textarea rows="2" maxlength="240" data-cancel-reason>'+G.esc(s.reason)+'</textarea></label>'+
      '<div class="h-cancel-field"><span>تاریخ ابطال</span><div class="jcal-select"><button type="button" class="jcal-trigger" data-jtoggle aria-expanded="false">'+jalaliLabel(s.date)+' <span>▾</span></button><div class="jcal-pop" data-jcalendar hidden></div></div></div>'+
      '<div class="h-cancel-actions"><button type="button" class="btn btn-primary small" data-cancel-save>ثبت اطلاعات</button><button type="button" class="btn btn-ghost small" data-cancel-close>انصراف</button></div></div>';
  }


  /* ---------- وضعیت و ذخیره‌سازی ---------- */
  function fresh() { return { cust: '', phone: '', addr: '', post: '', sw: '', valid: 120, pm: '', fee: null, disc: 0, note: '', editNo: '', rev: 0, code: '', pasted: [], items: [] }; }
  function loadState() {
    var s = fresh();
    try {
      var d = JSON.parse(localStorage.getItem(DKEY));
      if (d && Array.isArray(d.items)) {
        Object.keys(s).forEach(function (k) { if (d[k] !== undefined && k !== 'items') s[k] = d[k]; });
        s.items = d.items.filter(function (i) { return i && i.t; }).map(function (i) { i.k = ++seq; i.o = i.o || {}; return i; });
      }
    } catch (e) {}
    return s;
  }
  function save() { try { localStorage.setItem(DKEY, JSON.stringify(st)); } catch (e) {} }
  function readHist() { try { var h = JSON.parse(localStorage.getItem(HKEY)); return Array.isArray(h) ? h : []; } catch (e) { return []; } }
  function writeHist(h) { try { localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 500))); } catch (e) {} }
  var HIDKEY = 'gharibii_seller_hidden_v1';     /* فاکتورهایی که فروشنده فقط از لیست همین دستگاه پنهان کرده */
  function readHidden() { try { var h = JSON.parse(localStorage.getItem(HIDKEY)); return Array.isArray(h) ? h : []; } catch (e) { return []; } }
  function hideCode(c) { var h = readHidden(); if (h.indexOf(c) < 0) h.push(c); try { localStorage.setItem(HIDKEY, JSON.stringify(h.slice(-300))); } catch (e) {} }

  function feeVal() { return st.fee == null ? (feed ? feed.fee : 0) : st.fee; }
  function fmtIn(n) { return n ? Number(n).toLocaleString('en-US') : ''; }
  /* کد پستی جدا از آدرس ذخیره می‌شود و موقع ساخت فاکتور به انتهای آدرس می‌چسبد («، کد پستی: ۱۲۳…») تا ساختار فاکتور/سرور عوض نشود */
  var RX_POSTAL = /(?:[،,]\s*)?کد\s*پستی\s*[:：]?\s*([0-9۰-۹]{10})/;
  function splitPost(a) {
    a = String(a || '');
    var m = a.match(RX_POSTAL);
    if (!m) return { a: a.trim(), p: '' };
    return { a: a.replace(m[0], '').replace(/^[\s،,]+|[\s،,]+$/g, ''), p: G.normDigits(m[1]) };
  }
  function joinAddr(a, p) {
    a = String(a || '').trim(); p = String(p || '').replace(/\D/g, '');
    return p.length === 10 ? (a ? a + '، ' : '') + 'کد پستی: ' + p : a;
  }
  function nz(s) {
    return G.normDigits(s).toLowerCase()
      .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
      .replace(/[آأإ]/g, 'ا').replace(/ة/g, 'ه')
      .replace(/ـ/g, '').replace(/[\u064b-\u065f\u0670]/g, '')
      .replace(/[\u200c\u200d]/g, ' ')
      .replace(/[^\u0600-\u06FFa-z0-9]+/gi, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function hasOpts(i) { return Object.keys(i.o || {}).some(function (k) { return i.o[k]; }); }
  function optString(i) {
    return Object.keys(i.o || {}).filter(function (k) { return i.o[k]; }).map(function (k) { return k + ': ' + i.o[k]; }).join('، ');
  }
  function parseOpts(s) {
    var o = {};
    String(s || '').split('،').forEach(function (part) {
      var ix = part.indexOf(':');
      if (ix > 0) { var k = part.slice(0, ix).trim(), v = part.slice(ix + 1).trim(); if (k && v) o[k] = v; }
    });
    return o;
  }
  /* موبایل مشتری به شکل 09xxxxxxxxx (اگر معتبر نبود خالی) */
  function phoneNorm(v) {
    var d = G.normDigits(v).replace(/\D/g, '');
    if (d.indexOf('98') === 0 && d.length === 12) d = '0' + d.slice(2);
    else if (d.length === 10 && d.charAt(0) === '9') d = '0' + d;
    return d.length === 11 && d.indexOf('09') === 0 ? d : '';
  }
  function optNames(pr) { return pr && pr.opts ? pr.opts.map(function (o) { return o.n; }) : []; }
  /* گزینه‌هایی که در لیست سایز/رنگ آن محصول نیستند (مثل «اندازه» یا «توضیح») */
  function extraOpts(it, pr) {
    var names = optNames(pr), rest = {};
    Object.keys(it.o || {}).forEach(function (k) { if (it.o[k] && names.indexOf(k) < 0) rest[k] = it.o[k]; });
    return rest;
  }
  function invOf() {
    return { items: st.items.map(function (i) { return { q: i.q, p: i.p }; }), fee: feeVal(), disc: st.disc };
  }

  /* ---------- همگام‌سازی با سایت ---------- */
  function reconcile() {
    var changed = 0;
    if (!feed) return 0;
    st.items.forEach(function (i) {
      if (i.c || !i.id) return;
      var pr = feed.byId[i.id];
      if (!pr) { i.miss = true; return; }
      i.miss = false; i.t = pr.t; i.im = pr.im; i.imf = pr.imf; i.oos = pr.oos;
      if (i.sp != null && i.sp !== pr.p) {
        if (i.ed) i.ch = true; else { i.p = pr.p; changed++; }
      }
      i.sp = pr.p;
      if (i.ed && i.p === i.sp) { i.ed = false; i.ch = false; }
    });
    return changed;
  }
  function setStatus(msg, bad) {
    var s = $('sync-status');
    s.textContent = msg; s.classList.toggle('bad', !!bad);
  }
  function sameFeed(a, b) {
    if (!a || !b || a.fee !== b.fee || a.products.length !== b.products.length ||
        JSON.stringify(a.sellers || []) !== JSON.stringify(b.sellers || [])) return false;
    for (var i = 0; i < b.products.length; i++) {
      var p = b.products[i], old = a.byId && a.byId[p.id];
      if (!old || old.t !== p.t || old.c !== p.c || old.s !== p.s || old.im !== p.im || old.imf !== p.imf ||
          old.p !== p.p || old.op !== p.op || old.oos !== p.oos ||
          JSON.stringify(old.opts || []) !== JSON.stringify(p.opts || [])) return false;
    }
    return true;
  }
  function sync(manual) {
    if (!manual && feed && Date.now() - lastFeedSyncAt < 4 * 60 * 1000) return Promise.resolve(feed);
    if (feedSyncing) return feedSyncing;
    if (manual) setStatus('در حال دریافت قیمت‌ها از سایت…');
    var task = G.loadFeed(true).then(function (f) {
      var feedChanged = !sameFeed(feed, f);
      if (!feedChanged) {
        lastFeedSyncAt = Date.now();
        setStatus('قیمت‌ها از سایت به‌روز است · ' + G.nf(f.products.length) + ' محصول · ساعت ' +
          new Date(f.loadedAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
        return feed;
      }
      feed = f;
      f.products.forEach(function (p) {
        /* همان متن جست‌وجوی سایت اصلی + گزینه‌های اختصاصی محصول در فاکتور */
        var opts = (p.opts || []).map(function (o) { return [o.n].concat(o.v || []).join(' '); }).join(' ');
        p._s = nz([p.s || '', p.t, p.c, p.id, opts].join(' '));
      });
      lastFeedSyncAt = Date.now();
      var changed = reconcile();
      save();
      setStatus('قیمت‌ها از سایت به‌روز است · ' + G.nf(f.products.length) + ' محصول · ساعت ' +
        new Date(f.loadedAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }));
      buildSellers(); buildChips(); renderPicker(); renderLines(); renderHistory(); updateTotals();
      if (changed) G.toast('قیمت ' + G.nf(changed) + ' قلم از سایت به‌روز شد');
      else if (manual) G.toast('قیمت‌ها به‌روز است ✅');
      return f;
    }, function () {
      setStatus('دریافت قیمت‌ها ناموفق بود؛ اینترنت را چک کنید و ⟳ را بزنید', true);
      $('picker').innerHTML = '<p class="muted empty">فهرست محصولات دریافت نشد.</p>';
      throw new Error('feed sync failed');
    });
    feedSyncing = task.then(function (value) { feedSyncing = null; return value; }, function () { feedSyncing = null; return null; });
    return feedSyncing;
  }

  /* ---------- فروشنده‌ها و دسته‌ها ---------- */
  function buildSellers() {
    var sel = $('f-seller'), list = (feed && feed.sellers) || [];
    sel.innerHTML = list.map(function (s) { return '<option value="' + G.esc(s.number) + '">' + G.esc(s.name) + '</option>'; }).join('');
    if (!list.length) sel.innerHTML = '<option value="">—</option>';
    if (st.sw && list.some(function (s) { return s.number === st.sw; })) sel.value = st.sw; else st.sw = sel.value;
    showSellerPhone();
  }
  /* موبایل فروشنده‌ی انتخاب‌شده (از تنظیمات سایت؛ فقط نمایش) */
  function showSellerPhone() {
    var f = $('f-seller-phone');
    if (f) f.value = st.sw ? G.mobileFa(st.sw) : '';
  }
  function buildChips() {
    var seen = {}, cats = [];
    feed.products.forEach(function (p) { if (!seen[p.c]) { seen[p.c] = 1; cats.push(p.c); } });
    var html = '<button type="button" class="chip' + (cat === '' ? ' on' : '') + '" data-cat="">همه</button>';
    cats.forEach(function (c) { html += '<button type="button" class="chip' + (cat === c ? ' on' : '') + '" data-cat="' + G.esc(c) + '">' + G.esc(c) + '</button>'; });
    $('chips').innerHTML = html;
  }

  /* ---------- انتخاب محصول ---------- */
  function filtered() {
    if (!feed) return [];
    var toks = nz(query).split(' ').filter(Boolean);
    return feed.products.filter(function (p) {
      if (cat && p.c !== cat) return false;
      for (var i = 0; i < toks.length; i++) if (p._s.indexOf(toks[i]) < 0) return false;
      return true;
    });
  }
  function qtyOf(id) { var n = 0; st.items.forEach(function (i) { if (i.id === id) n += i.q; }); return n; }
  function renderPicker() {
    if (!feed) return;
    var list = filtered(), host = $('picker');
    if (!list.length) { host.innerHTML = '<p class="muted empty">محصولی پیدا نشد.</p>'; return; }
    var html = list.slice(0, shown).map(function (p) {
      var n = qtyOf(p.id);
      var price = p.oos ? '<span class="tag oos">ناموجود</span>' : (p.p > 0 ? G.money(p.p) : 'قیمت: تماس بگیرید');
      return '<div class="p-row"><img class="p-img" loading="lazy" decoding="async" fetchpriority="low" src="' + G.esc(p.im) + '" data-f="' + G.esc(p.imf) + '" alt="" width="52" height="66">' +
        '<div class="p-info"><b>' + G.esc(p.t) + '</b><small>' + G.esc(p.c) + ' · ' + price + '</small></div>' +
        '<button type="button" class="btn small' + (n ? ' btn-in' : '') + '" data-add="' + G.esc(p.id) + '">' + (n ? '✓ ' + G.nf(n) + ' · ' : '') + '+ افزودن</button></div>';
    }).join('');
    if (list.length > shown) html += '<button type="button" class="btn btn-ghost" id="more">نمایش بیشتر (' + G.nf(list.length - shown) + ' محصول دیگر)</button>';
    host.innerHTML = html;
    fixImgs(host);
  }
  function fixImgs(root) {
    if (root.__imgFallbackBound) return;
    root.__imgFallbackBound = true;
    root.addEventListener('error', function (e) {
      var img = e.target;
      if (!img || !img.matches || !img.matches('img[data-f]')) return;
      var f = img.getAttribute('data-f');
      if (f && img.src.indexOf(f) < 0) img.src = f;
      else img.style.visibility = 'hidden';
    }, true);
  }
  function refreshPickerBadges() {
    var host = $('picker');
    if (!host) return;
    var counts = Object.create(null);
    st.items.forEach(function (it) { if (it.id) counts[it.id] = (counts[it.id] || 0) + it.q; });
    Array.prototype.forEach.call(host.querySelectorAll('[data-add]'), function (button) {
      var n = counts[button.getAttribute('data-add')] || 0;
      button.classList.toggle('btn-in', n > 0);
      button.textContent = (n ? '✓ ' + G.nf(n) + ' · ' : '') + '+ افزودن';
    });
  }
  function addProduct(id) {
    var pr = feed && feed.byId[id];
    if (!pr) return;
    var ex = null;
    st.items.forEach(function (i) { if (!ex && i.id === id && !i.c && !hasOpts(i)) ex = i; });
    if (ex) ex.q = Math.min(999, ex.q + 1);
    else st.items.push({ k: ++seq, id: id, t: pr.t, im: pr.im, imf: pr.imf, q: 1, p: pr.p, sp: pr.p, ed: false, ch: false, o: {}, c: false, oos: pr.oos });
    dirty(); renderLines(); refreshPickerBadges();
    G.toast('«' + pr.t + '» اضافه شد');
  }

  /* ---------- ردیف‌های لیست ---------- */
  function findItem(k) { for (var i = 0; i < st.items.length; i++) if (st.items[i].k === k) return st.items[i]; return null; }
  function lineHTML(it) {
    var pr = feed && it.id ? feed.byId[it.id] : null;
    var opts = '';
    if (pr && pr.opts && pr.opts.length) {
      opts = '<div class="line-opts">' + pr.opts.map(function (op) {
        var cur = (it.o && it.o[op.n]) || '';
        var vals = op.v.map(String);
        if (cur && vals.indexOf(cur) < 0) vals.push(cur);      /* مقدار خوانده‌شده از پیام مشتری، حتی اگر در لیست سایت نباشد */
        return '<select data-f="opt" data-n="' + G.esc(op.n) + '"><option value="">' + G.esc(op.n) + '…</option>' +
          vals.map(function (v) { return '<option' + (v === cur ? ' selected' : '') + '>' + G.esc(v) + '</option>'; }).join('') + '</select>';
      }).join('') +
        '<input type="text" data-f="optextra" maxlength="100" placeholder="سایر توضیحات (مثلاً اندازه: ۵۲)" value="' + G.esc(optString({ o: extraOpts(it, pr) })) + '">' +
        '</div>';
    } else if (it.c || (!pr && it.id)) {
      opts = '<div class="line-opts"><input type="text" data-f="optfree" maxlength="100" placeholder="سایز / رنگ / توضیح (اختیاری)" value="' + G.esc(optString(it)) + '"></div>';
    }
    var img = it.im ? '<img class="l-img" loading="lazy" decoding="async" fetchpriority="low" src="' + G.esc(it.im) + '" data-f="' + G.esc(it.imf || '') + '" alt="" width="52" height="66">' : '<span class="l-img l-noimg">🎀</span>';
    return '<div class="line" data-k="' + it.k + '">' +
      '<div class="line-top">' + img + '<div class="line-title">' + G.esc(it.t) + '<span data-tags></span></div>' +
      '<button type="button" class="x" data-act="rm" aria-label="حذف">✕</button></div>' + opts +
      '<div class="line-row">' +
        '<div class="qty"><button type="button" data-act="dec" aria-label="کم">−</button><b data-q>' + G.nf(it.q) + '</b><button type="button" data-act="inc" aria-label="زیاد">+</button></div>' +
        '<label class="price"><input type="text" data-f="price" dir="ltr" inputmode="numeric" autocomplete="off" value="' + fmtIn(it.p) + '" placeholder="قیمت"><span>تومان</span></label>' +
      '</div>' +
      '<div class="line-foot"><span class="hint" data-hint></span><b data-lt></b></div></div>';
  }
  function refreshLine(it) {
    var node = $('lines').querySelector('.line[data-k="' + it.k + '"]');
    if (!node) return;
    node.querySelector('[data-q]').textContent = G.nf(it.q);
    node.querySelector('[data-lt]').textContent = it.p > 0 ? G.money(it.p * it.q) : 'قیمت وارد نشده';
    var tags = '';
    if (it.oos) tags += ' <span class="tag oos">ناموجود (طبق سایت)</span>';
    if (it.miss) tags += ' <span class="tag oos">دیگر در سایت نیست</span>';
    node.querySelector('[data-tags]').innerHTML = tags;
    var hint = '', h = node.querySelector('[data-hint]');
    if (it.id && !it.miss && feed) {
      if (it.sp === 0 && it.p === 0) hint = '⚠ قیمت سایت «تماس بگیرید» است؛ قیمت را وارد کنید.';
      else if (it.ed && it.p !== it.sp) hint = 'قیمت سایت: ' + (it.sp > 0 ? G.money(it.sp) : 'تماس بگیرید') + ' <button type="button" class="link" data-act="resetp">برگردان</button>';
      if (it.ch) hint = '⚠ قیمت سایت تغییر کرد: ' + G.money(it.sp) + ' <button type="button" class="link" data-act="resetp">استفاده از قیمت سایت</button>';
    }
    h.innerHTML = hint;
    node.classList.toggle('no-price', it.p <= 0);
  }
  function renderLines() {
    var host = $('lines');
    host.innerHTML = st.items.map(lineHTML).join('');
    fixImgs(host);
    st.items.forEach(refreshLine);
    $('lines-empty').hidden = st.items.length > 0;
  }

  /* ---------- جمع‌ها، هشدارها، نوار پایین ---------- */
  function updateTotals() {
    var t = G.totals(invOf());
    var rows = '<div class="t-row"><span>جمع کالاها (' + G.nf(t.count) + ' عدد)</span><b>' + G.money(t.sub) + '</b></div>';
    if (t.disc > 0) rows += '<div class="t-row"><span>تخفیف</span><b>− ' + G.money(t.disc) + '</b></div>';
    rows += '<div class="t-row"><span>هزینه ارسال و گمرک</span><b>' + G.money(t.fee) + '</b></div>' +
      '<div class="t-row t-grand"><span>جمع کل</span><b>' + G.money(t.total) + '</b></div>';
    $('totals').innerHTML = rows;
    $('count').textContent = G.nf(st.items.length);
    $('s-count').textContent = G.nf(st.items.length);
    var fab = $('btn-build-fab'); if (fab) fab.hidden = !st.items.length;
    var w = [];
    var noPrice = st.items.filter(function (i) { return i.p <= 0; }).length;
    var oos = st.items.filter(function (i) { return i.oos || i.miss; }).length;
    var noOpt = st.items.filter(function (i) {
      var pr = feed && i.id ? feed.byId[i.id] : null;
      return pr && pr.opts && pr.opts.length && !hasOpts(i);
    }).length;
    var chg = st.items.filter(function (i) { return i.ch; }).length;
    if (noPrice) w.push(G.nf(noPrice) + ' قلم قیمت ندارد (در جمع کل نمی‌آید).');
    if (oos) w.push(G.nf(oos) + ' قلم طبق سایت ناموجود یا حذف‌شده است.');
    if (noOpt) w.push('برای ' + G.nf(noOpt) + ' قلم سایز/رنگ انتخاب نشده.');
    if (chg) w.push('قیمت سایت برای ' + G.nf(chg) + ' قلم بعد از ویرایش شما تغییر کرده.');
    $('warns').innerHTML = w.map(function (x) { return '<li>' + G.esc(x) + '</li>'; }).join('');
    var fee = $('f-fee'), hint = $('fee-hint');
    if (document.activeElement !== fee) fee.value = fmtIn(feeVal());
    hint.textContent = st.fee != null && feed && st.fee !== feed.fee ? 'مبلغ پیش‌فرض سایت: ' + G.money(feed.fee) : '';
  }
  function dirty() {
    save();
    updateTotals();
    if (built) $('stale').hidden = false;
  }

  /* ---------- ساخت فاکتور ---------- */
  function build() {
    if (!st.items.length) { G.toast('اول محصولی اضافه کنید'); return; }
    if (built && !built.paid && !$('out-card').hidden && $('stale').hidden) {
      $('out-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    var now = Math.floor(Date.now() / 1000), no = G.makeNo(new Date(now * 1000)), rev = 1;
    if (st.editNo) { no = st.editNo; rev = (st.rev || 1) + 1; }
    var list = (feed && feed.sellers) || [];
    var seller = null;
    list.forEach(function (s) { if (s.number === st.sw) seller = s; });
    if (!seller && list.length) seller = list[0];
    built = {
      no: no, rev: rev, paid: null, ts: now, exp: now + st.valid * 60,
      cust: G.clip(st.cust, 60), addr: G.clip(joinAddr(st.addr, st.post), 300), ph: phoneNorm(st.phone), sn: seller ? seller.name : '', sw: seller ? seller.number : '',
      fee: feeVal(), disc: st.disc, note: G.clip(st.note, 300), pm: st.pm || '',
      items: st.items.map(function (i) { return { id: i.c ? '' : i.id, q: i.q, p: i.p, o: optString(i), t: G.clip(i.t, 120) }; })
    };
    st.editNo = no; st.rev = rev; save();
    pushHist(built);
    showBuilt();
    if (G.apiOn()) publishRemote(built);
  }
  /* ذخیرهٔ فاکتور روی سرور و گرفتن لینک کوتاه. ویرایش یک فاکتور همان لینک قبلی را به‌روز می‌کند.
     اگر سرور در دسترس نبود، لینک بلند قدیمی کار می‌کند. */
  function publishRemote(inv) {
    var info = $('o-linkinfo');
    info.textContent = 'در حال ساخت لینک کوتاه…';
    var job = st.code ? G.apiRevise(st.code, inv).then(function () { return st.code; }) : G.apiCreate(inv);
    remote = job.then(function (code) {
      inv.code = code; st.code = code; save(); pushHist(inv); renderHistory();
      info.textContent = 'لینک کوتاه: ' + G.shortUrl(code);
    }, function (e) {
      if (e && e.status === 404) st.code = '';
      info.textContent = e && e.status === 401 ? 'رمز فروشنده درست نبود؛ فعلاً لینک بلند استفاده می‌شود. دوباره «ساخت فاکتور» را بزنید.' : 'اتصال به سرور برقرار نشد؛ فعلاً لینک بلند استفاده می‌شود.';
    });
    return remote;
  }
  function pushHist(inv) {
    var h = readHist().filter(function (x) { return x.no !== inv.no; });
    h.unshift({ no: inv.no, code: inv.code || '', rev: inv.rev || 1, paid: !!inv.paid, ts: inv.ts, exp: inv.exp, cust: inv.cust, total: G.totals(inv).total, tok: G.pack(inv) });
    writeHist(h);
  }
  /* نمایش/پنهان کردن کارت فاکتور همراه با جداکنندهٔ بالایش */
  function setOut(on) {
    $('out-card').hidden = !on;
    if ($('out-divider')) $('out-divider').hidden = !on;
  }
  function showBuilt() {
    setOut(true); $('stale').hidden = true;
    /* فاکتور پرداخت‌شده: دکمه‌های ارسال/ذخیره زیر فاکتور می‌آیند تا بعد از دیدن فاکتور در دسترس باشند (چیدمان با CSS و کلاس is-paid) */
    $('out-card').classList.toggle('is-paid', !!built.paid);
    $('out-title').textContent = built.paid ? 'فاکتور (پرداخت‌شده) آماده است' : 'فاکتور آماده است';
    G.renderSheet($('preview'), built, feed, { live: false });
    renderHistory();
    $('out-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  /* تأیید پرداخت (کد زرین‌پال اختیاری است) و برداشتن تأیید.
     توجه: وضعیت پرداخت داخل خود لینک است؛ تأیید/لغو یک لینک تازه می‌سازد و لینک‌های قبلی مشتری عوض نمی‌شوند */
  function togglePaid(i) {
    var h = readHist(), x = h[i];
    if (!x) return;
    if (!x.tok && x.code) {                          /* ردیفی که از لیست مشترک آمده: اول فاکتور را از سرور بگیر */
      G.apiGet(x.code).then(function (iv) { x.tok = G.pack(iv); writeHist(h); togglePaid(i); }, function () { G.toast('فاکتور پیدا نشد یا اتصال برقرار نیست'); });
      return;
    }
    var inv = G.unpack(x.tok);
    if (!inv) return;
    if (inv.paid) {
      if (!confirm('تأیید پرداخت این فاکتور برداشته شود؟\nیک لینک تازهٔ «در انتظار پرداخت» ساخته می‌شود.')) return;
      inv.paid = null;
    } else {
      var ref = prompt('تأیید پرداخت فاکتور به مبلغ ' + G.money(G.totals(inv).total) + '\nکد پیگیری زرین‌پال (اختیاری — برای تأیید بدون کد، خالی بگذارید و OK بزنید):', '');
      if (ref === null) return;
      inv.paid = { ref: G.clip(G.normDigits(ref), 40), at: Math.floor(Date.now() / 1000) };
    }
    function apply(msg) {
      built = inv; st.editNo = ''; st.rev = 0; st.code = ''; save();
      pushHist(inv);
      showBuilt();
      $('o-linkinfo').textContent = inv.code ? 'لینک کوتاه: ' + G.shortUrl(inv.code) : '';
      G.toast(msg);
    }
    if (x.code && G.apiOn()) {                      /* روی همان لینک کوتاه ثبت می‌شود؛ مشتری لینک قبلی را باز کند وضعیت تازه را می‌بیند */
      inv.code = x.code;
      G.apiSetPaid(x.code, inv.paid).then(function () {
        apply(inv.paid ? 'پرداخت تأیید شد ✅ — همان لینک قبلی برای مشتری به‌روز شد' : 'تأیید پرداخت برداشته شد — همان لینک به‌روز شد');
      }, function (e) {
        G.toast(e && e.status === 401 ? 'رمز فروشنده درست نبود' : 'ثبت روی سرور ناموفق بود؛ اینترنت را چک و دوباره تلاش کنید');
      });
      return;
    }
    apply(inv.paid ? 'پرداخت تأیید شد ✅ — لینک تازه را برای مشتری بفرستید' : 'تأیید پرداخت برداشته شد');
  }
  function outText() {
    var link = $('o-withlink').checked ? G.invoiceUrl(built) : '';
    return G.buildText(built, feed, link);
  }
  function run(btn, fn) {
    btn.addEventListener('click', function () {
      if (busy) return;
      if (!built) { G.toast('اول «ساخت فاکتور» را بزنید'); return; }
      busy = true; btn.classList.add('busy');
      Promise.resolve(remote).then(fn).catch(function () { G.toast('خطا در ساخت فایل؛ دوباره تلاش کنید'); })
        .then(function () { busy = false; btn.classList.remove('busy'); });
    });
  }

  /* ---------- سابقه و بازکردن فاکتور قبلی ---------- */
  function renderHistory() {
    var h = historyQuery && historySearchRows ? historySearchRows : readHist(), host = $('history');
    if (!h.length) { host.innerHTML = '<p class="muted empty">' + (historyQuery ? 'موردی با این عبارت پیدا نشد.' : 'هنوز فاکتوری نساخته‌اید.') + '</p>'; if ($('hist-count')) $('hist-count').textContent = G.nf(0); if ($('hist-dot')) $('hist-dot').hidden = true; return; }
    var now = Math.floor(Date.now() / 1000);
    var todo = h.filter(function (x) { return !x.cancelled && !x.reversed && ((x.paid && x.pvia === 'zp' && !x.ok) || (!x.paid && x.rep && now < x.exp + 86400 * 3)); }).length;
    var banner = todo ? '<p class="h-todo">🔔 ' + G.nf(todo) + ' فاکتور منتظر بررسی شماست</p>' : '';
    var cnt = $('hist-count'); if (cnt) cnt.textContent = G.nf(h.length);
    var dot = $('hist-dot'); if (dot) dot.hidden = !todo;
    var HLIM = 3;
    var visible = h.map(function (x, i) { return { x: x, i: i }; }).filter(function (entry) {
      if (historyQuery) return true;
      var x = entry.x, online = x.paid && x.pvia === 'zp';
      var attn = !x.cancelled && ((online && !x.ok) || (!x.paid && x.rep && now < x.exp));
      return histOpen || entry.i < HLIM || attn;
    });
    host.innerHTML = banner + visible.map(function (entry) {
      var x = entry.x, i = entry.i;
      var exp = !x.paid && now >= x.exp;
      var cancelled = !!x.cancelled;
      var online = x.paid && x.pvia === 'zp';
      var attn = !cancelled && !x.reversed && ((online && !x.ok) || (!x.paid && x.rep && !exp));
      /* نشان وضعیت: یک برچسب رنگی به‌جای جملهٔ طولانی */
      var st = x.reversed ? ['cancelled', '↩️ سفارش لغوشده · بازپرداخت ' + ({not_refunded:'نشده',pending:'در انتظار',partial:'جزئی',refunded:'کامل'}[x.refundStatus] || 'ثبت‌نشده')]
        : online ? (x.ok ? ['ok', '✅ پرداخت آنلاین · بررسی‌شده'] : ['warn', '🔔 پرداخت آنلاین · منتظر بررسی شما'])
        : x.paid ? ['ok', '✅ پرداخت‌شده']
        : cancelled ? ['cancelled', '🚫 باطل‌شده']
        : exp ? ['off', '⌛ منقضی']
        : x.rep ? ['warn', '💬 مشتری اعلام پرداخت کرد']
        : ['wait', '⏳ در انتظار پرداخت'];
      var meta = (x.rev > 1 ? 'نسخه ' + G.nf(x.rev) + ' · ' : '') + (x.cust ? G.esc(x.cust) + ' · ' : '') + (x.code ? '<span dir="ltr">' + G.esc(x.code) + '</span>' : '');
      var extra = online && x.pref ? '<span class="h-ref">کد پیگیری <span dir="ltr">' + G.esc(x.pref) + '</span></span>' : '';
      var pay = '';
      if (cancelled || x.reversed) pay = '';
      else if (online) pay = x.ok ? '' : '<button type="button" class="btn small btn-primary" data-hok="' + i + '">✓ بررسی کردم</button>';
      else pay = '<button type="button" class="btn small ' + (x.paid ? 'btn-ghost' : (x.rep ? 'btn-primary' : 'btn-in')) + '" data-hpaid="' + i + '">' + (x.paid ? 'لغو تأیید پرداخت' : '✓ تأیید پرداخت') + '</button>';
      return '<article class="h-row' + (attn ? ' h-attn' : '') + '">' +
        '<div class="h-head"><b class="h-no" dir="ltr">' + G.esc(x.no) + '</b><span class="h-chip h-' + st[0] + '">' + st[1] + '</span></div>' +
        '<div class="h-info"><span class="h-amount">' + G.money(x.total) + '</span>' + (meta ? '<small>' + meta + '</small>' : '') + extra + '</div>' +
        '<div class="h-actions">' + '<button type="button" class="btn small btn-primary" data-hview="' + i + '">👁 مشاهده فاکتور</button>' + pay +
          (cancelled || x.reversed ? '' : '<button type="button" class="btn small" data-hopen="' + i + '" title="' + (x.paid ? 'ساخت فاکتور مکمل برای اقلام جدید (فاکتور پرداخت‌شده تغییر نمی‌کند)' : 'ویرایش و ساخت نسخهٔ بعدی') + '">' + (x.paid ? '＋ فاکتور مکمل' : '✎ ویرایش') + '</button>') +
          (cancelled && x.code ? '<button type="button" class="btn small" data-hreason="' + i + '">✎ ویرایش علت ابطال</button>' : '') +
          (x.paid && x.code ? '<button type="button" class="btn small btn-danger" data-hreverse="' + i + '">' + (x.reversed ? '✎ ویرایش لغو/بازپرداخت' : '↩️ لغو سفارش و ثبت بازپرداخت') + '</button>' : '') +
          (!x.paid && !cancelled && !exp && x.code ? '<button type="button" class="btn small btn-danger" data-hcancel="' + i + '">🚫 ابطال فاکتور</button>' : '') +
          '<button type="button" class="btn small btn-ghost" data-hcopy="' + i + '">🔗 کپی لینک</button>' +
          '<button type="button" class="x" data-hdel="' + i + '" aria-label="حذف از لیست">✕</button>' +
        '</div>' + cancelFormHtml(x,i) + '</article>';
    }).join('') + (h.length > HLIM ? '<button type="button" class="btn btn-ghost hist-more" data-hmore aria-expanded="' + (histOpen ? 'true' : 'false') + '">' + (histOpen ? 'جمع کردن لیست ▴' : 'نمایش همه ' + G.nf(h.length) + ' فاکتور ▾') + '</button>' : '');
    /* در حالت بسته، فاکتورهای قدیمی اصلاً وارد DOM نمی‌شوند؛ فاکتورهای نیازمند بررسی همچنان دیده می‌شوند. */
  }
  /* لیست مشترک: فاکتورهای هر دو فروشنده و وضعیت پرداخت‌شان با «یک» درخواست از سرور می‌آید.
     پرداخت درگاه خودکار ثبت می‌شود؛ فروشنده فقط «بررسی کردم» (آنلاین) یا «تأیید پرداخت» (کارت‌به‌کارت) می‌زند */
  var syncing = false;
  function syncList() {
    if (syncing || !G.apiOn()) return;
    syncing = true;
    G.apiList().then(function (r) {
      syncing = false;
      var rows = (r && r.items) || [], h = readHist(), hid = readHidden(), fresh = [], byCode = {}, changed = false;
      h.forEach(function (x) { if (x.code) byCode[x.code] = x; });
      rows.forEach(function (m) {
        if (hid.indexOf(m.code) >= 0) return;
        var x = byCode[m.code], isNew = !x;
        if (!x) { x = { no: m.no, code: m.code, tok: '' }; h.push(x); byCode[m.code] = x; changed = true; }
        var before = JSON.stringify([x.no, x.rev, x.ts, x.exp, x.cust, x.total, x.paid, x.pvia, x.pref, x.rep, x.ok, x.cancelled, x.cancelAt, x.reversed, x.refundStatus, x.refundAmount, x.cancelReason, x.reversal]);
        var was = !!x.paid;
        x.no = m.no || x.no; x.rev = m.rv || x.rev || 1; x.ts = m.ts || x.ts; x.exp = m.exp || x.exp; x.cust = m.cust || x.cust || ''; x.total = m.total || x.total;
        x.paid = !!m.paid; x.pvia = m.pv ? 'zp' : ''; x.pref = m.rf || ''; x.rep = m.rp || 0; x.ok = !!m.ck; x.cancelled = !!m.cancelled; x.cancelAt = m.ca || 0;
        x.reversed = !!m.reversed; x.refundStatus = m.refundStatus || ''; x.refundAmount = Number(m.refundAmount) || 0; x.cancelReason = m.cr || ''; x.reversal = x.reversed ? { reason: m.rr || '', refund: { status: x.refundStatus, amount: x.refundAmount, note: m.refundNote || '' } } : null;
        if (before !== JSON.stringify([x.no, x.rev, x.ts, x.exp, x.cust, x.total, x.paid, x.pvia, x.pref, x.rep, x.ok, x.cancelled, x.cancelAt, x.reversed, x.refundStatus, x.refundAmount, x.cancelReason, x.reversal])) changed = true;
        if (m.pv && !was && !isNew) fresh.push(x.no);
      });
      if (changed) {
        h.sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
        writeHist(h); renderHistory();
      }
      if (fresh.length) G.toast('✅ پرداخت آنلاین ثبت شد: ' + fresh.join('، '));
    }, function () { syncing = false; });
  }
  function loadInvoice(inv, code) {
    if (inv && inv.cancelled) { G.toast('این فاکتور باطل شده و قابل ویرایش نیست.'); return; }
    if (inv && inv.reversal) { G.toast('سفارش این فاکتور لغو شده و امکان ساخت فاکتور مکمل از آن وجود ندارد.'); return; }
    var supp = !!inv.paid;
    if (supp) inv = { no: inv.no, cust: inv.cust, addr: inv.addr, ph: inv.ph, sw: inv.sw, fee: feed ? feed.fee : 0, disc: 0, pm: inv.pm || '', note: G.clip('مکمل فاکتور ' + inv.no, 300), items: [] };
    st.editNo = supp ? '' : inv.no; st.rev = supp ? 0 : (inv.rev || 1); st.code = supp ? '' : (code || inv.code || '');
    var sp0 = splitPost(inv.addr); st.cust = inv.cust; st.addr = sp0.a; st.post = sp0.p; st.phone = inv.ph || ''; st.disc = inv.disc; st.note = inv.note; st.pm = inv.pm || ''; st.pasted = [];
    st.fee = feed && inv.fee === feed.fee ? null : inv.fee;
    if (inv.sw) st.sw = inv.sw;
    st.items = inv.items.map(function (r) {
      var pr = feed && r.id ? feed.byId[r.id] : null;
      var o = parseOpts(r.o);
      if (pr) return { k: ++seq, id: r.id, t: pr.t, im: pr.im, imf: pr.imf, q: r.q, p: r.p, sp: pr.p, ed: r.p !== pr.p, ch: false, o: o, c: false, oos: pr.oos };
      return { k: ++seq, id: '', t: r.t, im: '', imf: '', q: r.q, p: r.p, sp: null, ed: true, ch: false, o: o, c: true, oos: false };
    });
    built = null; setOut(false);
    save(); initFields(); renderLines(); refreshPickerBadges(); updateTotals();
    G.toast(supp ? 'فاکتور پرداخت‌شده تغییر نمی‌کند؛ اقلام جدید را اضافه کنید (فاکتور مکمل)' : 'فاکتور باز شد. تغییر دهید و دوباره «ساخت فاکتور» بزنید (نسخهٔ بعدی ساخته می‌شود)');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }


  function closeInvoiceViewer() {
    var box = $('invoice-viewer');
    if (box) box.hidden = true;
    viewedInvoice = null;
    document.documentElement.classList.remove('invoice-viewer-open');
  }
  function showInvoiceViewer(inv) {
    if (!inv) { G.toast('اطلاعات فاکتور قابل خواندن نیست.'); return; }
    var ready = feed ? Promise.resolve(feed) : G.loadFeed(false).then(function (f) { feed = f; return f; }).catch(function () { return feed; });
    ready.then(function () {
      viewedInvoice = inv;
      $('invoice-viewer-title').textContent = 'فاکتور ' + (inv.no || '');
      G.renderSheet($('invoice-viewer-preview'), inv, feed, { live: false });
      $('invoice-viewer').hidden = false;
      document.documentElement.classList.add('invoice-viewer-open');
    });
  }
  function viewHistoryInvoice(index, rows) {
    var h = rows || readHist(), item = h[index];
    if (!item) return;
    if (item.code && G.apiOn()) {
      G.apiGet(item.code).then(showInvoiceViewer, function () { G.toast('دریافت فاکتور از سرور ناموفق بود؛ اتصال یا رمز فروشنده را بررسی کنید.'); });
      return;
    }
    var inv = item.tok ? G.unpack(item.tok) : null;
    if (inv) { inv.code = item.code || ''; showInvoiceViewer(inv); return; }
    G.toast('نسخهٔ کامل این فاکتور در دسترس نیست؛ اتصال سرور را بررسی کنید.');
  }
  function bindInvoiceViewer() {
    $('invoice-viewer-close').addEventListener('click', closeInvoiceViewer);
    $('invoice-viewer').addEventListener('click', function (e) { if (e.target === $('invoice-viewer')) closeInvoiceViewer(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('invoice-viewer').hidden) closeInvoiceViewer(); });
    $('hv-text').addEventListener('click', function () {
      if (!viewedInvoice) return;
      var link = viewedInvoice.code ? G.invoiceUrl(viewedInvoice) : '';
      G.copyText(G.buildText(viewedInvoice, feed, link)).then(function (ok) { G.toast(ok ? 'متن کامل فاکتور کپی شد.' : 'کپی متن انجام نشد.'); });
    });
    $('hv-link').addEventListener('click', function () {
      if (!viewedInvoice) return;
      var link = viewedInvoice.code ? G.shortUrl(viewedInvoice.code) : G.invoiceUrl(viewedInvoice);
      G.copyText(link).then(function (ok) { G.toast(ok ? 'لینک فاکتور کپی شد.' : 'کپی لینک انجام نشد.'); });
    });
    $('hv-img').addEventListener('click', function () {
      if (!viewedInvoice || viewerBusy) return;
      viewerBusy = true; $('hv-img').disabled = true;
      G.saveImage(viewedInvoice, feed).catch(function () { G.toast('ساخت عکس فاکتور ناموفق بود.'); }).then(function () { viewerBusy = false; $('hv-img').disabled = false; });
    });
    $('hv-pdf').addEventListener('click', function () {
      if (!viewedInvoice || viewerBusy) return;
      viewerBusy = true; $('hv-pdf').disabled = true;
      G.savePdf(viewedInvoice, feed).catch(function () { G.toast('ساخت PDF فاکتور ناموفق بود.'); }).then(function () { viewerBusy = false; $('hv-pdf').disabled = false; });
    });
    $('hv-wa').addEventListener('click', function () {
      if (!viewedInvoice) return;
      if (!viewedInvoice.ph) { G.toast('شمارهٔ تماس مشتری برای ارسال واتساپ ثبت نشده است.'); return; }
      var link = viewedInvoice.code ? G.invoiceUrl(viewedInvoice) : '';
      G.openWhatsApp(G.phoneToWa(viewedInvoice.ph), G.buildText(viewedInvoice, feed, link));
    });
  }

  /* ---------- آیتم دلخواه (چیزی که در فهرست سایت نیست) ---------- */
  function openCustom() {
    var f = $('custom-form'), b = $('btn-custom');
    f.hidden = false; b.setAttribute('aria-expanded', 'true'); b.textContent = '✕ بستن';
    try { f.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    $('c-title').focus({ preventScroll: true });
  }
  function closeCustom() {
    var f = $('custom-form'), b = $('btn-custom');
    if (!f || !b) return;
    f.hidden = true; b.setAttribute('aria-expanded', 'false'); b.textContent = '+ آیتم دلخواه';
  }
  function addCustom() {
    var t = G.clip($('c-title').value, 120);
    if (!t) { G.toast('عنوان آیتم را بنویسید'); $('c-title').focus(); return; }
    st.items.push({ k: ++seq, id: '', t: t, im: '', imf: '', q: Math.max(1, Math.min(999, G.toNum($('c-qty').value) || 1)), p: G.toNum($('c-price').value), sp: null, ed: true, ch: false, o: {}, c: true, oos: false });
    $('c-title').value = ''; $('c-price').value = ''; $('c-qty').value = '1';
    closeCustom();
    dirty(); renderLines(); refreshPickerBadges();
    G.toast('«' + t + '» به لیست اضافه شد');
    var last = $('lines').lastElementChild;
    if (last) { try { last.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }
  }

  /* ---------- فیلدهای بالای صفحه ---------- */
  function initFields() {
    $('f-cust').value = st.cust || '';
    $('f-phone').value = st.phone || '';
    $('f-addr').value = st.addr || '';
    $('f-post').value = st.post || '';
    $('f-valid').value = String(st.valid || 120);
    $('f-pm').value = st.pm || '';
    $('f-disc').value = fmtIn(st.disc);
    $('f-note').value = st.note || '';
    $('f-fee').value = fmtIn(feeVal());
    if (st.sw && $('f-seller').value !== st.sw) $('f-seller').value = st.sw;
    showSellerPhone();
  }
  function bindMoney(input, setter) {
    input.addEventListener('input', function () {
      var n = G.toNum(input.value);
      setter(n);
      var s = fmtIn(n);
      if (input.value !== s) input.value = s;
      dirty();
    });
  }

  /* ---------- رویدادها ---------- */
  function bind() {
    bindInvoiceViewer();
    $('f-cust').addEventListener('input', function (e) { st.cust = e.target.value; dirty(); });
    $('f-phone').addEventListener('input', function (e) { st.phone = e.target.value; dirty(); });
    $('f-addr').addEventListener('input', function (e) { st.addr = e.target.value; dirty(); });
    $('f-post').addEventListener('input', function (e) {
      var v = G.normDigits(e.target.value).replace(/\D/g, '').slice(0, 10);
      if (e.target.value !== v) e.target.value = v;
      st.post = v; dirty();
    });
    $('f-seller').addEventListener('change', function (e) { st.sw = e.target.value; showSellerPhone(); dirty(); });
    $('f-valid').addEventListener('change', function (e) { st.valid = Number(e.target.value) || 120; dirty(); });
    $('f-pm').addEventListener('change', function (e) { st.pm = e.target.value; dirty(); });
    $('f-note').addEventListener('input', function (e) { st.note = e.target.value; dirty(); });
    bindMoney($('f-fee'), function (n) { st.fee = n; });
    bindMoney($('f-disc'), function (n) { st.disc = n; });
    $('f-fee').addEventListener('blur', function () { $('f-fee').value = fmtIn(feeVal()); });
    $('btn-fee-reset').addEventListener('click', function () { st.fee = null; $('f-fee').value = fmtIn(feeVal()); dirty(); });
    $('btn-sync').addEventListener('click', function () { sync(true); });

    $('q').addEventListener('input', function (e) {
      query = e.target.value;
      shown = PAGE;
      clearTimeout(pickerSearchTimer);
      /* از رندر چندبارهٔ فهرست هنگام تایپ سریع جلوگیری می‌کند؛ نتیجه همچنان فوری و بدون تغییر منطق جست‌وجو است */
      pickerSearchTimer = setTimeout(renderPicker, 110);
    });
    $('chips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cat]'); if (!b) return;
      cat = b.getAttribute('data-cat'); shown = PAGE; buildChips(); renderPicker();
    });
    $('picker').addEventListener('click', function (e) {
      var a = e.target.closest('[data-add]');
      if (a) { addProduct(a.getAttribute('data-add')); return; }
      if (e.target.id === 'more') { shown += PAGE; renderPicker(); }
    });

    var lines = $('lines');
    lines.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var node = b.closest('.line'); var it = node && findItem(Number(node.getAttribute('data-k')));
      if (!it) return;
      var act = b.getAttribute('data-act');
      if (act === 'rm') { st.items = st.items.filter(function (x) { return x !== it; }); dirty(); renderLines(); refreshPickerBadges(); return; }
      if (act === 'inc') it.q = Math.min(999, it.q + 1);
      if (act === 'dec') it.q = Math.max(1, it.q - 1);
      if (act === 'resetp') { it.p = it.sp; it.ed = false; it.ch = false; node.querySelector('[data-f="price"]').value = fmtIn(it.p); }
      refreshLine(it); dirty(); refreshPickerBadges();
    });
    lines.addEventListener('input', function (e) {
      var f = e.target.getAttribute('data-f'); if (!f) return;
      var node = e.target.closest('.line'); var it = node && findItem(Number(node.getAttribute('data-k')));
      if (!it) return;
      if (f === 'price') {
        var n = G.toNum(e.target.value);
        it.p = n; it.ed = it.c ? true : n !== it.sp; it.ch = false;
        var s = fmtIn(n); if (e.target.value !== s) e.target.value = s;
      } else if (f === 'optextra') {
        var prx = feed && it.id ? feed.byId[it.id] : null, keep = optNames(prx), add = parseOpts(e.target.value);
        Object.keys(it.o || {}).forEach(function (k) { if (keep.indexOf(k) < 0) delete it.o[k]; });
        if (!Object.keys(add).length && e.target.value.trim()) add = { 'توضیح': e.target.value.trim().slice(0, 100) };
        Object.keys(add).forEach(function (k) { it.o[k] = add[k]; });
      } else if (f === 'optfree') {
        it.o = parseOpts(e.target.value);
        if (!Object.keys(it.o).length && e.target.value.trim()) it.o = { 'توضیح': e.target.value.trim().slice(0, 100) };
      }
      refreshLine(it); dirty();
    });
    lines.addEventListener('change', function (e) {
      if (e.target.getAttribute('data-f') !== 'opt') return;
      var node = e.target.closest('.line'); var it = node && findItem(Number(node.getAttribute('data-k')));
      if (!it) return;
      it.o = it.o || {}; it.o[e.target.getAttribute('data-n')] = e.target.value;
      dirty();
    });

    /* آیتم دلخواه: فرم داخل کارت «لیست محصولات» است (در seller.html)، نه زیر «پیام مشتری» */
    $('btn-custom').addEventListener('click', function () {
      if ($('custom-form').hidden) openCustom(); else closeCustom();
    });
    $('c-cancel').addEventListener('click', closeCustom);
    $('c-add').addEventListener('click', addCustom);
    ['c-title', 'c-price', 'c-qty'].forEach(function (id) {
      $(id).addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); addCustom(); }
        else if (e.key === 'Escape') { closeCustom(); $('btn-custom').focus(); }
      });
    });
    $('c-price').addEventListener('input', function (e) { var s = fmtIn(G.toNum(e.target.value)); if (e.target.value !== s) e.target.value = s; });

    $('btn-build').addEventListener('click', build);
    $('btn-build-fab').addEventListener('click', build);
    run($('o-text'), function () { return G.copyText(outText()).then(function (ok) { G.toast(ok ? 'متن کپی شد ✅' : 'کپی نشد؛ دستی کپی کنید'); }); });
    run($('o-link'), function () { return G.copyText(G.invoiceUrl(built)).then(function (ok) { G.toast(ok ? 'لینک کپی شد ✅' : 'کپی نشد'); }); });
    run($('o-wa'), function () { return G.openWhatsApp(G.phoneToWa(st.phone), outText()); });
    run($('o-img'), function () { G.toast('در حال ساخت عکس…'); return G.saveImage(built, feed); });
    run($('o-pdf'), function () { G.toast('در حال ساخت PDF…'); return G.savePdf(built, feed); });

    var hs = $('hist-search');
    if (hs) hs.addEventListener('input', function (e) {
      historyQuery = e.target.value;
      clearTimeout(historySearchTimer);
      var seqNo = ++historySearchSeq;
      if (!historyQuery.trim()) { historySearchRows = null; renderHistory(); return; }
      if (historyQuery.trim().length < 2) { historySearchRows = []; renderHistory(); return; }
      historySearchTimer = setTimeout(function () {
        if (!G.apiOn()) {
          var local = readHist(), qn = nz(historyQuery).split(' ').filter(Boolean);
          historySearchRows = local.filter(function (x) {
            var det = x.det || {}, items = Array.isArray(x.items) ? x.items : (Array.isArray(det.items) ? det.items : []);
            var itemText = items.map(function (it) { return [it.t,it.title,it.o,it.q].join(' '); }).join(' ');
            var fields = nz([x.no,x.code,x.cust,x.phone,x.ph,x.addr,x.searchText,det.ph,det.addr,det.msg,itemText].join(' '));
            return qn.every(function (term) { return fields.indexOf(term) >= 0; });
          });
          renderHistory(); return;
        }
        G.apiSearchInvoices(historyQuery).then(function (r) {
          if (seqNo !== historySearchSeq) return;
          historySearchRows = ((r && r.items) || []).map(function (m) {
            return { no:m.no || m.code, code:m.code, rev:m.rv || 1, ts:m.ts, exp:m.exp, cust:m.cust || '',
              total:m.total || 0, paid:!!m.paid, pvia:m.pv?'zp':'', pref:m.rf || '', rep:m.rp || 0, ok:!!m.ck,
              cancelled:!!m.cancelled, cancelAt:m.ca || 0, reversed:!!m.reversed, refundStatus:m.refundStatus || '',
              refundAmount:m.refundAmount || 0, cancelReason:m.cr || '', det:m.det || {},
              phone:(m.det && m.det.ph) || '', addr:(m.det && m.det.addr) || '', searchText:m.searchText || '' };
          });
          renderHistory();
        }, function () {
          if (seqNo !== historySearchSeq) return;
          historySearchRows = [];
          renderHistory();
          G.toast('جست‌وجوی فاکتورها انجام نشد؛ اتصال یا رمز فروشنده را بررسی کنید.');
        });
      }, 350);
    });
    $('history').addEventListener('click', function (e) {
      if (e.target.closest('[data-hmore]')) { histOpen = !histOpen; renderHistory(); return; }
      var h = historyQuery && historySearchRows ? historySearchRows : readHist();
      var o = e.target.closest('[data-hopen]'), v = e.target.closest('[data-hview]'), c = e.target.closest('[data-hcopy]'), d = e.target.closest('[data-hdel]'), pd = e.target.closest('[data-hpaid]');
      var ok = e.target.closest('[data-hok]'), cancel = e.target.closest('[data-hcancel]');
      var reasonEdit = e.target.closest('[data-hreason]'), reverse = e.target.closest('[data-hreverse]');
      var jprev=e.target.closest('[data-jprev]'), jnext=e.target.closest('[data-jnext]'), jdate=e.target.closest('[data-jdate]');
      if(e.target.closest('[data-jtoggle]')) { var pop=$('history').querySelector('[data-jcalendar]'); if(pop){pop.hidden=!pop.hidden; e.target.closest('[data-jtoggle]').setAttribute('aria-expanded',pop.hidden?'false':'true'); if(!pop.hidden)renderJCalendar();} return; }
      if(jprev||jnext){cancelFormState.view=isoDate(shiftJMonth(dateFromIso(cancelFormState.view),jprev?-1:1));renderJCalendar();return;}
      if(jdate){cancelFormState.date=jdate.getAttribute('data-jdate');cancelFormState.view=cancelFormState.date;var trig=$('history').querySelector('[data-jtoggle]');if(trig)trig.innerHTML=jalaliLabel(cancelFormState.date)+' <span>▾</span>';var pop2=$('history').querySelector('[data-jcalendar]');if(pop2)pop2.hidden=true;return;}
      if(e.target.closest('[data-cancel-close]')){cancelFormState=null;renderHistory();return;}
      if(e.target.closest('[data-cancel-save]')){
        var form=e.target.closest('[data-cancel-form]'), stt=cancelFormState, target=stt&&h[stt.index];
        if(!form||!target)return;
        var reason=form.querySelector('[data-cancel-reason]').value.trim(), saveBtn=e.target.closest('[data-cancel-save]');
        saveBtn.disabled=true;saveBtn.textContent='در حال ثبت…';
        G.apiCancel(target.code,{reason:reason,date:stt.date}).then(function(){cancelFormState=null;G.toast(stt.edit?'اطلاعات ابطال به‌روزرسانی شد.':'فاکتور با تاریخ انتخابی باطل شد.');syncList();},function(err){G.toast(err&&err.data&&err.data.error==='bad_cancel_date'?'تاریخ انتخابی معتبر نیست.':'ثبت اطلاعات ابطال انجام نشد.');saveBtn.disabled=false;saveBtn.textContent='ثبت اطلاعات';});
        return;
      }
      if (v) { viewHistoryInvoice(Number(v.getAttribute('data-hview')), h); return; }
      if (reasonEdit) { openCancelForm(Number(reasonEdit.getAttribute('data-hreason')),true); return; }
      if (reverse) {
        var vx = h[Number(reverse.getAttribute('data-hreverse'))];
        if (!vx || !vx.code || !G.apiOn()) return;
        var oldRev = vx.reversal || {};
        var whyPaid = window.prompt('علت لغو سفارش:', oldRev.reason || '');
        if (whyPaid === null || !whyPaid.trim()) return;
        var oldRefund = oldRev.refund || {};
        var stInput = window.prompt('وضعیت بازپرداخت را وارد کنید:\n0 = انجام نشده\n1 = در انتظار\n2 = جزئی\n3 = کامل', ({not_refunded:'0',pending:'1',partial:'2',refunded:'3'}[vx.refundStatus] || '0'));
        if (stInput === null) return;
        var statuses = ['not_refunded','pending','partial','refunded'], stNum = Number(stInput);
        if (!/^\d$/.test(stInput.trim()) || stNum < 0 || stNum > 3) { G.toast('وضعیت بازپرداخت معتبر نیست.'); return; }
        var defaultAmount = oldRefund.amount != null ? oldRefund.amount : (vx.refundAmount || 0);
        var amountText = window.prompt('مبلغ بازپرداخت‌شده/در انتظار (تومان):', String(defaultAmount));
        if (amountText === null) return;
        var amount = Number(G.normDigits(amountText).replace(/[,،\s]/g, ''));
        if (!Number.isFinite(amount) || amount < 0 || amount > Number(vx.total || 0)) { G.toast('مبلغ بازپرداخت معتبر نیست یا از مبلغ فاکتور بیشتر است.'); return; }
        var note = window.prompt('توضیح بازپرداخت (اختیاری):', oldRefund.note || '');
        if (note === null) return;
        if (!window.confirm('لغو سفارش و ثبت/به‌روزرسانی وضعیت بازپرداخت فاکتور ' + vx.no + ' انجام شود؟')) return;
        reverse.disabled = true; reverse.textContent = 'در حال ثبت…';
        G.apiReverse(vx.code, { reason: whyPaid, refundStatus: statuses[stNum], refundAmount: amount, refundNote: note }).then(function () {
          G.toast('اطلاعات لغو سفارش و بازپرداخت ثبت شد.'); syncList();
        }, function (err) {
          var msg = err && err.data && err.data.error;
          G.toast(msg === 'refund_exceeds_total' ? 'مبلغ بازپرداخت از مبلغ فاکتور بیشتر است.' : 'ثبت اطلاعات لغو/بازپرداخت انجام نشد.');
          reverse.disabled = false; reverse.textContent = vx.reversed ? '✎ ویرایش لغو/بازپرداخت' : '↩️ لغو سفارش و ثبت بازپرداخت';
        });
        return;
      }
      if (cancel) { openCancelForm(Number(cancel.getAttribute('data-hcancel')),false); return; }
      if (ok) {
        var hk = h[Number(ok.getAttribute('data-hok'))];
        if (hk) {
          hk.ok = true; writeHist(h); renderHistory();
          if (hk.code && G.apiOn()) G.apiCheck(hk.code).catch(function () { G.toast('ثبت «بررسی شد» روی سرور ناموفق بود'); });   /* برای فروشندهٔ دیگر هم ثبت می‌شود */
        }
        return;
      }
      if (pd) { togglePaid(Number(pd.getAttribute('data-hpaid'))); return; }
      if (o) {
        var hi = h[Number(o.getAttribute('data-hopen'))], inv = hi && hi.tok ? G.unpack(hi.tok) : null;
        if (inv) loadInvoice(inv, hi.code);
        else if (hi && hi.code && G.apiOn()) G.apiGet(hi.code).then(function (iv) { loadInvoice(iv, hi.code); }, function () { G.toast('فاکتور پیدا نشد یا اتصال برقرار نیست'); });
      }
      if (c) { var hx = h[Number(c.getAttribute('data-hcopy'))]; if (hx && (hx.code || hx.tok)) G.copyText(hx.code ? G.shortUrl(hx.code) : G.linkOf(hx.tok, hx.no, hx.rev)).then(function () { G.toast('لینک کپی شد ✅'); }); }
      if (d) { var gone = h.splice(Number(d.getAttribute('data-hdel')), 1)[0]; if (gone && gone.code) hideCode(gone.code); writeHist(h); renderHistory(); }
    });
    $('btn-import').addEventListener('click', function () {
      var cd = G.codeIn($('f-import').value);
      if (cd && G.apiOn()) {
        G.apiGet(cd).then(function (inv) { $('f-import').value = ''; loadInvoice(inv, cd); }, function () { G.toast('فاکتور پیدا نشد یا اتصال برقرار نیست'); });
        return;
      }
      var inv = G.unpack($('f-import').value);
      if (!inv) { G.toast('لینک معتبر نیست'); return; }
      $('f-import').value = ''; loadInvoice(inv);
    });
    $('btn-new').addEventListener('click', function () {
      if (st.items.length && !confirm('لیست فعلی پاک شود و فاکتور جدید شروع شود؟')) return;
      var keep = { sw: st.sw, valid: st.valid };
      st = fresh(); st.sw = keep.sw; st.valid = keep.valid;
      built = null; setOut(false); save();
      initFields(); renderLines(); refreshPickerBadges(); updateTotals();
      closeCustom();
    });
    if (G.apiOn()) {
      $('srv-card').hidden = false;
      if ($('srv-divider')) $('srv-divider').hidden = false;
      function why(e) {
        if (!e) return 'نامشخص';
        if (e.status === 401) return 'رمز فروشنده درست نیست.';
        if (e.status) return 'پاسخ سرور ' + e.status + (e.data && (e.data.detail || e.data.error) ? ' — ' + (e.data.detail || e.data.error) : '');
        return 'مرورگر به Worker نرسید (CORS / آدرس Worker / فیلتر بودن workers.dev).';
      }
      function sendState(v) { return v === true ? 'ارسال شد ✅' : (v ? 'ناموفق ❌ ' + v : 'ناموفق ❌'); }
      $('btn-ping').addEventListener('click', function () {
        $('srv-out').textContent = 'در حال بررسی…';
        G.apiPing().then(function (r) {
          $('srv-out').textContent = 'سرور وصل است ✅\nتلگرام: ' + sendState(r.telegram) + '\nایمیل: ' + sendState(r.email) +
            '\nKV (INVOICES): ' + (r.kv ? 'وصل ✅' : 'مشکل ❌ ' + (r.kvErr || '')) + '\nSITE_URL: ' + (r.siteUrl || '— تنظیم نشده —') +
            '\nآخرین اجرای زمان‌بندی: ' + (r.lastCron ? JSON.stringify(r.lastCron) : 'هنوز هیچ‌وقت اجرا نشده (Cron Trigger تنظیم نیست؟)');
        }, function (e) { $('srv-out').textContent = why(e); });
      });
      Array.prototype.forEach.call(document.querySelectorAll('[data-rep]'), function (b) {
        b.addEventListener('click', function () {
          $('srv-out').textContent = 'در حال ساخت گزارش…';
          G.apiReportNow(b.getAttribute('data-rep')).then(function (r) {
            var s = r.sent || {};
            $('srv-out').textContent = r.text + '\n\nتلگرام: ' + sendState(s.telegram) + '\nایمیل: ' + sendState(s.email);
          }, function (e) { $('srv-out').textContent = 'ساخت گزارش ناموفق بود: ' + why(e); });
        });
      });
    }
    $('btn-paste').addEventListener('click', fromMessage);
    $('btn-undo').addEventListener('click', undoMessage);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && feed) sync(false); });
    setInterval(function () { if (document.visibilityState === 'visible') sync(false); }, 5 * 60 * 1000);
    setInterval(function () { if (document.visibilityState === 'visible') syncList(); }, 60 * 1000);
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') syncList(); });
    setTimeout(syncList, 800);
  }

  /* ---------- تبدیل پیام مشتری به فاکتور ----------
     چند بار می‌شود پیام paste کرد: پیام تکراری نادیده گرفته می‌شود، فیلدهای پر دست نمی‌خورند،
     محصول تکراری (با همان سایز/رنگ) تعدادش بالا می‌رود، و «برگرداندن» آخرین تبدیل را لغو می‌کند */
  function undoMessage() {
    if (!undoSnap) return;
    try { st = JSON.parse(undoSnap); } catch (e) { return; }
    st.items.forEach(function (i) { i.k = ++seq; });
    undoSnap = ''; $('btn-undo').hidden = true;
    initFields(); renderLines(); refreshPickerBadges(); dirty();
    $('paste-res').textContent = 'آخرین تبدیل برگردانده شد';
    G.toast('آخرین تبدیل برگردانده شد');
  }
  function fromMessage() {
    if (!feed) { G.toast('قیمت‌ها هنوز دریافت نشده'); return; }
    var txt = $('f-paste').value;
    if (!txt.trim()) { G.toast('متن پیام را paste کنید'); return; }
    var fp = G.hash6(G.nzs(txt));
    st.pasted = st.pasted || [];
    if (st.pasted.indexOf(fp) >= 0) {
      var dup = 'این پیام قبلاً برای همین فاکتور اضافه شده؛ دوباره اضافه نشد';
      $('paste-res').textContent = dup; G.toast(dup); return;
    }
    var r = G.parseCustomerMessage(txt, feed);
    if (!r.items.length && !r.name && !r.phone && !r.addr && !r.note) {
      var none = 'چیزی در پیام پیدا نشد' + (r.lost ? ' · ' + G.nf(r.lost) + ' لینک شناسایی نشد' : '');
      $('paste-res').textContent = none; G.toast(none); return;
    }
    undoSnap = JSON.stringify(st);
    var added = 0, more = 0, filled = [], kept = [];
    r.items.forEach(function (f) {
      var pr = f.p, key = JSON.stringify(f.o), ex = null;
      st.items.forEach(function (i) { if (!ex && i.id === pr.id && !i.c && JSON.stringify(i.o || {}) === key) ex = i; });
      if (ex) { ex.q = Math.min(999, ex.q + f.q); more++; }
      else { st.items.push({ k: ++seq, id: pr.id, t: pr.t, im: pr.im, imf: pr.imf, q: f.q, p: pr.p, sp: pr.p, ed: false, ch: false, o: f.o, c: false, oos: pr.oos }); added++; }
    });
    /* force: موبایل و کد پستی قالب مشخصی دارند (۱۱ و ۱۰ رقم) و حدسی نیستند؛ پس اگر با مقدار فعلی فرق داشتند جایگزین می‌شوند («برگرداندن» هم هست) */
    function fill(key, val, label, force) {
      if (!val) return;
      if (!String(st[key] || '').trim()) { st[key] = val; filled.push(label); }
      else {
        var same = key === 'phone' ? phoneNorm(st[key]) === val : G.nzs(st[key]) === G.nzs(val);
        if (same) return;
        if (force) { st[key] = val; replaced.push(label); } else kept.push(label);
      }
    }
    var replaced = [];
    fill('cust', r.name, 'نام'); fill('phone', r.phone, 'موبایل', true); var spp = splitPost(r.addr); fill('addr', spp.a, 'آدرس'); fill('post', spp.p, 'کد پستی', true); fill('note', r.note, 'یادداشت');
    st.pasted.push(fp); st.pasted = st.pasted.slice(-30);
    var parts = [];
    if (added) parts.push(G.nf(added) + ' محصول اضافه شد');
    if (more) parts.push('تعداد ' + G.nf(more) + ' محصول زیاد شد');
    if (filled.length) parts.push(filled.join('، ') + ' جایگذاری شد');
    if (replaced.length) parts.push(replaced.join('، ') + ' با مقدار پیام جایگزین شد');
    if (kept.length) parts.push(kept.join('، ') + ' از قبل پر بود و عوض نشد');
    if (r.lost) parts.push(G.nf(r.lost) + ' لینک شناسایی نشد');
    var msg = parts.join(' · ');
    $('paste-res').textContent = msg; G.toast(msg);
    $('f-paste').value = ''; $('btn-undo').hidden = false;
    initFields(); dirty(); renderLines(); refreshPickerBadges();
  }

  /* ---------- شروع ---------- */
  initFields(); bind(); renderLines(); updateTotals(); renderHistory();
  sync(false);

  /* ---------- باکس «افزودن محصول»: با کلیک باز/بسته می‌شود؛ وقتی لیست خالی است باز است ---------- */
  (function () {
    var t = $('add-toggle'), b = $('add-body');
    if (!t || !b) return;
    function set(open) { b.hidden = !open; t.setAttribute('aria-expanded', open ? 'true' : 'false'); t.classList.toggle('open', open); }
    set(!(st.items && st.items.length));
    t.addEventListener('click', function () {
      set(b.hidden);
      if (!b.hidden) { try { b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {} }
    });
    $('btn-new').addEventListener('click', function () { if (!st.items.length) set(true); });
  })();
  /* باکس «فاکتورهای اخیر»: پیش‌فرض بسته است تا صفحه (به‌خصوص موبایل) شلوغ نشود */
  (function () {
    var t = $('hist-toggle'), b = $('hist-body');
    if (!t || !b) return;
    t.addEventListener('click', function () {
      var open = b.hidden;
      b.hidden = !open; t.setAttribute('aria-expanded', open ? 'true' : 'false'); t.classList.toggle('open', open);
    });
  })();
  /* شمارندهٔ نویسه برای آدرس و یادداشت */
  (function () {
    Array.prototype.forEach.call(document.querySelectorAll('[data-count-for]'), function (em) {
      var inp = $(em.getAttribute('data-count-for')), max = Number(em.getAttribute('data-max')) || 300;
      if (!inp) return;
      function upd() { em.textContent = G.nf(inp.value.length) + ' / ' + G.nf(max); }
      inp.addEventListener('input', upd); upd();
      setInterval(upd, 1500);   /* وقتی مقدار با دکمه‌هایی مثل «تبدیل پیام» پر می‌شود */
    });
  })();
})();
