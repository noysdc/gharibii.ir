/* نمای مشترک فاکتور مدیریت؛ از همان renderer و خروجی‌های پنل فروشنده استفاده می‌کند. */
(function(){
'use strict';
var G=window.GInvoice, current=null, feed=null, busy=false;
function $(id){return document.getElementById(id)}
function toast(s){var t=$('toast');if(t){t.textContent=s;t.classList.add('show');setTimeout(function(){t.classList.remove('show')},2600)}}
function link(code){return location.origin+'/invoice/#'+encodeURIComponent(code)}
function close(){var box=$('admin-invoice-viewer');if(box)box.hidden=true;current=null;document.documentElement.classList.remove('invoice-viewer-open')}
function openInvoice(index){
 var list=window.__gharibiiAdminInvoices||[],row=list[index];if(!row||!G){toast('اطلاعات فاکتور در دسترس نیست.');return}
 var raw=row.invoice||{},meta=row.meta||{},inv=G.unpack(raw.tok||'');
 if(!inv){toast('نسخه کامل فاکتور در آرشیو پیدا نشد.');return}
 inv.code=row.code;inv.paid=raw.paid|| (meta.paid?{ref:meta.rf||'',at:meta.ts||inv.ts}:null);
 inv.cancelled=raw.cancelled||(meta.cancelled?{reason:meta.cr||'',at:meta.cancelAt||0}:null);
 inv.reversal=raw.reversal||(meta.reversed?{reason:meta.rr||'',refund:{status:meta.refundStatus||'',amount:meta.refundAmount||0}}:null);
 current=inv;
 var ready=feed?Promise.resolve(feed):G.loadFeed(false).then(function(f){feed=f;return f});
 ready.then(function(f){G.resolve(current);G.renderSheet($('admin-invoice-preview'),current,f,{live:false});$('admin-invoice-viewer-title').textContent='فاکتور '+(current.no||row.code);$('admin-invoice-viewer').hidden=false;document.documentElement.classList.add('invoice-viewer-open')}).catch(function(){toast('دریافت اطلاعات محصولات برای نمایش فاکتور ناموفق بود.')});
}
function runExport(kind){
 if(!current||busy)return;busy=true;
 var btn=$(kind==='pdf'?'admin-invoice-download-pdf':'admin-invoice-download-image');if(btn)btn.disabled=true;
 var p=kind==='pdf'?G.savePdf(current,feed):G.saveImage(current,feed);
 Promise.resolve(p).then(function(){toast(kind==='pdf'?'PDF فاکتور آماده شد.':'عکس فاکتور آماده شد.')}).catch(function(){toast('ساخت خروجی ناموفق بود؛ دوباره تلاش کن.')}).then(function(){busy=false;if(btn)btn.disabled=false});
}
document.addEventListener('DOMContentLoaded',function(){
 var box=$('invoice-list');if(box)box.addEventListener('click',function(e){
  var b=e.target.closest('[data-invoice-detail]');if(!b)return;
  e.preventDefault();e.stopImmediatePropagation();openInvoice(Number(b.dataset.invoiceDetail));
 },true);
 $('admin-invoice-viewer-close').addEventListener('click',close);
 $('admin-invoice-viewer').addEventListener('click',function(e){if(e.target===$('admin-invoice-viewer'))close()});
 document.addEventListener('keydown',function(e){if(e.key==='Escape'&&$('admin-invoice-viewer')&&!$('admin-invoice-viewer').hidden)close()});
 $('admin-invoice-copy-text').addEventListener('click',function(){if(!current)return;G.copyText(G.buildText(current,feed,current.code?G.invoiceUrl(current):'')).then(function(ok){toast(ok?'متن کامل فاکتور کپی شد.':'کپی متن ناموفق بود.')})});
 $('admin-invoice-copy-link').addEventListener('click',function(){if(!current)return;G.copyText(link(current.code)).then(function(ok){toast(ok?'لینک فاکتور کپی شد.':'کپی لینک ناموفق بود.')})});
 $('admin-invoice-download-image').addEventListener('click',function(){runExport('image')});
 $('admin-invoice-download-pdf').addEventListener('click',function(){runExport('pdf')});
});
window.GharibiAdminInvoiceView={setRows:function(rows){window.__gharibiiAdminInvoices=rows||[]}};
})();
