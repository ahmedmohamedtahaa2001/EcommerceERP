import type { FlowGraph, FlowNode } from "@saturn/contracts";

/** Ready-made flows. Each opens as a draft to read, change and publish. */
export const TEMPLATE_KEYS = ["confirm", "address", "shipped", "out_for_delivery", "failed_delivery", "refuser", "released", "delivered", "upsell"] as const;
export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

const node = (id: string, kind: FlowNode["kind"], config: FlowNode["config"] = {}): FlowNode => ({ id, kind, config });
const flow = (nodes: FlowNode[], edges: [from: string, exit: string, to: string][]): FlowGraph => ({ nodes, edges: edges.map(([from, exit, to]) => ({ from, exit, to })) });

export function templateFlow(key: TemplateKey, lang: "ar" | "en"): FlowGraph {
  const say = (ar: string, en: string) => (lang === "ar" ? ar : en);
  switch (key) {
    case "confirm":
      return flow([
        node("t", "trigger", { type: "order_status", is: "validated", oncePerOrder: true }),
        node("ask", "ask", {
          question: "choices", minutes: 240,
          text: say("أهلاً {first_name}، طلبك {order} من {store} بقيمة {amount} جاهز. نأكده؟", "Hi {first_name}, your order {order} from {store} for {amount} is ready. Shall we confirm it?"),
          choices: [
            { id: "c1", title: say("تأكيد الطلب", "Confirm"), means: "confirm" },
            { id: "c2", title: say("إلغاء الطلب", "Cancel"), means: "cancel" },
            { id: "c3", title: say("كلموني يوم تاني", "Another day"), means: "nothing" },
          ],
        }),
        node("thanks", "message", { text: say("تمام، طلبك {order} اتأكد وهنجهزه. شكراً ليك!", "Great, your order {order} is confirmed. Thank you!") }),
        node("why", "ask", { question: "cancel_reason", minutes: 240, text: say("الطلب {order} اتلغى. ممكن تقولنا السبب؟", "Order {order} is cancelled. May we ask why?") }),
        node("day", "ask", { question: "call_day", minutes: 240, text: say("تحب نكلمك يوم إيه؟", "Which day should we call you?") }),
        node("call", "assign"),
      ], [["t", "next", "ask"], ["ask", "c1", "thanks"], ["ask", "c2", "why"], ["ask", "c3", "day"], ["ask", "no_response", "call"], ["ask", "not_updated", "call"], ["ask", "failed", "call"]]);
    case "address":
      return flow([
        node("t", "trigger", { type: "order_created", oncePerOrder: true }),
        node("check", "check_address"),
        node("ask", "ask", { question: "address", minutes: 720, text: say("أهلاً {first_name}، عشان نوصّل طلبك {order} محتاجين العنوان بالتفصيل: المحافظة، المنطقة، الشارع، رقم العمارة والدور.", "Hi {first_name}, to deliver order {order} we need the full address: governorate, area, street, building and floor.") }),
        node("issue", "issue", { title: say("العنوان ناقص والعميل ما ردش", "The address is incomplete and the customer didn't answer"), hours: 24 }),
      ], [["t", "next", "check"], ["check", "incomplete", "ask"], ["ask", "no_response", "issue"], ["ask", "failed", "issue"]]);
    case "shipped":
      return flow([
        node("t", "trigger", { type: "order_status", is: "shipped", oncePerOrder: true }),
        node("m", "message", { text: say("طلبك {order} خرج للشحن مع {courier}. رقم التتبع: {tracking}", "Your order {order} is on its way with {courier}. Tracking number: {tracking}") }),
      ], [["t", "next", "m"]]);
    case "out_for_delivery":
      return flow([
        node("t", "trigger", { type: "order_status", is: "out_for_delivery", oncePerOrder: true }),
        node("c", "check", { match: "all", rules: [{ field: "payment", op: "eq", value: "cod" }] }),
        node("cash", "message", { text: say("طلبك {order} مع المندوب النهارده. جهّز {amount} من فضلك.", "Your order {order} is out for delivery today. Please have {amount} ready.") }),
        node("paid", "message", { text: say("طلبك {order} مع المندوب النهارده.", "Your order {order} is out for delivery today.") }),
      ], [["t", "next", "c"], ["c", "yes", "cash"], ["c", "no", "paid"]]);
    case "failed_delivery":
      return flow([
        node("t", "trigger", { type: "shipment_status", is: "delivery_exception", oncePerOrder: false }),
        node("ask", "ask", {
          question: "choices", minutes: 360,
          text: say("المندوب ما قدرش يسلمك طلبك {order} النهارده. تحب نعمل إيه؟", "The courier couldn't deliver your order {order} today. What would you like us to do?"),
          choices: [{ id: "c1", title: say("وصّلوه تاني", "Deliver it again"), means: "nothing" }, { id: "c2", title: say("مش عايزه", "I don't want it"), means: "nothing" }],
        }),
        node("again", "issue", { title: say("العميل عايز الطلب يتوصل تاني", "The customer wants another delivery"), hours: 6 }),
        node("no", "issue", { title: say("العميل مش عايز الطلب", "The customer doesn't want the order"), hours: 6 }),
        node("call", "issue", { title: say("محاولة توصيل فشلت والعميل ما ردش", "A delivery failed and the customer didn't answer"), hours: 12 }),
      ], [["t", "next", "ask"], ["ask", "c1", "again"], ["ask", "c2", "no"], ["ask", "no_response", "call"], ["ask", "failed", "call"]]);
    case "refuser":
      return flow([
        node("t", "trigger", { type: "order_created", oncePerOrder: true }),
        node("c", "check", { match: "all", rules: [{ field: "customer_refused", op: "gte", value: "2" }, { field: "customer_refused_percent", op: "gte", value: "50" }] }),
        node("i", "issue", { title: say("العميل ده بيرفض الاستلام كتير", "This customer often refuses delivery"), hours: 12 }),
        node("n", "notify_team", { text: say("راجعوا الطلب {order}: العميل {name} رفض طلبات قبل كده.", "Check order {order}: {name} has refused orders before.") }),
      ], [["t", "next", "c"], ["c", "yes", "i"], ["i", "next", "n"]]);
    case "released":
      return flow([
        node("t", "trigger", { type: "call_released", oncePerOrder: false }),
        node("w", "wait", { minutes: 15 }),
        node("c", "check", { match: "all", rules: [{ field: "assigned", op: "eq", value: "no" }] }),
        node("a", "assign"),
      ], [["t", "next", "w"], ["w", "next", "c"], ["c", "yes", "a"]]);
    case "delivered":
      return flow([
        node("t", "trigger", { type: "order_status", is: "delivered", oncePerOrder: true }),
        node("w", "wait", { minutes: 1440 }),
        node("m", "message", { text: say("أهلاً {first_name}، يارب طلبك {order} يكون عجبك. لو فيه أي حاجة رد علينا هنا.", "Hi {first_name}, we hope you like your order {order}. If anything is wrong, just reply here.") }),
      ], [["t", "next", "w"], ["w", "next", "m"]]);
    case "upsell":
      return flow([
        node("t", "trigger", { type: "order_status", is: "confirmed", oncePerOrder: true }),
        node("u", "upsell", { minutes: 120 }),
        node("m", "message", { text: say("تمام! زميلنا هيضيفه لطلبك {order} ويأكد معاك.", "Great! A colleague will add it to order {order} and confirm with you.") }),
      ], [["t", "next", "u"], ["u", "accepted", "m"]]);
  }
}

/** The settings a new step starts with. */
export function newConfig(kind: FlowNode["kind"], lang: "ar" | "en"): FlowNode["config"] {
  const say = (ar: string, en: string) => (lang === "ar" ? ar : en);
  switch (kind) {
    case "message": return { text: "" };
    case "ask": return { question: "choices", text: "", minutes: 240, choices: [{ id: "c1", title: say("أيوه", "Yes"), means: "nothing" }, { id: "c2", title: say("لأ", "No"), means: "nothing" }] };
    case "upsell": return { minutes: 120 };
    case "notify_team": return { text: "" };
    case "set_status": return { to: "on_hold" };
    case "tag": return { add: [], remove: [] };
    case "issue": return { title: "", hours: 24 };
    case "check": return { match: "all", rules: [{ field: "payment", op: "eq", value: "cod" }] };
    case "wait": return { minutes: 60 };
    default: return {};
  }
}
