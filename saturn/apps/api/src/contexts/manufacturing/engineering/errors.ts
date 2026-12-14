import { DomainError } from "@saturn/shared";

/** The part of a Zod schema this module uses (zod itself is a dependency of @saturn/contracts). */
export interface InputSchema<T> {
  safeParse(value: unknown):
    | { success: true; data: T }
    | { success: false; error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] } };
}

/** Every manufacturing error carries its HTTP status and short values a screen can translate. */
export class ManufacturingError extends DomainError {
  readonly statusCode: number;
  readonly problemParams?: Record<string, string>;

  constructor(code: string, message: string, statusCode: number, params?: Record<string, string>) {
    super(code, message);
    this.statusCode = statusCode;
    if (params) this.problemParams = params;
  }
}

export class ManufacturingValidationError extends ManufacturingError {
  constructor(message: string, params?: Record<string, string>) {
    super("mfg-invalid-request", message, 422, params);
  }
}

export class ManufacturingNotFoundError extends ManufacturingError {
  constructor(what: string) {
    super("mfg-not-found", `${what} not found.`, 404, { what });
  }
}

/** The request conflicts with the current state (wrong status, too many pieces…). */
export class ManufacturingConflictError extends ManufacturingError {
  constructor(code: string, message: string, params?: Record<string, string>) {
    super(code, message, 409, params);
  }
}

/** Parses a request body with a contract schema; a bad body is a 422 naming the fields. */
export function parseInput<T>(schema: InputSchema<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ManufacturingValidationError(
      parsed.error.issues.map((i) => `${i.path.map(String).join(".") || "(body)"}: ${i.message}`).join("; "),
    );
  }
  return parsed.data;
}

/** Postgres unique violation (a code already used). */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string }).code === "23505";
}

/** Postgres foreign key violation (an id that doesn't exist in this business). */
export function isForeignKeyViolation(error: unknown): boolean {
  return (error as { code?: string }).code === "23503";
}
