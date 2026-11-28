import { DomainError } from "@saturn/shared";

export class BulkValidationError extends DomainError {
  readonly statusCode = 422;

  constructor(message: string) {
    super("invalid-request", message);
  }
}
