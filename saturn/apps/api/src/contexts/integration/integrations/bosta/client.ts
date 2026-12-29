import { DomainError } from "@saturn/shared";

/** Bosta answered with an error, or couldn't be reached. */
export class BostaApiError extends DomainError {
  /** 4xx on purpose: these are explained to the person, not hidden as server faults. */
  readonly statusCode: number;
  constructor(
    code: "bosta-unauthorized" | "bosta-not-found" | "bosta-unavailable",
    message: string,
    /**
     * True when Bosta may have acted on the request even though SATURN saw an
     * error (timeout, connection cut, 5xx, or a reply missing its data). A
     * create that ends like this must not be sent again blindly.
     */
    readonly outcomeUnknown = false,
    /** Bosta answered and refused this one request: asking about another parcel can still work. */
    readonly refused = code === "bosta-not-found",
  ) {
    super(code, message);
    this.statusCode =
      code === "bosta-unauthorized"
        ? 422
        : code === "bosta-not-found"
          ? 404
          : 424;
  }
}

/** The parts of a Bosta delivery SATURN uses. */
export interface BostaDelivery {
  id: string;
  trackingNumber: string;
  stateCode: number;
  stateValue: string;
  /** e.g. `my-store:#1234` for deliveries made by Bosta's Shopify app. */
  businessReference: string | null;
  updatedAt: Date | null;
  /** When the delivery was created in Bosta. */
  createdAt?: Date | null;
  /** Receiver mobile as Bosta holds it. */
  receiverPhone?: string | null;
  /** Cash to collect, in minor units (null when unknown). */
  codMinor?: number | null;
  timeline: Array<{
    code: number;
    value: string;
    date: Date | null;
    done: boolean;
  }>;
}

interface RawDelivery {
  _id: string;
  trackingNumber: string | number;
  state?: { code?: number; value?: string };
  businessReference?: string | null;
  updatedAt?: string;
  createdAt?: string;
  receiver?: { phone?: string | null } | null;
  cod?: number | string | null;
  timeline?: Array<{
    code: number;
    value: string;
    date?: string | null;
    done?: boolean;
  }>;
}

function toDelivery(raw: RawDelivery): BostaDelivery {
  return {
    id: raw._id,
    trackingNumber: String(raw.trackingNumber),
    stateCode: Number(raw.state?.code ?? 0),
    stateValue: raw.state?.value ?? "",
    businessReference: raw.businessReference ?? null,
    updatedAt: raw.updatedAt ? new Date(raw.updatedAt) : null,
    createdAt: raw.createdAt ? new Date(raw.createdAt) : null,
    receiverPhone: raw.receiver?.phone ?? null,
    codMinor:
      raw.cod === null || raw.cod === undefined || Number.isNaN(Number(raw.cod))
        ? null
        : Math.round(Number(raw.cod) * 100),
    timeline: (raw.timeline ?? []).map((step) => ({
      code: step.code,
      value: step.value,
      date: step.date ? new Date(step.date) : null,
      done: step.done ?? false,
    })),
  };
}

/**
 * Bosta API v2 (https://docs.bosta.co). The API key goes in the
 * `Authorization` header as-is, without "Bearer".
 */
export interface BostaCreateDelivery {
  businessReference: string;
  /**
   * The same for every try at one parcel. Bosta's API file says it "should not
   * be duplicated" but not what happens to a repeat, so it is a second net,
   * never the proof that no parcel exists.
   */
  uniqueBusinessReference: string;
  receiverFirstName: string;
  receiverLastName: string;
  receiverPhone: string;
  city: string;
  firstLine: string;
  secondLine?: string;
  districtName?: string;
  codAmount: number;
  itemsCount: number;
  description: string;
  notes?: string;
}

/** Failures before any byte was sent: the request certainly did not arrive. */
const NEVER_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

class BostaRateLimited extends Error {
  constructor(readonly retryAfterMs: number | null) {
    super("Bosta rate limit");
  }
}

