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

export interface ReservationStore {
  create(record: StockReservationRecord): Promise<void>;
  getById(tenantId: string, id: string): Promise<StockReservationRecord | null>;
  /** Marks an active reservation released/expired; no-op (returns false) if it
   * isn't active (already released/expired, or a concurrent call won the race). */
  closeActive(
    tenantId: string,
    id: string,
    status: "released" | "expired",
    releasedAt: Date,
  ): Promise<boolean>;
  listActiveByOrder(
    tenantId: string,
    orderId: string,
  ): Promise<StockReservationRecord[]>;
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

export interface ReservationBalanceReader {
  getBucketQuantities(
    tenantId: string,
    variantId: string,
    locationId: string,
  ): Promise<{
    onHand: number;
    reserved: number;
    quarantined: number;
    damaged: number;
  }>;
}

export interface MovementRecorder {
  recordMovement(
    request: {
      variantId: string;
      locationId: string;
      bucket: "reserved" | "on_hand";
      delta: number;
      reason: string;
      reference?: string;
    },
    tenantId: string,
    actor: { type: "user" | "api_key"; id: string } | null,
  ): Promise<unknown>;
}

export interface ReservationLock {
  withLock<T>(key: string, work: () => Promise<T>): Promise<T>;
}

export interface ReservationServiceDeps {
  store: ReservationStore;
  balances: ReservationBalanceReader;
  movements: MovementRecorder;
  lock: ReservationLock;
  clock: { now(): Date };
}
