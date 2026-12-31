import { z } from "zod";

/** `GET/PUT /v1/finance/deposits`: whether a deposit paid in the shop comes off what the courier collects. Off by default. */
export const depositSettingSchema = z.object({ enabled: z.boolean() }).strict();
export type DepositSetting = z.infer<typeof depositSettingSchema>;

/** The answer to a change. */
export const depositSwitchResponseSchema = depositSettingSchema.extend({
  /** Waiting orders whose amount to collect changed at once. */
  ordersChanged: z.number().int(),
  /** Paid orders whose figures are asked of Shopify with the next sync. */
  ordersToRead: z.number().int(),
});
export type DepositSwitchResponse = z.infer<typeof depositSwitchResponseSchema>;
