import { createHash } from "node:crypto";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import type { ProviderFetch } from "../connections/providers";
import type { ConnectionService } from "../connections/service";
import { metaAdapter } from "./meta/adapter";
import { openWaAdapter } from "./openwa/adapter";
import { type ProviderAccount, WHATSAPP_PROVIDERS, type WhatsAppAdapter, type WhatsAppProviderId } from "./types";

export const PROVIDER_KEY = "messages.whatsapp_provider";

export const isWhatsAppProvider = (v: unknown): v is WhatsAppProviderId => (WHATSAPP_PROVIDERS as readonly unknown[]).includes(v);

/** Every adapter SATURN has. A new provider is one more line here. */
export const whatsAppAdapters = (fetch?: ProviderFetch): readonly WhatsAppAdapter[] => [metaAdapter(fetch), openWaAdapter(fetch ? { fetch } : {})];

export interface ActiveWhatsApp {
  adapter: WhatsAppAdapter;
  account: ProviderAccount;
  /** Changes with any setting or secret of the connection: whether two sends came from the very same sender. */
  sender: string;
}

/**
 * Which provider carries a business's WhatsApp messages. The owner's choice
 * counts, also when that one is not connected: then nothing is sent, because
 * the other provider writes from another number. Without a choice it is the
 * one that is connected, Meta's first.
 */
export class WhatsAppGateway {
  private readonly adapters: readonly WhatsAppAdapter[];

  constructor(private readonly deps: {
    connections: Pick<ConnectionService, "credentialsFor">;
    settings?: { get<T>(tenantId: string, key: string, fallback: T): Promise<T> };
    fetch?: ProviderFetch;
    adapters?: readonly WhatsAppAdapter[];
  }) {
    this.adapters = deps.adapters ?? whatsAppAdapters(deps.fetch);
  }

  adapter(id: string): WhatsAppAdapter | null {
    return this.adapters.find((a) => a.id === id) ?? null;
  }

  async choice(tenantId: string): Promise<WhatsAppProviderId | null> {
    // Whoever sends needs to know it, also people who may not read settings.
    const stored = await runAsServer(async () => this.deps.settings?.get<{ provider?: unknown }>(tenantId, PROVIDER_KEY, {}));
    return isWhatsAppProvider(stored?.provider) ? stored.provider : null;
  }

  async account(tenantId: string, id: WhatsAppProviderId): Promise<ActiveWhatsApp | null> {
    const adapter = this.adapter(id);
    const account = adapter && (await this.deps.connections.credentialsFor(tenantId, id));
    if (!adapter || !account) return null;
    const sender = createHash("sha256").update(JSON.stringify([account.connectionId, account.config, account.secrets])).digest("hex").slice(0, 32);
    return { adapter, account, sender };
  }

  async active(tenantId: string): Promise<ActiveWhatsApp | null> {
    const chosen = await this.choice(tenantId);
    for (const id of chosen ? [chosen] : WHATSAPP_PROVIDERS) {
      const found = await this.account(tenantId, id);
      if (found) return found;
    }
    return null;
  }
}
