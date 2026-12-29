import { EmailMessage } from 'cloudflare:email';

/* Worker فاکتورهای فروشگاه غریبی کیش
   - ذخیرهٔ فاکتور در KV با کد کوتاهِ تاریخ‌دار:  050803-1432-k7q2  (سال‌ماه‌روز شمسی - ساعت‌دقیقه - ۴ حرف تصادفی)
   - تأیید/لغو پرداخت روی همان لینک (مشتری همان لینک قبلی را باز می‌کند و وضعیت تازه را می‌بیند)
   - اعلان تلگرام (و اختیاری ایمیل) برای فاکتور جدید، اعلام پرداخت مشتری و تأیید پرداخت
   - گزارش هفتگی (شنبه‌ها) و ماهانه (اول هر ماه شمسی) + گزارش دستی */

const TZ = 'Asia/Tehran';
const CODE_RE = /^\d{6}-\d{4}-[a-z2-9]{4,16}$/;     /* کدهای قدیمی ۴ حرفی هنوز معتبرند؛ کدهای جدید ۱۲ حرفی‌اند */
const TOK_RE = /^[A-Za-z0-9_-]{10,8000}$/;
const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';

/* ---------- ابزارها ---------- */
function allowedOrigins(env) {
  const site = String(env.SITE_URL || '').replace(/\/+$/, '');
  const list = ['https://gharibii.ir', 'https://www.gharibii.ir', 'http://localhost:4000', 'http://127.0.0.1:4000'];
  if (site) { list.push(site); if (site.indexOf('://www.') < 0) list.push(site.replace('://', '://www.')); }
  return list;
}
function corsHeaders(req, env) {
  const origin = req.headers.get('Origin') || '';
  const h = { 'Vary': 'Origin' };
  if (origin && allowedOrigins(env).indexOf(origin) >= 0) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET,POST,PUT,OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Content-Type,X-Seller-Key,X-Admin-Key';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}
function reply(req, env, data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, corsHeaders(req, env))
  });
}
function safeEq(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function authed(req, env) { return !!env.SELLER_KEY && safeEq(req.headers.get('X-Seller-Key') || '', env.SELLER_KEY); }
const num = (v) => { const n = Math.round(Number(v)); return isFinite(n) && n > 0 ? n : 0; };
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const fa = (n) => Number(n || 0).toLocaleString('fa-IR');
const money = (n) => fa(n) + ' تومان';

/* تاریخ شمسی به وقت تهران */
function tehran(d) {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(d);
  const m = {};
  parts.forEach((p) => { m[p.type] = p.value; });
  return { y: m.year, mo: m.month, d: m.day, h: m.hour, mi: m.minute };
}
function weekdayTehran(d) { return new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d); }
function faDate(sec) {
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: TZ, year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(sec * 1000));
}
function newCodeBase(d) {
  const t = tehran(d);
  return t.y.slice(-2) + t.mo + t.d + '-' + t.h + t.mi;
}
function randN(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => ALPHA[x % ALPHA.length]).join('');
}

/* ---------- اعلان‌ها (تلگرام + ایمیل اختیاری) ---------- */
async function sendTelegram(env, text, dbg) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return dbg ? 'missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID' : false;
  try {
    const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: text.slice(0, 4000), disable_web_page_preview: true })
    });
    if (dbg && !r.ok) { const j = await r.json().catch(() => ({})); return 'telegram: ' + (j.description || r.status); }
    return r.ok;
  } catch (e) { return dbg ? 'telegram error: ' + (e.message || e) : false; }
}
function b64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
async function sendEmail(env, text, dbg) {
  if (!env.EMAIL || !env.MAIL_TO) return dbg ? 'missing EMAIL binding or MAIL_TO' : false;
  const from = env.MAIL_FROM || 'noreply@gharibii.ir';
  const subject = text.split('\n')[0].slice(0, 120);
  const raw = [
    'From: Gharibii <' + from + '>',
    'To: ' + env.MAIL_TO,
    'Subject: =?UTF-8?B?' + b64(subject) + '?=',
    'Message-ID: <' + crypto.randomUUID() + '@gharibii.ir>',
    'Date: ' + new Date().toUTCString(),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text).replace(/.{1,76}/g, '$&\r\n').trim()
  ].join('\r\n');
  try {
    await env.EMAIL.send(new EmailMessage(from, env.MAIL_TO, raw));
    return true;
  } catch (e) { return dbg ? 'email: ' + (e.message || e) : false; }
}
/* تلگرام: همهٔ اعلان‌ها. ایمیل: فقط گزارش‌ها (kind = 'report')، مگر MAIL_ALL=1 تنظیم شده باشد */
function notify(env, ctx, text, kind) {
  const mail = kind === 'report' || env.MAIL_ALL === '1';
  const job = Promise.all([sendTelegram(env, text), mail ? sendEmail(env, text) : Promise.resolve(false)]);
  if (ctx && ctx.waitUntil) ctx.waitUntil(job);
  return job;
}
/* جزئیات مشتری برای پیام‌های تلگرام: شماره، آدرس، فهرست محصولات */
function detOf(b) {
  const items = Array.isArray(b && b.items) ? b.items.slice(0, 120).map((i) => ({ t: clip(i && i.t, 120), q: Math.min(999, Math.max(1, num(i && i.q) || 1)), o: clip(i && i.o, 120) })) : [];
  return { ph: clip(String((b && b.ph) || '').replace(/\D/g, ''), 15), addr: clip(b && b.addr, 300), items: items, msg: String((b && b.msg) || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3000) };
}
const rawMsg = (v) => String(v == null ? '' : v).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3400);
/* ---------- ساخت متن کامل فاکتور داخل خود Worker (از روی توکن لینک) ----------
   اگر مرورگر متن آماده نفرستاد (مثلاً نسخهٔ قدیمی اسکریپت)، Worker خودش توکن را می‌خواند و همان متن را می‌سازد */
const VERSION = '2026-10-26-shared-v2';
function hash6(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return ('000000' + (h % 2176782336).toString(36)).slice(-6);
}
function b64uDecode(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
function mobileFa(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.indexOf('98') === 0 && d.length === 12) d = '0' + d.slice(2);
  if (d.length === 10 && d.charAt(0) === '9') d = '0' + d;
  return d.length === 11 ? d.slice(0, 4) + ' ' + d.slice(4, 7) + ' ' + d.slice(7) : d;
}
const ltrIso = (s) => (s ? '\u2066' + s + '\u2069' : s);
async function textFromTok(env, b) {
  try {
    const a = JSON.parse(b64uDecode(b.tok));
    if (!Array.isArray(a) || a[0] !== 2 || !Array.isArray(a[9])) return '';
    const site = String(env.SITE_URL || 'https://gharibii.ir').replace(/\/+$/, '');
    let feed = null;
    try { const r = await fetch(site + '/seller-data.json?t=' + Date.now()); if (r.ok) feed = await r.json(); } catch (e) {}
    const byId = {}, short = {}, dup = {};
    ((feed && feed.products) || []).forEach((p) => { byId[p.id] = p; const k = hash6(String(p.id)); if (short[k] && short[k] !== p.id) dup[k] = true; else short[k] = p.id; });
    const full = (id) => (String(id).charAt(0) === '~' && short[id.slice(1)] && !dup[id.slice(1)] ? short[id.slice(1)] : String(id));
    const ts = parseInt(a[1], 36) || Math.floor(Date.now() / 1000), exp = ts + (Number(a[2]) || 120) * 60;
    const items = a[9].slice(0, 120).map((r) => {
      const id = full(clip(r[0], 200)), p = byId[id];
      return { t: (p && p.t) || clip(r[4], 120) || 'محصول', q: Math.min(999, Math.max(1, num(r[1]) || 1)), p: num(r[2]), o: clip(r[3], 120) };
    });
    let sub = 0, unpriced = 0;
    items.forEach((i) => { if (i.p > 0) sub += i.p * i.q; else unpriced++; });
    const disc = Math.min(num(a[7]), sub), fee = num(a[6]), total = sub - disc + fee;
    const rev = Math.max(1, num(a[10]) || num(b.rev) || 1);
    const sw = String(a[5] || '').replace(/\D/g, '');
    const seller = ((feed && feed.sellers) || []).find((s) => s.number === sw);
    const store = (feed && feed.store) || 'فروشگاه غریبی کیش';
    let m = '🧾 فاکتور ' + store + '\n';
    m += 'شماره: ' + clip(b.no, 40) + (rev > 1 ? ' (نسخه ' + fa(rev) + ')' : '') + '\n';
    m += 'تاریخ: ' + faDate(ts) + '\n';
    m += 'اعتبار تا: ' + faDate(exp) + '\n';
    if (a[4]) m += 'مشتری: ' + clip(a[4], 60) + '\n';
    if (a[14]) m += 'شماره تماس: ' + ltrIso(mobileFa(a[14])) + '\n';
    if (seller) m += 'فروشنده: ' + seller.name + ' — ' + ltrIso(mobileFa(seller.number)) + '\n';
    if (a[13]) m += 'آدرس: ' + clip(a[13], 300) + '\n';
    m += '\n';
    items.forEach((it, i) => {
      m += fa(i + 1) + '. ' + it.t + '\n';
      if (it.o) m += '   ' + it.o + '\n';
      m += it.p > 0 ? '   ' + fa(it.q) + ' × ' + fa(it.p) + ' = ' + money(it.p * it.q) + '\n' : '   ' + fa(it.q) + ' عدد — قیمت با فروشنده هماهنگ می‌شود\n';
    });
    m += '━━━━━━━━━━━━━━\n';
    m += '🛍️ جمع کالاها: ' + money(sub) + '\n';
    if (disc > 0) m += '🎁 تخفیف: ' + money(disc) + '\n';
    if (fee > 0) m += '🚚 هزینه ارسال و گمرک: ' + money(fee) + '\n';
    m += '💳 جمع کل: ' + money(total) + '\n';
    if (unpriced > 0) m += '⚠️ قیمت ' + fa(unpriced) + ' قلم با فروشنده هماهنگ می‌شود.\n';
    if (a[8]) m += '\n📝 ' + clip(a[8], 300) + '\n';
    m += '\n⏳ در انتظار پرداخت. این فاکتور تا ' + faDate(exp) + ' معتبر است و قیمت و موجودی نهایی پس از تأیید فروشنده قطعی می‌شود.';
    return rawMsg(m.split('\n').map((l) => (l ? '\u200F' + l : l)).join('\n'));
  } catch (e) { return ''; }
}
function detContact(d) {
  if (!d) return '';
  return (d.ph ? '\n📞 شماره مشتری: ' + d.ph : '') + (d.addr ? '\n📍 آدرس: ' + d.addr : '');
}
function detItems(d) {
  if (!d || !d.items || !d.items.length) return '';
  return '\n\n📦 محصولات:\n' + d.items.map((i, k) => fa(k + 1) + '. ' + (i.t || 'محصول') + (i.o ? ' (' + i.o + ')' : '') + ' × ' + fa(i.q)).join('\n');
}
const linkOf = (env, code) => String(env.SITE_URL || '').replace(/\/+$/, '') + '/invoice/#' + code;
/* بایگانی تلگرام: فقط وقتی فاکتور «پرداخت‌شده» می‌شود فرستاده می‌شود (تأیید فروشنده یا پرداخت آنلاین).
   ساخت/ویرایش فاکتور و کپی متن دیگر پیام تلگرام نمی‌فرستد. */
async function paidArchive(env, ctx, code, rec, m, head) {
  let full = (rec.det && rec.det.msg) || '';
  if (!full && rec.tok) full = await textFromTok(env, { tok: rec.tok });
  full = rawMsg(full).slice(0, 3000);
  const p = rec.paid || {};
  const t = p.at ? tehran(new Date(p.at * 1000)) : null;
  const when = t ? t.y + '/' + t.mo + '/' + t.d + ' ' + t.h + ':' + t.mi : '';
  const info = '🧾 فاکتور: ' + (m.no || code) + (m.rv > 1 ? ' (نسخه ' + fa(m.rv) + ')' : '') +
    '\n👤 مشتری: ' + (m.cust || '—') + detContact(rec.det) +
    '\n💰 مبلغ: ' + money(m.total) +
    (p.ref ? '\n🔖 کد پیگیری: ' + p.ref : '') +
    (when ? '\n🕒 زمان پرداخت: ' + when : '') +
    '\n🔗 ' + linkOf(env, code);
  const body = full ? full + '\n\n— — —\n' + info : info + detItems(rec.det);
  return notify(env, ctx, head + '\n\n' + body);
}

