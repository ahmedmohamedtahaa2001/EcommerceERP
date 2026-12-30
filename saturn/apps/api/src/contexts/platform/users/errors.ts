import { DomainError } from "@saturn/shared";

export class UserAdminError extends DomainError {
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(code, message);
    this.statusCode = statusCode;
  }
}

export class UserValidationError extends UserAdminError {
  constructor(message: string) {
    super("invalid-request", message, 422);
  }
}

export class MemberNotFoundError extends UserAdminError {
  constructor() {
    super("member-not-found", "Team member not found.", 404);
  }
}

export class EmailAlreadyRegisteredError extends UserAdminError {
  constructor() {
    super(
      "email-taken",
      "An account already exists for this email. Accounts cannot yet be shared between businesses.",
      409,
    );
  }
}

export class SelfChangeError extends UserAdminError {
  constructor() {
    super(
      "self-change-not-allowed",
      "You cannot change your own role or deactivate yourself.",
      422,
    );
  }
}

export class LastOwnerError extends UserAdminError {
  constructor() {
    super("last-owner", "A business must keep at least one active owner.", 422);
  }
}

/** Only an owner may hand out the owner role or change an owner's access. */
export class OwnerOnlyError extends UserAdminError {
  constructor() {
    super("owner-only", "Only an owner can grant the owner role or change an owner's access.", 403);
  }
}

export class SelfRemoveError extends UserAdminError {
  constructor() {
    super("self-remove-not-allowed", "You cannot remove yourself from the business.", 422);
  }
}

/** A member manages only roles whose every permission they hold themselves. */
export class RoleAboveYouError extends UserAdminError {
  constructor() {
    super(
      "role-above-you",
      "You can only manage members whose role you fully cover.",
      403,
    );
  }
}

/** The role exists but can't be given now, or not by this person. */
export class RoleNotOfferedError extends UserAdminError {}
