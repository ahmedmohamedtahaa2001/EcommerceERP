import { DomainError } from "@saturn/shared";

export class CompanyValidationError extends DomainError {
  readonly statusCode = 422;

  constructor(message: string) {
    super("invalid-request", message);
  }
}

/** The business currency follows the linked Shopify store; it can't be set apart from it. */
export class CurrencyFollowsStoreError extends DomainError {
  readonly statusCode = 422;

  constructor(storeCurrency: string) {
    super(
      "currency-follows-store",
      `The business currency follows the linked Shopify store, which sells in ${storeCurrency}. Change the store's currency in Shopify, then ask the platform admin to save the store link again.`,
    );
  }
}
