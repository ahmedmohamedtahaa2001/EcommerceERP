export const dict = {
  ar: {
    "bosta.intro":
      "اربط حساب Bosta ليتابع النظام شحناتك: تُربط كل شحنة بطلبها تلقائيًا، وتتغير حالة الطلب مع حالة الشحنة.",
    "bosta.apiKey": "مفتاح Bosta API",
    "bosta.apiKeyHint":
      "من لوحة Bosta: الإعدادات ← API Integration. يُتحقق منه مع Bosta قبل الحفظ.",
    "bosta.connect": "ربط Bosta",
    "bosta.replaceKey": "تغيير المفتاح",
    "bosta.saved": "تم حفظ ربط Bosta",
    "bosta.saveFailed": "تعذر حفظ ربط Bosta",
    "bosta.lastSync": "آخر مزامنة {when}",
    "bosta.neverSynced": "لم تتم المزامنة بعد",
    "bosta.lastSyncFailed": "فشلت آخر مزامنة",
    "bosta.autoSync":
      "تتم المزامنة تلقائيًا كل 10 دقائق، وفورًا عند وصول تحديث من Bosta.",
    "bosta.webhookTitle": "للتحديث الفوري، أضف هذا في لوحة Bosta:",
    "bosta.webhookStep1":
      "في لوحة Bosta افتح: الإعدادات ← API Integration ← Set Up Your Webhook.",
    "bosta.webhookStep2":
      "الصق رابط الـ Webhook، واكتب اسم المفتاح Authorization، والصق قيمة المفتاح.",
    "bosta.webhookStep3":
      "احفظ. بعدها يصل كل تغيير في حالة الشحنة إلى هنا خلال ثوانٍ.",
    "bosta.webhookUrl": "رابط الـ Webhook",
    "bosta.webhookKeyName": "اسم المفتاح (Authorization Key name)",
    "bosta.webhookKeyValue": "قيمة المفتاح (Authorization Key value)",
    "bosta.copied": "تم النسخ",
    "bosta.active": "متابعة الشحنات من Bosta",
    "bosta.syncNow": "مزامنة الآن",
    "bosta.syncDone":
      "تمت المزامنة: {checked} شحنة، رُبط {linked}، تحدّث {updated}، بدون طلب مطابق {unmatched}",
    "bosta.syncFailed": "تعذرت المزامنة مع Bosta",
    "bosta.disconnectTitle": "إلغاء ربط Bosta؟",
    "bosta.disconnectBody":
      "ستتوقف متابعة الشحنات وسيُرفض الـ Webhook. الشحنات المسجلة تبقى كما هي.",
    "bosta.disconnected": "تم إلغاء ربط Bosta",
    "bosta.shippingTitle": "الشحن",
    "bosta.noShipments":
      "لا توجد شحنة لهذا الطلب بعد. تُربط شحنات Bosta تلقائيًا، أو أدخل رقم التتبع هنا.",
    "bosta.trackingNumber": "رقم تتبع Bosta",
    "bosta.attach": "ربط الشحنة",
    "bosta.attached": "تم ربط الشحنة وتحديث حالتها",
    "bosta.attachFailed": "تعذر ربط الشحنة",
    "bosta.openOnBosta": "عرض على موقع Bosta",
    "shipmentStatus.label_created": "بانتظار الاستلام",
    "shipmentStatus.handed_to_carrier": "سُلّمت لشركة الشحن",
    "shipmentStatus.carrier_accepted": "استلمتها Bosta",
    "shipmentStatus.in_transit": "في الطريق",
    "shipmentStatus.arrived_hub": "في مخزن Bosta",
    "shipmentStatus.out_for_delivery": "خرجت للتسليم",
    "shipmentStatus.delivered": "تم التسليم",
    "shipmentStatus.delivery_exception": "مشكلة في التوصيل",
    "shipmentStatus.returned_to_sender": "مرتجعة",
    "shipmentStatus.lost_claim_required": "مفقودة أو تالفة",
    "shipmentStatus.cancelled": "ملغاة",
  },
  en: {
    "bosta.intro":
      "Link your Bosta account so the system follows your deliveries: each one is matched to its order and the order moves with it.",
    "bosta.apiKey": "Bosta API key",
    "bosta.apiKeyHint":
      "From Bosta: Settings → API Integration. It is checked with Bosta before saving.",
    "bosta.connect": "Connect Bosta",
    "bosta.replaceKey": "Replace key",
    "bosta.saved": "Bosta link saved",
    "bosta.saveFailed": "Couldn't save the Bosta link",
    "bosta.lastSync": "Last synced {when}",
    "bosta.neverSynced": "Not synced yet",
    "bosta.lastSyncFailed": "Last sync failed",
    "bosta.autoSync":
      "Syncs automatically every 10 minutes, and at once when Bosta sends an update.",
    "bosta.webhookTitle": "For instant updates, add this in Bosta's dashboard:",
    "bosta.webhookStep1":
      "In Bosta open Settings → API Integration → Set Up Your Webhook.",
    "bosta.webhookStep2":
      "Paste the webhook URL, enter Authorization as the key name, and paste the key value.",
    "bosta.webhookStep3":
      "Save. Every delivery status change then arrives here within seconds.",
    "bosta.webhookUrl": "Webhook URL",
    "bosta.webhookKeyName": "Authorization key name",
    "bosta.webhookKeyValue": "Authorization key value",
    "bosta.copied": "Copied",
    "bosta.active": "Follow deliveries from Bosta",
    "bosta.syncNow": "Sync now",
    "bosta.syncDone":
      "Synced: {checked} deliveries, {linked} linked, {updated} updated, {unmatched} with no matching order",
    "bosta.syncFailed": "Couldn't sync with Bosta",
    "bosta.disconnectTitle": "Disconnect Bosta?",
    "bosta.disconnectBody":
      "Deliveries stop being followed and the webhook is refused. Recorded shipments stay as they are.",
    "bosta.disconnected": "Bosta disconnected",
    "bosta.shippingTitle": "Shipping",
    "bosta.noShipments":
      "No delivery for this order yet. Bosta deliveries are linked automatically, or enter the tracking number here.",
    "bosta.trackingNumber": "Bosta tracking number",
    "bosta.attach": "Attach delivery",
    "bosta.attached": "Delivery attached and updated",
    "bosta.attachFailed": "Couldn't attach the delivery",
    "bosta.openOnBosta": "View on Bosta",
    "shipmentStatus.label_created": "Awaiting pickup",
    "shipmentStatus.handed_to_carrier": "Handed to carrier",
    "shipmentStatus.carrier_accepted": "Picked up by Bosta",
    "shipmentStatus.in_transit": "In transit",
    "shipmentStatus.arrived_hub": "At Bosta's warehouse",
    "shipmentStatus.out_for_delivery": "Out for delivery",
    "shipmentStatus.delivered": "Delivered",
    "shipmentStatus.delivery_exception": "Delivery problem",
    "shipmentStatus.returned_to_sender": "Returned",
    "shipmentStatus.lost_claim_required": "Lost or damaged",
    "shipmentStatus.cancelled": "Cancelled",
  },
} as const;