/* ---------- ذخیره‌سازی ---------- */
const kvKey = (code) => 'inv:' + code;
function metaOf(m) {
  return { ts: num(m.ts), exp: num(m.exp), total: num(m.total), n: num(m.n), no: clip(m.no, 40), cust: clip(m.cust, 40), paid: m.paid ? 1 : 0, pa: num(m.pa),
    rv: num(m.rv), pv: m.pv ? 1 : 0, rf: clip(m.rf, 40), rp: num(m.rp), ck: m.ck ? 1 : 0,
    cancelled: m.cancelled ? 1 : 0, ca: num(m.ca),
    reversed: m.reversed ? 1 : 0, ra: num(m.ra), refundStatus: clip(m.refundStatus, 24), refundAmount: num(m.refundAmount), refundNote: clip(m.refundNote, 240), cr: clip(m.cr, 240), rr: clip(m.rr, 240) };     /* rv نسخه | pv پرداخت با درگاه | rf کد پیگیری | rp اعلام مشتری | ck بررسی‌شدهٔ فروشنده */
}
/* ماندگاری فاکتورها در KV (پیش‌فرض ۱۸۰ روز؛ با متغیر INVOICE_KEEP_DAYS قابل تغییر). متن فاکتورها در تلگرام پاک نمی‌شود. */
const keepSec = (env) => Math.max(365, Number(env.INVOICE_KEEP_DAYS) || 365) * 86400;
/* ایندکس فاکتورهای اخیر (یک کلید): لیست مشترک فروشنده‌ها بدون عملیات list گران KV */
const IDX = 'meta:idx';
async function idxBuild(env) {
  const rows = {};
  (await listAll(env)).forEach((r) => { rows[r.code] = metaOf(r.m); });
  const keys = Object.keys(rows);
  if (keys.length > 1000) keys.sort((a, b) => (rows[b].ts || 0) - (rows[a].ts || 0)).slice(1000).forEach((k) => { delete rows[k]; });
  const v = { ver: 2, rows: rows };
  await env.INVOICES.put(IDX, JSON.stringify(v));
  return v;
}
async function idxRead(env) {
  const v = await env.INVOICES.get(IDX, { type: 'json' }).catch(() => null);
  return v && v.rows && v.ver === 2 ? v : idxBuild(env);
}
async function idxSet(env, code, m) {
  const v = await idxRead(env);
  v.rows[code] = metaOf(m);
  const keys = Object.keys(v.rows);
  if (keys.length > 1000) {
    keys.sort((a, b) => (v.rows[b].ts || 0) - (v.rows[a].ts || 0)).slice(1000).forEach((k) => { delete v.rows[k]; });
  }
  await env.INVOICES.put(IDX, JSON.stringify(v));
}
async function purgeOld(env, nowSec) {
  const cut = nowSec - keepSec(env); let n = 0;
  for (const r of await listAll(env)) {
    if (r.m && r.m.ts && r.m.ts < cut) { await env.INVOICES.delete(kvKey(r.code)); n++; }
  }
  await idxBuild(env);                 /* ایندکس هر هفته از نو ساخته می‌شود (خودترمیم) */
  return n;
}
async function getRec(env, code) { return env.INVOICES.get(kvKey(code), { type: 'json' }); }
async function putRec(env, code, rec, meta) {
  const m = metaOf(meta);
  await env.INVOICES.put(kvKey(code), JSON.stringify(rec), { metadata: m, expirationTtl: keepSec(env) });
  await idxSet(env, code, m);
}
async function listAll(env) {
  const out = []; let cursor;
  for (let i = 0; i < 20; i++) {
    const r = await env.INVOICES.list({ prefix: 'inv:', cursor: cursor, limit: 1000 });
    r.keys.forEach((k) => { out.push({ code: k.name.slice(4), m: k.metadata || {} }); });
    if (r.list_complete) break;
    cursor = r.cursor;
  }
  return out;
}

function invoiceSearchNorm(value) {
  return String(value == null ? '' : value).toLowerCase()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[آأإ]/g, 'ا').replace(/ة/g, 'ه')
    .replace(/[\u064b-\u065f\u0670]/g, '').replace(/[\u200c\u200d]/g, ' ')
    .replace(/[^\u0600-\u06FFa-z0-9]+/gi, ' ').replace(/\s+/g, ' ').trim();
}
function invoiceSearchTokenText(rec) {
  try {
    if (!rec || !rec.tok) return '';
    return JSON.stringify(JSON.parse(b64uDecode(rec.tok)));
  } catch (e) { return ''; }
}
async function searchInvoices(env, query) {
  const normalizedQuery = invoiceSearchNorm(query);
  const terms = normalizedQuery.split(' ').filter(Boolean);
  if (!terms.length || normalizedQuery.replace(/\s/g, '').length < 2) return { items: [] };
  const cut = Math.floor(Date.now() / 1000) - keepSec(env);
  const rows = (await listAll(env)).filter((r) => !r.m || !r.m.ts || r.m.ts > cut)
    .sort((a, b) => ((b.m && b.m.ts) || 0) - ((a.m && a.m.ts) || 0)).slice(0, 5000);
  const found = await mapLimit(rows, 12, async (row) => {
    const rec = await getRec(env, row.code);
    if (!rec) return null;
    const meta = row.m || {};
    const det = rec.det || {};
    const itemText = (Array.isArray(det.items) ? det.items : []).map((it) => [it.t, it.o, it.q].join(' ')).join(' ');
    const paymentText = [rec.paid && rec.paid.ref, rec.rep && rec.rep.ref, rec.rep && rec.rep.note,
      rec.cancelled && rec.cancelled.reason, rec.reversal && rec.reversal.reason].join(' ');
    const tokenText = invoiceSearchTokenText(rec);
    const searchText = [row.code, meta.no, meta.cust, det.cust, det.ph, det.addr, det.msg,
      itemText, paymentText, rec.note, tokenText].join(' ');
    const normalized = invoiceSearchNorm(searchText);
    return terms.every((term) => normalized.includes(term))
      ? Object.assign({ code: row.code, det: det, searchText: searchText }, metaOf(meta))
      : null;
  });
  return { items: found.filter(Boolean).slice(0, 100) };
}

/* ---------- گزارش‌ها ---------- */
/* گزارش هر دوره دو نمای جدا دارد:
   ۱) فاکتورهای صادرشده در دوره و وضعیت فعلی آن‌ها
   ۲) رخدادهای مالی/عملیاتی که زمان وقوعشان داخل همان دوره است.
   پرداخت اصلی با لغو سفارش یا بازپرداخت از تاریخچه حذف نمی‌شود. */
function summarize(rows, nowSec) {
  const paid = rows.filter((r) => r.m.paid);
  const cancelled = rows.filter((r) => r.m.cancelled);
  const open = rows.filter((r) => !r.m.paid && !r.m.cancelled && r.m.exp > nowSec);
  const lost = rows.filter((r) => !r.m.paid && !r.m.cancelled && r.m.exp <= nowSec);
  const sum = (a) => a.reduce((s, r) => s + (r.m.total || 0), 0);
  const eligible = Math.max(0, rows.length - cancelled.length);
  return { n: rows.length, paid: paid.length, paidSum: sum(paid), open: open.length, openSum: sum(open),
    lost: lost.length, lostSum: sum(lost), cancelled: cancelled.length, cancelledSum: sum(cancelled),
    allSum: sum(rows), avg: paid.length ? Math.round(sum(paid) / paid.length) : 0,
    rate: eligible ? Math.round((paid.length / eligible) * 100) : 0 };
}
function inPeriod(value, startSec, endSec) {
  const n = num(value);
  return n >= startSec && n < endSec;
}
function persianMonthStartSec(year, month, nearSec) {
  const target = Number(year) * 100 + Number(month);
  let lo = nearSec - 75 * 86400, hi = nearSec + 2 * 86400;
  const keyAt = (sec) => {
    const t = tehran(new Date(sec * 1000));
    return Number(t.y) * 100 + Number(t.mo);
  };
  /* اولین ثانیه‌ای که ماه شمسی به ماه هدف می‌رسد؛ مستقل از طول ماه و DST */
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (keyAt(mid) >= target) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
async function reportEvents(env, all, startSec, endSec) {
  const paid = all.filter((r) => r.m.paid && inPeriod(r.m.pa, startSec, endSec));
  const cancelled = all.filter((r) => r.m.cancelled && inPeriod(r.m.ca, startSec, endSec));
  const reversed = all.filter((r) => r.m.reversed);
  /* تاریخچهٔ کامل بازپرداخت فقط برای فاکتورهای لغوشدهٔ پرداخت‌شده خوانده می‌شود؛
     تعداد درخواست‌های هم‌زمان محدود است تا گزارش باعث جهش بی‌رویهٔ KV read نشود. */
  const records = await mapLimit(reversed, 20, async (r) => ({ row: r, rec: await getRec(env, r.code) }));
  let refundCount = 0, refundAmount = 0, pendingCount = 0, pendingAmount = 0;
  records.forEach(({ row, rec }) => {
    const reversal = rec && rec.reversal;
    const refund = reversal && reversal.refund;
    if (!refund) return;
    const history = Array.isArray(refund.history) ? refund.history : [];
    if (!history.length) {
      /* سازگاری با رکوردهای قدیمی که history ندارند */
      if (inPeriod(reversal.updatedAt || reversal.at || row.m.ra, startSec, endSec)) {
        if (refund.status === 'pending') { pendingCount++; pendingAmount += num(refund.amount); }
        if (refund.status === 'partial' || refund.status === 'refunded') {
          if (num(refund.amount) > 0) { refundCount++; refundAmount += num(refund.amount); }
        }
      }
      return;
    }
    let previousActual = 0, previousStatus = 'not_refunded';
    history.forEach((entry) => {
      const status = String(entry && entry.status || 'not_refunded');
      const amount = num(entry && entry.amount);
      const actual = status === 'partial' || status === 'refunded' ? amount : 0;
      const delta = actual - previousActual;
      if (inPeriod(entry && entry.at, startSec, endSec)) {
        if (status === 'pending' && previousStatus !== 'pending') {
          pendingCount++;
          pendingAmount += amount;
        }
        if (delta > 0) {
          refundCount++;
          refundAmount += delta;
        }
      }
      previousActual = actual;
      previousStatus = status;
    });
  });
  const sum = (rows) => rows.reduce((total, r) => total + num(r.m.total), 0);
  const gross = sum(paid);
  return {
    paidCount: paid.length, gross: gross,
    cancelledCount: cancelled.length, cancelledSum: sum(cancelled),
    reversedCount: all.filter((r) => r.m.reversed && inPeriod(r.m.ra, startSec, endSec)).length,
    refundCount: refundCount, refundAmount: refundAmount,
    pendingCount: pendingCount, pendingAmount: pendingAmount,
    net: gross - refundAmount
  };
}
function reportText(title, s, e) {
  return '📊 ' + title + '\n\n' +
    '【فاکتورهای صادرشده در این دوره】\n' +
    '🧾 تعداد فاکتور: ' + fa(s.n) + ' — ' + money(s.allSum) + '\n' +
    '✅ پرداخت‌شده در وضعیت فعلی (شامل سفارش‌های لغوشده): ' + fa(s.paid) + ' — ' + money(s.paidSum) + '\n' +
    '⏳ منتظر پرداخت: ' + fa(s.open) + ' — ' + money(s.openSum) + '\n' +
    '⌛ منقضی و پرداخت‌نشده: ' + fa(s.lost) + ' — ' + money(s.lostSum) + '\n' +
    '🚫 باطل‌شده پیش از پرداخت: ' + fa(s.cancelled) + ' — ' + money(s.cancelledSum) + '\n' +
    '📈 نرخ تبدیل فاکتورهای غیرِباطل‌شده: ٪' + fa(s.rate) +
    (s.paid ? '  |  میانگین فاکتور پرداخت‌شده: ' + money(s.avg) : '') + '\n\n' +
    '【رخدادهای ثبت‌شده در همین دوره】\n' +
    '💳 پرداخت تأییدشده: ' + fa(e.paidCount) + ' — ' + money(e.gross) + '\n' +
    '↩️ سفارش لغوشده پس از پرداخت: ' + fa(e.reversedCount) + '\n' +
    '💸 بازپرداخت ثبت‌شده/انجام‌شده: ' + fa(e.refundCount) + ' — ' + money(e.refundAmount) + '\n' +
    '🕓 درخواست بازپرداخت با وضعیت انتظار هنگام ثبت: ' + fa(e.pendingCount) + ' — ' + money(e.pendingAmount) + '\n' +
    '🚫 ابطال فاکتور پرداخت‌نشده: ' + fa(e.cancelledCount) + ' — ' + money(e.cancelledSum) + '\n' +
    '📉 خالص جریان وجه این دوره: ' + money(e.net);
}
function reportArchiveParts(period, now) {
  const t = tehran(now), year = Number(t.y), month = Number(t.mo), day = Number(t.d);
  if (period === 'month') { const y = month === 1 ? year - 1 : year, m = month === 1 ? 12 : month - 1; return { year: String(y), id: 'month-' + y + '-' + String(m).padStart(2, '0'), label: y + '/' + String(m).padStart(2, '0') }; }
  return { year: String(year), id: 'week-' + year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0'), label: t.y + '/' + t.mo + '/' + t.d };
}
async function saveReportArchive(env, period, text, now, delivery) {
  const p = reportArchiveParts(period, now), key = 'reports:' + p.year + ':' + p.id;
  const old = await env.INVOICES.get(key, { type: 'json' }).catch(() => null);
  if (old) return { saved: false, duplicate: true, id: p.id, year: p.year, report: old };
  const record = { id: p.id, year: p.year, period: period, label: p.label, createdAt: Math.floor(now.getTime() / 1000), text: text, delivery: delivery || null };
  await env.INVOICES.put(key, JSON.stringify(record)); return { saved: true, duplicate: false, id: p.id, year: p.year, report: record };
}
async function listReportArchive(env, year) {
  let cursor, keys = [];
  do { const page = await env.INVOICES.list({ prefix: 'reports:' + year + ':', limit: 1000, cursor }); keys = keys.concat(page.keys || []); cursor = page.cursor; if (keys.length > 2000) break; } while (cursor);
  const rows = await mapLimit(keys, 20, async (k) => await env.INVOICES.get(k.name, { type: 'json' }).catch(() => null));
  return rows.filter(Boolean).sort((a,b) => b.createdAt - a.createdAt);
}
async function makeReport(env, period, now) {
  const all = await listAll(env), nowSec = Math.floor(now.getTime() / 1000);
  let startSec, endSec = nowSec, label;
  if (period === 'month') {
    const current = tehran(now);
    let previousYear = Number(current.y), previousMonth = Number(current.mo) - 1;
    if (previousMonth < 1) { previousMonth = 12; previousYear--; }
    const currentStart = persianMonthStartSec(current.y, current.mo, nowSec);
    startSec = persianMonthStartSec(previousYear, previousMonth, nowSec);
    endSec = currentStart;
    label = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: TZ, month: 'long', year: 'numeric' })
      .format(new Date(startSec * 1000));
  } else {
    startSec = nowSec - 7 * 86400;
    label = faDate(startSec).split(' ساعت')[0] + ' تا ' + faDate(endSec).split(' ساعت')[0];
  }
  const issued = all.filter((r) => inPeriod(r.m.ts, startSec, endSec));
  const summary = summarize(issued, nowSec);
  const events = await reportEvents(env, all, startSec, endSec);
  return reportText((period === 'month' ? 'گزارش ماهانه — ' : 'گزارش هفتگی — ') + label, summary, events);
}
/* ---------- مسیرها ---------- */
async function readJson(req) { try { return await req.json(); } catch (e) { return null; } }

