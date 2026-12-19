import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createProduct,
  createVariant,
  getCatalogSummary,
  getProduct,
  getSalesSummary,
  listProductsPage,
} from "../../lib/api/products";
import type {
  Product,
  ProductKind,
  ProductSalesSummary,
  ProductStatus,
} from "../../lib/api/products";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useT, useLocale } from "../../lib/i18n";
import { formatDate, formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { parseMajorToMinor } from "../../lib/money";
import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  SearchBar,
  Segmented,
  Select,
  Skeleton,
  StatCard,
  Table,
  Tag,
  THead,
  TH,
  TD,
  useToast,
  ViewMenu,
} from "../../components/ui";
import { useColumnPrefs } from "../../lib/ui-prefs/columns";
import type { ProductSort } from "./product-attributes";
import {
  EMPTY_PRODUCT_FILTERS,
  ProductFiltersPanel,
  hasProductFilters,
  toProductFilters,
  type ProductFilterValues,
} from "./ProductFiltersPanel";

const KIND_TONES: Record<ProductKind, "neutral" | "secondary"> = {
  simple: "neutral",
  bundle: "secondary",
};
export const STATUS_TONES: Record<ProductStatus, "success" | "warning" | "neutral"> = {
  active: "success",
  draft: "warning",
  archived: "neutral",
};
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Modal form for creating a product, optionally with its first variant. */
function ProductFormModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const empty = {
    nameAr: "",
    nameEn: "",
    descriptionAr: "",
    descriptionEn: "",
    category: "",
    brand: "",
    sku: "",
    price: "",
    compareAt: "",
  };
  const [values, setValues] = useState(empty);
  const [kind, setKind] = useState<ProductKind>("simple");
  const [status, setStatus] = useState<ProductStatus>("draft");
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const set = (key: keyof typeof empty) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [key]: event.target.value }));

  const moneyError = (text: string) => {
    try {
      parseMajorToMinor(text);
      return null;
    } catch {
      return t("variantForm.priceInvalid");
    }
  };
  const sku = values.sku.trim();
  const skuError = sku !== "" && !SKU_PATTERN.test(sku) ? t("variantForm.skuHint") : null;
  const priceError = moneyError(values.price);
  const compareError = moneyError(values.compareAt);
  const valid =
    values.nameAr.trim() !== "" &&
    values.nameEn.trim() !== "" &&
    !skuError &&
    !priceError &&
    !compareError;

  const mutation = useMutation({
    mutationFn: async () => {
      const product = await createProduct({
        kind,
        status,
        nameAr: values.nameAr.trim(),
        nameEn: values.nameEn.trim(),
        descriptionAr: values.descriptionAr.trim() || null,
        descriptionEn: values.descriptionEn.trim() || null,
        category: values.category.trim() || null,
        brand: values.brand.trim() || null,
      });
      if (sku !== "") {
        await createVariant({
          productId: product.id,
          sku,
          priceMinor: parseMajorToMinor(values.price),
          compareAtPriceMinor: parseMajorToMinor(values.compareAt),
        });
      }
      return product;
    },
    onSuccess: async (product) => {
      toast.showToast("success", t("products.created"));
      await queryClient.invalidateQueries({ queryKey: ["products"] });
      setValues(empty);
      setTouched(false);
      setServerError(null);
      onClose();
      navigate(`/products/${product.id}`);
    },
    onError: (error) => setServerError(problemMessage(error, t("products.createFailed"))),
  });

  const required = (value: string) =>
    touched && value.trim() === "" ? t("productForm.required") : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("productForm.createTitle")}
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
            label={t("productForm.nameAr")}
            value={values.nameAr}
            onChange={set("nameAr")}
            error={required(values.nameAr)}
            required
          />
          <Input
            label={t("productForm.nameEn")}
            value={values.nameEn}
            onChange={set("nameEn")}
            error={required(values.nameEn)}
            dir="ltr"
            required
          />
          <Input
            label={t("productForm.descriptionAr")}
            value={values.descriptionAr}
            onChange={set("descriptionAr")}
          />
          <Input
            label={t("productForm.descriptionEn")}
            value={values.descriptionEn}
            onChange={set("descriptionEn")}
            dir="ltr"
          />
          <Input label={t("productForm.category")} value={values.category} onChange={set("category")} />
          <Input label={t("productForm.brand")} value={values.brand} onChange={set("brand")} />
          <Select
            label={t("productForm.status")}
            options={(["draft", "active", "archived"] as const).map((value) => ({
              value,
              label: t(`productStatus.${value}`),
            }))}
            value={status}
            onChange={(event) => setStatus(event.target.value as ProductStatus)}
          />
          <Select
            label={t("productForm.kind")}
            options={[
              { value: "simple", label: t("kind.simple") },
              { value: "bundle", label: t("kind.bundle") },
            ]}
            value={kind}
            onChange={(event) => setKind(event.target.value as ProductKind)}
          />
        </div>
        <fieldset className="flex flex-col gap-3 rounded-md border border-ink-200 p-3">
          <legend className="px-1 text-body2 font-semibold text-ink-800">
            {t("productForm.firstVariant")}
          </legend>
          <p className="text-caption text-ink-600">{t("productForm.firstVariantHint")}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              label={t("variantForm.sku")}
              value={values.sku}
              onChange={set("sku")}
              error={touched ? skuError : null}
              dir="ltr"
              className="font-mono"
            />
            <Input
              label={t("variantForm.price")}
              value={values.price}
              onChange={set("price")}
              error={priceError}
              inputMode="decimal"
              dir="ltr"
            />
            <Input
              label={t("variantForm.compareAt")}
              value={values.compareAt}
              onChange={set("compareAt")}
              error={compareError}
              inputMode="decimal"
              dir="ltr"
            />
          </div>
        </fieldset>
        <p className="text-caption text-ink-600">{t("products.syncNote")}</p>
        {serverError ? (
          <p role="alert" className="text-body2 text-alert">
            {serverError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function ProductsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="rounded-lg bg-surface shadow-sm">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex items-center gap-4 border-b border-ink-200 px-4 py-4">
          <Skeleton className="h-10 w-10 rounded-md" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-5 w-16" />
          <Skeleton className="h-4 w-16" />
          <Skeleton className="ms-auto h-4 w-24" />
        </div>
      ))}
    </div>
  );
}

