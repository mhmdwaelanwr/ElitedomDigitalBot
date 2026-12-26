# Elitedom Digital Bot

متجر تليجرام بالعربي لاستقبال الطلبات ومراجعتها يدويًا. الكتالوج المحلي بالجنيه منفصل عن متجر StoreBat الاختياري بالدولار. التسليم المحلي يدوي. طلبات المورد المؤكدة تخصم من محفظة حقيقية.

## التشغيل

استخدم Node.js 24 أو أحدث على جهاز واحد بتخزين دائم. لا توجد حزم خارجية أو حاجة لدومين.

```sh
git clone https://github.com/mhmdwaelanwr/ElitedomDigitalBot.git
cd ElitedomDigitalBot
npm test
install -m 600 .env.example .env
nano .env
npm start
```

أنشئ ملف الإعدادات مرة واحدة فقط. لا ترفع الملف أو قاعدة البيانات ولا ترسل التوكن في الشات.

- BOT_TOKEN من BotFather للبوت @ElitedomDigitalBot.
- ADMIN_ID رقم حسابك الشخصي في تليجرام. لمعرفة الرقم شغّل مؤقتًا بالقيمة 0 وابعت /id للبوت على الخاص ثم أوقفه وعدّل الرقم وأعد التشغيل. افتح /start بحساب المسؤول لاستقبال الإشعارات.
- LIVE_CHANNEL اتركه فارغًا للاختبار. للتفعيل اكتب @ElitedomLive بعد التأكد من صلاحية نشر البوت. تأكيد التسليم ينشر عدد القطع فقط. القناة الرئيسية تظل يدوية.

## تجربة محلية

من حساب الإدارة افتح /admin وأرسل مثلا `/add منتج تجريبي | 49.50`. جرّب من حساب آخر /start ثم المنتجات والسلة وتأكيد الطلب. راجع الطلب من الإدارة واقبله. بعد التسليم الفعلي اضغط تأكيد التسليم. أوقف المنتج بأمر `/hide 1` مع استبدال الرقم برقم المنتج. لتغيير السعر أوقف المنتج وأضفه من جديد. الطلبات السابقة تحتفظ بالسعر الأصلي.

الدعم عبر `/support سؤالك` والرد عبر `/reply 123 الرسالة`. لا تطلب بيانات دفع أو كلمات مرور. لا ترسل أسرارًا عبر الدعم.

## حدود النسخة التجريبية

- حد السلة 10 قطع وطلب واحد مفتوح لكل عميل. تعرض الإدارة أقدم 20 طلبًا مفتوحًا والعميل آخر 5 طلبات.
- العملية تحتاج جهازًا متصلًا. لا تشغل نسختين معًا. إذا كان هناك webhook موجود يتوقف البرنامج دون حذفه.
- احتفظ بنسخة خاصة من مجلد data بعد إيقاف التطبيق. يحتوي على معرفات العملاء والطلبات ورسائل قيد الإرسال. لا توجد سياسة حذف تلقائي للطلبات.
- تكرار نفس تحديث تليجرام خلال 48 ساعة لا يكرر إدخال الطلب. الإشعارات قد تتكرر عند انقطاع الاتصال أثناء الإرسال. راجع السجل عند فشل التوصيل. لا تعتمد على إشعارات القناة كسجل مالي.
- قبل فتحه للجمهور راجع حدود الرسائل والحماية من الإزعاج والنسخ الاحتياطي. لا يوجد تحصيل آلي من العملاء.

## StoreBat (optional)

Disabled without STOREBAT_API_KEY. Use a fresh server credential. Never paste secrets into messages, shell arguments or git. On the Linux laptop use the same unprivileged login as the bot. Stop the old foreground process with Ctrl+C before switching. Keep the existing private SQLite directory and back it up while stopped.

```bash
cd /var/lib/sentinelx/ElitedomDigitalBot
node --test
python3 setup-storebat.py
node --env-file="$HOME/.local/share/elitedom-digital/.env" check-storebat.js
bash start-linux.sh
```

For a new checkout on Node 24 use the following instead. Fill the three required entries (BOT_TOKEN, numeric ADMIN_ID and STOREBAT_API_KEY) in the local editor. Do not overwrite an existing .env. This mode uses the checkout's data directory, not the laptop launcher directory.

```bash
git clone https://github.com/mhmdwaelanwr/ElitedomDigitalBot.git
cd ElitedomDigitalBot
npm test
test -e .env || install -m 600 .env.example .env
nano .env
node --env-file=.env check-storebat.js
npm start
```

The check only calls GET /me and GET /products?lang=en once, prints no balance or secrets and consumes quota. All tests use mock responses. Do not test a real order, including api_test. No deposits or Muse Buff integration.

* Open /start → StoreBat or Products → StoreBat. This single-product checkout is separate from the EGP basket. Use +/- to change quantity. Activation can use /buy PRODUCT_ID QUANTITY IDENTIFIER or later /activate S123 IDENTIFIER when requested. Never enter a password as an identifier.
* A buyer confirms a USD quote. The administrator verifies customer payment independently and approves from /admin. Approving spends the reseller wallet. Admin self-purchases debit on the first explicit USD confirmation. The last quote is checked again before submission. The upstream contract does not lock the price, so changes between quote and debit remain possible. There is no payment gateway, automatic refund or margin.
* Order history includes both local and supplier records. The admin balance button is on demand. Stock delivery is private only. Protect the database and backups: purchase bodies can include activation identifiers, and undelivered items are sensitive. One bot process per database.
* On ambiguous debit the worker queries the saved key and never resubmits. For review, reconcile by customer reference in the original account before taking action. Never assume a 404 means no debit. Inspect only non-sensitive metadata, e.g. SELECT id,remote,state FROM sb_orders WHERE state='review'; and SELECT oid,part,status FROM sb_private WHERE status='review';. Uncertain Telegram delivery requires manual verification. Do not place another order to fix delivery. Workers are scoped to a credential fingerprint. Reconcile pending orders before changing credentials; old records pause on key rotation.
* Server API contract https://storebat.sarl/api/reseller/openapi.json