async function createInvoice(req, env, ctx) {
  const b = await readJson(req);
  if (!b || !TOK_RE.test(String(b.tok || ''))) return reply(req, env, { error: 'bad_token' }, 400);
  const now = new Date(), base = newCodeBase(now);
  let code = '';
  for (let i = 0; i < 6 && !code; i++) {
    const c = base + '-' + randN(12);
    if (!(await env.INVOICES.get(kvKey(c)))) code = c;
  }
  if (!code) return reply(req, env, { error: 'busy' }, 503);
  const meta = { ts: num(b.ts) || Math.floor(now.getTime() / 1000), exp: b.exp, total: b.total, n: b.n, no: b.no, cust: b.cust, paid: 0, pa: 0, rv: b.rev };
  await putRec(env, code, { v: 1, tok: b.tok, paid: null, rep: null, det: detOf(b) }, meta);
  /* بدون پیام تلگرام: تلگرام فقط برای فاکتور پرداخت‌شده است */
  return reply(req, env, { code: code });
}

async function getInvoice(req, env, code) {
  const rec = await getRec(env, code);
  if (!rec) return reply(req, env, { error: 'not_found' }, 404);
  return reply(req, env, { tok: rec.tok, paid: rec.paid || null, rep: rec.rep || null, cancelled: rec.cancelled || null, reversal: rec.reversal || null });
}

async function updateInvoice(req, env, ctx, code) {
  const rec = await getRec(env, code);
  if (!rec) return reply(req, env, { error: 'not_found' }, 404);
  if (rec.cancelled) return reply(req, env, { error: 'cancelled' }, 409);
  const b = await readJson(req);
  if (rec.reversal && b && (b.paid !== undefined || b.tok !== undefined)) return reply(req, env, { error: 'reversal_locked' }, 409);
  if (!b) return reply(req, env, { error: 'bad_body' }, 400);
  const old = await env.INVOICES.getWithMetadata(kvKey(code));
  const m = metaOf(old.metadata || {});
  const wasPaid = !!rec.paid;
  if (b.tok !== undefined) {
    if (!TOK_RE.test(String(b.tok))) return reply(req, env, { error: 'bad_token' }, 400);
    rec.tok = b.tok;
    ['exp', 'total', 'n', 'no', 'cust'].forEach((k) => { if (b[k] !== undefined) m[k] = b[k]; });
    if (b.rev !== undefined) m.rv = num(b.rev);
    if (b.items !== undefined || b.ph !== undefined || b.addr !== undefined) rec.det = detOf(b);
  }
  if (b.paid !== undefined) {
    rec.paid = b.paid ? { ref: clip(b.paid.ref, 40), at: num(b.paid.at) || Math.floor(Date.now() / 1000) } : null;
    m.paid = rec.paid ? 1 : 0; m.pa = rec.paid ? rec.paid.at : 0;
    m.rf = rec.paid ? clip(rec.paid.ref, 40) : ''; m.pv = 0;
    rec.ck = !!rec.paid; m.ck = rec.paid ? 1 : 0;        /* تأیید دستی یعنی همان لحظه بررسی شده */
  }
  await putRec(env, code, rec, m);
  if (!wasPaid && rec.paid) await paidArchive(env, ctx, code, rec, m, '✅ فاکتور پرداخت شد (تأیید فروشنده) — بایگانی');
  if (wasPaid && !rec.paid) notify(env, ctx, '↩️ تأیید پرداخت برداشته شد\nفاکتور: ' + (m.no || code) + ' — مبلغ ' + money(m.total));
  return reply(req, env, { ok: true, paid: rec.paid || null });
}


async function cancelInvoice(req, env, ctx, code) {
  const rec = await getRec(env, code);
  if (!rec) return reply(req, env, { error: 'not_found' }, 404);
  if (rec.paid) return reply(req, env, { error: 'already_paid' }, 409);
  const b = (await readJson(req)) || {};
  const old = await env.INVOICES.getWithMetadata(kvKey(code));
  const m = metaOf(old && old.metadata || {});
  const now = Math.floor(Date.now() / 1000);
  const reason = clip(b.reason || '', 240);
  const dateText = String(b.date || '');
  let effectiveAt = num(rec.cancelled && rec.cancelled.at) || now;
  if (dateText) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
    if (!dm) return reply(req, env, { error: 'bad_cancel_date' }, 400);
    const gy=Number(dm[1]), gm=Number(dm[2]), gd=Number(dm[3]);
    const utc=Date.UTC(gy,gm-1,gd), check=new Date(utc);
    if (check.getUTCFullYear()!==gy || check.getUTCMonth()!==gm-1 || check.getUTCDate()!==gd || utc>Date.now()+86400000) return reply(req, env, { error: 'bad_cancel_date' }, 400);
    effectiveAt=Math.floor(utc/1000)-12600;
  }
  const oldCancel=rec.cancelled||null, oldAt=num(oldCancel&&oldCancel.at)||0, oldReason=String(oldCancel&&oldCancel.reason||'');
  if (!oldCancel || effectiveAt!==oldAt || reason!==oldReason) {
    const history=oldCancel&&Array.isArray(oldCancel.reasonHistory)?oldCancel.reasonHistory.slice():[];
    history.push({at:now,effectiveAt:effectiveAt,reason:reason});
    rec.cancelled={at:effectiveAt,recordedAt:oldCancel&&num(oldCancel.recordedAt)||now,updatedAt:now,reason:reason,reasonHistory:history};
    m.cancelled=1; m.ca=effectiveAt; m.cr=reason;
    await putRec(env,code,rec,m);
    const first=!oldCancel;
    notify(env,ctx,(first?'🚫 فاکتور باطل شد':'✏️ اطلاعات ابطال فاکتور ویرایش شد')+
      '\nفاکتور: '+(m.no||code)+'\nتاریخ ابطال: '+new Date(effectiveAt*1000).toLocaleDateString('fa-IR',{timeZone:'Asia/Tehran'})+
      (reason?'\nعلت: '+reason:'')+'\n🔗 '+linkOf(env,code));
  }
  return reply(req,env,{ok:true,cancelled:rec.cancelled});
}

async function reverseInvoice(req, env, ctx, code) {
  const rec = await getRec(env, code);
  if (!rec) return reply(req, env, { error: 'not_found' }, 404);
  if (!rec.paid) return reply(req, env, { error: 'not_paid' }, 409);
  if (rec.cancelled) return reply(req, env, { error: 'invoice_cancelled' }, 409);
  const b = (await readJson(req)) || {};
  const old = await env.INVOICES.getWithMetadata(kvKey(code));
  const m = metaOf(old && old.metadata || {});
  const now = Math.floor(Date.now() / 1000);
  const total = num(m.total);
  const status = ['not_refunded', 'pending', 'partial', 'refunded'].indexOf(b.refundStatus) >= 0 ? b.refundStatus : 'not_refunded';
  const amount = Math.max(0, Math.round(Number(b.refundAmount) || 0));
  if (amount > total) return reply(req, env, { error: 'refund_exceeds_total', total: total }, 400);
  if (status === 'partial' && (amount <= 0 || amount >= total)) return reply(req, env, { error: 'invalid_partial_refund' }, 400);
  if (status === 'refunded' && amount !== total) return reply(req, env, { error: 'refund_amount_mismatch' }, 400);
  if (status === 'not_refunded' && amount !== 0) return reply(req, env, { error: 'refund_amount_mismatch' }, 400);
  const reason = clip(b.reason || (rec.reversal && rec.reversal.reason) || '', 240);
  const note = clip(b.refundNote || '', 240);
  if (!reason) return reply(req, env, { error: 'reason_required' }, 400);
  const prior = rec.reversal || null;
  const reasonHistory = prior && Array.isArray(prior.reasonHistory) ? prior.reasonHistory.slice() : [];
  if (!prior || reason !== prior.reason) reasonHistory.push({ at: now, reason: reason });
  const refundHistory = prior && prior.refund && Array.isArray(prior.refund.history) ? prior.refund.history.slice() : [];
  if (!prior || status !== prior.refund.status || amount !== prior.refund.amount || note !== prior.refund.note) {
    refundHistory.push({ at: now, status: status, amount: amount, note: note });
  }
  rec.reversal = { at: prior ? prior.at : now, updatedAt: now, reason: reason, reasonHistory: reasonHistory,
    refund: { status: status, amount: amount, note: note, history: refundHistory } };
  m.reversed = 1; m.ra = rec.reversal.at; m.refundStatus = status; m.refundAmount = amount; m.rr = reason; m.refundNote = note;
  await putRec(env, code, rec, m);
  notify(env, ctx, (prior ? '✏️ اطلاعات لغو سفارش/بازپرداخت به‌روزرسانی شد' : '↩️ سفارشِ فاکتور پرداخت‌شده لغو شد') +
    '\nفاکتور: ' + (m.no || code) + '\nمشتری: ' + (m.cust || '—') + '\nمبلغ پرداخت‌شده: ' + money(total) +
    '\nعلت: ' + reason + '\nوضعیت بازپرداخت: ' + status + '\nمبلغ بازپرداخت: ' + money(amount) +
    (note ? '\nتوضیح بازپرداخت: ' + note : '') + '\n🔗 ' + linkOf(env, code));
  return reply(req, env, { ok: true, paid: rec.paid, reversal: rec.reversal });
}

async function reportPayment(req, env, ctx, code) {
  const rec = await getRec(env, code);
  if (!rec) return reply(req, env, { error: 'not_found' }, 404);
  if (rec.cancelled) return reply(req, env, { error: 'cancelled' }, 409);
  if (rec.paid) return reply(req, env, { ok: true, already: true });
  const b = (await readJson(req)) || {};
  const now = Math.floor(Date.now() / 1000);
  const recent = rec.rep && now - rec.rep.at < 120;     /* جلوگیری از اسپم اعلان */
  const ref = clip(String(b.ref || '').replace(/[^\dA-Za-z]/g, ''), 40);
  rec.rep = { ref: ref, at: now };
  const old = await env.INVOICES.getWithMetadata(kvKey(code));
  const m = metaOf(old.metadata || {});
  m.rp = now;
  await putRec(env, code, rec, m);
  if (!recent) notify(env, ctx, '💬 مشتری اعلام پرداخت کرد\nفاکتور: ' + (m.no || code) + '\nمشتری: ' + (m.cust || '—') + detContact(rec.det) + '\nمبلغ: ' + money(m.total) + (ref ? '\nکد پیگیری: ' + ref : '\nکد پیگیری: وارد نشده') + detItems(rec.det) + '\n\n' + '\nلطفاً در پنل زرین‌پال چک و در صفحهٔ فروشنده «تأیید پرداخت» را بزنید.\n🔗 ' + linkOf(env, code));
  return reply(req, env, { ok: true });
}


/* =====================  پرداخت آنلاین (زرین‌پال)  =====================
   - مبلغ از خود فاکتور در KV خوانده می‌شود (نه از مرورگر مشتری)
   - POST /api/invoices/:code/pay  → آدرس صفحهٔ بانک را برمی‌گرداند
   - GET  /api/pay/callback        → بازگشت از بانک؛ پرداخت را verify می‌کند و فاکتور را «پرداخت‌شده» می‌کند
   - Secret لازم: MERCHANT_ID   |  متغیر پیشنهادی: PAY_CALLBACK_BASE (مثل https://pay.gharibii.ir) */
const ZP = 'https://payment.zarinpal.com/pg/v4/payment';
async function zpCall(env, path, body) {
  const r = await fetch(ZP + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(Object.assign({ merchant_id: env.MERCHANT_ID }, body))
  });
  return r.json().catch(() => ({}));
}
const siteOf = (env) => String(env.SITE_URL || 'https://gharibii.ir').replace(/\/+$/, '');

async function payStart(req, env, code) {
  if (!env.MERCHANT_ID) return reply(req, env, { error: 'gateway_off' }, 503);
  const old = await env.INVOICES.getWithMetadata(kvKey(code), { type: 'json' });
  const rec = old && old.value;
  if (!rec) return reply(req, env, { error: 'not_found' }, 404);
  const m = metaOf(old.metadata || {});
  if (rec.cancelled) return reply(req, env, { error: 'cancelled' }, 409);
  if (rec.paid) return reply(req, env, { error: 'already_paid' }, 409);
  if (m.exp && Math.floor(Date.now() / 1000) >= m.exp) return reply(req, env, { error: 'expired' }, 410);
  if (!m.total || m.total < 1000) return reply(req, env, { error: 'bad_amount' }, 400);
  const base = String(env.PAY_CALLBACK_BASE || new URL(req.url).origin).replace(/\/+$/, '');
  const r = await zpCall(env, '/request.json', {
    amount: m.total * 10,                                   /* تومان ← ریال */
    callback_url: base + '/api/pay/callback?c=' + encodeURIComponent(code),
    description: 'فاکتور ' + (m.no || code)
  });
  const au = r && r.data && r.data.code === 100 ? String(r.data.authority || '') : '';
  if (!au) return reply(req, env, { error: 'gateway_error' }, 502);
  /* اگر در زمان درخواست درگاه فاکتور باطل شده باشد، authority را به مشتری تحویل نده. */
  const latest = await getRec(env, code);
  if (!latest || latest.cancelled) return reply(req, env, { error: latest ? 'cancelled' : 'not_found' }, latest ? 409 : 404);
  rec.pay = { au: au, at: Math.floor(Date.now() / 1000) };
  await putRec(env, code, rec, old.metadata || {});
  return reply(req, env, { url: 'https://payment.zarinpal.com/pg/StartPay/' + au });
}

