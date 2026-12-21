import { z } from "zod";

export const orderLineInputSchema = z.object({
  sku: z.string().min(1),
  quantity: z.number().int().positive(),
  /** Optional for orders made in SATURN (`POST /v1/orders`): the server takes
   * the price and currency from the catalog, and refuses (422) a value that
   * differs. Orders imported from a sales channel keep the price they were
   * sold at. An order is always in one currency; nothing is converted. */
  unitPriceMinor: z.number().int().nonnegative().optional(),
  currency: z.string().length(3).optional(),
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
  /** The order's money. Imported orders: as the channel computed it
   * (discounts, shipping, tax, refunds). Orders made in SATURN: only
   * `discountMinor` and `shippingMinor` are given; the server computes the
   * subtotal and total from the catalog (a different one is refused).
   * Without it the total is the sum of the lines. */
  amounts: z
    .object({
      subtotalMinor: z.number().int().nonnegative().optional(),
      discountMinor: z.number().int().nonnegative().optional(),
      shippingMinor: z.number().int().nonnegative().optional(),
      taxMinor: z.number().int().nonnegative().optional(),
      totalMinor: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export type CreateOrderRequest = z.infer<typeof createOrderRequestSchema>;
export type OrderLineInput = z.infer<typeof orderLineInputSchema>;
