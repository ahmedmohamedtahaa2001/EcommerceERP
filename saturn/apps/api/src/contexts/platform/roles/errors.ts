import { DomainError } from "@saturn/shared";

export class RoleError extends DomainError {
  constructor(code: string, message: string, readonly statusCode: number, readonly params?: Record<string, string>) {
    super(code, message);
  }
}
