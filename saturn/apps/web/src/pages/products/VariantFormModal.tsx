import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button, Input, Modal } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import { createVariant, updateVariant, type Variant } from "../../lib/api/products";
import { useT } from "../../lib/i18n";
import { formatMinorAsMajor, parseMajorToMinor } from "../../lib/money";
import { useBusinessCurrency } from "../../lib/money/business-currency";
import { parseImageUrls } from "./product-attributes";
import { useSavedToast } from "./ShopifyEditNotice";

const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

interface Pair {
  key: string;
  value: string;
}

function initialValues(variant: Variant | null) {
  return {
    sku: variant?.sku ?? "",
    barcode: variant?.barcode ?? "",
    price: variant?.priceMinor != null ? formatMinorAsMajor(variant.priceMinor) : "",
    compareAt:
      variant?.compareAtPriceMinor != null ? formatMinorAsMajor(variant.compareAtPriceMinor) : "",
    weight: variant?.weightGrams != null ? String(variant.weightGrams) : "",
    images: (variant?.images ?? []).join("\n"),
    pairs:
      variant && Object.keys(variant.attributes).length > 0
        ? Object.entries(variant.attributes).map(([key, value]) => ({ key, value }))
        : [{ key: "", value: "" }],
  };
}

/**
 * Adds a variant (`variant` null) or edits one: SKU, barcode, price,
 * compare-at price, weight, options and images. Saving pushes the product to
 * Shopify.
 */
