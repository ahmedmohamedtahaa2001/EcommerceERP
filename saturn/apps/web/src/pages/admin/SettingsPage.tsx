"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  Button,
  Card,
  Input,
  PageHeader,
  Skeleton,
  useToast,
} from "../../components/ui";
import { problemMessage } from "../..//lib/api/problem-message";
import { getCompany, updateCompany } from "../../lib/api/company";
import { useLocale, useT } from "../../lib/i18n";
import {
  changedFields,
  COUNTRIES,
  CURRENCIES,
  TIMEZONES,
  type CompanyProfile,
} from "./company-form";

export function SettingsPage() {
  const t = useT();
  const { locale } = useLocale();
  const regionNames = new Intl.DisplayNames([locale], { type: "region" });
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["company"], queryFn: getCompany });
  const [draft, setDraft] = useState<CompanyProfile | null>(null);

  useEffect(() => {
    if (query.data && draft === null) {
      const { slug: _slug, storeCurrency: _store, ...profile } = query.data;
      setDraft(profile);
    }
  }, [query.data, draft]);

  const mutation = useMutation({
    mutationFn: (patch: Partial<CompanyProfile>) => updateCompany(patch),
    onSuccess: async (saved) => {
      const { slug: _slug, storeCurrency: _store, ...profile } = saved;
      setDraft(profile);
      toast.showToast("success", t("company.saved"));
      await queryClient.invalidateQueries({ queryKey: ["company"] });
    },
    onError: (error) => {
      toast.showToast("error", problemMessage(error, t("company.saveFailed")));
    },
  });

  if (query.isLoading || draft === null || query.data === undefined) {
    return (
      <Card className="p-6">
        <Skeleton className="h-64" />
      </Card>
    );
  }
  const saved = query.data;
  const savedProfile: CompanyProfile = {
    name: saved.name,
    timezone: saved.timezone,
    defaultCurrency: saved.defaultCurrency,
    countryCode: saved.countryCode,
    allowNegativeStock: saved.allowNegativeStock,
  };
  const patch = changedFields(savedProfile, draft);
  const dirty = Object.keys(patch).length > 0;

  return (
    <div className="flex w-full max-w-4xl flex-col gap-6">
      <PageHeader title={t("company.title")} description={t("company.description")} />
      <Card className="overflow-hidden">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (dirty) mutation.mutate(patch);
          }}
        >
          <div className="grid grid-cols-1 gap-x-6 gap-y-5 p-6 sm:grid-cols-2">
            <Input
              label={t("company.name")}
              value={draft.name}
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
              required
              placeholder={t("company.namePlaceholder")}
            />

            <label className="flex flex-col gap-1 text-body2 font-semibold text-ink-800">
              {t("company.timezone")}
              <select
                value={draft.timezone}
                onChange={(event) =>
                  setDraft({ ...draft, timezone: event.target.value })
                }
                className="h-10 rounded-md border border-ink-300 bg-surface px-3 text-body2 font-normal text-ink-900 shadow-xs outline-none hover:border-ink-400 focus:border-primary focus:ring-4 focus:ring-primary/15"
                aria-label={t("company.timezoneAria")}
              >
                <option value="" disabled>
                  {t("company.selectTimezone")}
                </option>
                {TIMEZONES.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1 text-body2 font-semibold text-ink-800">
              {t("company.defaultCurrency")}
              <select
                value={draft.defaultCurrency}
                disabled={saved.storeCurrency !== null}
                onChange={(event) =>
                  setDraft({ ...draft, defaultCurrency: event.target.value })
                }
                className="h-10 rounded-md border border-ink-300 bg-surface px-3 text-body2 font-normal text-ink-900 shadow-xs outline-none hover:border-ink-400 focus:border-primary focus:ring-4 focus:ring-primary/15"
                aria-label={t("company.currencyAria")}
              >
                <option value="" disabled>
                  {t("company.selectCurrency")}
                </option>
                {[...new Set([...CURRENCIES, draft.defaultCurrency])].map((currency) => (
                  <option key={currency} value={currency}>
                    {currency}
                  </option>
                ))}
              </select>
              {saved.storeCurrency !== null ? (
                <span className="text-caption font-normal text-ink-600">
                  {saved.storeCurrency === saved.defaultCurrency
                    ? t("company.currencyFollowsStore", { currency: saved.storeCurrency })
                    : t("company.currencyStoreMismatch", {
                        currency: saved.defaultCurrency,
                        store: saved.storeCurrency,
                      })}
                </span>
              ) : null}
            </label>

            <label className="flex flex-col gap-1 text-body2 font-semibold text-ink-800">
              {t("company.country")}
              <select
                value={draft.countryCode}
                onChange={(event) =>
                  setDraft({ ...draft, countryCode: event.target.value })
                }
                className="h-10 rounded-md border border-ink-300 bg-surface px-3 text-body2 font-normal text-ink-900 shadow-xs outline-none hover:border-ink-400 focus:border-primary focus:ring-4 focus:ring-primary/15"
                aria-label={t("company.countryAria")}
              >
                <option value="" disabled>
                  {t("company.selectCountry")}
                </option>
                {COUNTRIES.map((code) => (
                  <option key={code} value={code}>
                    {regionNames.of(code) ?? code}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-body2 font-semibold text-ink-800">
              {t("company.allowNegativeStock")}
              <select
                value={String(draft.allowNegativeStock)}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    allowNegativeStock:
                      event.target.value === "true",
                  })
                }
                className="h-10 rounded-md border border-ink-300 bg-surface px-3 text-body2 font-normal text-ink-900 shadow-xs outline-none hover:border-ink-400 focus:border-primary focus:ring-4 focus:ring-primary/15"
                aria-label={t("company.negativeStockAria")}
              >
                <option value="true">
                  {t("company.yes")}
                </option>
                <option value="false">
                  {t("company.no")}
                </option>
              </select>
            </label>

          </div>

          {mutation.isError ? (
            <div role="alert" className="mx-6 mb-4 rounded-md bg-alert-light/50 p-3 text-body2 font-semibold text-alert-dark">
              {problemMessage(mutation.error, t("company.saveFailed"))}
            </div>
          ) : null}
          <div className="flex items-center justify-end gap-3 border-t border-ink-200 bg-ink-100/50 px-6 py-3">
            {dirty ? <span className="text-caption text-ink-600">{t("company.unsaved")}</span> : null}
            <Button
              type="button"
              variant="ghost"
              disabled={!dirty}
              onClick={() => setDraft(savedProfile)}
            >
              {t("action.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!dirty}
              loading={mutation.isPending}
              aria-label={t("company.saveButtonAria")}
            >
              {t("company.save")}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}