async function payCallback(req, env, ctx, url) {
  const code = url.searchParams.get('c') || '';
  const au = url.searchParams.get('Authority') || '';
  const back = (ok) => Response.redirect(siteOf(env) + '/invoice/?pay=' + (ok ? 'ok' : 'fail') + '#' + code, 302);
  if (!CODE_RE.test(code) || !au || !env.MERCHANT_ID) return back(false);
  const old = await env.INVOICES.getWithMetadata(kvKey(code), { type: 'json' });
  const rec = old && old.value;
  if (!rec || !rec.pay || rec.pay.au !== au) return back(false);
  if (rec.paid) return back(true);
  if (url.searchParams.get('Status') !== 'OK') return back(false);
  const m = metaOf(old.metadata || {});
  const v = await zpCall(env, '/verify.json', { amount: m.total * 10, authority: au });
  const c = v && v.data && v.data.code;
  if (c !== 100 && c !== 101) return back(false);
  const now = Math.floor(Date.now() / 1000);
  if (rec.cancelled) {
    if (!rec.latePaid) {
      rec.latePaid = { ref: clip(v.data.ref_id, 40), at: now, via: 'zp' };
      await putRec(env, code, rec, m);
      notify(env, ctx, '⚠️ پرداخت آنلاین پس از ابطال فاکتور ثبت شد؛ بررسی دستی و احتمال بازپرداخت لازم است.\nفاکتور: ' + (m.no || code) + '\nمبلغ: ' + money(m.total) + '\nکد پیگیری: ' + rec.latePaid.ref + '\n🔗 ' + linkOf(env, code));
    }
    return back(false);
  }
  rec.paid = { ref: clip(v.data.ref_id, 40), at: now, via: 'zp' };
  m.paid = 1; m.pa = now; m.pv = 1; m.rf = rec.paid.ref;
  await putRec(env, code, rec, m);
  await paidArchive(env, ctx, code, rec, m, '✅ فاکتور پرداخت شد (پرداخت آنلاین زرین‌پال) — بایگانی');
  return back(true);
}


/* =====================  ارسال روزانهٔ محصول به کانال تلگرام  =====================
   - هر روز (Cron) یک محصولِ «هنوز ارسال‌نشده» با عکس، توضیح، سایز، دکمهٔ سفارش و هشتگ (بدون قیمت) به کانال می‌رود
   - محصول تازه (که در اجرای قبلی در سایت نبود) اولویت دارد؛ بقیه به نوبت بین دسته‌ها می‌چرخند
   - اگر محصول جدیدی نباشد چیزی ارسال نمی‌شود؛ به‌محض اضافه‌شدن محصول تازه به سایت، روز بعد ارسال از سر گرفته می‌شود
   - محصول ناموجود هم برای معرفی ارسال می‌شود (با برچسب «فعلاً ناموجود»)
   - لازم: secret با نام CHANNEL_CHAT_ID (مثل @gharibii_ir) و ادمین‌بودن ربات در کانال؛ ربات همان TELEGRAM_BOT_TOKEN است */
const CH_CATS = ['girls', 'boys', 'accessories', 'crown-wand', 'bags-shoes'];
const escHtml = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const chDay = (d) => { const t = tehran(d); return t.y + '-' + t.mo + '-' + t.d; };

async function chFeed(env) {
  const site = String(env.SITE_URL || 'https://gharibii.ir').replace(/\/+$/, '');
  const r = await fetch(site + '/telegram-feed.json?t=' + Date.now(), { headers: { 'Cache-Control': 'no-cache' } });
  if (!r.ok) throw new Error('feed ' + r.status);
  const j = await r.json();
  if (!j || !Array.isArray(j.products)) throw new Error('feed invalid');
  return j;
}
async function chPostedSet(env) {
  const set = new Set(); let cursor;
  for (let i = 0; i < 20; i++) {
    const r = await env.INVOICES.list({ prefix: 'tg:p:', cursor: cursor, limit: 1000 });
    r.keys.forEach((k) => set.add(k.name.slice(5)));
    if (r.list_complete) break;
    cursor = r.cursor;
  }
  return set;
}
function chHashtags(tags) {
  const out = [], seen = new Set();
  (Array.isArray(tags) ? tags : []).forEach((t) => {
    let h = String(t || '').trim().replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_\u200c]/gu, '').replace(/^_+|_+$/g, '');
    if (h.length < 2 || h.length > 30 || seen.has(h)) return;
    seen.add(h); out.push('#' + h);
  });
  return out.slice(0, 8).join(' ');
}
function chPick(items, seen, rot) {
  const fresh = seen ? items.filter((x) => !seen.has(x.id)) : [];
  if (fresh.length) return fresh[0];
  const cats = CH_CATS.filter((c) => items.some((x) => x.cat === c));
  items.forEach((x) => { if (cats.indexOf(x.cat) < 0) cats.push(x.cat); });
  const cat = cats[rot % cats.length];
  return items.find((x) => x.cat === cat) || items[0];
}
/* توضیح: چند پاراگراف (جداشده با |||) → پاراگراف‌های تمیز؛ اگر از حد بلندتر بود در مرز پاراگراف/جمله بریده می‌شود */
function chDesc(d, max) {
  const paras = String(d || '').split('|||').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  let out = '';
  for (const para of paras) {
    const next = out ? out + '\n\n' + para : para;
    if (next.length <= max) { out = next; continue; }
    if (!out) {
      let cut = para.slice(0, max);
      const dot = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('؟ '), cut.lastIndexOf('.'));
      cut = dot > max * 0.5 ? cut.slice(0, dot + 1) : cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).replace(/[\s،,.؛:]+$/, '') + '…';
      out = cut;
    }
    break;
  }
  return out;
}
/* قطعات پست (بدون قیمت): سر = عنوان، بدنه = توضیح، پا = سایز + لینک + هشتگ */
function chParts(it, feed) {
  const sizes = it.sz && it.sz.length <= 140 ? '📏 سایز: ' + escHtml(it.sz) + '\n' : '';
  const tags = chHashtags(it.tags);
  const head = '🛍 <b>' + escHtml(it.t) + '</b>' + (it.oos ? '\n⛔ فعلاً ناموجود — برای اطلاع از موجود شدن مجدد پیام بدهید' : '');
  const soc = [];
  if (feed && feed.ig) soc.push('<a href="https://instagram.com/' + escHtml(feed.ig) + '">اینستاگرام</a>');
  if (feed && feed.tgch) soc.push('<a href="https://t.me/' + escHtml(feed.tgch) + '">کانال تلگرام</a>');
  const socLine = soc.length ? '\n📲 ' + soc.join(' | ') : '';
  const foot = sizes + '🔗 <a href="' + escHtml(it.u) + '">مشاهده و سفارش در سایت</a>' + socLine + (tags ? '\n\n' + tags : '');
  return { head: head, foot: foot };
}
function chCaption(it, limit, feed) {          /* یک پیام واحد (برای حالت بدون عکس یا کپشن کوتاه) */
  const x = chParts(it, feed);
  const room = limit - x.head.length - x.foot.length - 8;
  const d = room > 60 ? chDesc(it.d, room) : '';
  return x.head + '\n\n' + (d ? escHtml(d) + '\n\n' : '') + x.foot;
}
async function sendTelegramTo(env, destination, text) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, err: 'ربات تلگرام تنظیم نشده است' };
  try {
    const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: destination, text: String(text || '').slice(0, 3900), parse_mode: 'HTML', disable_web_page_preview: false }) });
    const j = await r.json().catch(() => ({})); return { ok: !!j.ok, id: j.result && j.result.message_id || 0, err: j.description || (!r.ok ? 'HTTP ' + r.status : '') };
  } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
}
async function chTg(env, method, body) {
  const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  return { ok: !!j.ok, res: j.result, err: j.description || ('http ' + r.status) };
}
async function chSend(env, feed, it) {
  const chat = env.CHANNEL_CHAT_ID;
  const msg = 'سلام، درباره‌ی «' + it.t + '» می‌خواهم سفارش بدهم.\n' + it.u;
  const first = (n) => String(n || '').replace('فروشنده', '').trim().split(/\s+/)[0] || '';
  const sellers = Array.isArray(feed.sellers) && feed.sellers.length ? feed.sellers : (feed.wa ? [{ n: '', w: feed.wa, b: '' }] : []);
  const rows = [[{ text: '🛒 مشاهده و سفارش در سایت', url: it.u }]];
  const waRow = sellers.filter((s) => s.w).map((s) => ({ text: '💬 واتساپ ' + first(s.n), url: 'https://wa.me/' + s.w + '?text=' + encodeURIComponent(msg) }));
  const baleRow = sellers.filter((s) => s.b).map((s) => ({ text: '🟦 بله ' + first(s.n), url: 'https://ble.ir/' + s.b }));
  if (waRow.length) rows.push(waRow);
  if (baleRow.length) rows.push(baleRow);
  if (feed.ig) rows.push([{ text: '📸 سفارش در اینستاگرام', url: 'https://ig.me/m/' + feed.ig }]);
  const kb = { inline_keyboard: rows };
  if (it.im) {
    const full = chCaption(it, 1000, feed);
    const needsMore = chDesc(it.d, 4000).length > chDesc(it.d, 1000 - 250).length;     /* توضیح در کپشن (حداکثر ۱۰۲۴) جا نمی‌شود؟ */
    if (!needsMore) {
      const a = await chTg(env, 'sendPhoto', { chat_id: chat, photo: it.im, caption: full, parse_mode: 'HTML', reply_markup: kb });
      if (a.ok) return { ok: true, mode: 'photo', id: a.res && a.res.message_id };
    } else {
      /* عکس با عنوان؛ بعد توضیح کامل + سایز + لینک + هشتگ در پیام بعدی (ریپلای روی همان عکس) */
      const x = chParts(it, feed);
      const a = await chTg(env, 'sendPhoto', { chat_id: chat, photo: it.im, caption: x.head, parse_mode: 'HTML' });
      if (a.ok) {
        const room = 3900 - x.foot.length - 10;
        const d = chDesc(it.d, Math.min(room, 2200));
        const t = await chTg(env, 'sendMessage', {
          chat_id: chat, text: (d ? escHtml(d) + '\n\n' : '') + x.foot, parse_mode: 'HTML', reply_markup: kb,
          reply_parameters: { message_id: a.res && a.res.message_id, allow_sending_without_reply: true },
          link_preview_options: { is_disabled: true }
        });
        return { ok: true, mode: t.ok ? 'photo+text' : 'photo-only', id: a.res && a.res.message_id, err: t.ok ? undefined : t.err };
      }
    }
  }
  /* اگر عکس ارسال نشد (مثلاً فرمت/اندازه) یا محصول عکس ندارد: متن + پیش‌نمایش لینک (عکس صفحه) */
  const b = await chTg(env, 'sendMessage', {
    chat_id: chat, text: chCaption(it, 3900, feed), parse_mode: 'HTML', reply_markup: kb,
    link_preview_options: { url: it.u, prefer_large_media: true, show_above_text: true }
  });
  return b.ok ? { ok: true, mode: 'text', id: b.res && b.res.message_id } : { ok: false, err: b.err };
}
/* opts: { dry: فقط نشان بده، force: حتی اگر امروز ارسال شده } */
async function channelRun(env, opts) {
  opts = opts || {};
  const now = new Date(), today = chDay(now);
  if (!env.CHANNEL_CHAT_ID && !opts.dry) return { sent: false, reason: 'missing CHANNEL_CHAT_ID' };
  if (!env.TELEGRAM_BOT_TOKEN && !opts.dry) return { sent: false, reason: 'missing TELEGRAM_BOT_TOKEN' };
  const last = await env.INVOICES.get('tg:last', { type: 'json' }).catch(() => null);
  if (!opts.dry && !opts.force && last && last.ok && last.day === today) return { sent: false, reason: 'already_sent_today' };

  const feed = await chFeed(env);
  const prevSeen = await env.INVOICES.get('tg:seen', { type: 'json' }).catch(() => null);
  const seen = Array.isArray(prevSeen) ? new Set(prevSeen) : null;     /* null = اولین اجرا: هیچ محصولی «تازه» حساب نمی‌شود */
  const posted = await chPostedSet(env);
  const all = feed.products.filter((x) => x && x.id && x.t);
  const queue = all.filter((x) => !posted.has(x.id));     /* ناموجودها هم برای معرفی ارسال می‌شوند (با برچسب ناموجود) */
  const stats = { total: all.length, posted: all.filter((x) => posted.has(x.id)).length, waiting: queue.length, soldOut: all.filter((x) => x.oos).length };

  if (!opts.dry) await env.INVOICES.put('tg:seen', JSON.stringify(all.map((x) => x.id)));
  if (!queue.length) {
    if (!opts.dry) {
      await env.INVOICES.put('tg:last', JSON.stringify({ at: Math.floor(now.getTime() / 1000), day: today, ok: false, reason: 'no_new' }));
      if (!(await env.INVOICES.get('tg:empty'))) {      /* فقط یک‌بار به فروشنده خبر بده */
        await env.INVOICES.put('tg:empty', '1');
        await sendTelegram(env, '📢 همهٔ محصولات سایت به کانال ارسال شده‌اند. تا محصول تازه‌ای به سایت اضافه نشود، ارسال روزانه متوقف است.');
      }
    }
    return { sent: false, reason: 'no_new', stats: stats };
  }
  const rot = Number(await env.INVOICES.get('tg:rot').catch(() => 0)) || 0;
  const it = chPick(queue, seen, rot);
  if (opts.dry) return { sent: false, dry: true, next: { id: it.id, title: it.t, cat: it.c, image: it.im, caption: chCaption(it, 3900, feed) }, stats: stats };

  const r = await chSend(env, feed, it);
  if (!r.ok) {
    await env.INVOICES.put('tg:last', JSON.stringify({ at: Math.floor(now.getTime() / 1000), day: today, ok: false, reason: 'telegram', err: r.err, id: it.id }));
    return { sent: false, reason: 'telegram_error', err: r.err, id: it.id, stats: stats };
  }
  const sentAt = Math.floor(now.getTime() / 1000);
  await env.INVOICES.put('tg:p:' + it.id, JSON.stringify({ at: sentAt, msg: r.id || 0, mode: r.mode }));
  await env.INVOICES.put('tg:h:' + String(sentAt).padStart(12, '0') + ':' + String(r.id || 0), JSON.stringify({ at: sentAt, messageId: r.id || 0, productId: it.id, title: it.t, category: it.c || '', mode: r.mode, destination: env.CHANNEL_CHAT_ID || '', text: chCaption(it, 3900, feed), url: it.u || '' }));
  await env.INVOICES.put('tg:rot', String(rot + 1));
  await env.INVOICES.delete('tg:empty');
  await env.INVOICES.put('tg:last', JSON.stringify({ at: Math.floor(now.getTime() / 1000), day: today, ok: true, id: it.id, title: it.t, mode: r.mode }));
  stats.posted += 1; stats.waiting -= 1;
  return { sent: true, id: it.id, title: it.t, mode: r.mode, stats: stats };
}
async function channelMarkAll(env) {
  const feed = await chFeed(env), now = Math.floor(Date.now() / 1000);
  const posted = await chPostedSet(env);
  let n = 0;
  for (const x of feed.products) {
    if (x && x.id && !posted.has(x.id)) { await env.INVOICES.put('tg:p:' + x.id, JSON.stringify({ at: now, msg: 0, mode: 'marked' })); n++; }
  }
  await env.INVOICES.put('tg:seen', JSON.stringify(feed.products.map((x) => x.id)));
  return { marked: n };
}
async function channelReset(env) {
  let n = 0, cursor;
  for (let i = 0; i < 20; i++) {
    const r = await env.INVOICES.list({ prefix: 'tg:', cursor: cursor, limit: 1000 });
    for (const k of r.keys) { await env.INVOICES.delete(k.name); n++; }
    if (r.list_complete) break;
    cursor = r.cursor;
  }
  return { deleted: n };
}
async function channelStatus(env) {
  const last = await env.INVOICES.get('tg:last', { type: 'json' }).catch(() => null);
  const posted = await chPostedSet(env);
  return { ver: VERSION, last: last, postedCount: posted.size, channelSet: !!env.CHANNEL_CHAT_ID, botSet: !!env.TELEGRAM_BOT_TOKEN };
}

