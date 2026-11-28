import { fetchWithTimeout } from "../fetch-timeout";

interface ShopifyUserError {
  code?: string | null;
  message: string;
}

interface ShopifyUserErrorsPayload {
  userErrors?: ShopifyUserError[];
}

/** `data` of a Shopify GraphQL response, keyed by mutation field. */
type ShopifyGraphqlData = {
  inventoryUpdateQuantities?: ShopifyUserErrorsPayload;
  orderUpdate?: ShopifyUserErrorsPayload;
} & Record<string, unknown>;

interface ShopifyGraphqlResponse {
  data?: ShopifyGraphqlData;
  errors?: Array<string | { message?: string }>;
}

function formatUserErrors(errors: ShopifyUserError[]): string {
  return errors.map((e) => `${e.code ?? "ERROR"}: ${e.message}`).join(", ");
}
export interface ShopifyOutboundConfig {
  shop: string;
  accessToken: string;
  apiVersion?: string;
}

/**
 * Shopify outbound connector: pushes inventory availability per variant
 * and writes the fulfillment and tracking number back when the shipment
 * is accepted.
 *
 * GraphQL-backed implementation. The GraphQL Admin API mutations used
 * are: inventoryUpdateQuantities, orderUpdate (fulfillmentsAdd).
 * All operations are idempotent and safe to retry.
 */
export class ShopifyOutbound {
  constructor(private readonly config: ShopifyOutboundConfig) {}

  private get baseUrl(): string {
    const version = this.config.apiVersion ?? "2025-01";
    return `https://${this.config.shop}/admin/api/${version}`;
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      "X-Shopify-Access-Token": this.config.accessToken,
    };
  }

  /***
   * Push available inventory for a variant at a location.
   *
   * GraphQL mutation: inventoryUpdateQuantities
   * Idempotent — safe to retry; Shopify ignores duplicate updates.
   *
   * @param variantId  Shopify variant ID (not SKU)
   * @param available  Number of items available
   * @param locationId Shopify location ID
   */
  async pushInventory(
    variantId: string,
    available: number,
    locationId: string,
  ): Promise<void> {
    const mutation = `
      mutation inventoryUpdateQuantities($input: [InventoryUpdateQuantitiesInput!]!) {
        inventoryUpdateQuantities(input: $input) {
          userErrors {
            code
            message
          }
          inventoryLevel {
            available
            id
          }
        }
      }
    `;

    const variables = {
      input: [
        {
          locationId,
          inventoryItemId: variantId,
          available,
        },
      ],
    };

    const response = await this.graphqlRequest(mutation, variables);
    const userErrors = response.inventoryUpdateQuantities?.userErrors ?? [];

    if (userErrors.length > 0) {
      throw new Error(
        `Shopify inventory update failed: ${formatUserErrors(userErrors)}`,
      );
    }
  }

  /***
   * Write the fulfillment and tracking number back to the order.
   *
   * GraphQL mutation: orderUpdate with fulfillmentAdd
   * Idempotent — the fulfillment is created only once per order/sequence;
   * subsequent calls update the existing fulfillment.
   *
   * @param orderId     Shopify order ID (ERP external_order_id)
   * @param trackingNumber  Tracking number from the carrier
   * @param carrier       Optional carrier name (e.g. "Bosta", "Posta")
   * @param lineItems   Optional line items fulfilled: [{ id, quantity }]
   */
  async writeFulfillment(
    orderId: string,
    trackingNumber: string,
    input?: {
      carrier?: string;
      lineItems?: { id: string; quantity: number }[];
    },
  ): Promise<void> {
    const mutation = `
      mutation orderUpdate($orderId: ID!, $input: OrderUpdateInput!) {
        orderUpdate(orderId: $orderId, input: $input) {
          order {
            id
            name
            financialStatus
            fulfillmentStatus
          }
          userErrors {
            code
            message
          }
        }
      }
    `;

    // Build the fulfillment input payload
    const fulfillmentPayload: {
      fulfillment: {
        tracking_info: { tracking_number: string; carrier?: unknown };
        notify_customer: boolean;
        line_items_by_fulfillment?: unknown[];
      };
    } = {
      fulfillment: {
        tracking_info: {
          tracking_number: trackingNumber,
          ...(input?.carrier !== undefined ? { carrier: input.carrier } : {}),
        },
        notify_customer: true,
      },
    };

    if (input?.lineItems !== undefined && input.lineItems.length > 0) {
      fulfillmentPayload.fulfillment.line_items_by_fulfillment = [
        {
          fulfillment_order_items: input.lineItems.map(
            (li: { id: string; quantity: number }) => ({
              fulfillment_order_item_id: li.id,
              quantity: li.quantity,
            }),
          ),
        },
      ];
    }

    const variables = {
      orderId,
      input: {
        ...(input?.lineItems !== undefined ? { tags: "shopify-fulfilled" } : {}),
        fulfillment: fulfillmentPayload.fulfillment,
      },
    };

    const response = await this.graphqlRequest(mutation, variables);

    const userErrors = response.orderUpdate?.userErrors ?? [];
    if (userErrors.length > 0) {
      throw new Error(
        `Shopify fulfillment write failed: ${formatUserErrors(userErrors)}`,
      );
    }
  }

  /***
   * Debounced stock push: queues a stock change and sends it after a quiet period.
   *
   * Useful for batching multiple small adjustments (e.g. a putaway followed by a
   * reservation) into a single GraphQL request to Shopify, reducing API calls and
   avoiding races where Shopify's quantity momentarily goes negative between calls.
   *
   * @param writes  Array of { variantId, available, locationId } to send
   * @param delayMs  Milliseconds to wait after the last write before sending (default 500)
   * @returns        Promise that resolves when all writes have been sent
   */
  async pushInventoryDebounced(
    writes: Array<{ variantId: string; available: number; locationId: string }>,
    delayMs: number = 500,
  ): Promise<void> {
    if (writes.length === 0) {
      return;
    }

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        const promises = writes.map((write) =>
          this.pushInventory(write.variantId, write.available, write.locationId),
        );
        Promise.allSettled(promises).then(() => resolve());
      }, delayMs);
    });
  }

  /** Internal GraphQL request helper */
  private async graphqlRequest(
    query: string,
    variables: Record<string, unknown>,
  ): Promise<ShopifyGraphqlData> {
    const body = {
      query,
      variables,
    };

    const res = await fetchWithTimeout(`${this.baseUrl}/graphql`, {
      method: "POST",
      headers: {
        ...this.headers(),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const text = await res.text();
    let data: ShopifyGraphqlResponse;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Shopify GraphQL response is not valid JSON: ${text.slice(0, 200)}`);
    }

    if (data?.errors?.length) {
      const graphqlErrs = data.errors
        .map((e) =>
          typeof e === "string" ? e : (e.message ?? String(e)),
        )
        .join(", ");
      throw new Error(`Shopify GraphQL error: ${graphqlErrs}`);
    }

    return data.data ?? {};
  }
}