export class BostaClient {
  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = "https://app.bosta.co",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    // Bosta limits how fast one key may call it: on 429 wait (as long as it
    // asks, or 2 s, 4 s, 8 s) and try again before giving up.
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.callOnce<T>(method, path, body);
      } catch (error) {
        if (!(error instanceof BostaRateLimited) || attempt >= 3) {
          throw error instanceof BostaRateLimited
            ? new BostaApiError("bosta-unavailable", "Bosta answered 429: Too many requests.")
            : error;
        }
        await new Promise((r) => setTimeout(r, error.retryAfterMs ?? 2_000 * 2 ** attempt));
      }
    }
  }

  private async callOnce<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: this.apiKey,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
        // Never followed: the answer of another address says nothing about ours.
        redirect: "manual",
      });
    } catch (error) {
      // A timeout or a cut connection: the request may have arrived.
      const code = ((error as { cause?: { code?: unknown } } | null)?.cause ?? {}).code;
      throw new BostaApiError(
        "bosta-unavailable",
        "Bosta could not be reached.",
        !(typeof code === "string" && NEVER_CONNECTED.has(code)),
      );
    }
    if (response.status === 429) {
      const after = Number(response.headers.get("retry-after"));
      throw new BostaRateLimited(Number.isFinite(after) && after > 0 ? Math.min(after, 30) * 1000 : null);
    }
    if (response.status === 401 || response.status === 403) {
      throw new BostaApiError(
        "bosta-unauthorized",
        "Bosta rejected the API key.",
      );
    }
    const payload = (await response.json().catch(() => null)) as {
      success?: boolean;
      message?: string;
      data?: unknown;
    } | null;
    if (response.status === 400 && payload?.message === "Delivery not found.") {
      throw new BostaApiError(
        "bosta-not-found",
        "Bosta has no delivery with that tracking number.",
      );
    }
    if (!response.ok || !payload || payload.success === false) {
      throw new BostaApiError(
        "bosta-unavailable",
        `Bosta answered ${response.status}${payload?.message ? `: ${payload.message}` : ""}.`,
        // Only a plain 4xx is a refusal. A 5xx, a 2xx that isn't a success, or
        // "timed out", "conflict", "too early" may still have been applied.
        !(response.status >= 400 && response.status < 500) || [408, 409, 425].includes(response.status),
        response.status < 500 && (payload !== null || !response.ok),
      );
    }
    return payload.data as T;
  }

  /** One delivery by its tracking number, with its timeline. */
  async getDelivery(trackingNumber: string): Promise<BostaDelivery> {
    const data = await this.call<RawDelivery>(
      "GET",
      `/api/v2/deliveries/business/${encodeURIComponent(trackingNumber.trim())}`,
    );
    return toDelivery(data);
  }

  /**
   * Creates a delivery (type 10 = Deliver). Address fields follow Bosta's
   * "format a Bosta address" guide: city name + firstLine (> 5 characters).
   * The response shape isn't in Bosta's readable docs, so both `_id` and
   * `trackingNumber` are read defensively.
   */
  async createDelivery(input: BostaCreateDelivery): Promise<{ id: string; trackingNumber: string }> {
    const data = await this.call<Record<string, unknown>>("POST", "/api/v2/deliveries?apiVersion=1", {
      type: 10,
      specs: {
        packageType: "Parcel",
        size: "SMALL",
        packageDetails: { itemsCount: input.itemsCount, description: input.description.slice(0, 200) },
      },
      cod: input.codAmount,
      dropOffAddress: {
        city: input.city,
        firstLine: input.firstLine,
        ...(input.secondLine ? { secondLine: input.secondLine } : {}),
        ...(input.districtName ? { districtName: input.districtName } : {}),
      },
      receiver: {
        firstName: input.receiverFirstName,
        lastName: input.receiverLastName || "-",
        phone: input.receiverPhone,
      },
      businessReference: input.businessReference,
      uniqueBusinessReference: input.uniqueBusinessReference,
      ...(input.notes ? { notes: input.notes.slice(0, 500) } : {}),
      allowToOpenPackage: false,
    });
    const trackingNumber = data.trackingNumber ?? (data.delivery as Record<string, unknown> | undefined)?.trackingNumber;
    const id = data._id ?? (data.delivery as Record<string, unknown> | undefined)?._id;
    if (trackingNumber === undefined || id === undefined) {
      throw new BostaApiError("bosta-unavailable", "Bosta created the delivery but returned no tracking number.", true);
    }
    return { id: String(id), trackingNumber: String(trackingNumber) };
  }

  /** Airway bills for up to 50 deliveries as one PDF (Bosta emails larger batches). */
  async massAwb(trackingNumbers: string[], lang: "ar" | "en" = "ar"): Promise<Buffer> {
    const data = await this.call<unknown>("POST", "/api/v2/deliveries/mass-awb", {
      trackingNumbers: trackingNumbers.join(","),
      requestedAwbType: "A6",
      lang,
    });
    const base64 = typeof data === "string" ? data : (data as { data?: string; awb?: string } | null)?.data ?? (data as { awb?: string } | null)?.awb;
    if (typeof base64 !== "string" || base64.length === 0) {
      throw new BostaApiError("bosta-unavailable", "Bosta returned no label file.");
    }
    return Buffer.from(base64, "base64");
  }

  /**
   * The business's deliveries, newest first. Bosta's API file documents no
   * paging for this call (checked 2026-12-29): `pageNumber`/`pageSize` may be
   * ignored, so callers must notice a page that repeats.
   */
  async searchDeliveries(
    pageNumber: number,
    pageSize = 50,
  ): Promise<BostaDelivery[]> {
    return this.search({ pageNumber, pageSize });
  }

  /**
   * Deliveries Bosta finds for a reference (documented filter). Whether it
   * matches exactly isn't documented: callers compare the references again.
   */
  async searchByReference(businessReference: string): Promise<BostaDelivery[]> {
    return this.search({ businessReference });
  }

  private async search(body: Record<string, unknown>): Promise<BostaDelivery[]> {
    const data = await this.call<{ deliveries?: RawDelivery[] }>("POST", "/api/v2/deliveries/search", body);
    // An answer without the list is not "no deliveries": reading it that way
    // once ended the history early.
    if (!Array.isArray(data?.deliveries)) {
      throw new BostaApiError("bosta-unavailable", "Bosta answered without a list of deliveries.");
    }
    return data.deliveries.map(toDelivery);
  }
}