/** Up to two letters from the product name, for products without a photo. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map((w) => Array.from(w)[0] ?? "").join("");
}

export function ProductThumb({
  src,
  alt,
  name,
}: {
  src: string | null | undefined;
  alt: string;
  /** Name for the initials shown when there is no photo (defaults to `alt`). */
  name?: string;
}) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-10 w-10 shrink-0 rounded-md border border-ink-200 bg-ink-100 object-cover"
    />
  ) : (
    <span
      aria-hidden="true"
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-ink-100 text-caption font-semibold uppercase text-ink-500"
    >
      {initials(name ?? alt)}
    </span>
  );
}

/**
 * Kit `TR` has no click surface, so row-click navigation uses a local row
 * with the same Flora classes; keyboard users keep the name link.
 */
function ClickableRow({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <tr
      className="cursor-pointer border-b border-ink-200 transition-colors duration-100 last:border-b-0 hover:bg-ink-100/60"
      onClick={onClick}
    >
      {children}
    </tr>
  );
}

/**
 * The product's price in the list: its variants' price, or the range when
 * they differ, with the compare-at price struck through when it is on sale.
 * The same stored variant prices as the product page (Shopify's, for linked
 * products), in the variants' own currency.
 */
export function ProductPrice({ summary }: { summary: Product["summary"] }) {
  const t = useT();
  if (!summary || summary.minPriceMinor === null || summary.maxPriceMinor === null) {
    return <span className="text-ink-500">{summary ? t("products.price.none") : "—"}</span>;
  }
  const currency = summary.currency ?? undefined;
  const price =
    summary.minPriceMinor === summary.maxPriceMinor
      ? formatMoney(summary.minPriceMinor, currency)
      : `${formatMoney(summary.minPriceMinor, currency)} – ${formatMoney(summary.maxPriceMinor, currency)}`;
  return (
    <span className="whitespace-nowrap" dir="ltr">
      <span className="font-semibold text-ink-900">{price}</span>
      {summary.compareAtMinor !== null ? (
        <s
          className="ms-1.5 text-caption text-ink-500"
          aria-label={t("products.price.wasAria", { price: formatMoney(summary.compareAtMinor, currency) })}
        >
          {formatMoney(summary.compareAtMinor, currency)}
        </s>
      ) : null}
    </span>
  );
}