function admEq(a,b){a=String(a||'');b=String(b||'');if(a.length!==b.length)return false;let n=0;for(let i=0;i<a.length;i++)n|=a.charCodeAt(i)^b.charCodeAt(i);return n===0;}
function admOrigin(req){const o=req.headers.get('Origin')||'';return ['https://gharibii.ir','https://www.gharibii.ir','http://localhost:4000','http://127.0.0.1:4000'].includes(o)?o:'';}
function admJson(req,data,status=200){const o=admOrigin(req),h={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin'};if(o){h['Access-Control-Allow-Origin']=o;h['Access-Control-Allow-Methods']='GET,POST,OPTIONS';h['Access-Control-Allow-Headers']='Content-Type,X-Admin-Key';}return new Response(JSON.stringify(data),{status,headers:h});}
function admAuth(req,env){return !!env.ADMIN_KEY&&admEq(req.headers.get('X-Admin-Key')||'',env.ADMIN_KEY);}
function admDecode(s){const x=atob(String(s||'').replace(/\s/g,'')),a=new Uint8Array(x.length);for(let i=0;i<x.length;i++)a[i]=x.charCodeAt(i);return new TextDecoder().decode(a);}
function admEncode(s){const a=new TextEncoder().encode(s);let x='';for(let i=0;i<a.length;i+=0x8000)x+=String.fromCharCode(...a.subarray(i,i+0x8000));return btoa(x);}
async function admGh(env,path,method,body){if(!env.GITHUB_TOKEN)throw new Error('GITHUB_TOKEN تنظیم نشده');const base='https://api.github.com/repos/'+(env.GITHUB_OWNER||'noysdc')+'/'+(env.GITHUB_REPO||'gharibii.ir');const r=await fetch(base+path,{method:method||'GET',headers:{Authorization:'Bearer '+env.GITHUB_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'Gharibii-Admin'},body:body?JSON.stringify(body):undefined});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error('GitHub '+r.status+': '+(j.message||'خطا'));return j;}
async function admRead(env,path){if(env.GITHUB_TOKEN){try{const j=await admGh(env,'/contents/'+path.split('/').map(encodeURIComponent).join('/')+'?ref=main');return {sha:j.sha,text:admDecode(j.content)};}catch(e){}}const owner=String(env.GITHUB_OWNER||'noysdc'),repo=String(env.GITHUB_REPO||'gharibii.ir'),raw='https://raw.githubusercontent.com/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repo)+'/main/'+path.split('/').map(encodeURIComponent).join('/');const r=await fetch(raw,{headers:{'Cache-Control':'no-cache'}});if(!r.ok)throw new Error('خواندن فایل عمومی GitHub ناموفق بود: HTTP '+r.status);return {sha:'',text:await r.text()};}
async function admWrite(env,path,old,next,msg){return admGh(env,'/contents/'+path.split('/').map(encodeURIComponent).join('/'),'PUT',{message:msg,content:admEncode(next),sha:old.sha,branch:'main'});}
function admSetFront(src,fields){const m=src.match(/^---\r?\n([\s\S]*?)\r?\n---/);if(!m)throw new Error('front matter محصول معتبر نیست');let lines=m[1].split(/\r?\n/);for(const k of Object.keys(fields)){let done=false;const out=[];for(const line of lines){if(line.startsWith(k+':')){if(!done){out.push(k+': '+fields[k]);done=true;}}else out.push(line);}if(!done)out.push(k+': '+fields[k]);lines=out;}return src.replace(m[0],'---\n'+lines.join('\n')+'\n---');}
function admGroups(src){const lines=src.split(/\r?\n/),out=[];for(let i=0;i<lines.length;i++){const m=lines[i].match(/^  ([\w-]+):\s*/);if(!m)continue;const obj={key:m[1],label:m[1],price:0,out_of_stock:false};for(let j=i+1;j<lines.length&&!/^  [\w-]+:\s*/.test(lines[j]);j++){const z=lines[j].trim();if(z.startsWith('label:'))obj.label=z.slice(6).trim().replace(/^["']|["']$/g,'');if(z.startsWith('price:'))obj.price=Number(z.slice(6).trim())||0;if(z.startsWith('out_of_stock:'))obj.out_of_stock=z.slice(13).trim()==='true';}out.push(obj);}return out;}
function admSetGroup(src,key,price){const a=src.split(/\r?\n/);let s=-1,e=a.length;for(let i=0;i<a.length;i++){const m=a[i].match(/^  ([\w-]+):\s*/);if(m){if(m[1]===key)s=i;else if(s>=0){e=i;break;}}}if(s<0)throw new Error('گروه پیدا نشد');let found=false;for(let i=s+1;i<e;i++){if(a[i].trim().startsWith('price:')){if(!found){a[i]='    price: '+price;found=true;}else{a.splice(i,1);i--;e--;}}}if(!found)a.splice(e,0,'    price: '+price);return a.join('\n');}
function admFrontValue(src,key){const m=src.match(new RegExp('^'+key+':\\s*(.*)$','m'));if(!m)return '';let v=m[1].trim();if((v[0]==='"'&&v[v.length-1]==='"')||(v[0]==="'"&&v[v.length-1]==="'"))v=v.slice(1,-1);return v;}
function admArticleCategories(){return ['animation','celebrations','guides','heroes','princesses'];}
function admArticleSlug(v){return String(v||'').toLowerCase().trim().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80);}
function admYamlQuote(v){return '"'+String(v==null?'':v).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\r?\n/g,' ')+'"';}
function admArticleParse(path,src){const fm=src.match(/^---\r?\n([\s\S]*?)\r?\n---\s*\n?/);if(!fm)return null;const head=fm[1],body=src.slice(fm[0].length);return {path:path,title:admFrontValue(head,'title'),description:admFrontValue(head,'description'),date:admFrontValue(head,'date'),category:admFrontValue(head,'category'),slug:admFrontValue(head,'slug')||path.split('/').pop().replace(/\.md$/,''),published:admFrontValue(head,'published')!=='false',cover:admFrontValue(head,'cover'),cover_alt:admFrontValue(head,'cover_alt'),tags:admFrontValue(head,'tags'),body:body};}
async function admArticleList(env){const out=[];for(const cat of admArticleCategories()){const files=await admGh(env,'/contents/_articles/'+cat+'?ref=main');for(const file of files||[]){if(!file||file.type!=='file'||!file.name.endsWith('.md'))continue;const raw=await admRead(env,file.path),a=admArticleParse(file.path,raw.text);if(a)out.push(Object.assign({},a,{excerpt:a.description||a.body.replace(/[#*()\[\]>]/g,' ').replace(/\s+/g,' ').slice(0,180),url:'/magazine/'+a.slug+'/'}));}}return out.sort((a,b)=>String(b.date).localeCompare(String(a.date)));}
async function admArticleSave(env,b){const cat=String(b.category||''),slug=admArticleSlug(b.slug),title=String(b.title||'').trim(),body=String(b.body||'').trim(),desc=String(b.description||'').trim(),cover=String(b.cover||'').trim(),alt=String(b.cover_alt||'').trim();if(!admArticleCategories().includes(cat)||!slug||!title||title.length>180||desc.length>320||body.length<20||body.length>50000)return {error:'اطلاعات مقاله معتبر نیست'};if(cover&&!(cover.startsWith('/assets/')||cover.startsWith('/uploads/')||cover.startsWith('https://')))return {error:'آدرس تصویر شاخص معتبر نیست'};let path=String(b.path||'');if(path){const p=path.split('/');if(p.length!==3||p[0]!=='_articles'||!admArticleCategories().includes(p[1])||!(/^[a-z0-9-]+\.md$/.test(p[2])))return {error:'مسیر مقاله معتبر نیست'};}else path='_articles/'+cat+'/'+new Date().toISOString().slice(0,10)+'-'+slug+'.md';const date=String(b.date||new Date().toISOString().slice(0,16).replace('T',' '))+' +0330',tags=Array.isArray(b.tags)?b.tags.map(x=>String(x).trim()).filter(Boolean).slice(0,15):String(b.tags||'').split(',').map(x=>x.trim()).filter(Boolean).slice(0,15);const next='---\npermalink: '+admYamlQuote('/magazine/'+slug+'/')+'\ntitle: '+admYamlQuote(title)+'\ndescription: '+admYamlQuote(desc)+'\ndate: '+date+'\ncategory: '+admYamlQuote(String(b.categoryLabel||cat))+'\nslug: '+slug+'\ntags: ['+tags.map(admYamlQuote).join(', ')+']\npublished: '+(b.published===false?'false':'true')+'\ncover: '+admYamlQuote(cover)+'\ncover_alt: '+admYamlQuote(alt||title)+'\n---\n'+body+'\n';if(b.path){const old=await admRead(env,path);await admWrite(env,path,old,next,'ویرایش مقاله از پنل فروشگاه');}else{try{await admGh(env,'/contents/'+path.split('/').map(encodeURIComponent).join('/'),'PUT',{message:'ایجاد مقاله از پنل فروشگاه',content:admEncode(next),branch:'main'});}catch(e){if(String(e.message||e).includes('422'))return {error:'فایلی با این نام از قبل وجود دارد؛ نامک دیگری انتخاب کن'};throw e;}}return {ok:true,path:path,url:'/magazine/'+slug+'/'};}
function admDay(d){const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d),v={};p.forEach(x=>{v[x.type]=x.value;});return v.year+'-'+v.month+'-'+v.day;}
function admTokenDetails(rec){try{const a=JSON.parse(b64uDecode(rec&&rec.tok||''));if(!Array.isArray(a)||a[0]!==2||!Array.isArray(a[9]))return null;const items=a[9].slice(0,120).map((r)=>{const q=Math.min(999,Math.max(1,num(r&&r[1])||1)),p=num(r&&r[2]);return {id:clip(r&&r[0],200),t:clip(r&&r[4],120)||'محصول',q:q,p:p,o:clip(r&&r[3],120),lineTotal:p*q};});const subtotal=items.reduce((s,x)=>s+x.lineTotal,0),discount=Math.min(num(a[7]),subtotal),shipping=num(a[6]);return {customer:clip(a[4],60),sellerPhone:clip(String(a[5]||'').replace(/\D/g,''),15),phone:clip(String(a[14]||'').replace(/\D/g,''),15),address:clip(a[13],300),note:clip(a[8],300),items:items,subtotal:subtotal,discount:discount,shipping:shipping,total:subtotal-discount+shipping,issuedAt:parseInt(a[1],36)||0,expiresAt:(parseInt(a[1],36)||0)+(Number(a[2])||120)*60,revision:Math.max(1,num(a[10])||1)};}catch(e){return null;}}
async function admInvoices(env,full){let cursor,keys=[];do{const r=await env.INVOICES.list({prefix:'inv:',limit:1000,cursor});keys=keys.concat(r.keys||[]);cursor=r.cursor;if(keys.length>20000)throw new Error('تعداد فاکتورها بیش از سقف مجاز است');}while(cursor);keys.sort((x,y)=>((y.metadata&&y.metadata.ts)||0)-((x.metadata&&x.metadata.ts)||0));const selected=full?keys:keys.slice(0,200),out=[];for(let i=0;i<selected.length;i+=20){const batch=await Promise.all(selected.slice(i,i+20).map(async k=>{const r=await env.INVOICES.getWithMetadata(k.name,{type:'json'});if(!r||!r.value)return null;const meta=metaOf(r.metadata||k.metadata||r.value.m||{});return {code:k.name.slice(4),meta:meta,invoice:Object.assign({},r.value,{adminDetails:admTokenDetails(r.value)})};}));out.push(...batch.filter(Boolean));}return out;}
function admYear(sec){return new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn',{timeZone:'Asia/Tehran',year:'numeric'}).format(new Date(sec*1000));}
async function admAudit(env,action,details){try{const at=Math.floor(Date.now()/1000),id=String(at).padStart(12,'0')+':'+crypto.randomUUID();await env.INVOICES.put('adm:audit:'+id,JSON.stringify({at:at,action:action,details:details||{}}));}catch(e){}}
async function adminRoute(req,env,url,path){
 if(path==='/admin/track'&&req.method==='POST'){if(!admOrigin(req))return admJson(req,{ok:false},403);try{const b=await req.json(),p=String(b.path||''),sid=String(b.sid||'');if(!p.startsWith('/')||/^\/(admin|seller|invoice)(\/|$)/.test(p)||!/^[A-Za-z0-9_-]{12,80}$/.test(sid)||!env.INVOICES)return admJson(req,{ok:true});const day=admDay(new Date()),k='adm:analytics:'+day,seen='adm:seen:'+day+':'+sid,d=await env.INVOICES.get(k,{type:'json'}).catch(()=>null)||{day:day,views:0,unique:0,pages:{}};d.views++;d.pages=d.pages||{};d.pages[p.slice(0,180)]=(d.pages[p.slice(0,180)]||0)+1;if(!(await env.INVOICES.get(seen))){d.unique++;await env.INVOICES.put(seen,'1',{expirationTtl:172800});}await env.INVOICES.put(k,JSON.stringify(d),{expirationTtl:34560000});return admJson(req,{ok:true});}catch(e){return admJson(req,{ok:false},400);}}
 if(!admAuth(req,env))return admJson(req,{error:'unauthorized'},401);
 try{
  if(path==='/admin/health'&&req.method==='GET'){let github=false,githubError='',productCount=0,productFeedError='';if(env.GITHUB_TOKEN){try{await admGh(env,'/contents/_data/price_groups.yml?ref=main');github=true;}catch(e){githubError=String(e&&e.message||e);}}else githubError='Secret با نام GITHUB_TOKEN در این Worker موجود نیست';try{const site=String(env.SITE_URL||'https://gharibii.ir').replace(/\/+$/,'');const r=await fetch(site+'/seller-data.json?t='+Date.now(),{headers:{'Cache-Control':'no-cache'}});if(!r.ok)throw new Error('HTTP '+r.status);const d=await r.json();productCount=Array.isArray(d.products)?d.products.length:0;if(!Array.isArray(d.products))throw new Error('ساختار products معتبر نیست');}catch(e){productFeedError=String(e&&e.message||e);}return admJson(req,{ok:true,kv:!!env.INVOICES,github:github,githubError:githubError,productCount:productCount,productFeedError:productFeedError});}
  if(path==='/admin/products'&&req.method==='GET'){const sites=[String(env.SITE_URL||'https://gharibii.ir').replace(/\/+$/,''),'https://gharibii.ir','https://www.gharibii.ir'].filter((v,i,a)=>v&&a.indexOf(v)===i);let last='فایل seller-data.json پیدا نشد';for(const site of sites){try{const r=await fetch(site+'/seller-data.json?t='+Date.now(),{headers:{'Cache-Control':'no-cache'}});if(!r.ok){last='seller-data.json در '+site+' پاسخ '+r.status+' داد';continue;}const d=await r.json();if(!d||!Array.isArray(d.products)){last='ساختار seller-data.json معتبر نیست';continue;}return admJson(req,{products:d.products,count:d.products.length,source:site+'/seller-data.json'});}catch(e){last=String(e&&e.message||e);}}throw new Error('دریافت فهرست محصولات ناموفق بود: '+last);}
  if(path==='/admin/groups'&&req.method==='GET'){const f=await admRead(env,'_data/price_groups.yml');return admJson(req,{groups:admGroups(f.text)});}
  if(path==='/admin/telegram'&&req.method==='GET'){let cursor,keys=[];do{const p=await env.INVOICES.list({prefix:'tg:h:',limit:1000,cursor});keys=keys.concat(p.keys||[]);cursor=p.cursor;if(keys.length>3000)break;}while(cursor);const items=await mapLimit(keys,20,async k=>await env.INVOICES.get(k.name,{type:'json'}).catch(()=>null));const year=String(url.searchParams.get('year')||'');const destinations=[env.CHANNEL_CHAT_ID,env.TELEGRAM_CHAT_ID,env.TELEGRAM_GROUP_CHAT_ID,...String(env.TELEGRAM_EXTRA_CHAT_IDS||'').split(',')].map(x=>String(x||'').trim()).filter(Boolean);return admJson(req,{items:items.filter(x=>x&&(!year||admYear(x.at)===year)).sort((a,b)=>b.at-a.at),destinations:destinations});}
  if(path==='/admin/telegram/resend'&&req.method==='POST'){const b=await req.json(),target=String(b.destination||''),allowed=[env.CHANNEL_CHAT_ID,env.TELEGRAM_CHAT_ID,env.TELEGRAM_GROUP_CHAT_ID,...String(env.TELEGRAM_EXTRA_CHAT_IDS||'').split(',')].map(x=>String(x||'').trim()).filter(Boolean);if(!target||!allowed.includes(target))return admJson(req,{error:'مقصد در تنظیمات مجاز تلگرام تعریف نشده است'},400);const result=await sendTelegramTo(env,target,String(b.text||''));if(result.ok)await admAudit(env,'telegram_resend',{destination:target,messageId:result.id||0});return admJson(req,{ok:result.ok,error:result.err||null,messageId:result.id||0},result.ok?200:502);}
  if(path==='/admin/articles'&&req.method==='GET')return admJson(req,{items:await admArticleList(env)});
  if(path==='/admin/articles/save'&&req.method==='POST'){const result=await admArticleSave(env,await req.json());if(result.ok)await admAudit(env,'article_save',{path:result.path,url:result.url});return admJson(req,result,result.ok?200:400);}
  if(path==='/admin/reports'&&req.method==='GET'){const year=String(url.searchParams.get('year')||'');if(!/^[0-9]{4}$/.test(year))return admJson(req,{error:'bad_year'},400);return admJson(req,{year:year,items:await listReportArchive(env,year)});}
  if(path==='/admin/activity'&&req.method==='GET'){let cursor,keys=[];do{const p=await env.INVOICES.list({prefix:'adm:audit:',limit:1000,cursor});keys=keys.concat(p.keys||[]);cursor=p.cursor;if(keys.length>1000)break;}while(cursor);const items=await mapLimit(keys.slice(-300),20,async k=>await env.INVOICES.get(k.name,{type:'json'}).catch(()=>null));return admJson(req,{items:items.filter(Boolean).sort((a,b)=>b.at-a.at).slice(0,100)});}
  if(path==='/admin/backup'&&req.method==='GET'){const site=String(env.SITE_URL||'https://gharibii.ir').replace(/\\/+$/,'');const feed=await fetch(site+'/seller-data.json?t='+Date.now()).then(r=>r.ok?r.json():Promise.reject(new Error('seller-data '+r.status)));const groups=await admRead(env,'_data/price_groups.yml');let reports=[],history=[],cursor;do{const p=await env.INVOICES.list({prefix:'reports:',limit:1000,cursor});for(const k of p.keys||[]){const x=await env.INVOICES.get(k.name,{type:'json'}).catch(()=>null);if(x)reports.push(x);}cursor=p.cursor;if(reports.length>2000)break;}while(cursor);cursor=undefined;do{const p=await env.INVOICES.list({prefix:'tg:h:',limit:1000,cursor});for(const k of p.keys||[]){const x=await env.INVOICES.get(k.name,{type:'json'}).catch(()=>null);if(x)history.push(x);}cursor=p.cursor;if(history.length>3000)break;}while(cursor);return admJson(req,{createdAt:Math.floor(Date.now()/1000),products:feed.products||[],priceGroups:groups.text,reports:reports,telegramHistory:history,lastCron:await env.INVOICES.get('meta:lastcron',{type:'json'}).catch(()=>null)});}
  if(path==='/admin/products/update'&&req.method==='POST'){const b=await req.json(),file=String(b.file||''),group=String(b.group||''),title=String(b.title||'').trim();if(!/^_products\/[a-z0-9-]+\/[a-z0-9-]+\.md$/.test(file)||!/^[\w-]{1,60}$/.test(group))return admJson(req,{error:'invalid_product'},400);const gf=await admRead(env,'_data/price_groups.yml');if(b.mode!=='out_of_stock'&&!admGroups(gf.text).some(x=>x.key===group&&!x.out_of_stock))return admJson(req,{error:'unknown_group'},400);const old=await admRead(env,file),f={out_of_stock:'false',price_formatted:'""'};if(title){if(title.length>180)return admJson(req,{error:'bad_title'},400);f.title=JSON.stringify(title);}if(b.mode==='group'){f.price='""';f.price_group='"'+group+'"';}else if(b.mode==='individual'){const n=Number(b.price);if(!Number.isSafeInteger(n)||n<1||n>100000000000)return admJson(req,{error:'bad_price'},400);f.price='"'+n+'"';f.price_group='"'+group+'"';}else if(b.mode==='contact'){f.price='"0"';f.price_group='"'+group+'"';}else if(b.mode==='out_of_stock'){f.price='""';f.price_group='"out_of_stock"';f.out_of_stock='true';}else return admJson(req,{error:'bad_mode'},400);const next=admSetFront(old.text,f);if(next===old.text)return admJson(req,{ok:true,unchanged:true});const r=await admWrite(env,file,old,next,'مدیریت قیمت محصول از پنل غریبی');await admAudit(env,'product_update',{file:file,title:title,mode:b.mode,group:group});return admJson(req,{ok:true,commit:r.commit&&r.commit.sha||'',file:file});}
  if(path==='/admin/groups/update'&&req.method==='POST'){const b=await req.json(),k=String(b.key||''),n=Number(b.price);if(!/^[\w-]{1,60}$/.test(k)||!Number.isSafeInteger(n)||n<0||n>100000000000)return admJson(req,{error:'bad_price'},400);const old=await admRead(env,'_data/price_groups.yml'),next=admSetGroup(old.text,k,n),r=await admWrite(env,'_data/price_groups.yml',old,next,'به‌روزرسانی گروه قیمت از پنل غریبی');await admAudit(env,'group_price_update',{group:k,price:n});return admJson(req,{ok:true,commit:r.commit&&r.commit.sha||''});}
  if(path==='/admin/invoices'&&req.method==='GET')return admJson(req,{items:await admInvoices(env,false)});
  if(path==='/admin/invoices/export'&&req.method==='GET'){const y=String(url.searchParams.get('year')||'');if(!/^\d{4}$/.test(y))return admJson(req,{error:'bad_year'},400);let cursor,keys=[],count=0;do{const r=await env.INVOICES.list({prefix:'inv:',limit:1000,cursor});keys=keys.concat(r.keys||[]);cursor=r.cursor;count+=r.keys?r.keys.length:0;if(count>20000)return admJson(req,{error:'too_many_records'},413);}while(cursor);const items=[];for(let i=0;i<keys.length;i+=20){const batch=await Promise.all(keys.slice(i,i+20).map(async k=>{const r=await env.INVOICES.getWithMetadata(k.name,{type:'json'});if(!r||!r.value)return null;const m=r.metadata||r.value.m||{},ts=Number(m.ts||(r.value.m&&r.value.m.ts)||0);return ts&&admYear(ts)===y?{code:k.name.slice(4),meta:m,invoice:Object.assign({},r.value,{adminDetails:admTokenDetails(r.value)})}:null;}));items.push(...batch.filter(Boolean));}items.sort((a,b)=>(a.meta.ts||0)-(b.meta.ts||0));return admJson(req,{year:y,count:items.length,items});}
  if(path==='/admin/analytics'&&req.method==='GET'){const days=Math.min(180,Math.max(7,Number(url.searchParams.get('days'))||30)),items=[];for(let i=days-1;i>=0;i--){const d=new Date(Date.now()-i*86400000),k=admDay(d),v=await env.INVOICES.get('adm:analytics:'+k,{type:'json'}).catch(()=>null);items.push(v||{day:k,views:0,unique:0,pages:{}});}return admJson(req,{items});}
  return admJson(req,{error:'not_found'},404);
 }catch(e){return admJson(req,{error:'admin_error',detail:String(e&&e.message||e)},500);}
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    let path = url.pathname.replace(/^\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    if (path.startsWith('/admin/')) return await adminRoute(req, env, url, path);
    try {
      if (path === '/ping' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const tg = await sendTelegram(env, '✅ اتصال سایت غریبی به تلگرام برقرار است.', true);
        const em = await sendEmail(env, '✅ اتصال سایت غریبی به ایمیل برقرار است.', true);
        let kv = false, kvErr = '';
        try { if (env.INVOICES) { await env.INVOICES.list({ prefix: 'inv:', limit: 1 }); kv = true; } else kvErr = 'binding INVOICES missing'; } catch (e) { kvErr = String(e && e.message || e); }
        let lastCron = null;
        try { if (env.INVOICES) lastCron = await env.INVOICES.get('meta:lastcron', { type: 'json' }); } catch (e) {}
        return reply(req, env, { ok: true, ver: VERSION, telegram: tg, email: em, kv: kv, kvErr: kvErr, siteUrl: env.SITE_URL || '', lastCron: lastCron });
      }
      if (path === '/channel/status' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelStatus(env));
      }
      if (path === '/channel/next' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelRun(env, { dry: true }));
      }
      if (path === '/channel/post' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelRun(env, { force: url.searchParams.get('force') === '1' }));
      }
      if (path === '/channel/mark-all' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelMarkAll(env));
      }
      if (path === '/channel/reset' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelReset(env));
      }
      if (path === '/invoices' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return await createInvoice(req, env, ctx);
      }
      if (path === '/invoices/search' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const q = url.searchParams.get('q') || '';
        if (q.trim().length < 2) return reply(req, env, { items: [] });
        return reply(req, env, await searchInvoices(env, q));
      }
      if (path === '/invoices' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const v = url.searchParams.get('rebuild') === '1' ? await idxBuild(env) : await idxRead(env);
        const cut = Math.floor(Date.now() / 1000) - keepSec(env);
        const items = Object.keys(v.rows).map((c) => Object.assign({ code: c }, v.rows[c])).filter((r) => !r.ts || r.ts > cut)
          .sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 500);
        return reply(req, env, { items: items });
      }
      if (path === '/report' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const text = await makeReport(env, url.searchParams.get('period') === 'month' ? 'month' : 'week', new Date());
        let sent = null, archived = null;
        if (url.searchParams.get('save') === '1') { archived = await saveReportArchive(env, url.searchParams.get('period') === 'month' ? 'month' : 'week', text, new Date(), null); if(archived.saved)await admAudit(env,'report_saved',{id:archived.id,year:archived.year,period:url.searchParams.get('period')==='month'?'month':'week'}); }
        if (url.searchParams.get('send') === '1') {
          const tg = await sendTelegram(env, text, true);
          const em = await sendEmail(env, text, true);
          sent = { telegram: tg, email: em };
        }
        return reply(req, env, { text: text, sent: sent, archived: archived });
      }
      if (path === '/pay/callback' && req.method === 'GET') return await payCallback(req, env, ctx, url);
      const m = path.match(/^\/invoices\/([^/]+)(\/report|\/pay|\/check|\/cancel|\/reverse)?$/);
      if (m) {
        const code = m[1];
        if (!CODE_RE.test(code)) return reply(req, env, { error: 'bad_code' }, 400);
        if (m[2] === '/pay') { if (req.method === 'POST') return await payStart(req, env, code); }
        else if (m[2] === '/cancel' || m[2] === '/reverse') {
          if (req.method !== 'POST') return reply(req, env, { error: 'not_found' }, 404);
          if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
          return m[2] === '/reverse' ? await reverseInvoice(req, env, ctx, code) : await cancelInvoice(req, env, ctx, code);
        }
        else if (m[2] === '/check') {
          if (req.method !== 'PUT') return reply(req, env, { error: 'not_found' }, 404);
          if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
          const old = await env.INVOICES.getWithMetadata(kvKey(code), { type: 'json' });
          if (!old || !old.value) return reply(req, env, { error: 'not_found' }, 404);
          const mm = metaOf(old.metadata || {}); mm.ck = 1; old.value.ck = true;
          await putRec(env, code, old.value, mm);
          return reply(req, env, { ok: true });
        }
        else if (m[2]) { if (req.method === 'POST') return await reportPayment(req, env, ctx, code); }
        else if (req.method === 'GET') return await getInvoice(req, env, code);
        else if (req.method === 'PUT') {
          if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
          return await updateInvoice(req, env, ctx, code);
        }
      }
      return reply(req, env, { error: 'not_found' }, 404);
    } catch (e) {
      return reply(req, env, { error: 'server_error', detail: authed(req, env) ? String(e && e.message || e) : undefined }, 500);
    }
  },

  /* اجرای زمان‌بندی‌شده: شنبه → گزارش هفتگی | اول ماه شمسی → گزارش ماهانه */
  async scheduled(event, env, ctx) {
    const now = new Date(), t = tehran(now);
    /* Cron مخصوص کانال (پیش‌فرض ۱۹:۰۰ تهران = ۱۵:۳۰ UTC). هر Cron دیگر مثل قبل گزارش‌ها را اجرا می‌کند */
    const chCron = env.CHANNEL_CRON || '30 15 * * *';
    if (event && event.cron === chCron) {
      ctx.waitUntil((async () => {
        let out;
        try { out = await channelRun(env, {}); } catch (e) { out = { sent: false, reason: 'error', err: String(e && e.message || e) }; }
        if (out.reason === 'telegram_error' || out.reason === 'error') await sendTelegram(env, '⚠️ ارسال روزانهٔ کانال انجام نشد: ' + (out.err || out.reason));
      })());
      return;
    }
    const run = async () => {
      const log = { at: Math.floor(now.getTime() / 1000), cron: event && event.cron || '', day: weekdayTehran(now), pd: t.d, sent: [] };
      try {
        if (weekdayTehran(now) === 'Sat') {
          log.purged = await purgeOld(env, log.at);
          const x = await makeReport(env, 'week', now), p = reportArchiveParts('week', now), old = await env.INVOICES.get('reports:' + p.year + ':' + p.id);
          if (!old) { const delivery = { telegram: await sendTelegram(env, x, true), email: await sendEmail(env, x, true) }; await saveReportArchive(env, 'week', x, now, delivery); log.sent.push({ week: delivery }); } else log.sent.push({ week: { skipped: 'already_archived' } });
        }
        if (t.d === '01') {
          const x = await makeReport(env, 'month', now), p = reportArchiveParts('month', now), old = await env.INVOICES.get('reports:' + p.year + ':' + p.id);
          if (!old) { const delivery = { telegram: await sendTelegram(env, x, true), email: await sendEmail(env, x, true) }; await saveReportArchive(env, 'month', x, now, delivery); log.sent.push({ month: delivery }); } else log.sent.push({ month: { skipped: 'already_archived' } });
        }
      } catch (e) { log.error = String(e && e.message || e); }
      try { await env.INVOICES.put('meta:lastcron', JSON.stringify(log)); } catch (e) {}
    };
    ctx.waitUntil(run());
  }
};,'m'));if(!m)return '';let v=m[1].trim();if((v[0]==='"'&&v[v.length-1]==='"')||(v[0]==="'"&&v[v.length-1]==="'"))v=v.slice(1,-1);return v;}
function admArticleCategories(){return ['animation','celebrations','guides','heroes','princesses'];}
function admArticleSlug(v){return String(v||'').toLowerCase().trim().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80);}
function admYamlQuote(v){return '"'+String(v==null?'':v).replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\r?\n/g,' ')+'"';}
function admArticleParse(path,src){const fm=src.match(/^---\r?\n([\s\S]*?)\r?\n---\s*\n?/);if(!fm)return null;const head=fm[1],body=src.slice(fm[0].length);return {path:path,title:admFrontValue(head,'title'),description:admFrontValue(head,'description'),date:admFrontValue(head,'date'),category:admFrontValue(head,'category'),slug:admFrontValue(head,'slug')||path.split('/').pop().replace(/\.md$/,''),published:admFrontValue(head,'published')!=='false',cover:admFrontValue(head,'cover'),cover_alt:admFrontValue(head,'cover_alt'),tags:admFrontValue(head,'tags'),body:body};}
async function admArticleList(env){const out=[];for(const cat of admArticleCategories()){const files=await admGh(env,'/contents/_articles/'+cat+'?ref=main');for(const file of files||[]){if(!file||file.type!=='file'||!file.name.endsWith('.md'))continue;const raw=await admRead(env,file.path),a=admArticleParse(file.path,raw.text);if(a)out.push(Object.assign({},a,{excerpt:a.description||a.body.replace(/[#*[\]()>]/g,' ').replace(/\s+/g,' ').slice(0,180),url:'/magazine/'+a.slug+'/'}));}}return out.sort((a,b)=>String(b.date).localeCompare(String(a.date)));}
async function admArticleSave(env,b){const cat=String(b.category||''),slug=admArticleSlug(b.slug),title=String(b.title||'').trim(),body=String(b.body||'').trim(),desc=String(b.description||'').trim(),cover=String(b.cover||'').trim(),alt=String(b.cover_alt||'').trim();if(!admArticleCategories().includes(cat)||!slug||!title||title.length>180||desc.length>320||body.length<20||body.length>50000)return {error:'اطلاعات مقاله معتبر نیست'};if(cover&&!/^\/(assets|uploads)\/[a-zA-Z0-9_./-]+$/.test(cover)&&!/^https:\/\//.test(cover))return {error:'آدرس تصویر شاخص معتبر نیست'};let path=String(b.path||'');if(path){if(!/^_articles\/(animation|celebrations|guides|heroes|princesses)\/[a-z0-9-]+\.md$/.test(path))return {error:'مسیر مقاله معتبر نیست'};}else path='_articles/'+cat+'/'+new Date().toISOString().slice(0,10)+'-'+slug+'.md';const date=String(b.date||new Date().toISOString().slice(0,16).replace('T',' '))+' +0330',tags=Array.isArray(b.tags)?b.tags.map(x=>String(x).trim()).filter(Boolean).slice(0,15):String(b.tags||'').split(',').map(x=>x.trim()).filter(Boolean).slice(0,15);const next='---\npermalink: '+admYamlQuote('/magazine/'+slug+'/')+'\ntitle: '+admYamlQuote(title)+'\ndescription: '+admYamlQuote(desc)+'\ndate: '+date+'\ncategory: '+admYamlQuote(String(b.categoryLabel||cat))+'\nslug: '+slug+'\ntags: ['+tags.map(admYamlQuote).join(', ')+']\npublished: '+(b.published===false?'false':'true')+'\ncover: '+admYamlQuote(cover)+'\ncover_alt: '+admYamlQuote(alt||title)+'\n---\n'+body+'\n';if(b.path){const old=await admRead(env,path);await admWrite(env,path,old,next,'ویرایش مقاله از پنل فروشگاه');}else{try{await admGh(env,'/contents/'+path.split('/').map(encodeURIComponent).join('/'),'PUT',{message:'ایجاد مقاله از پنل فروشگاه',content:admEncode(next),branch:'main'});}catch(e){if(String(e.message||e).includes('422'))return {error:'فایلی با این نام از قبل وجود دارد؛ نامک دیگری انتخاب کن'};throw e;}}return {ok:true,path:path,url:'/magazine/'+slug+'/'};}
function admDay(d){const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tehran',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d),v={};p.forEach(x=>{v[x.type]=x.value;});return v.year+'-'+v.month+'-'+v.day;}
function admTokenDetails(rec){try{const a=JSON.parse(b64uDecode(rec&&rec.tok||''));if(!Array.isArray(a)||a[0]!==2||!Array.isArray(a[9]))return null;const items=a[9].slice(0,120).map((r)=>{const q=Math.min(999,Math.max(1,num(r&&r[1])||1)),p=num(r&&r[2]);return {id:clip(r&&r[0],200),t:clip(r&&r[4],120)||'محصول',q:q,p:p,o:clip(r&&r[3],120),lineTotal:p*q};});const subtotal=items.reduce((s,x)=>s+x.lineTotal,0),discount=Math.min(num(a[7]),subtotal),shipping=num(a[6]);return {customer:clip(a[4],60),sellerPhone:clip(String(a[5]||'').replace(/\D/g,''),15),phone:clip(String(a[14]||'').replace(/\D/g,''),15),address:clip(a[13],300),note:clip(a[8],300),items:items,subtotal:subtotal,discount:discount,shipping:shipping,total:subtotal-discount+shipping,issuedAt:parseInt(a[1],36)||0,expiresAt:(parseInt(a[1],36)||0)+(Number(a[2])||120)*60,revision:Math.max(1,num(a[10])||1)};}catch(e){return null;}}
async function admInvoices(env,full){let cursor,keys=[];do{const r=await env.INVOICES.list({prefix:'inv:',limit:1000,cursor});keys=keys.concat(r.keys||[]);cursor=r.cursor;if(keys.length>20000)throw new Error('تعداد فاکتورها بیش از سقف مجاز است');}while(cursor);keys.sort((x,y)=>((y.metadata&&y.metadata.ts)||0)-((x.metadata&&x.metadata.ts)||0));const selected=full?keys:keys.slice(0,200),out=[];for(let i=0;i<selected.length;i+=20){const batch=await Promise.all(selected.slice(i,i+20).map(async k=>{const r=await env.INVOICES.getWithMetadata(k.name,{type:'json'});if(!r||!r.value)return null;const meta=metaOf(r.metadata||k.metadata||r.value.m||{});return {code:k.name.slice(4),meta:meta,invoice:Object.assign({},r.value,{adminDetails:admTokenDetails(r.value)})};}));out.push(...batch.filter(Boolean));}return out;}
function admYear(sec){return new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn',{timeZone:'Asia/Tehran',year:'numeric'}).format(new Date(sec*1000));}
async function adminRoute(req,env,url,path){
 if(path==='/admin/track'&&req.method==='POST'){if(!admOrigin(req))return admJson(req,{ok:false},403);try{const b=await req.json(),p=String(b.path||''),sid=String(b.sid||'');if(!p.startsWith('/')||/^\/(admin|seller|invoice)(\/|$)/.test(p)||!/^[A-Za-z0-9_-]{12,80}$/.test(sid)||!env.INVOICES)return admJson(req,{ok:true});const day=admDay(new Date()),k='adm:analytics:'+day,seen='adm:seen:'+day+':'+sid,d=await env.INVOICES.get(k,{type:'json'}).catch(()=>null)||{day:day,views:0,unique:0,pages:{}};d.views++;d.pages=d.pages||{};d.pages[p.slice(0,180)]=(d.pages[p.slice(0,180)]||0)+1;if(!(await env.INVOICES.get(seen))){d.unique++;await env.INVOICES.put(seen,'1',{expirationTtl:172800});}await env.INVOICES.put(k,JSON.stringify(d),{expirationTtl:34560000});return admJson(req,{ok:true});}catch(e){return admJson(req,{ok:false},400);}}
 if(!admAuth(req,env))return admJson(req,{error:'unauthorized'},401);
 try{
  if(path==='/admin/health'&&req.method==='GET'){let github=false,githubError='',productCount=0,productFeedError='';if(env.GITHUB_TOKEN){try{await admGh(env,'/contents/_data/price_groups.yml?ref=main');github=true;}catch(e){githubError=String(e&&e.message||e);}}else githubError='Secret با نام GITHUB_TOKEN در این Worker موجود نیست';try{const site=String(env.SITE_URL||'https://gharibii.ir').replace(/\/+$/,'');const r=await fetch(site+'/seller-data.json?t='+Date.now(),{headers:{'Cache-Control':'no-cache'}});if(!r.ok)throw new Error('HTTP '+r.status);const d=await r.json();productCount=Array.isArray(d.products)?d.products.length:0;if(!Array.isArray(d.products))throw new Error('ساختار products معتبر نیست');}catch(e){productFeedError=String(e&&e.message||e);}return admJson(req,{ok:true,kv:!!env.INVOICES,github:github,githubError:githubError,productCount:productCount,productFeedError:productFeedError});}
  if(path==='/admin/products'&&req.method==='GET'){const sites=[String(env.SITE_URL||'https://gharibii.ir').replace(/\/+$/,''),'https://gharibii.ir','https://www.gharibii.ir'].filter((v,i,a)=>v&&a.indexOf(v)===i);let last='فایل seller-data.json پیدا نشد';for(const site of sites){try{const r=await fetch(site+'/seller-data.json?t='+Date.now(),{headers:{'Cache-Control':'no-cache'}});if(!r.ok){last='seller-data.json در '+site+' پاسخ '+r.status+' داد';continue;}const d=await r.json();if(!d||!Array.isArray(d.products)){last='ساختار seller-data.json معتبر نیست';continue;}return admJson(req,{products:d.products,count:d.products.length,source:site+'/seller-data.json'});}catch(e){last=String(e&&e.message||e);}}throw new Error('دریافت فهرست محصولات ناموفق بود: '+last);}
  if(path==='/admin/groups'&&req.method==='GET'){const f=await admRead(env,'_data/price_groups.yml');return admJson(req,{groups:admGroups(f.text)});}
  if(path==='/admin/reports'&&req.method==='GET'){const year=String(url.searchParams.get('year')||'');if(!/^\\d{4}$/.test(year))return admJson(req,{error:'bad_year'},400);return admJson(req,{year:year,items:await listReportArchive(env,year)});}
  if(path==='/admin/products/update'&&req.method==='POST'){const b=await req.json(),file=String(b.file||''),group=String(b.group||''),title=String(b.title||'').trim();if(!/^_products\/[a-z0-9-]+\/[a-z0-9-]+\.md$/.test(file)||!/^[\w-]{1,60}$/.test(group))return admJson(req,{error:'invalid_product'},400);const gf=await admRead(env,'_data/price_groups.yml');if(b.mode!=='out_of_stock'&&!admGroups(gf.text).some(x=>x.key===group&&!x.out_of_stock))return admJson(req,{error:'unknown_group'},400);const old=await admRead(env,file),f={out_of_stock:'false',price_formatted:'""'};if(title){if(title.length>180)return admJson(req,{error:'bad_title'},400);f.title=JSON.stringify(title);}if(b.mode==='group'){f.price='""';f.price_group='"'+group+'"';}else if(b.mode==='individual'){const n=Number(b.price);if(!Number.isSafeInteger(n)||n<1||n>100000000000)return admJson(req,{error:'bad_price'},400);f.price='"'+n+'"';f.price_group='"'+group+'"';}else if(b.mode==='contact'){f.price='"0"';f.price_group='"'+group+'"';}else if(b.mode==='out_of_stock'){f.price='""';f.price_group='"out_of_stock"';f.out_of_stock='true';}else return admJson(req,{error:'bad_mode'},400);const next=admSetFront(old.text,f);if(next===old.text)return admJson(req,{ok:true,unchanged:true});const r=await admWrite(env,file,old,next,'مدیریت قیمت محصول از پنل غریبی');return admJson(req,{ok:true,commit:r.commit&&r.commit.sha||'',file:file});}
  if(path==='/admin/groups/update'&&req.method==='POST'){const b=await req.json(),k=String(b.key||''),n=Number(b.price);if(!/^[\w-]{1,60}$/.test(k)||!Number.isSafeInteger(n)||n<0||n>100000000000)return admJson(req,{error:'bad_price'},400);const old=await admRead(env,'_data/price_groups.yml'),next=admSetGroup(old.text,k,n),r=await admWrite(env,'_data/price_groups.yml',old,next,'به‌روزرسانی گروه قیمت از پنل غریبی');return admJson(req,{ok:true,commit:r.commit&&r.commit.sha||''});}
  if(path==='/admin/invoices'&&req.method==='GET')return admJson(req,{items:await admInvoices(env,false)});
  if(path==='/admin/invoices/export'&&req.method==='GET'){const y=String(url.searchParams.get('year')||'');if(!/^\d{4}$/.test(y))return admJson(req,{error:'bad_year'},400);let cursor,keys=[],count=0;do{const r=await env.INVOICES.list({prefix:'inv:',limit:1000,cursor});keys=keys.concat(r.keys||[]);cursor=r.cursor;count+=r.keys?r.keys.length:0;if(count>20000)return admJson(req,{error:'too_many_records'},413);}while(cursor);const items=[];for(let i=0;i<keys.length;i+=20){const batch=await Promise.all(keys.slice(i,i+20).map(async k=>{const r=await env.INVOICES.getWithMetadata(k.name,{type:'json'});if(!r||!r.value)return null;const m=r.metadata||r.value.m||{},ts=Number(m.ts||(r.value.m&&r.value.m.ts)||0);return ts&&admYear(ts)===y?{code:k.name.slice(4),meta:m,invoice:Object.assign({},r.value,{adminDetails:admTokenDetails(r.value)})}:null;}));items.push(...batch.filter(Boolean));}items.sort((a,b)=>(a.meta.ts||0)-(b.meta.ts||0));return admJson(req,{year:y,count:items.length,items});}
  if(path==='/admin/analytics'&&req.method==='GET'){const days=Math.min(180,Math.max(7,Number(url.searchParams.get('days'))||30)),items=[];for(let i=days-1;i>=0;i--){const d=new Date(Date.now()-i*86400000),k=admDay(d),v=await env.INVOICES.get('adm:analytics:'+k,{type:'json'}).catch(()=>null);items.push(v||{day:k,views:0,unique:0,pages:{}});}return admJson(req,{items});}
  return admJson(req,{error:'not_found'},404);
 }catch(e){return admJson(req,{error:'admin_error',detail:String(e&&e.message||e)},500);}
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    let path = url.pathname.replace(/^\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });
    if (path.startsWith('/admin/')) return await adminRoute(req, env, url, path);
    try {
      if (path === '/ping' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const tg = await sendTelegram(env, '✅ اتصال سایت غریبی به تلگرام برقرار است.', true);
        const em = await sendEmail(env, '✅ اتصال سایت غریبی به ایمیل برقرار است.', true);
        let kv = false, kvErr = '';
        try { if (env.INVOICES) { await env.INVOICES.list({ prefix: 'inv:', limit: 1 }); kv = true; } else kvErr = 'binding INVOICES missing'; } catch (e) { kvErr = String(e && e.message || e); }
        let lastCron = null;
        try { if (env.INVOICES) lastCron = await env.INVOICES.get('meta:lastcron', { type: 'json' }); } catch (e) {}
        return reply(req, env, { ok: true, ver: VERSION, telegram: tg, email: em, kv: kv, kvErr: kvErr, siteUrl: env.SITE_URL || '', lastCron: lastCron });
      }
      if (path === '/channel/status' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelStatus(env));
      }
      if (path === '/channel/next' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelRun(env, { dry: true }));
      }
      if (path === '/channel/post' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelRun(env, { force: url.searchParams.get('force') === '1' }));
      }
      if (path === '/channel/mark-all' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelMarkAll(env));
      }
      if (path === '/channel/reset' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return reply(req, env, await channelReset(env));
      }
      if (path === '/invoices' && req.method === 'POST') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        return await createInvoice(req, env, ctx);
      }
      if (path === '/invoices/search' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const q = url.searchParams.get('q') || '';
        if (q.trim().length < 2) return reply(req, env, { items: [] });
        return reply(req, env, await searchInvoices(env, q));
      }
      if (path === '/invoices' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const v = url.searchParams.get('rebuild') === '1' ? await idxBuild(env) : await idxRead(env);
        const cut = Math.floor(Date.now() / 1000) - keepSec(env);
        const items = Object.keys(v.rows).map((c) => Object.assign({ code: c }, v.rows[c])).filter((r) => !r.ts || r.ts > cut)
          .sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 500);
        return reply(req, env, { items: items });
      }
      if (path === '/report' && req.method === 'GET') {
        if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
        const text = await makeReport(env, url.searchParams.get('period') === 'month' ? 'month' : 'week', new Date());
        let sent = null, archived = null;
        if (url.searchParams.get('save') === '1') archived = await saveReportArchive(env, url.searchParams.get('period') === 'month' ? 'month' : 'week', text, new Date(), null);
        if (url.searchParams.get('send') === '1') {
          const tg = await sendTelegram(env, text, true);
          const em = await sendEmail(env, text, true);
          sent = { telegram: tg, email: em };
        }
        return reply(req, env, { text: text, sent: sent, archived: archived });
      }
      if (path === '/pay/callback' && req.method === 'GET') return await payCallback(req, env, ctx, url);
      const m = path.match(/^\/invoices\/([^/]+)(\/report|\/pay|\/check|\/cancel|\/reverse)?$/);
      if (m) {
        const code = m[1];
        if (!CODE_RE.test(code)) return reply(req, env, { error: 'bad_code' }, 400);
        if (m[2] === '/pay') { if (req.method === 'POST') return await payStart(req, env, code); }
        else if (m[2] === '/cancel' || m[2] === '/reverse') {
          if (req.method !== 'POST') return reply(req, env, { error: 'not_found' }, 404);
          if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
          return m[2] === '/reverse' ? await reverseInvoice(req, env, ctx, code) : await cancelInvoice(req, env, ctx, code);
        }
        else if (m[2] === '/check') {
          if (req.method !== 'PUT') return reply(req, env, { error: 'not_found' }, 404);
          if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
          const old = await env.INVOICES.getWithMetadata(kvKey(code), { type: 'json' });
          if (!old || !old.value) return reply(req, env, { error: 'not_found' }, 404);
          const mm = metaOf(old.metadata || {}); mm.ck = 1; old.value.ck = true;
          await putRec(env, code, old.value, mm);
          return reply(req, env, { ok: true });
        }
        else if (m[2]) { if (req.method === 'POST') return await reportPayment(req, env, ctx, code); }
        else if (req.method === 'GET') return await getInvoice(req, env, code);
        else if (req.method === 'PUT') {
          if (!authed(req, env)) return reply(req, env, { error: 'unauthorized' }, 401);
          return await updateInvoice(req, env, ctx, code);
        }
      }
      return reply(req, env, { error: 'not_found' }, 404);
    } catch (e) {
      return reply(req, env, { error: 'server_error', detail: authed(req, env) ? String(e && e.message || e) : undefined }, 500);
    }
  },

  /* اجرای زمان‌بندی‌شده: شنبه → گزارش هفتگی | اول ماه شمسی → گزارش ماهانه */
  async scheduled(event, env, ctx) {
    const now = new Date(), t = tehran(now);
    /* Cron مخصوص کانال (پیش‌فرض ۱۹:۰۰ تهران = ۱۵:۳۰ UTC). هر Cron دیگر مثل قبل گزارش‌ها را اجرا می‌کند */
    const chCron = env.CHANNEL_CRON || '30 15 * * *';
    if (event && event.cron === chCron) {
      ctx.waitUntil((async () => {
        let out;
        try { out = await channelRun(env, {}); } catch (e) { out = { sent: false, reason: 'error', err: String(e && e.message || e) }; }
        if (out.reason === 'telegram_error' || out.reason === 'error') await sendTelegram(env, '⚠️ ارسال روزانهٔ کانال انجام نشد: ' + (out.err || out.reason));
      })());
      return;
    }
    const run = async () => {
      const log = { at: Math.floor(now.getTime() / 1000), cron: event && event.cron || '', day: weekdayTehran(now), pd: t.d, sent: [] };
      try {
        if (weekdayTehran(now) === 'Sat') {
          log.purged = await purgeOld(env, log.at);
          const x = await makeReport(env, 'week', now), p = reportArchiveParts('week', now), old = await env.INVOICES.get('reports:' + p.year + ':' + p.id);
          if (!old) { const delivery = { telegram: await sendTelegram(env, x, true), email: await sendEmail(env, x, true) }; await saveReportArchive(env, 'week', x, now, delivery); log.sent.push({ week: delivery }); } else log.sent.push({ week: { skipped: 'already_archived' } });
        }
        if (t.d === '01') {
          const x = await makeReport(env, 'month', now), p = reportArchiveParts('month', now), old = await env.INVOICES.get('reports:' + p.year + ':' + p.id);
          if (!old) { const delivery = { telegram: await sendTelegram(env, x, true), email: await sendEmail(env, x, true) }; await saveReportArchive(env, 'month', x, now, delivery); log.sent.push({ month: delivery }); } else log.sent.push({ month: { skipped: 'already_archived' } });
        }
      } catch (e) { log.error = String(e && e.message || e); }
      try { await env.INVOICES.put('meta:lastcron', JSON.stringify(log)); } catch (e) {}
    };
    ctx.waitUntil(run());
  }
};