import { z } from "zod";

export const orderLineInputSchema = z.object({
  sku: z.string().min(1),
  quantity: z.number().int().positive(),
  /** Price at the moment of the order, independent of the catalog's
   * current price — the catalog doesn't model price yet, and even once it
   * does, an order must keep the price it was actually placed at. */
  unitPriceMinor: z.number().int().nonnegative(),
  currency: z.string().length(3).default("EGP"),
});

export const createOrderAddressSchema = z.object({
  line1: z.string().min(1),
  line2: z.string().optional(),
  city: z.string().optional(),
  /** Free text as the customer/channel wrote it; resolved against
   * `resolveGovernorate` server-side. */
  governorate: z.string().min(1),
});

export const createOrderCustomerSchema = z.object({
  phone: z.string().min(1),
  fullName: z.string().optional(),
  email: z.string().email().optional(),
});

export const createOrderPaymentSchema = z.object({
  method: z.enum(["cod", "prepaid"]),
});

export const createOrderRequestSchema = z.object({
  customer: createOrderCustomerSchema,
  address: createOrderAddressSchema,
  lines: z.array(orderLineInputSchema).min(1),
  payment: createOrderPaymentSchema,
  channel: z.string().optional(),
  externalOrderId: z.string().optional(),
  /** The order's own number on its channel (Shopify "#1001"). Used as the
   * SATURN order number when no other order of the business has it. */
  channelOrderNumber: z.string().trim().min(1).max(40).optional(),
  /** When the customer placed the order on its channel (ISO 8601); the
   * order is dated then instead of when SATURN received it. */
  placedAt: z.string().datetime({ offset: true }).optional(),
  /** The order's money as its channel computed it (discounts, shipping,
   * tax, refunds). Without it the total is the sum of the lines. */
  amounts: z
    .object({
      subtotalMinor: z.number().int().nonnegative(),
      discountMinor: z.number().int().nonnegative(),
      shippingMinor: z.number().int().nonnegative(),
      taxMinor: z.number().int().nonnegative(),
      totalMinor: z.number().int().nonnegative(),
    })
    .optional(),
});

export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;
export type OrderLineInput = z.infer<typeof orderLineInputSchema>;
