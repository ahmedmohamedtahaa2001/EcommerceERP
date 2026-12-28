import { DomainError } from "@saturn/shared";

export class StockError extends DomainError {
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(code, message);
    this.statusCode = statusCode;
  }
}

export class StockValidationError extends StockError {
  constructor(message: string) {
    super("invalid-request", message, 422);
  }
}

/** The variant or location referenced by a movement doesn't exist in this tenant. */
export class StockReferenceNotFoundError extends StockError {
  constructor() {
    super(
      "stock-reference-not-found",
      "The variant or location for this movement was not found.",
      404,
    );
  }
}

/** A person's removal would leave less than nothing in a stock bucket. */
export class NegativeStockError extends StockError {
  constructor(current: number, requested: number) {
    super(
      "negative-stock",
      `Only ${Math.max(0, current)} recorded at this location, so ${requested} cannot be removed. Nothing was changed.`,
      409,
    );
  }
}

export class InsufficientStockError extends StockError {
  constructor(available: number, requested: number) {
    super(
      "insufficient-stock",
      `Insufficient stock at the source location. Available: ${available}, requested: ${requested}.`,
      409,
    );
  }
}
