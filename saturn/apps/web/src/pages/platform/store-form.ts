import { MIN_PASSWORD_LENGTH } from "../users/member-form";

export interface NewStoreValues {
  businessName: string;
  ownerName: string;
  email: string;
  password: string;
  shopDomain: string;
  webhookSecret: string;
  clientId: string;
  clientSecret: string;
}

export type NewStoreErrors = Partial<
  Record<keyof NewStoreValues, "required" | "invalid" | "tooShort">
>;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REQUIRED: Array<keyof NewStoreValues> = [
  "businessName",
  "shopDomain",
  "webhookSecret",
  "clientId",
  "clientSecret",
];

/** Field checks for "create store". The server enforces the same rules and asks Shopify. */
export function validateNewStore(values: NewStoreValues): NewStoreErrors {
  const errors: NewStoreErrors = {};
  for (const field of REQUIRED) {
    if (values[field].trim() === "") errors[field] = "required";
  }
  const email = values.email.trim();
  if (email === "") errors.email = "required";
  else if (!EMAIL.test(email)) errors.email = "invalid";
  if (values.password.length < MIN_PASSWORD_LENGTH) errors.password = "tooShort";
  return errors;
}
