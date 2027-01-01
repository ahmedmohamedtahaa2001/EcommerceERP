export const RESERVATION_STATUSES = ["active", "released", "expired"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export interface StockReservationRecord {
  id: string;
  tenantId: string;
  variantId: string;
  locationId: string;
  quantity: number;
  status: ReservationStatus;
  orderId: string | null;
  expiresAt: Date;
  createdAt: Date;
  releasedAt: Date | null;
}

export interface CreateReservationRequest {
  variantId: string;
  locationId: string;
  quantity: number;
  ttlSeconds: number;
  orderId?: string | null;
}

export type ReservationActor = { type: "user" | "api_key"; id: string } | null;

export interface ReservationStore {
  /** Refuses what is not available (`InsufficientStockError`); otherwise writes the hold and its movement together. */
  create(record: StockReservationRecord, actor: ReservationActor): Promise<void>;
  getById(tenantId: string, id: string): Promise<StockReservationRecord | null>;
  /** Closes an active reservation and frees its units together; false when somebody closed it first. */
  closeActive(
    record: StockReservationRecord,
    status: "released" | "expired",
    releasedAt: Date,
    reason: string,
    actor: ReservationActor,
  ): Promise<boolean>;
  /**
   * Releases every active reservation of an order in one transaction, also at
   * locations the person is not assigned to; returns how many were released.
   */
  releaseByOrder(
    tenantId: string,
    orderId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<number>;
  /** The order left: closes its active reservations and takes the units off on-hand, in one transaction. */
  shipByOrder(
    tenantId: string,
    orderId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<number>;
  /** Orders that left in the last two days and still hold stock. */
  shippedStillHeld(): Promise<Array<{ tenantId: string; orderId: string; byShopify: boolean; mirrored: boolean; shop: string | null }>>;
  /**
   * Active reservations made by hand whose `expiresAt` is at or before `asOf`.
   * An order's reservation stays until the order ships or is cancelled.
   */
  businessesWithExpired(asOf: Date): Promise<string[]>;
  listExpiredActive(
    tenantId: string,
    asOf: Date,
  ): Promise<StockReservationRecord[]>;
}

export interface ReservationLock {
  /** `ttlMs`: how long the lock may last if its holder dies. */
  withLock<T>(key: string, work: () => Promise<T>, ttlMs?: number): Promise<T>;
}

export interface ReservationServiceDeps {
  store: ReservationStore;
  lock: ReservationLock;
  clock: { now(): Date };
}
