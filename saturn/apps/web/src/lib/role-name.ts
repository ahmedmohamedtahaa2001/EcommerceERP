import { translate, useLocale } from "./i18n";

export interface NamedRole { role: string; nameAr?: string | undefined; nameEn?: string | undefined; system?: boolean | undefined }

/** SATURN's own roles have their wording here; a custom role carries the names its owner wrote. */
export function useRoleName(): (role: NamedRole) => string {
  const { locale } = useLocale();
  return ({ role, nameAr, nameEn }) =>
    (role.startsWith("custom_") ? (locale === "ar" ? nameAr : nameEn) : undefined) ?? translate(locale, `role.${role}`);
}
