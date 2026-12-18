"use client";

import { useState } from "react";
import { useSearchParams } from "react-router-dom";

import { useT } from "../../lib/i18n";


/** What a customer should read for each internal order status (Arabic · English). */
const CUSTOMER_STATUS: Record<string, [ar: string, en: string]> = {
  pending: ["تم استلام طلبك", "Order received"],
  validated: ["تم تأكيد طلبك", "Order confirmed"],
  confirmed: ["تم تأكيد طلبك", "Order confirmed"],
  allocated: ["جارٍ تجهيز طلبك", "Being prepared"],
  on_hold: [
    "طلبك قيد المراجعة، وسنتواصل معك قريبًا",
    "Under review — we'll contact you soon",
  ],
  picking: ["جارٍ تجهيز طلبك", "Being prepared"],
  label_created: ["جاهز للتسليم لشركة الشحن", "Ready for the courier"],
  carrier_accepted: ["طلبك في الطريق إليك", "On the way"],
  shipped: ["طلبك في الطريق إليك", "On the way"],
  out_for_delivery: ["طلبك خرج للتسليم اليوم", "Out for delivery"],
  delivered: ["تم التسليم", "Delivered"],
  closed: ["تم التسليم", "Delivered"],
  returned_to_sender: ["تم إرجاع الطلب", "Returned"],
  cancelled: ["تم إلغاء الطلب", "Cancelled"],
  returned: ["تم إرجاع الطلب", "Returned"],
};

export function customerStatus(status: string): string {
  const [ar, en] = CUSTOMER_STATUS[status] ?? [
    "جارٍ معالجة طلبك",
    "Processing",
  ];
  return `${ar} · ${en}`;
}

/**
 * Public order tracking (roadmap P1-S5-T06). No authentication: the order
 * number and the customer's phone are both required, and a wrong phone
 * returns the same "not found" as an unknown order.
 */
export function TrackPage() {
  const [params] = useSearchParams();
  const [order, setOrder] = useState(params.get("order") ?? "");
  const [phone, setPhone] = useState(params.get("phone") ?? "");
  const [result, setResult] = useState<{
    orderNumber: string;
    status: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      // Validate inputs
      if (!order.trim()) {
        setError(
          t("tracking.error.orderRequired"),
        );
        return;
      }
      if (!phone.trim()) {
        setError(
          t("tracking.error.phoneRequired"),
        );
        return;
      }

      const query = new URLSearchParams({
        order: order.trim(),
        phone: phone.trim(),
      });
      const response = await fetch(`/v1/track?${query.toString()}`);
      if (response.status === 429) {
        setError(
          t("tracking.error.tooManyAttempts"),
        );
        return;
      }
      if (!response.ok) {
        setError(
          t("tracking.error.notFound"),
        );
        return;
      }
      setResult(
        (await response.json()) as { orderNumber: string; status: string },
      );
    } catch {
      setError(
        t("tracking.error.connectionFailed"),
      );
    } finally {
      setLoading(false);
    }
  };

  const t = useT();

  return (
    <main
      className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-[--bg] px-4 py-10"
    >
      <div className="flex flex-col items-center gap-3">
        <svg
          width="40"
          height="40"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          className="mx-auto mb-3"
        >
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
          <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          <circle cx="12" cy="19" r="10" />
        </svg>
        <h1 className="text-h2 font-extrabold text-ink-900">{t("tracking.title")}</h1>
        <p className="text-body1 text-ink-600">{t("tracking.subtitle")}</p>
      </div>

      <form
        onSubmit={(event) => void submit(event)}
        className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-ink-200 bg-surface p-6 shadow-sm"
        aria-label={t("tracking.formAria")}
      >
        <label className="flex flex-col gap-2 text-body2 font-semibold text-ink-700">
          {t("tracking.orderNumberLabel")}
          <input
            type="text"
            value={order}
            onChange={(event) => setOrder(event.target.value)}
            placeholder={t("tracking.orderNumberPlaceholder")}
            className="rounded border border-ink-300 px-3 py-2 text-body1 font-normal"
            aria-label={t("tracking.orderNumberAria")}
            required
          />
        </label>

        <label className="flex flex-col gap-2 text-body2 font-semibold text-ink-700">
          {t("tracking.phoneLabel")}
          <input
            type="tel"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder={t("tracking.phonePlaceholder")}
            className="rounded border border-ink-300 px-3 py-2 text-body1 font-normal"
            aria-label={t("tracking.phoneAria")}
            required
          />
        </label>

        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-primary px-4 py-2 font-bold text-on-accent disabled:opacity-60"
          aria-label={loading ? t("tracking.tracking") : t("tracking.submit")}
        >
          {loading ? "…" : t("tracking.submit")}
        </button>
      </form>

      {/* Result section */}
      {result && (
        <div
          className="w-full max-w-md rounded-xl border border-ink-200 bg-surface p-6"
          aria-labelledby="trackResultTitle"
        >
          <p className="text-caption uppercase text-ink-500" id="trackResultTitle">
            {t("tracking.result.order")}
          </p>
          <p className="text-h3 font-extrabold text-ink-900">
            {result.orderNumber}
          </p>
          <p className="mt-2 text-body1 text-ink-700">
            الحالة · Status: {customerStatus(result.status)}
          </p>
        </div>
      )}

      {/* Error section */}
      {error && (
        <p
          role="alert"
          className="w-full max-w-md rounded-lg bg-alert-light px-4 py-3 text-body2 font-semibold text-alert"
          aria-live="polite"
        >
          {error}
        </p>
      )}
    </main>
  );
}