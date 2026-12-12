import type { FastifyInstance } from "fastify";

import type { Pool } from "pg";

export function registerTrackingRoutes(
  app: FastifyInstance,
  options: { pool: Pool },
): void {
  const { pool } = options;

  app.get("/v1/track", async (request, reply) => {
    const q = request.query as { order?: unknown; phone?: unknown };
    const orderRef = typeof q.order === "string" ? q.order.trim() : "";
    const phone = typeof q.phone === "string" ? q.phone : "";
    if (!orderRef || !phone) {
      reply.status(404);
      return { error: "not found" };
    }

    // Normalize phone loosely: strip non-digits, ensure +20.
    const digits = phone.replace(/\D/g, "");
    const normalized = digits.startsWith("20")
      ? `+${digits}`
      : `+20${digits.replace(/^0/, "")}`;

    if (orderRef.length > 64 || digits.length < 8 || digits.length > 15) {
      reply.status(404);
      return { error: "not found" };
    }

    // Public page: an unscoped lookup, but only an order whose number AND
    // customer phone both match is ever returned. Several businesses can
    // use the same order number, so both go into the query.
    const r = await pool.query<{ status: string; order_number: string }>(
      `select o.status, o.order_number
         from orders o join customers c on c.id = o.customer_id
        where (o.order_number = any($1::text[]) or o.previous_order_number = any($1::text[]))
          and c.phone = $2
        order by o.created_at desc
        limit 1`,
      // "1002" and "#1002" both find Shopify's order #1002.
      [[orderRef, orderRef.startsWith("#") ? orderRef.slice(1) : `#${orderRef}`], normalized],
    );
    const row = r.rows[0];
    if (!row) {
      reply.status(404);
      return { error: "not found" };
    }
    return { orderNumber: row.order_number, status: row.status };
  });
}
