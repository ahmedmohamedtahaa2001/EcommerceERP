import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  deleteProduct,
  deleteVariant,
  getProduct,
  listVariants,
  updateProduct,
} from "../../lib/api/products";
import { ApiError } from "../../lib/api/client";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import type { Product, ProductStatus, Variant } from "../../lib/api/products";
import { getAvailability } from "../../lib/api/inventory";
import { useLocale, useT } from "../../lib/i18n";
import { formatDate, formatMoney } from "../../lib/format";
import {
  Breadcrumbs,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Skeleton,
  Table,
  Tag,
  THead,
  TH,
  TD,
  useToast,
} from "../../components/ui";
import { AvailabilityBuckets, InfoIcon } from "./AvailabilityBuckets";
import { parseImageUrls, parseTags } from "./product-attributes";
import { ProductHistory } from "./ProductHistory";
import { ProductSalesPanel } from "./ProductSalesPanel";
import { ShopifyEditNotice, useSavedToast } from "./ShopifyEditNotice";
import { VariantFormModal } from "./VariantFormModal";

/** On-demand availability panel for one variant SKU. */
function VariantAvailability({ sku }: { sku: string }) {
  const t = useT();
  const query = useQuery({
    queryKey: ["availability", sku, null],
    queryFn: () => getAvailability({ sku }),
    enabled: true,
    staleTime: 15_000,
  });

  return (
    <div
      className="border-b border-ink-200 bg-primary-lightest/40 px-4 py-3"
      role="region"
    >
      <p className="mb-2 text-caption font-bold text-ink-700">
        {t("availability.popoverTitle")}
      </p>
      {query.isLoading ? (
        <Skeleton className="h-8 w-64" />
      ) : query.isError ? (
        <ErrorState
          error={query.error}
          onRetry={query.refetch}
          className="py-4"
        />
      ) : (
        <AvailabilityBuckets
          buckets={query.data?.total ?? null}
          ariaLabel={t("availability.popoverTitle")}
        />
      )}
    </div>
  );
}

/** Key-value chips for variant attributes. */
function AttributeChips({
  attributes,
}: {
  attributes: Record<string, string>;
}) {
  const t = useT();
  const entries = Object.entries(attributes);
  if (entries.length === 0) {
    return (
      <span className="text-caption text-ink-500">
        {t("detail.noAttributes")}
      </span>
    );
  }
  return (
    <span className="flex flex-wrap gap-1">
      {entries.map(([key, value]) => (
        <Tag key={key} tone="primary">
          {key}: {value}
        </Tag>
      ))}
    </span>
  );
}

