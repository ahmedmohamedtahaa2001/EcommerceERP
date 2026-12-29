/** Server error codes (the end of a problem `type` URL) in the reader's language. */
const entries: Array<[code: string, ar: string, en: string]> = [
  [
    "network",
    "تعذر الاتصال بالخادم. تحقق من الاتصال وحاول مرة أخرى.",
    "Could not reach the server. Check your connection and try again.",
  ],
  ["api-key-not-found", "مفتاح الـ API غير موجود.", "API key not found."],
  [
    "receipt-sku-mismatch",
    "الـ SKU الممسوح ({scanned}) مش هو المستلم ({expected}).",
    "The scanned SKU ({scanned}) isn't the one received ({expected}).",
  ],
  [
    "pack-scan-mismatch",
    "القطع الممسوحة مش مطابقة للطلب — ناقص: {missing} · زيادة: {unexpected}. اتسجّل كخطأ تغليف.",
    "The scanned items don't match the order — missing: {missing} · extra: {unexpected}. Recorded as a pack error.",
  ],
  [
    "batch-not-ready",
    "مش كل الطلبات جاهزة للتجميع — حالتها مش مناسبة: {orders} · في دفعة تانية بالفعل: {batched} · مش موجودة: {missing}. لازم الطلب يكون معتمد أو مؤكد.",
    "Not every order is ready to pick — wrong status: {orders} · already in another batch: {batched} · not found: {missing}. An order must be validated or confirmed.",
  ],
  [
    "bin-capacity-exceeded",
    "الكمية أكبر من السعة المتبقية في الرف.",
    "That quantity exceeds the bin's remaining capacity.",
  ],
  ["bin-not-found", "الرف غير موجود.", "Bin not found."],
  ["receipt-bin-not-found", "مفيش رف بالكود {bin}.", "There's no shelf with code {bin}."],
  ["customer-not-found", "العميل غير موجود.", "Customer not found."],
  [
    "duplicate-barcode",
    "هذا الباركود مستخدم لمنتج آخر.",
    "That barcode is already used by another product.",
  ],
  [
    "duplicate-bin-code",
    "يوجد رف بهذا الكود بالفعل في هذا المخزن.",
    "A bin with that code already exists in this location.",
  ],
  [
    "duplicate-email",
    "هذا البريد الإلكتروني مستخدم بالفعل.",
    "That email is already in use.",
  ],
  [
    "duplicate-location-code",
    "يوجد مخزن بهذا الكود بالفعل.",
    "A location with that code already exists.",
  ],
  [
    "duplicate-phone",
    "يوجد عميل بهذا الرقم بالفعل.",
    "A customer with that phone number already exists.",
  ],
  [
    "duplicate-sku",
    "هذا الـ SKU مستخدم بالفعل.",
    "That SKU is already in use.",
  ],
  [
    "email-taken",
    "يوجد حساب بهذا البريد الإلكتروني بالفعل.",
    "An account with that email already exists.",
  ],
  [
    "exception-already-resolved",
    "تم حل هذه المشكلة بالفعل.",
    "This exception is already resolved.",
  ],
  ["exception-not-found", "المشكلة غير موجودة.", "Exception not found."],
  [
    "export-too-large",
    "عدد الصفوف أكبر من الحد المسموح للتصدير. ضيّق نطاق التاريخ.",
    "Too many rows to export. Narrow the date range.",
  ],
  [
    "forbidden",
    "ليست لديك صلاحية لتنفيذ هذا الإجراء.",
    "You don't have permission to do that.",
  ],
  [
    "idempotency-conflict",
    "تم إرسال هذا الطلب بالفعل ببيانات مختلفة. حدّث الصفحة وحاول مرة أخرى.",
    "This request was already sent with different data. Refresh and try again.",
  ],
  [
    "insufficient-stock",
    "المخزون المتاح غير كافٍ.",
    "Not enough stock available.",
  ],
  [
    "insufficient-unassigned-stock",
    "لا توجد كمية كافية غير موزعة على الرفوف.",
    "Not enough stock left unassigned to bins.",
  ],
  ["invalid-api-key", "مفتاح الـ API غير صالح.", "Invalid API key."],
  [
    "invalid-credentials",
    "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
    "Incorrect email or password.",
  ],
  [
    "invalid-request",
    "بعض البيانات غير صحيحة. راجع الحقول وحاول مرة أخرى.",
    "Some of the data is invalid. Check the fields and try again.",
  ],
  [
    "invalid-transition",
    "لا يمكن نقل الطلب إلى هذه الحالة من حالته الحالية.",
    "The order can't move to that status from its current one.",
  ],
  [
    "ip-not-allowed",
    "هذا العنوان غير مسموح له بالدخول.",
    "Access from this address is not allowed.",
  ],
  [
    "last-owner",
    "يجب أن يبقى مالك نشط واحد على الأقل.",
    "At least one active owner must remain.",
  ],
  [
    "location-has-stock",
    "لا يمكن تعطيل مخزن به مخزون.",
    "A location that still holds stock can't be deactivated.",
  ],
  ["location-not-found", "المخزن غير موجود.", "Location not found."],
  [
    "negative-stock",
    "الكمية المطلوب خصمها أكبر من الموجود في هذا المخزن. لم يتغير شيء.",
    "You can't remove more than is recorded at this location. Nothing was changed.",
  ],
  [
    "price-mismatch",
    "السعر تغيّر في الكتالوج. حدّث الصفحة وحاول مرة أخرى.",
    "The price changed in the catalog. Refresh and try again.",
  ],
  [
    "variant-unpriced",
    "أحد المنتجات ليس له سعر في الكتالوج. حدّد سعره أولًا.",
    "One of the products has no price in the catalog. Set its price first.",
  ],
  [
    "currency-not-business",
    "أحد المنتجات مسعّر بعملة غير عملة النشاط. أدخل سعره بعملة النشاط أولًا.",
    "One of the products is priced in another currency than the business's. Enter its price in the business currency first.",
  ],
  [
    "mixed-currency",
    "الطلب يكون بعملة واحدة، وأحد المنتجات مسعّر بعملة أخرى.",
    "An order is in one currency, and one of the products is priced in another.",
  ],
  [
    "amounts-not-allowed",
    "إجمالي الطلب أو الخصم غير صحيح. راجعه وحاول مرة أخرى.",
    "The order's total or discount isn't right. Check it and try again.",
  ],
  ["member-not-found", "العضو غير موجود.", "Team member not found."],
  [
    "missing-scope",
    "هذا المفتاح لا يملك الصلاحية المطلوبة.",
    "This key lacks the required scope.",
  ],
  [
    "not-a-duplicate-exception",
    "هذه المشكلة ليست طلبًا مكررًا.",
    "This exception is not a duplicate order.",
  ],
  ["order-not-found", "الطلب غير موجود.", "Order not found."],
  ["product-not-found", "المنتج غير موجود.", "Product not found."],
  [
    "rate-limited",
    "محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.",
    "Too many attempts. Wait a moment and try again.",
  ],
  [
    "reservation-already-closed",
    "هذا الحجز مغلق بالفعل.",
    "This reservation is already closed.",
  ],
  ["reservation-not-found", "الحجز غير موجود.", "Reservation not found."],
  [
    "self-change-not-allowed",
    "لا يمكنك تغيير دورك أو تعطيل حسابك.",
    "You can't change your own role or deactivate yourself.",
  ],
  [
    "sku-immutable",
    "لا يمكن تغيير الـ SKU بعد إنشائه.",
    "A SKU can't be changed once created.",
  ],
  ["sku-not-found", "الـ SKU غير موجود.", "SKU not found."],
  [
    "stock-reference-not-found",
    "المنتج أو المخزن غير موجود.",
    "The product or location was not found.",
  ],
  [
    "unauthenticated",
    "انتهت الجلسة. سجّل الدخول مرة أخرى.",
    "Your session has ended. Sign in again.",
  ],
  [
    "unknown-sku",
    "يوجد SKU غير مسجل في المنتجات.",
    "A SKU isn't registered in the products.",
  ],
  [
    "shopify-missing-phone",
    "الطلب بدون رقم هاتف، ولا يمكن توصيله بدونه.",
    "The order has no phone number, which delivery needs.",
  ],
  [
    "shopify-missing-address",
    "الطلب بدون عنوان شحن كامل (الشارع والمحافظة).",
    "The order has no complete shipping address (street and governorate).",
  ],
  ["shopify-no-items", "الطلب لا يحتوي على منتجات.", "The order has no items."],
  [
    "shopify-line-without-sku",
    "منتج في الطلب ليس له SKU في Shopify. أضف نفس الـ SKU المسجل هنا.",
    "An item has no SKU in Shopify. Add the same SKU used here.",
  ],
  [
    "shopify-invalid-price",
    "سعر أحد المنتجات غير صالح.",
    "An item's price isn't valid.",
  ],
  [
    "shopify-not-connected",
    "لا يوجد متجر Shopify مربوط.",
    "No Shopify store is connected.",
  ],
  [
    "shopify-import-not-found",
    "طلب Shopify غير موجود.",
    "Shopify order not found.",
  ],
  [
    "bosta-unauthorized",
    "رفضت Bosta مفتاح الـ API. تأكد من نسخه كاملًا من لوحة Bosta.",
    "Bosta rejected the API key. Check it was copied in full from Bosta's dashboard.",
  ],
  [
    "bosta-not-found",
    "لا توجد شحنة في Bosta بهذا الرقم.",
    "Bosta has no delivery with that tracking number.",
  ],
  [
    "bosta-unavailable",
    "تعذر الوصول إلى Bosta الآن. حاول مرة أخرى بعد قليل.",
    "Bosta can't be reached right now. Try again shortly.",
  ],
  [
    "bosta-not-connected",
    "لا يوجد حساب Bosta مربوط.",
    "No Bosta account is connected.",
  ],
  [
    "bosta-tracking-linked-elsewhere",
    "رقم التتبع هذا مربوط بطلب آخر.",
    "That tracking number is already attached to another order.",
  ],
  [
    "bosta-invalid-tracking",
    "رقم تتبع Bosta أرقام فقط، مثل 5141234567.",
    "A Bosta tracking number is digits only, e.g. 5141234567.",
  ],
  [
    "bosta-parcel-exists",
    "Bosta عندها شحنة لهذا الطلب بالفعل، واتربطت به. لا تنشئ شحنة أخرى.",
    "Bosta already has a parcel for this order, and it is linked now. Don't make another one.",
  ],
  [
    "bosta-parcel-doubtful",
    "عند Bosta شحنة قد تكون لهذا الطلب. اربطها من صفحة الطلب، أو سجّل في «المشكلات» أنها ليست له.",
    "Bosta may have a parcel for this order. Link it on the order page, or record on Exceptions that it isn't this order's.",
  ],
  [
    "bosta-nothing-to-decide",
    "مفيش حاجة مش واضحة في الطلب ده. ابعته عادي.",
    "Nothing is unclear about this order. Send it as usual.",
  ],
  [
    "bosta-too-early",
    "قد تظهر الشحنة عند Bosta متأخرة. يمكنك القرار بعد 30 دقيقة من الإرسال.",
    "Bosta may still list the parcel. You can decide 30 minutes after it was sent.",
  ],
  [
    "settlement-import-blocked",
    "استيراد كشوف هذه الشركة متوقف حتى نتأكد من معنى أعمدة الكشف. لم يُحفظ شيء.",
    "Statement imports are off for this courier until the meaning of its columns is confirmed. Nothing was saved.",
  ],
  [
    "settlement-unreadable",
    "في الكشف مبالغ أو عملات غير مقروءة أو أكبر من المسموح ({count} صف، أرقام الصفوف: {rows}). لم يُحفظ شيء. صحّحها ثم استورد الملف مرة أخرى.",
    "Some amounts or currencies in the file can't be read or are too large ({count} rows; row numbers: {rows}). Nothing was saved. Correct them and import the file again.",
  ],
  [
    "settlement-repeats",
    "{count} سطر يحتاج قرارك ({tracking}): {identical} يكرر سطورًا سابقة، و{added} يضيف مبلغًا لطلب له تحصيل بالفعل، و{fees} يضيف رسومًا مسجلة للطلب من كشف سابق. لم يُحفظ شيء.",
    "{count} lines need your decision ({tracking}): {identical} repeat earlier lines, {added} add cash to an order that already has some, {fees} add a fee the order already has from an earlier statement. Nothing was saved.",
  ],
  ["variant-not-found", "المنتج غير موجود.", "Product variant not found."],
  [
    "work-locked",
    "{name} شغّال عليها دلوقتي، استنى لما يخلّص.",
    "{name} is working on this right now. Wait until they're done.",
  ],
];

export const dict = {
  ar: Object.fromEntries(entries.map(([code, ar]) => [`problem.${code}`, ar])),
  en: Object.fromEntries(
    entries.map(([code, , en]) => [`problem.${code}`, en]),
  ),
};
