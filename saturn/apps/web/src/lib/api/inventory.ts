import { apiFetch } from "./client";
import { fetchAllPages } from "./pages";

/**
 * Wire shapes for `/v1/inventory/*` and `/v1/locations*`, matching
 * `apps/api/src/{inventory,stock,availability}/types.ts`. Dates arrive as
 * ISO strings.
 *
 * Deviations from UI_PLAN §8, taken from the real API source:
 * - Movements/adjustments/reservations live under `/v1/inventory/*`
 *   (`/v1/inventory/movements`, `/v1/inventory/adjustments`,
 *   `/v1/inventory/reservations`), not `/stock/*`.
 * - Bins are created via `POST /v1/bins` (location passed in the body).
 */

export const STOCK_BUCKETS = [
  "on_hand",
  "reserved",
  "quarantined",
  "damaged",
  "in_transit",
  "incoming",
] as const;
export type StockBucket = (typeof STOCK_BUCKETS)[number];

export const LOCATION_TYPES = ["warehouse", "3pl", "shop", "transit"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const RESERVATION_STATUSES = ["active", "released", "expired"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** Matches `LocationRecord` in apps/api/src/inventory/types.ts. */
export interface Location {
  id: string;
  tenantId: string;
  type: LocationType;
  name: string;
  code: string | null;
  governorateCode: string | null;
  address: string | null;
  /** Maximum units; null means no limit. */
  capacity: number | null;
  /** On-hand units across every variant at this location. */
  usedUnits: number;
  /** Null when there is no capacity limit. Above 100 when over capacity. */
  utilizationPercent: number | null;
  createdAt: string;
  updatedAt: string;
}

/** Matches `BinRecord` in apps/api/src/inventory/types.ts. */
export interface Bin {
  id: string;
  tenantId: string;
  locationId: string;
  zone: string | null;
  code: string;
  capacity: number | null;
  /** Units stored in the bin. Present on list responses; absent after create. */
  used?: number;
  createdAt: string;
  updatedAt: string;
}

export interface BinContentsItem {
  variantId: string;
  sku: string;
  quantity: number;
}

export interface PutawayResult {
  binId: string;
  variantId: string;
  binQuantity: number;
  unassignedAfter: number;
}

export interface PutawaySuggestion {
  binId: string;
  binCode: string;
  reason: string;
}

/** Matches `StockMovementRecord` in apps/api/src/stock/types.ts. */
export interface StockMovement {
  id: string;
  tenantId: string;
  variantId: string;
  locationId: string | null;
  bucket: StockBucket;
  /** Positive adds to the bucket, negative removes. */
  delta: number;
  reason: string;
  reference: string | null;
  actorType: string | null;
  actorId: string | null;
  createdAt: string;
  sku?: string | null;
  actorName?: string | null;
}

/** Matches `StockBalanceRecord` in apps/api/src/stock/types.ts. */
export interface StockBalance {
  id: string;
  tenantId: string;
  variantId: string;
  locationId: string;
  bucket: StockBucket;
  quantity: number;
  updatedAt: string;
  sku?: string | null;
  productNameAr?: string | null;
  productNameEn?: string | null;
}

/** Matches `LocationAvailability` in apps/api/src/availability/types.ts. */
export interface LocationAvailability {
  locationId: string;
  onHand: number;
  reserved: number;
  quarantined: number;
  damaged: number;
  incoming: number;
  availableToPromise: number;
}

/** Matches `Availability` in apps/api/src/availability/types.ts. */
export interface Availability {
  sku: string;
  variantId: string;
  locations: LocationAvailability[];
  total: {
    onHand: number;
    reserved: number;
    quarantined: number;
    damaged: number;
    incoming: number;
    availableToPromise: number;
  };
}

/** Matches `StockReservationRecord` in apps/api/src/stock/reservation-types.ts. */
export interface StockReservation {
  id: string;
  tenantId: string;
  variantId: string;
  locationId: string;
  quantity: number;
  status: ReservationStatus;
  expiresAt: string;
  createdAt: string;
  releasedAt: string | null;
}

export interface RecordMovementRequest {
  variantId: string;
  locationId: string;
  bucket: StockBucket;
  delta: number;
  reason: string;
  reference?: string | null;
}

export interface CreateLocationRequest {
  type: LocationType;
  name: string;
  code?: string | null;
  governorateCode?: string | null;
  address?: string | null;
  capacity?: number | null;
}

export interface CreateBinRequest {
  locationId: string;
  code: string;
  zone?: string | null;
  capacity?: number | null;
}

export interface CreateReservationRequest {
  variantId: string;
  locationId: string;
  quantity: number;
  ttlSeconds: number;
}

/** `POST /v1/inventory/movements` → 201. */
export function recordMovement(
  body: RecordMovementRequest,
): Promise<{ movement: StockMovement; balance: StockBalance }> {
  return apiFetch<{ movement: StockMovement; balance: StockBalance }>(
    "/v1/inventory/movements",
    { method: "POST", body },
  );
}

/**
 * One page of movements, newest first, for screens: `GET
 * /v1/inventory/movements?order=desc&limit&cursor`. Pass the returned
 * `nextCursor` back for the next (older) page.
 */
export function listMovementsPage(params: {
  variantId?: string;
  locationId?: string;
  cursor?: string | null;
  limit?: number;
  signal?: AbortSignal;
}): Promise<{ movements: StockMovement[]; nextCursor: string | null }> {
  return apiFetch<{ movements: StockMovement[]; nextCursor: string | null }>("/v1/inventory/movements", {
    ...(params.signal ? { signal: params.signal } : {}),
    searchParams: {
      order: "desc",
      limit: String(params.limit ?? 100),
      variantId: params.variantId,
      locationId: params.locationId,
      cursor: params.cursor ?? undefined,
    },
  });
}

export interface StockOverviewRow {
  variantId: string;
  sku: string;
  nameAr: string;
  nameEn: string;
  onHand: number;
  reserved: number;
  available: number;
}

/** One page of stock per item, lowest available first (summed on the server). */
export function getStockOverview(params: {
  locationId?: string;
  search?: string;
  offset?: number;
  limit?: number;
  signal?: AbortSignal;
}): Promise<{ items: StockOverviewRow[]; nextOffset: number | null }> {
  return apiFetch("/v1/inventory/stock-overview", {
    ...(params.signal ? { signal: params.signal } : {}),
    searchParams: {
      locationId: params.locationId || undefined,
      search: params.search || undefined,
      offset: String(params.offset ?? 0),
      limit: String(params.limit ?? 100),
    },
  });
}

/** `GET /v1/inventory/balances?variantId&locationId` → 200. */
export async function listBalances(params: {
  variantId?: string;
  locationId?: string;
}): Promise<{ balances: StockBalance[] }> {
  const balances = await fetchAllPages("balances", (page) =>
    apiFetch<{ balances: StockBalance[]; nextCursor: string | null }>(
      "/v1/inventory/balances",
      {
        searchParams: { ...params, ...page },
      },
    ),
  );
  return { balances };
}

/**
 * `POST /v1/inventory/adjustments {variantId, locationId, bucket, delta,
 * reason}` → 201. Validation requires a reason from
 * `ADJUSTMENT_REASONS` (COUNT_VARIANCE, DAMAGE, LOSS, FOUND, CORRECTION).
 */
export function createAdjustment(
  body: RecordMovementRequest,
): Promise<StockMovement> {
  return apiFetch<StockMovement>("/v1/inventory/adjustments", {
    method: "POST",
    body,
  });
}

/**
 * `GET /v1/inventory/availability?sku&location` → 200. `sku` is required
 * server-side; `location` is an optional location id.
 */
export function getAvailability(params: {
  sku: string;
  location?: string;
}): Promise<Availability> {
  return apiFetch<Availability>("/v1/inventory/availability", {
    searchParams: params,
  });
}

/** `POST /v1/inventory/reservations` → 201. */
export function createReservation(
  body: CreateReservationRequest,
): Promise<StockReservation> {
  return apiFetch<StockReservation>("/v1/inventory/reservations", {
    method: "POST",
    body,
  });
}

/** `POST /v1/inventory/reservations/:id/release` → 200. */
export function releaseReservation(id: string): Promise<StockReservation> {
  return apiFetch<StockReservation>(
    `/v1/inventory/reservations/${encodeURIComponent(id)}/release`,
    { method: "POST" },
  );
}

/** `GET /v1/locations` → 200. */
export async function listLocations(): Promise<{ locations: Location[] }> {
  const locations = await fetchAllPages("locations", (page) =>
    apiFetch<{ locations: Location[]; nextCursor: string | null }>(
      "/v1/locations",
      { searchParams: page },
    ),
  );
  return { locations };
}

/** `GET /v1/locations/:id` → 200. */
export function getLocation(id: string): Promise<Location> {
  return apiFetch<Location>(`/v1/locations/${encodeURIComponent(id)}`);
}

/** `POST /v1/locations` → 201. */
export function createLocation(body: CreateLocationRequest): Promise<Location> {
  return apiFetch<Location>("/v1/locations", { method: "POST", body });
}

/** `PATCH /v1/locations/:id` → 200: `capacity: null` removes the limit. */
export function updateLocationCapacity(
  id: string,
  capacity: number | null,
): Promise<Location> {
  return apiFetch<Location>(`/v1/locations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { capacity },
  });
}

/** `DELETE /v1/locations/:id` → 204 (fails on FK restrict while stock exists). */
export function deleteLocation(id: string): Promise<void> {
  return apiFetch<void>(`/v1/locations/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** `GET /v1/locations/:locationId/bins` → 200. */
export function listBins(locationId: string): Promise<{ bins: Bin[] }> {
  return apiFetch<{ bins: Bin[] }>(
    `/v1/locations/${encodeURIComponent(locationId)}/bins`,
  );
}

/** `POST /v1/bins` → 201. */
export function createBin(body: CreateBinRequest): Promise<Bin> {
  return apiFetch<Bin>("/v1/bins", { method: "POST", body });
}

/** `POST /v1/bins/:id/putaway` → 201. */
export function putawayIntoBin(
  binId: string,
  body: { variantId: string; quantity: number },
): Promise<PutawayResult> {
  return apiFetch<PutawayResult>(
    `/v1/bins/${encodeURIComponent(binId)}/putaway`,
    {
      method: "POST",
      body,
    },
  );
}

/** `GET /v1/bins/:id/contents` → 200. */
export function getBinContents(
  binId: string,
): Promise<{ items: BinContentsItem[] }> {
  return apiFetch<{ items: BinContentsItem[] }>(
    `/v1/bins/${encodeURIComponent(binId)}/contents`,
  );
}

/** `GET /v1/putaway/suggestion` → 200: an existing bin for this SKU, else the nearest free one. */
export function getPutawaySuggestion(params: {
  variantId: string;
  locationId: string;
  zone?: string | undefined;
}): Promise<PutawaySuggestion> {
  return apiFetch<PutawaySuggestion>("/v1/putaway/suggestion", {
    searchParams: {
      variantId: params.variantId,
      locationId: params.locationId,
      zone: params.zone,
    },
  });
}

/** `GET /v1/reorder/suggestions` → 200: SKUs whose stock is at or below their reorder point. */
export function listReorderSuggestions(): Promise<{ suggestions: unknown[] }> {
  return apiFetch<{ suggestions: unknown[] }>("/v1/reorder/suggestions");
}