/** Info card for the product itself + inline edit modal trigger. */
function ProductInfoCard({
  product,
  onEdit,
  canWrite,
}: {
  product: Product;
  onEdit: () => void;
  canWrite: boolean;
}) {
  const t = useT();
  return (
    <section
      aria-labelledby="product-info-title"
      className="rounded-lg bg-surface p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="product-info-title"
            className="text-subtitle1 font-semibold text-ink-900"
          >
            {t("detail.infoTitle")}
          </h2>
          <p className="mt-1 text-body2 text-ink-600">
            {product.descriptionAr ?? ""}
          </p>
          <p className="text-body2 text-ink-600" dir="ltr">
            {product.descriptionEn ?? ""}
          </p>
        </div>
        {canWrite ? (
          <Button variant="outlined" size="sm" onClick={onEdit}>
            {t("detail.edit")}
          </Button>
        ) : null}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-body2 sm:grid-cols-3">
        <div>
          <dt className="text-caption text-ink-500">
            {t("products.col.kind")}
          </dt>
          <dd className="mt-1">
            <Tag tone={product.kind === "bundle" ? "secondary" : "neutral"}>
              {t(`kind.${product.kind}`)}
            </Tag>
          </dd>
        </div>
        <div>
          <dt className="text-caption text-ink-500">
            {t("products.col.status")}
          </dt>
          <dd className="mt-1">
            <Tag
              tone={
                product.status === "active"
                  ? "success"
                  : product.status === "draft"
                    ? "warning"
                    : "neutral"
              }
            >
              {t(`productStatus.${product.status}`)}
            </Tag>
          </dd>
        </div>
        <div>
          <dt className="text-caption text-ink-500">
            {t("productForm.category")}
          </dt>
          <dd className="mt-1 font-semibold text-ink-800">
            {product.category ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-caption text-ink-500">
            {t("productForm.brand")}
          </dt>
          <dd className="mt-1 font-semibold text-ink-800">
            {product.brand ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-caption text-ink-500">{t("productForm.tags")}</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {product.tags.length === 0
              ? "—"
              : product.tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}
          </dd>
        </div>
        {product.isHazardous ? (
          <div>
            <dt className="text-caption text-ink-500">
              {t("productForm.hazardous")}
            </dt>
            <dd className="mt-1">
              <Tag tone="warning">{t("productForm.hazardous")}</Tag>
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="text-caption text-ink-500">
            {t("products.col.created")}
          </dt>
          <dd className="mt-1 font-semibold text-ink-800">
            {formatDate(product.createdAt)}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** Inline product edit; `kind` is immutable on the API (PATCH has no kind). */
function EditProductModal({
  product,
  open,
  onClose,
}: {
  product: Product;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const showSaved = useSavedToast(product.id);
  const queryClient = useQueryClient();
  const [nameAr, setNameAr] = useState(product.nameAr);
  const [nameEn, setNameEn] = useState(product.nameEn);
  const [descriptionAr, setDescriptionAr] = useState(
    product.descriptionAr ?? "",
  );
  const [descriptionEn, setDescriptionEn] = useState(
    product.descriptionEn ?? "",
  );
  const [category, setCategory] = useState(product.category ?? "");
  const [brand, setBrand] = useState(product.brand ?? "");
  const [tagsText, setTagsText] = useState(product.tags.join(", "));
  const [isHazardous, setIsHazardous] = useState(product.isHazardous);
  const [status, setStatus] = useState<ProductStatus>(product.status);
  // Start from the saved product each time the dialog opens (an archive or a
  // Shopify pull may have changed it since).
  useEffect(() => {
    if (!open) return;
    setNameAr(product.nameAr);
    setNameEn(product.nameEn);
    setDescriptionAr(product.descriptionAr ?? "");
    setDescriptionEn(product.descriptionEn ?? "");
    setCategory(product.category ?? "");
    setBrand(product.brand ?? "");
    setTagsText(product.tags.join(", "));
    setIsHazardous(product.isHazardous);
    setStatus(product.status);
  }, [open, product]);

  const mutation = useMutation({
    mutationFn: () =>
      updateProduct(product.id, {
        nameAr: nameAr.trim(),
        nameEn: nameEn.trim(),
        descriptionAr:
          descriptionAr.trim() === "" ? null : descriptionAr.trim(),
        descriptionEn:
          descriptionEn.trim() === "" ? null : descriptionEn.trim(),
        category: category.trim() === "" ? null : category.trim(),
        brand: brand.trim() === "" ? null : brand.trim(),
        tags: parseTags(tagsText),
        isHazardous,
        status,
      }),
    onSuccess: async () => {
      await showSaved(t("products.updated"));
      await queryClient.invalidateQueries({
        queryKey: ["product", product.id],
      });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      onClose();
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("products.updateFailed"))),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("productForm.editTitle")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            {t("action.save")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => event.preventDefault()}
      >
        <Input
          label={t("productForm.nameAr")}
          value={nameAr}
          onChange={(event) => setNameAr(event.target.value)}
        />
        <Input
          label={t("productForm.nameEn")}
          value={nameEn}
          onChange={(event) => setNameEn(event.target.value)}
          dir="ltr"
        />
        <Input
          label={t("productForm.descriptionAr")}
          value={descriptionAr}
          onChange={(event) => setDescriptionAr(event.target.value)}
        />
        <Input
          label={t("productForm.descriptionEn")}
          value={descriptionEn}
          onChange={(event) => setDescriptionEn(event.target.value)}
          dir="ltr"
        />
        <Input
          label={t("productForm.category")}
          value={category}
          onChange={(event) => setCategory(event.target.value)}
        />
        <Input
          label={t("productForm.brand")}
          value={brand}
          onChange={(event) => setBrand(event.target.value)}
        />
        <Input
          label={t("productForm.tags")}
          value={tagsText}
          onChange={(event) => setTagsText(event.target.value)}
          hint={t("productForm.tagsHint")}
          dir="ltr"
        />
        <label className="flex items-center gap-2 text-body2 text-ink-800">
          <input
            type="checkbox"
            checked={isHazardous}
            onChange={(event) => setIsHazardous(event.target.checked)}
          />
          {t("productForm.hazardous")}
        </label>
        <select
          aria-label={t("productForm.status")}
          value={status}
          onChange={(event) => setStatus(event.target.value as ProductStatus)}
          className="h-11 rounded-sm border border-ink-300 bg-surface px-3 text-body1 text-ink-900 focus:border-primary"
        >
          {(["draft", "active", "archived"] as const).map((value) => (
            <option key={value} value={value}>
              {t(`productStatus.${value}`)}
            </option>
          ))}
        </select>
      </form>
    </Modal>
  );
}

/** /products/:productId — product, images, sales, and variants with full edit and delete. */
export function ProductDetailPage() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { locale } = useLocale();
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  const canWrite = permissions.includes("products:write");
  const canSeeSales = permissions.includes("orders:read");
  const { productId = "" } = useParams();
  const showSaved = useSavedToast(productId);
  const [editOpen, setEditOpen] = useState(false);
  const [variantForm, setVariantForm] = useState<{ variant: Variant | null } | null>(null);
  const [deletingVariant, setDeletingVariant] = useState<Variant | null>(null);
  const [deletingProduct, setDeletingProduct] = useState(false);
  const [blockedByHistory, setBlockedByHistory] = useState(false);
  const [expandedSku, setExpandedSku] = useState<string | null>(null);

  const productQuery = useQuery({
    queryKey: ["product", productId],
    queryFn: () => getProduct(productId),
    enabled: productId !== "",
  });
  const variantsQuery = useQuery({
    queryKey: ["variants", productId],
    queryFn: () => listVariants(productId),
    enabled: productId !== "",
  });

  const refreshProduct = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["product", productId] }),
      queryClient.invalidateQueries({ queryKey: ["products"] }),
    ]);

  const statusMutation = useMutation({
    mutationFn: (status: ProductStatus) => updateProduct(productId, { status }),
    onSuccess: async (_, status) => {
      setDeletingProduct(false);
      setBlockedByHistory(false);
      await showSaved(t(`detail.statusChanged.${status}`));
      await refreshProduct();
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("products.updateFailed"))),
  });

  const deleteProductMutation = useMutation({
    mutationFn: () => deleteProduct(productId),
    onSuccess: async () => {
      toast.showToast("success", t("detail.deleted"));
      queryClient.removeQueries({ queryKey: ["product", productId] });
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      navigate("/products");
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setBlockedByHistory(true);
        return;
      }
      setDeletingProduct(false);
      toast.showToast("error", problemMessage(error, t("detail.deleteFailed")));
    },
  });

  const deleteVariantMutation = useMutation({
    mutationFn: (variant: Variant) => deleteVariant(variant.id),
    onSuccess: async () => {
      setDeletingVariant(null);
      await showSaved(t("detail.variantDeleted"));
      await queryClient.invalidateQueries({ queryKey: ["variants", productId] });
    },
    onError: (error) => {
      setDeletingVariant(null);
      toast.showToast("error", problemMessage(error, t("detail.variantDeleteFailed")));
    },
  });

  const product = productQuery.data;
  const variants = variantsQuery.data?.variants ?? [];

  if (productQuery.isLoading || variantsQuery.isLoading) {
    return (
      <div className="mx-auto flex w-full max-w-content flex-col gap-4">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-40 w-full rounded-lg" />
        <Skeleton className="h-48 w-full rounded-lg" />
      </div>
    );
  }
  if (productQuery.isError) {
    return (
      <ErrorState
        error={productQuery.error}
        onRetry={productQuery.refetch}
        className="rounded-lg bg-surface shadow-sm"
      />
    );
  }
  if (product === undefined) {
    return <EmptyState title={t("detail.notFoundTitle")} description={t("detail.notFoundHint")} />;
  }
  const title = locale === "ar" ? product.nameAr : product.nameEn;
  const subtitle = locale === "ar" ? product.nameEn : product.nameAr;

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <Breadcrumbs
        items={[
          { label: t("breadcrumbs.home"), to: "/" },
          { label: t("nav.products"), to: "/products" },
          { label: title },
        ]}
      />
      <PageHeader
        title={title}
        description={subtitle !== title ? subtitle : undefined}
        actions={
          canWrite ? (
            <div className="flex flex-wrap gap-2">
              <Button variant="outlined" onClick={() => setEditOpen(true)}>
                {t("detail.edit")}
              </Button>
              {product.status === "archived" ? (
                <Button
                  variant="outlined"
                  loading={statusMutation.isPending}
                  onClick={() => statusMutation.mutate("active")}
                >
                  {t("detail.restore")}
                </Button>
              ) : (
                <Button
                  variant="outlined"
                  loading={statusMutation.isPending}
                  onClick={() => statusMutation.mutate("archived")}
                >
                  {t("detail.archive")}
                </Button>
              )}
              <Button
                variant="danger-outlined"
                onClick={() => {
                  setBlockedByHistory(false);
                  setDeletingProduct(true);
                }}
              >
                {t("detail.delete")}
              </Button>
              <Button onClick={() => setVariantForm({ variant: null })} startIcon={<PlusIcon />}>
                {t("detail.addVariant")}
              </Button>
            </div>
          ) : null
        }
      />
      <ShopifyEditNotice productId={product.id} canWrite={canWrite} />
      <p className="text-caption text-ink-600">{t("products.syncNote")}</p>
      {product.kind === "bundle" ? (
        <div
          role="note"
          className="flex items-start gap-2 rounded-lg border border-info bg-info-light p-3 text-body2 text-info"
        >
          <InfoIcon />
          {t("detail.bundleAlert")}
        </div>
      ) : null}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <ProductInfoCard product={product} onEdit={() => setEditOpen(true)} canWrite={canWrite} />
        </div>
        <ImagesCard product={product} canWrite={canWrite} />
      </div>

      {canSeeSales ? <ProductSalesPanel productId={product.id} /> : null}

      <section aria-labelledby="variants-title" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="variants-title" className="text-subtitle2 font-semibold text-ink-900">
            {t("detail.variantsTitle")}
          </h2>
          <span className="text-caption text-ink-600">
            {t("detail.variantsCount", { count: variants.length })}
          </span>
        </div>
        <VariantsPanel
          variants={variants}
          isError={variantsQuery.isError}
          error={variantsQuery.error}
          refetch={variantsQuery.refetch}
          expandedSku={expandedSku}
          canWrite={canWrite}
          onToggle={(sku) => setExpandedSku((current) => (current === sku ? null : sku))}
          onEdit={(variant) => setVariantForm({ variant })}
          onDelete={(variant) => setDeletingVariant(variant)}
        />
      </section>
      {editOpen ? <EditProductModal product={product} open onClose={() => setEditOpen(false)} /> : null}
      <VariantFormModal
        productId={product.id}
        variant={variantForm?.variant ?? null}
        open={variantForm !== null}
        onClose={() => setVariantForm(null)}
      />
      <ProductHistory productId={product.id} />
      <ConfirmDialog
        open={deletingVariant !== null}
        onClose={() => setDeletingVariant(null)}
        onConfirm={() => deletingVariant && deleteVariantMutation.mutate(deletingVariant)}
        title={t("detail.deleteVariantTitle", { sku: deletingVariant?.sku ?? "" })}
        body={
          variants.length <= 1 ? t("detail.deleteVariantLast") : t("detail.deleteVariantBody")
        }
        confirmLabel={t("detail.delete")}
        loading={deleteVariantMutation.isPending}
      />
      <Modal
        open={deletingProduct}
        onClose={() => setDeletingProduct(false)}
        title={t("detail.deleteTitle", { name: title })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeletingProduct(false)}>
              {t("action.cancel")}
            </Button>
            {blockedByHistory ? (
              product.status !== "archived" ? (
                <Button loading={statusMutation.isPending} onClick={() => statusMutation.mutate("archived")}>
                  {t("detail.archiveInstead")}
                </Button>
              ) : null
            ) : (
              <Button
                variant="danger"
                loading={deleteProductMutation.isPending}
                onClick={() => deleteProductMutation.mutate()}
              >
                {t("detail.deleteConfirm")}
              </Button>
            )}
          </>
        }
      >
        <p className="text-body2 text-ink-700">
          {blockedByHistory ? t("detail.deleteBlocked") : t("detail.deleteBody")}
        </p>
      </Modal>
    </div>
  );
}

