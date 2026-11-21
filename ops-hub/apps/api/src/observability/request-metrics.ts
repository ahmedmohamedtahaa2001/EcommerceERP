/**
 * In-memory request metrics per route (one API process). They reset on
 * restart; the database-backed backlog numbers are the durable ones.
 */
export interface RouteStats {
  route: string;
  count: number;
  clientErrors: number;
  serverErrors: number;
  errorRate: number | null;
  avgMs: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
}

/** Rounds to one decimal, keeping null. */
export function round1(value: number | null): number | null {
  return value === null ? null : Math.round(value * 10) / 10;
}

/** Nearest-rank percentile; null when there are no samples. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export class RequestMetrics {
  private readonly routes = new Map<
    string,
    { count: number; clientErrors: number; serverErrors: number; durations: number[] }
  >();

  constructor(private readonly maxSamples = 1000) {}

  record(route: string, statusCode: number, durationMs: number): void {
    let entry = this.routes.get(route);
    if (!entry) {
      entry = { count: 0, clientErrors: 0, serverErrors: 0, durations: [] };
      this.routes.set(route, entry);
    }
    entry.count += 1;
    if (statusCode >= 500) entry.serverErrors += 1;
    else if (statusCode >= 400) entry.clientErrors += 1;
    entry.durations.push(durationMs);
    if (entry.durations.length > this.maxSamples) entry.durations.shift();
  }

  snapshot(): RouteStats[] {
    return [...this.routes.entries()]
      .map(([route, e]) => {
        const sorted = [...e.durations].sort((a, b) => a - b);
        const avg =
          sorted.length === 0
            ? null
            : Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 10) / 10;
        return {
          route,
          count: e.count,
          clientErrors: e.clientErrors,
          serverErrors: e.serverErrors,
          errorRate:
            e.count === 0 ? null : Math.round(((e.clientErrors + e.serverErrors) / e.count) * 1000) / 1000,
          avgMs: avg,
          p50Ms: round1(percentile(sorted, 50)),
          p95Ms: round1(percentile(sorted, 95)),
        };
      })
      .sort((a, b) => b.count - a.count);
  }

  totals(): { requests: number; clientErrors: number; serverErrors: number; errorRate: number | null } {
    let requests = 0;
    let clientErrors = 0;
    let serverErrors = 0;
    for (const e of this.routes.values()) {
      requests += e.count;
      clientErrors += e.clientErrors;
      serverErrors += e.serverErrors;
    }
    return {
      requests,
      clientErrors,
      serverErrors,
      errorRate: requests === 0 ? null : Math.round(((clientErrors + serverErrors) / requests) * 1000) / 1000,
    };
  }
}
