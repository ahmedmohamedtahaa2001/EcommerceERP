import type Redis from "ioredis";

import type { SessionRecord, SessionStore } from "./types";

interface StoredSession {
  userId: string;
  tenantId: string | null;
  expiresAt: string;
}

export class RedisSessionStore implements SessionStore {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = "auth:session:",
  ) {}

  async create(session: SessionRecord, ttlSeconds: number): Promise<void> {
    const stored: StoredSession = {
      userId: session.userId,
      tenantId: session.tenantId,
      expiresAt: session.expiresAt.toISOString(),
    };
    // A per-user index of tokens, so all of one user's sessions can end at once.
    const index = this.userIndex(session.userId);
    await this.redis
      .multi()
      .set(this.prefix + session.token, JSON.stringify(stored), "EX", ttlSeconds)
      .sadd(index, session.token)
      .expire(index, ttlSeconds)
      .exec();
  }

  async renew(session: SessionRecord, ttlSeconds: number): Promise<void> {
    const stored: StoredSession = {
      userId: session.userId,
      tenantId: session.tenantId,
      expiresAt: session.expiresAt.toISOString(),
    };
    // XX: only a session that still exists (not one ended meanwhile).
    await this.redis
      .multi()
      .set(this.prefix + session.token, JSON.stringify(stored), "EX", ttlSeconds, "XX")
      .expire(this.userIndex(session.userId), ttlSeconds)
      .exec();
  }

  async deleteAllForUser(userId: string): Promise<void> {
    const index = this.userIndex(userId);
    const tokens = await this.redis.smembers(index);
    const keys = tokens.map((t) => this.prefix + t);
    await this.redis.del(...keys, index);
  }

  private userIndex(userId: string): string {
    return `${this.prefix}user:${userId}`;
  }

  async get(token: string): Promise<SessionRecord | null> {
    const raw = await this.redis.get(this.prefix + token);
    if (!raw) {
      return null;
    }

    let stored: StoredSession;
    try {
      stored = JSON.parse(raw) as StoredSession;
    } catch {
      // An unreadable session is treated as absent, never as authenticated.
      return null;
    }

    return {
      token,
      userId: stored.userId,
      tenantId: stored.tenantId,
      expiresAt: new Date(stored.expiresAt),
    };
  }

  async delete(token: string): Promise<void> {
    await this.redis.del(this.prefix + token);
  }
}
