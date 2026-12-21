export interface CustomerFormValues {
  phone: string;
  fullName: string;
  email: string;
}

export type CustomerFormErrors = Partial<
  Record<keyof CustomerFormValues, "required" | "invalid">
>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Same rule as the server's normalizePhone (packages/shared/src/phone.ts):
 * an Egyptian mobile (010/011/012/015 + 8 digits), local or with +20 / 0020,
 * Arabic-Indic digits allowed. The server stays authoritative.
 */
export function isEgyptianMobile(raw: string): boolean {
  const ascii = raw.trim().replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf));
  if (!/^\+?[\d\s().-]+$/.test(ascii)) return false;
  const digits = ascii.replace(/[\s().+-]/g, "");
  const local = digits.startsWith("0020") ? digits.slice(4) : digits.startsWith("20") ? digits.slice(2) : digits;
  return /^0?1[0125]\d{8}$/.test(local);
}

/** Field-level checks shown next to the inputs. The server stays authoritative. */
export function validateCustomerForm(
  values: CustomerFormValues,
): CustomerFormErrors {
  const errors: CustomerFormErrors = {};
  if (values.phone.trim() === "") {
    errors.phone = "required";
  } else if (!isEgyptianMobile(values.phone)) {
    errors.phone = "invalid";
  }
  const email = values.email.trim();
  if (email !== "" && !EMAIL_PATTERN.test(email)) {
    errors.email = "invalid";
  }
  return errors;
}

export function buildCustomerPayload(values: CustomerFormValues): {
  phone: string;
  fullName: string | null;
  email: string | null;
} {
  const fullName = values.fullName.trim();
  const email = values.email.trim();
  return {
    phone: values.phone.trim(),
    fullName: fullName === "" ? null : fullName,
    email: email === "" ? null : email,
  };
}