/** The product's images: first is the main one. Saved to the product and pushed to Shopify. */
function ImagesCard({ product, canWrite }: { product: Product; canWrite: boolean }) {
  const t = useT();
  const toast = useToast();
  const showSaved = useSavedToast(product.id);
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState("");
  const [selected, setSelected] = useState(0);
  const images = product.images;
  const save = useMutation({
    mutationFn: (next: string[]) => updateProduct(product.id, { images: next }),
    onSuccess: async () => {
      setAdding("");
      await showSaved(t("images.saved"));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["product", product.id] }),
        queryClient.invalidateQueries({ queryKey: ["products"] }),
      ]);
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("images.saveFailed"))),
  });
  const current = images[Math.min(selected, images.length - 1)];
  const newUrls = parseImageUrls(adding).filter((url) => !images.includes(url));

  return (
    <section aria-labelledby="images-title" className="flex flex-col gap-3 rounded-lg bg-surface p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 id="images-title" className="text-subtitle1 font-semibold text-ink-900">
          {t("images.title")}
        </h2>
        <span className="text-caption text-ink-600">{t("detail.imagesCount", { count: images.length })}</span>
      </div>
      {current ? (
        <img
          src={current}
          alt={product.nameEn}
          className="aspect-square w-full rounded-md border border-ink-200 object-cover"
        />
      ) : (
        <div className="flex aspect-square w-full items-center justify-center rounded-md border border-dashed border-ink-300 bg-ink-100 text-body2 text-ink-500">
          {t("images.none")}
        </div>
      )}
      {images.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {images.map((url, index) => (
            <li key={url} className="relative">
              <button
                type="button"
                onClick={() => setSelected(index)}
                aria-label={t("images.show", { n: index + 1 })}
                aria-pressed={index === selected}
                className={`block rounded-md border-2 ${index === selected ? "border-primary" : "border-transparent"}`}
              >
                <img src={url} alt="" loading="lazy" className="h-14 w-14 rounded-sm object-cover" />
              </button>
              {canWrite ? (
                <div className="mt-1 flex justify-center gap-1">
                  {index > 0 ? (
                    <button
                      type="button"
                      title={t("images.makeMain")}
                      aria-label={t("images.makeMain")}
                      className="text-caption text-primary hover:underline"
                      onClick={() => save.mutate([url, ...images.filter((u) => u !== url)])}
                    >
                      ★
                    </button>
                  ) : (
                    <span className="text-caption text-warning-dark" title={t("images.main")}>
                      ★
                    </span>
                  )}
                  <button
                    type="button"
                    title={t("images.remove")}
                    aria-label={t("images.remove")}
                    className="text-caption text-alert hover:underline"
                    onClick={() => {
                      setSelected(0);
                      save.mutate(images.filter((u) => u !== url));
                    }}
                  >
                    ✕
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canWrite ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-body2 text-ink-800">
            {t("images.add")}
            <textarea
              value={adding}
              onChange={(event) => setAdding(event.target.value)}
              rows={2}
              dir="ltr"
              placeholder="https://…"
              className="rounded-sm border border-ink-300 bg-surface px-3 py-2 text-body2 focus:border-primary"
            />
          </label>
          <Button
            size="sm"
            variant="outlined"
            disabled={newUrls.length === 0}
            loading={save.isPending}
            onClick={() => save.mutate([...images, ...newUrls])}
          >
            {t("images.addButton", { count: newUrls.length })}
          </Button>
          <p className="text-caption text-ink-600">{t("images.hint")}</p>
        </div>
      ) : null}
    </section>
  );
}

/** Variants table; presentation only. */
function VariantsPanel({
  variants,
  isError,
  error,
  refetch,
  expandedSku,
  canWrite,
  onToggle,
  onEdit,
  onDelete,
}: {
  variants: Variant[];
  isError: boolean;
  error: unknown;
  refetch: () => void;
  expandedSku: string | null;
  canWrite: boolean;
  onToggle: (sku: string) => void;
  onEdit: (variant: Variant) => void;
  onDelete: (variant: Variant) => void;
}) {
  const t = useT();

  if (isError) {
    return <ErrorState error={error} onRetry={refetch} className="rounded-lg bg-surface shadow-sm" />;
  }
  if (variants.length === 0) {
    return <EmptyState title={t("detail.variantsEmptyTitle")} description={t("detail.variantsEmptyHint")} />;
  }

  return (
    <div className="rounded-lg bg-surface shadow-sm">
      <Table ariaLabel={t("detail.variantsAria")} zebra>
        <THead>
          <tr>
            <TH>{t("detail.col.sku")}</TH>
            <TH>{t("variantForm.barcode")}</TH>
            <TH>{t("variantForm.price")}</TH>
            <TH>{t("detail.col.attributes")}</TH>
            <TH>{t("variantForm.weight")}</TH>
            <TH>{t("detail.col.created")}</TH>
            <TH>
              <span className="sr-only">{t("detail.col.actions")}</span>
            </TH>
          </tr>
        </THead>
        <tbody>
          {variants.map((variant) => (
            <VariantRows
              key={variant.id}
              variant={variant}
              expanded={expandedSku === variant.sku}
              canWrite={canWrite}
              onToggle={() => onToggle(variant.sku)}
              onEdit={() => onEdit(variant)}
              onDelete={() => onDelete(variant)}
            />
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function VariantRows({
  variant,
  expanded,
  canWrite,
  onToggle,
  onEdit,
  onDelete,
}: {
  variant: Variant;
  expanded: boolean;
  canWrite: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  return (
    <>
      <tr className="border-b border-ink-200">
        <TD className="font-mono text-ink-900" dir="ltr">
          {variant.sku}
        </TD>
        <TD className="font-mono" dir="ltr">
          {variant.barcode ?? "—"}
        </TD>
        <TD dir="ltr">
          {variant.priceMinor === null ? "—" : formatMoney(variant.priceMinor, variant.currency)}
          {variant.compareAtPriceMinor !== null ? (
            <span className="ms-2 text-caption text-ink-500 line-through">
              {formatMoney(variant.compareAtPriceMinor, variant.currency)}
            </span>
          ) : null}
        </TD>
        <TD>
          <AttributeChips attributes={variant.attributes} />
        </TD>
        <TD className="tabular-nums">{variant.weightGrams === null ? "—" : `${variant.weightGrams} g`}</TD>
        <TD className="text-ink-600">{formatDate(variant.createdAt)}</TD>
        <TD>
          <div className="flex flex-wrap justify-end gap-1">
            <Button variant="text" size="sm" aria-expanded={expanded} onClick={onToggle}>
              {expanded ? t("detail.hideAvailability") : t("detail.availabilityBtn")}
            </Button>
            {canWrite ? (
              <>
                <Button variant="text" size="sm" onClick={onEdit}>
                  {t("detail.edit")}
                </Button>
                <Button
                  variant="danger-text"
                  size="sm"
                  aria-label={t("detail.deleteVariantTitle", { sku: variant.sku })}
                  onClick={onDelete}
                >
                  <TrashIcon />
                </Button>
              </>
            ) : null}
          </div>
        </TD>
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={7} className="p-0">
            <VariantAvailability sku={variant.sku} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function TrashIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}
