import { formatPhone } from "../lib/format";

/** The server hides digits from people who may not see them; such a number can't be called. */
export const isHiddenPhone = (phone: string): boolean => phone.includes("•");

export function PhoneLink({ phone, className = "" }: { phone: string; className?: string }) {
  return isHiddenPhone(phone)
    ? <bdi dir="ltr" className={`font-mono text-ink-700 ${className}`}>{phone}</bdi>
    : <a className={`font-mono text-primary hover:underline ${className}`} dir="ltr" href={`tel:${phone}`}>{formatPhone(phone)}</a>;
}