export function VariantFormModal({
  productId,
  variant,
  open,
  onClose,
}: {
  productId: string;
  variant: Variant | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const showSaved = useSavedToast(productId);
  const queryClient = useQueryClient();
  const [values, setValues] = useState(() => initialValues(variant));
  // Prices are in the business currency. A variant still priced in another
  // one (from before) keeps it until its prices are entered again here.
  const business = useBusinessCurrency();
  const priceCurrency = variant?.currency ?? business;
  const otherCurrency = variant !== null && business !== null && variant.currency !== business;
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValues(initialValues(variant));
      setTouched(false);
      setServerError(null);
    }
  }, [open, variant]);

  const set = (key: "sku" | "barcode" | "price" | "compareAt" | "weight" | "images") =>
    (event: { target: { value: string } }) =>
      setValues((current) => ({ ...current, [key]: event.target.value }));
  const setPair = (index: number, change: Partial<Pair>) =>
    setValues((current) => ({
      ...current,
      pairs: current.pairs.map((pair, i) => (i === index ? { ...pair, ...change } : pair)),
    }));

  const sku = values.sku.trim();
  const skuError =
    sku === "" ? t("productForm.required") : !SKU_PATTERN.test(sku) ? t("variantForm.skuHint") : null;
  const money = (text: string) => {
    try {
      return { minor: parseMajorToMinor(text), error: null };
    } catch {
      return { minor: null, error: t("variantForm.priceInvalid") };
    }
  };
  const price = money(values.price);
  const compareAt = money(values.compareAt);
  const compareWarning =
    compareAt.minor !== null && price.minor !== null && compareAt.minor <= price.minor
      ? t("variantForm.compareAtLower")
      : null;
  const weightError = /^\d*$/.test(values.weight.trim()) ? null : t("variantForm.weightInvalid");
  const valid = !skuError && !price.error && !compareAt.error && !weightError;

  const mutation = useMutation({
    mutationFn: () => {
      const attributes: Record<string, string> = {};
      for (const pair of values.pairs) {
        const key = pair.key.trim();
        if (key !== "") attributes[key] = pair.value.trim();
      }
      const initial = initialValues(variant);
      const repriced = values.price !== initial.price || values.compareAt !== initial.compareAt;
      const body = {
        barcode: values.barcode.trim() === "" ? null : values.barcode.trim(),
        weightGrams: values.weight.trim() === "" ? null : Number(values.weight),
        priceMinor: price.minor,
        compareAtPriceMinor: compareAt.minor,
        // Only when the person entered new prices for a variant in another
        // currency: they are in the business currency (the server checks it).
        ...(otherCurrency && repriced && business ? { currency: business } : {}),
        attributes,
        images: parseImageUrls(values.images),
      };
      return variant
        ? updateVariant(variant.id, { ...(sku !== variant.sku ? { sku } : {}), ...body })
        : createVariant({ productId, sku, ...body });
    },
    onSuccess: async () => {
      await showSaved(variant ? t("variantForm.updated") : t("variantForm.created"));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["variants", productId] }),
        queryClient.invalidateQueries({ queryKey: ["product-sales", productId] }),
      ]);
      onClose();
    },
    onError: (error) =>
      setServerError(
        problemMessage(error, variant ? t("variantForm.updateFailed") : t("variantForm.createFailed")),
      ),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={variant ? t("variantForm.editTitle", { sku: variant.sku }) : t("variantForm.createTitle")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setTouched(true);
              if (valid) mutation.mutate();
            }}
          >
            {t("action.save")}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label={t("variantForm.sku")}
            value={values.sku}
            onChange={set("sku")}
            hint={variant ? t("variantForm.skuRenameHint") : t("variantForm.skuHint")}
            error={touched ? skuError : null}
            dir="ltr"
            className="font-mono"
            required
          />
          <Input label={t("variantForm.barcode")} value={values.barcode} onChange={set("barcode")} dir="ltr" />
          <Input
            label={t("variantForm.price")}
            value={values.price}
            onChange={set("price")}
            error={price.error}
            inputMode="decimal"
            dir="ltr"
          />
          <Input
            label={t("variantForm.compareAt")}
            value={values.compareAt}
            onChange={set("compareAt")}
            error={compareAt.error}
            hint={compareWarning ?? t("variantForm.compareAtHint")}
            inputMode="decimal"
            dir="ltr"
          />
          <Input
            label={t("variantForm.weight")}
            value={values.weight}
            onChange={set("weight")}
            error={weightError}
            inputMode="numeric"
            dir="ltr"
          />
          <div className="flex flex-col gap-1 text-body2 text-ink-800">
            <span>{t("variantForm.currency")}</span>
            <span className="flex h-11 items-center rounded-sm border border-ink-200 bg-ink-100 px-3 text-body1 text-ink-700" dir="ltr">
              {priceCurrency ?? "…"}
            </span>
          </div>
          {otherCurrency ? (
            <p role="note" className="sm:col-span-2 rounded-md border border-warning/40 bg-warning-light/40 px-3 py-2 text-body2 text-warning-dark">
              {t("variantForm.otherCurrency", { currency: variant.currency, business: business ?? "" })}
            </p>
          ) : null}
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="text-body2 font-semibold text-ink-800">{t("variantForm.attributes")}</legend>
          <p className="text-caption text-ink-600">{t("variantForm.attributesHint")}</p>
          {values.pairs.map((pair, index) => (
            <div key={index} className="flex items-end gap-2">
              <Input
                label={t("variantForm.attrKey")}
                hideLabel
                aria-label={`${t("variantForm.attrKey")} ${index + 1}`}
                placeholder={t("variantForm.attrKey")}
                value={pair.key}
                onChange={(event) => setPair(index, { key: event.target.value })}
              />
              <Input
                label={t("variantForm.attrValue")}
                hideLabel
                aria-label={`${t("variantForm.attrValue")} ${index + 1}`}
                placeholder={t("variantForm.attrValue")}
                value={pair.value}
                onChange={(event) => setPair(index, { value: event.target.value })}
              />
              <Button
                variant="ghost"
                size="sm"
                aria-label={t("variantForm.removePair")}
                onClick={() =>
                  setValues((current) => ({
                    ...current,
                    pairs: current.pairs.filter((_, i) => i !== index),
                  }))
                }
              >
                ✕
              </Button>
            </div>
          ))}
          <div>
            <Button
              variant="outlined"
              size="sm"
              onClick={() =>
                setValues((current) => ({ ...current, pairs: [...current.pairs, { key: "", value: "" }] }))
              }
            >
              {t("variantForm.addPair")}
            </Button>
          </div>
        </fieldset>
        <label className="flex flex-col gap-1 text-body2 text-ink-800">
          {t("variantForm.images")}
          <textarea
            value={values.images}
            onChange={set("images")}
            rows={3}
            dir="ltr"
            className="rounded-sm border border-ink-300 bg-surface px-3 py-2 text-body2 text-ink-900 focus:border-primary"
          />
          <span className="text-caption text-ink-600">{t("variantForm.imagesHint")}</span>
        </label>
        {serverError ? (
          <p role="alert" className="text-body2 text-alert">
            {serverError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
