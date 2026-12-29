# راه‌اندازی پنل مدیریت غریبی

مسیر پنل: https://gharibii.ir/admin/

## Secrets لازم در Cloudflare Worker فعلی فاکتورها

- ADMIN_KEY: یک کلید تصادفی بلند (حداقل ۳۲ کاراکتر) برای ورود مدیر.
- GITHUB_TOKEN: توکن Fine-grained فقط برای مخزن noysdc/gharibii.ir با دسترسی Contents: Read and write و Metadata: Read.

این دو مقدار را در Worker > Settings > Variables and Secrets به‌صورت Secret اضافه کن. آن‌ها را در مخزن یا فایل JavaScript قرار نده.

## امکانات
- فهرست محصولات با عکس، جست‌وجو و فیلتر دسته‌بندی.
- قیمت گروهی، قیمت اختصاصی، قیمت صفر (نمایش «تماس بگیرید») و ناموجود.
- ویرایش قیمت گروه‌ها؛ فقط محصولات دارای قیمت ارث‌بری‌شده از گروه اثر می‌گیرند.
- فهرست فاکتورهای اخیر و خروجی کامل سالانه به CSV و JSON.
- آمار بازدید first-party و تجمیعی، بدون ذخیره IP یا شناسهٔ پایدار کاربر.

تغییر قیمت با تأیید مدیر مستقیماً در شاخه اصلی GitHub ثبت می‌شود و پس از موفقیت GitHub Pages build منتشر خواهد شد.

## محدودیت‌ها
سفارش‌های واتساپی در معماری فعلی به‌صورت سروری ثبت نمی‌شوند؛ بنابراین آمار فروش فقط از فاکتورهای موجود به‌دست می‌آید. آمار بازدید از زمان نصب اسکریپت آغاز می‌شود و داده تاریخی ندارد. شمارنده‌های KV به‌دلیل ماهیت eventual consistency تقریبی‌اند.


## فعال‌سازی روی Cloudflare

این پنل از همان Worker فاکتورها استفاده می‌کند؛ زیردامنه یا DNS جدید لازم نیست.

1. در Cloudflare، Worker با نام gharibii-invoices را باز کن.
2. در Settings → Variables and Secrets دو Secret با نام ADMIN_KEY و GITHUB_TOKEN بساز.
3. برای GITHUB_TOKEN یک Fine-grained token بساز که فقط به مخزن noysdc/gharibii.ir دسترسی داشته باشد و مجوز Contents: Read and write و Metadata: Read داشته باشد.
4. کد worker/src/index.js را از نسخهٔ ادغام‌شدهٔ مخزن در Worker قرار بده و Deploy کن.
5. سپس https://gharibii.ir/admin/ را باز کن و با مقدار ADMIN_KEY وارد شو.

کد Worker به binding تازه‌ای نیاز ندارد؛ از همان KV فعلی با binding نام INVOICES استفاده می‌کند. مسیرهای قبلی فاکتور، پرداخت، ابطال و بازپرداخت حفظ شده‌اند.