/** Switchable columns of the products table (the name always shows). */
const PRODUCT_COLUMNS = ["status", "price", "stock", "orders", "units", "revenue", "lastOrdered", "created"] as const;
type ProductColumn = (typeof PRODUCT_COLUMNS)[number];
const SALES_COLUMNS = new Set<ProductColumn>(["orders", "units", "revenue", "lastOrdered"]);

function ProductsTable({
  products,
  sales,
  showSales,
  isColumnVisible,
}: {
  products: Product[];
  sales: Map<string, ProductSalesSummary>;
  showSales: boolean;
  isColumnVisible: (key: string) => boolean;
}) {
  const t = useT();
  const show = (key: ProductColumn): boolean => (showSales || !SALES_COLUMNS.has(key)) && isColumnVisible(key);
  const { locale } = useLocale();
  const navigate = useNavigate();
  const primaryName = (product: Product) => (locale === "ar" ? product.nameAr : product.nameEn);
  const secondaryName = (product: Product) => (locale === "ar" ? product.nameEn : product.nameAr);

  return (
    <div className="rounded-lg bg-surface shadow-sm">
      <Table ariaLabel={t("products.ariaTable")}>
        <THead>
          <tr>
            <TH>{t("products.col.name")}</TH>
            {show("status") ? <TH>{t("products.col.status")}</TH> : null}
            {show("price") ? <TH numeric>{t("products.col.price")}</TH> : null}
            {show("stock") ? <TH numeric>{t("products.col.stock")}</TH> : null}
            {show("orders") ? <TH numeric>{t("products.col.orders")}</TH> : null}
            {show("units") ? <TH numeric>{t("products.col.units")}</TH> : null}
            {show("revenue") ? <TH numeric>{t("products.col.revenue")}</TH> : null}
            {show("lastOrdered") ? <TH>{t("products.col.lastOrdered")}</TH> : null}
            {show("created") ? <TH>{t("products.col.created")}</TH> : null}
          </tr>
        </THead>
        <tbody>
          {products.map((product) => {
            const s = sales.get(product.id);
            return (
              <ClickableRow key={product.id} onClick={() => navigate(`/products/${product.id}`)}>
                <TD>
                  <div className="flex items-center gap-3">
                    <ProductThumb src={product.images[0]} alt={primaryName(product)} />
                    <div className="min-w-0">
                      <Link
                        to={`/products/${product.id}`}
                        className="block max-w-[20rem] truncate font-medium text-ink-900 hover:text-primary hover:underline"
                        title={primaryName(product)}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {primaryName(product)}
                      </Link>
                      <div className="flex flex-wrap items-center gap-2 text-caption text-ink-500">
                        {secondaryName(product) !== primaryName(product) ? (
                          <span dir={locale === "ar" ? "ltr" : "rtl"}>{secondaryName(product)}</span>
                        ) : null}
                        {product.category ? <span>· {product.category}</span> : null}
                        {product.kind === "bundle" ? (
                          <Tag tone={KIND_TONES.bundle}>{t("kind.bundle")}</Tag>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </TD>
                {show("status") ? (
                  <TD>
                    <Tag tone={STATUS_TONES[product.status]}>{t(`productStatus.${product.status}`)}</Tag>
                  </TD>
                ) : null}
                {show("price") ? (
                  <TD numeric>
                    <ProductPrice summary={product.summary} />
                  </TD>
                ) : null}
                {show("stock") ? (
                <TD numeric>
                  {product.summary === undefined || product.summary === null ? (
                    "—"
                  ) : product.summary.onHandUnits <= 0 && product.status !== "active" ? (
                    // A draft or archived product with no stock is normal, not an alarm.
                    <span className="text-ink-500">{t("products.stock.units", { count: formatNumber(product.summary.onHandUnits) })}</span>
                  ) : (
                    <span className={`whitespace-nowrap ${product.summary.onHandUnits <= 0 ? "font-medium text-alert-dark" : ""}`}>
                      {product.summary.onHandUnits <= 0 ? (
                        <span aria-hidden="true" className="me-1.5 inline-block h-1.5 w-1.5 rounded-full bg-alert align-middle" />
                      ) : null}
                      {t("products.stock.units", { count: formatNumber(product.summary.onHandUnits) })}
                    </span>
                  )}
                </TD>
                ) : null}
                {show("orders") ? <TD numeric>{formatNumber(s?.orders ?? 0)}</TD> : null}
                {show("units") ? <TD numeric>{formatNumber(s?.units ?? 0)}</TD> : null}
                {show("revenue") ? (
                  <TD numeric className="font-medium text-ink-900">
                    {s ? formatMoney(s.revenueMinor) : "—"}
                  </TD>
                ) : null}
                {show("lastOrdered") ? (
                  <TD className="whitespace-nowrap text-ink-600">
                    {s?.lastOrderedAt ? formatRelative(s.lastOrderedAt) : "—"}
                  </TD>
                ) : null}
                {show("created") ? (
                  <TD className="whitespace-nowrap text-ink-600">
                    {formatDate(product.createdAt, undefined, { year: "numeric", month: "short", day: "numeric" })}
                  </TD>
                ) : null}
              </ClickableRow>
            );
          })}
        </tbody>
      </Table>
    </div>
  );
}

function useDebounced<T>(value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

/** /products — catalog with search (name, SKU, barcode), status filter, sales and create. */
export function ProductsPage() {
  const t = useT();
  const columnPrefs = useColumnPrefs("products", ["name"]);
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  const canWrite = permissions.includes("products:write");
  const canSeeSales = permissions.includes("orders:read");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<ProductStatus | "all">("all");
  const [sort, setSort] = useState<ProductSort>("newest");
  const [createOpen, setCreateOpen] = useState(false);
  const term = useDebounced(search.trim());
  const [filterValues, setFilterValues] = useState<ProductFilterValues>(EMPTY_PRODUCT_FILTERS);
  const filterKey = useDebounced(JSON.stringify(toProductFilters(filterValues)));
  const filters = useMemo(() => JSON.parse(filterKey) as ReturnType<typeof toProductFilters>, [filterKey]);
  const anyFilter = term !== "" || status !== "all" || hasProductFilters(filters);

  // Counts and filter choices come from a small summary; the list itself is
  // sorted, filtered and paged on the server, 100 products at a time.
  const summary = useQuery({
    queryKey: ["products", "summary"],
    queryFn: ({ signal }) => getCatalogSummary(signal),
    staleTime: 60_000,
  });
  const serverSort = !canSeeSales && (sort === "units" || sort === "orders" || sort === "revenue") ? "newest" : sort;
  const list = useInfiniteQuery({
    queryKey: ["products", "page", term, status, filterKey, serverSort],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listProductsPage(
        {
          ...filters,
          sort: serverSort,
          offset: pageParam,
          ...(term ? { search: term } : {}),
          ...(status !== "all" ? { status } : {}),
        },
        signal,
      ),
    getNextPageParam: (last) => last.nextOffset,
    placeholderData: (previous) => previous,
  });
  const salesQuery = useQuery({
    queryKey: ["products", "sales-summary"],
    queryFn: getSalesSummary,
    enabled: canSeeSales,
    staleTime: 60_000,
  });

  const sales = useMemo(
    () => new Map((salesQuery.data?.products ?? []).map((s) => [s.productId, s])),
    [salesQuery.data],
  );
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.products) ?? [], [list.data]);
  const counts = summary.data?.counts ?? { total: 0, active: 0, draft: 0, archived: 0 };
  const totalUnits = [...sales.values()].reduce((sum, s) => sum + s.units, 0);
  const best = [...sales.values()].sort((a, b) => b.units - a.units)[0];
  const bestQuery = useQuery({
    queryKey: ["product", best?.productId],
    queryFn: () => getProduct(best!.productId),
    enabled: best !== undefined,
    staleTime: 60_000,
  });
  const bestProduct = bestQuery.data;
  const { locale } = useLocale();

  const loading = list.isLoading;
  const error = list.isError ? list.error : null;

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <PageHeader
        title={t("products.title")}
        description={t("products.description")}
        actions={
          canWrite ? (
            <div className="flex flex-wrap gap-2">
              <Link to="/products/import">
                <Button variant="outlined">{t("products.import")}</Button>
              </Link>
              <Button onClick={() => setCreateOpen(true)} startIcon={<PlusIcon />}>
                {t("products.newProduct")}
              </Button>
            </div>
          ) : null
        }
      />

      <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
        <StatCard label={t("products.stats.total")} value={formatNumber(counts.total)} loading={summary.isLoading} />
        <StatCard
          label={t("products.stats.active")}
          value={formatNumber(counts.active)}
          hint={t("products.stats.draftArchived", { draft: counts.draft, archived: counts.archived })}
          loading={summary.isLoading}
        />
        {canSeeSales ? (
          <>
            <StatCard
              label={t("products.stats.unitsSold")}
              value={formatNumber(totalUnits)}
              hint={t("products.stats.allTime")}
              loading={salesQuery.isLoading}
            />
            <StatCard
              label={t("products.stats.bestSeller")}
              value={
                bestProduct ? (
                  <Link
                    to={`/products/${bestProduct.id}`}
                    className="block truncate text-body1 font-semibold text-ink-900 hover:text-primary hover:underline"
                    title={locale === "ar" ? bestProduct.nameAr : bestProduct.nameEn}
                  >
                    {locale === "ar" ? bestProduct.nameAr : bestProduct.nameEn}
                  </Link>
                ) : (
                  "—"
                )
              }
              hint={best ? t("products.stats.bestSellerHint", { units: best.units }) : undefined}
              loading={salesQuery.isLoading}
            />
          </>
        ) : null}
      </div>

      <section className="panel-embed" aria-label={t("products.ariaTable")}>
      <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
        <SearchBar
          value={search}
          onChange={setSearch}
          placeholder={t("products.searchPlaceholderSku")}
          className="min-w-[16rem] max-w-md flex-1"
        />
        <Segmented
          ariaLabel={t("productStatus.aria")}
          value={status}
          onChange={setStatus}
          options={[
            { value: "all" as const, label: `${t("products.filter.all")} · ${formatNumber(counts.total)}` },
            ...(["active", "draft", "archived"] as const).map((value) => ({
              value,
              label: `${t(`productStatus.${value}`)} · ${formatNumber(counts[value])}`,
            })),
          ]}
        />
        <label className="ms-auto flex items-center gap-2 text-body2 text-ink-700">
          {t("products.sort.label")}
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as ProductSort)}
            className="select-chevron h-9 appearance-none rounded-lg border border-ink-300 bg-surface ps-3 pe-9 text-body2 shadow-xs hover:border-ink-400"
          >
            <option value="newest">{t("products.sort.newest")}</option>
            <option value="name">{t("products.sort.name")}</option>
            {canSeeSales ? (
              <>
                <option value="units">{t("products.sort.units")}</option>
                <option value="orders">{t("products.sort.orders")}</option>
                <option value="revenue">{t("products.sort.revenue")}</option>
              </>
            ) : null}
          </select>
        </label>
        <ViewMenu
          className="hidden md:inline-block"
          prefs={columnPrefs}
          columns={[
            { key: "name", label: t("products.col.name"), locked: true },
            ...PRODUCT_COLUMNS.filter((key) => canSeeSales || !SALES_COLUMNS.has(key)).map((key) => ({
              key,
              label: t(`products.col.${key}`),
            })),
          ]}
        />
      </div>

      <div className="px-4 pb-3 empty:hidden sm:px-5">
      <ProductFiltersPanel
        values={filterValues}
        onChange={setFilterValues}
        choices={summary.data ?? { brands: [], categories: [], tags: [] }}
      />
      </div>

      {loading ? (
        <ProductsSkeleton />
      ) : error ? (
        <ErrorState
          error={error}
          onRetry={() => void list.refetch()}
          className="rounded-lg bg-surface shadow-sm"
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title={!anyFilter ? t("products.emptyTitle") : t("state.empty")}
          description={!anyFilter ? t("products.emptyHint") : t("state.emptyHint")}
        />
      ) : (
        <>
          <ProductsTable products={rows} sales={sales} showSales={canSeeSales} isColumnVisible={columnPrefs.isVisible} />
          {list.hasNextPage ? (
            <div className="flex justify-center border-t border-ink-200 py-3">
              <Button variant="outlined" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                {t("products.loadMore")}
              </Button>
            </div>
          ) : null}
        </>
      )}
      </section>
      {createOpen ? <ProductFormModal open onClose={() => setCreateOpen(false)} /> : null}
    </div>
  );
}

function PlusIcon() {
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
