export const dict = {
  ar: {
    "integrations.title": "الربط مع الأنظمة",
    "integrations.description":
      "اربط متجرك والأنظمة الخارجية حتى تصل الطلبات تلقائيًا.",

    "shopify.status.notConnected": "غير مربوط",
    "shopify.status.connected": "مربوط",
    "shopify.status.paused": "متوقف مؤقتًا",
    "shopify.status.uninstalled": "التطبيق محذوف من Shopify",
    "shopify.uninstalledNote":
      "حُذف تطبيق SATURN من متجر Shopify، فتوقفت المزامنة. كل بياناتك محفوظة. اطلب من مسؤول المنصة إعادة الربط بعد تثبيت التطبيق مرة أخرى.",
    "shopify.instant.title": "تحديث فوري (اختياري)",
    "shopify.instant.body":
      "المزامنة كل ساعة وبعد أي تغيير تكفي. لو أردت أن يصل إنشاء وتعديل المنتجات والمخزون والطلبات والعملاء من Shopify خلال ثوانٍ، اطلب من مسؤول SATURN تشغيل التحديث الفوري. هذا هو العنوان الذي يرسل إليه Shopify.",
    "shopify.instant.url": "عنوان التحديث الفوري",
    "shopify.details": "تفاصيل الربط",
    "shopify.intro":
      "عند ربط متجر Shopify يصل كل طلب جديد إلى هنا تلقائيًا ويُسجَّل كطلب بقناة Shopify.",
    "shopify.step1":
      "تأكد أن لكل منتج في Shopify نفس الـ SKU المسجل هنا، وإلا لن يُستورد الطلب.",
    "shopify.step2":
      "في لوحة Shopify افتح: الإعدادات ← الإشعارات ← Webhooks ← إنشاء Webhook.",
    "shopify.step3":
      "اختر الحدث «Order creation» والصيغة JSON، والصق هذا العنوان:",
    "shopify.step4":
      "بعد الحفظ، انسخ «مفتاح التوقيع» الظاهر أسفل قائمة الـ Webhooks في Shopify.",
    "shopify.step5": "أدخل عنوان المتجر ومفتاح التوقيع هنا ثم اضغط ربط المتجر.",
    "shopify.copy": "نسخ",
    "shopify.copied": "تم نسخ العنوان",
    "shopify.copyFailed": "تعذر النسخ، انسخ العنوان يدويًا",
    "shopify.shopDomain": "عنوان المتجر",
    "shopify.secret": "مفتاح التوقيع (Webhook signing secret)",
    "shopify.secretKept": "محفوظ — اتركه فارغًا للإبقاء عليه",
    "shopify.summary.saved": "محفوظ",
    "shopify.summary.missing": "غير محفوظ",
    "shopify.secretHint":
      "يُستخدم للتأكد أن كل طلب مرسل فعلًا من متجرك. لا يُعرض مرة أخرى بعد الحفظ.",
    "shopify.active": "استقبال الطلبات من Shopify",
    "shopify.connect": "ربط المتجر",
    "shopify.saved": "تم حفظ ربط Shopify",
    "shopify.saveFailed": "تعذر حفظ ربط Shopify",
    "shopify.disconnect": "إلغاء الربط",
    "shopify.managed.linked":
      "ربط المتجر وبياناته (العنوان، مفتاح التوقيع، Client ID و Client secret) يديرها مسؤول منصة SATURN. تواصل معه لأي تغيير.",
    "shopify.managed.notLinked":
      "لم يُربط متجر بعد. مسؤول منصة SATURN هو من يربط متجرك.",
    "shopify.disconnectTitle": "إلغاء ربط Shopify؟",
    "shopify.disconnectBody":
      "لن تُستقبل طلبات Shopify الجديدة حتى تربط المتجر مرة أخرى. الطلبات المستوردة سابقًا تبقى كما هي.",
    "shopify.disconnected": "تم إلغاء ربط Shopify",

    "shopify.admin.title": "ربط Shopify Admin API",
    "shopify.admin.intro":
      "لتشغيل المهام الإدارية (استيراد المنتجات وتحديث الحالات) اربط الـ Admin API. بيانات الاعتماد تُفحص مع Shopify قبل الحفظ ولا تُعرض مرة أخرى.",
    "shopify.admin.authType": "طريقة الربط",
    "shopify.admin.authType.notConfigured": "غير مربوط (Webhooks فقط)",
    "shopify.admin.authType.devDashboard": "Dev Dashboard (Client ID/Secret)",
    "shopify.admin.authType.legacyToken": "توكن قديم (shpat_)",
    "shopify.admin.clientId": "معرّف التطبيق (Client ID)",
    "shopify.admin.clientSecret": "المفتاح السري للتطبيق (Client secret)",
    "shopify.admin.clientSecretKept": "محفوظ — اتركه فارغًا للإبقاء عليه",
    "shopify.admin.legacyToken": "توكن الـ Admin API (يبدأ بـ shpat_)",
    "shopify.admin.legacyTokenKept": "محفوظ — اتركه فارغًا للإبقاء عليه",
    "shopify.admin.test": "فحص الربط",
    "shopify.sync.button": "مزامنة المنتجات",
    "shopify.stock.button": "مزامنة المخزون",
    "shopify.stock.done": "تمت مزامنة المخزون: {locations} موقع · {adjusted} تم تعديله · {unchanged} مطابق",
    "shopify.stock.failed": "تعذرت مزامنة المخزون",
    "shopify.orders.button": "استيراد الطلبات",
    "shopify.orders.done": "تم استيراد الطلبات: {fetched} مقروء · {imported} مستورد · {failed} فشل",
    "shopify.orders.failed": "تعذر استيراد الطلبات",
    "shopify.sync.lastRun": "آخر مزامنة",
    "shopify.sync.summary": "{fetched} منتج من Shopify · أُنشئ {created} · حُدّث {updated} · أُرسل خلال هذه المزامنة {pushed} · أُرشف {archived}",
    "shopify.sync.problems": "{count} ملاحظة",
    "shopify.sync.done": "اكتملت المزامنة",
    "shopify.sync.failed": "فشلت المزامنة",
    "shopify.admin.testOk": "الربط يعمل",
    "shopify.admin.scopes": "الصلاحيات الممنوحة",
    "shopify.admin.lastTest": "آخر فحص",
    "shopify.admin.lastTestFailed": "آخر فحص فشل",
    "shopify.admin.shopName": "اسم المتجر",
    "shopify.admin.notTested": "لم يُفحص بعد",

    "shopify.imports.title": "طلبات Shopify المستلمة",
    "shopify.imports.onlyFailed": "التي لم تُستورد فقط",
    "shopify.imports.emptyTitle": "لم يصل أي طلب من Shopify بعد",
    "shopify.imports.emptyHint":
      "بعد الربط، يظهر هنا كل طلب جديد من متجرك ونتيجة استيراده.",
    "shopify.imports.col.order": "طلب Shopify",
    "shopify.imports.col.received": "وقت الاستلام",
    "shopify.imports.col.result": "النتيجة",
    "shopify.imports.col.action": "إجراء",
    "shopify.imports.imported": "تم الاستيراد",
    "shopify.imports.failed": "لم يُستورد",
    "shopify.imports.unknownProblem": "مشكلة غير معروفة في بيانات الطلب",
    "shopify.imports.openOrder": "فتح الطلب",
    "shopify.imports.retry": "إعادة المحاولة",
    "shopify.imports.retryOk": "تم استيراد الطلب",
    "shopify.imports.retryStillFailing":
      "ما زال الطلب لا يمكن استيراده، راجع السبب",
  },
  en: {
    "integrations.title": "Integrations",
    "integrations.description":
      "Link your store and outside systems so orders arrive on their own.",

    "shopify.status.notConnected": "Not connected",
    "shopify.status.connected": "Connected",
    "shopify.status.paused": "Paused",
    "shopify.status.uninstalled": "App removed from Shopify",
    "shopify.uninstalledNote":
      "The SATURN app was removed from the Shopify store, so sync stopped. All your data is kept. Ask the platform administrator to link the store again after the app is reinstalled.",
    "shopify.instant.title": "Instant updates (optional)",
    "shopify.instant.body":
      "The hourly and after-change sync is enough. To have product, stock, order and customer creates and changes from Shopify arrive within seconds, ask the SATURN administrator to turn on instant updates. This is the address Shopify sends them to.",
    "shopify.instant.url": "Instant updates address",
    "shopify.details": "Connection details",
    "shopify.intro":
      "Once your Shopify store is linked, every new order arrives here automatically as a Shopify order.",
    "shopify.step1":
      "Make sure every product in Shopify has the same SKU as here, or its orders can't be imported.",
    "shopify.step2":
      "In Shopify admin open Settings → Notifications → Webhooks → Create webhook.",
    "shopify.step3":
      'Choose the event "Order creation", format JSON, and paste this URL:',
    "shopify.step4":
      "After saving, copy the signing secret shown under the webhook list in Shopify.",
    "shopify.step5":
      "Enter the store address and the signing secret here, then select Connect store.",
    "shopify.copy": "Copy",
    "shopify.copied": "URL copied",
    "shopify.copyFailed": "Couldn't copy; copy the URL by hand",
    "shopify.shopDomain": "Store address",
    "shopify.secret": "Webhook signing secret",
    "shopify.secretKept": "Saved — leave empty to keep it",
    "shopify.summary.saved": "Saved",
    "shopify.summary.missing": "Not saved",
    "shopify.secretHint":
      "Used to check every order really comes from your store. It isn't shown again after saving.",
    "shopify.active": "Receive orders from Shopify",
    "shopify.connect": "Connect store",
    "shopify.saved": "Shopify link saved",
    "shopify.saveFailed": "Couldn't save the Shopify link",
    "shopify.disconnect": "Disconnect",
    "shopify.managed.linked":
      "The store link and its credentials (address, webhook secret, client ID and client secret) are managed by your SATURN administrator. Contact them for any change.",
    "shopify.managed.notLinked":
      "No store is linked yet. Your SATURN administrator links your store.",
    "shopify.disconnectTitle": "Disconnect Shopify?",
    "shopify.disconnectBody":
      "New Shopify orders won't be received until you link the store again. Orders already imported stay as they are.",
    "shopify.disconnected": "Shopify disconnected",

    "shopify.admin.title": "Shopify Admin API",
    "shopify.admin.intro":
      "For admin tasks (product import and status updates), connect the Admin API. Credentials are checked with Shopify before saving and are never shown again.",
    "shopify.admin.authType": "Connection type",
    "shopify.admin.authType.notConfigured": "Not configured (webhooks only)",
    "shopify.admin.authType.devDashboard": "Dev Dashboard (client ID/secret)",
    "shopify.admin.authType.legacyToken": "Legacy token (shpat_)",
    "shopify.admin.clientId": "Client ID",
    "shopify.admin.clientSecret": "Client secret",
    "shopify.admin.clientSecretKept": "Saved — leave empty to keep it",
    "shopify.admin.legacyToken": "Admin API token (starts with shpat_)",
    "shopify.admin.legacyTokenKept": "Saved — leave empty to keep it",
    "shopify.admin.test": "Test connection",
    "shopify.sync.button": "Sync products",
    "shopify.stock.button": "Sync stock",
    "shopify.stock.done": "Stock synced: {locations} locations · {adjusted} changed · {unchanged} already matched",
    "shopify.stock.failed": "Stock sync failed",
    "shopify.orders.button": "Import orders",
    "shopify.orders.done": "Orders imported: {fetched} read · {imported} imported · {failed} failed",
    "shopify.orders.failed": "Order import failed",
    "shopify.sync.lastRun": "Last sync",
    "shopify.sync.summary": "{fetched} products from Shopify · created {created} · updated {updated} · sent during this sync {pushed} · archived {archived}",
    "shopify.sync.problems": "{count} notes",
    "shopify.sync.done": "Sync finished",
    "shopify.sync.failed": "Sync failed",
    "shopify.admin.testOk": "Connection works",
    "shopify.admin.scopes": "Granted scopes",
    "shopify.admin.lastTest": "Last test",
    "shopify.admin.lastTestFailed": "Last test failed",
    "shopify.admin.shopName": "Store name",
    "shopify.admin.notTested": "Not tested yet",

    "shopify.imports.title": "Orders received from Shopify",
    "shopify.imports.onlyFailed": "Only those not imported",
    "shopify.imports.emptyTitle": "No Shopify orders yet",
    "shopify.imports.emptyHint":
      "Once linked, every new order from your store shows here with its result.",
    "shopify.imports.col.order": "Shopify order",
    "shopify.imports.col.received": "Received",
    "shopify.imports.col.result": "Result",
    "shopify.imports.col.action": "Action",
    "shopify.imports.imported": "Imported",
    "shopify.imports.failed": "Not imported",
    "shopify.imports.unknownProblem": "Unknown problem with the order data",
    "shopify.imports.openOrder": "Open order",
    "shopify.imports.retry": "Retry",
    "shopify.imports.retryOk": "Order imported",
    "shopify.imports.retryStillFailing":
      "The order still can't be imported; check the reason",
  },
} as const;
