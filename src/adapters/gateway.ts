// What connectors this Sprite can actually see. Read from the gateway itself, not from
// our own configuration, so the console cannot claim a connector that isn't there.
export interface GatewayConnector {
  provider: string;
  id: string;
  account?: string | null;
  gateway_base_url?: string;
}

export async function listGatewayConnectors(): Promise<{ ok: boolean; connectors: GatewayConnector[]; note?: string }> {
  try {
    const res = await fetch("https://api.sprites.dev/v1/gateway/list", { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return { ok: false, connectors: [], note: `gateway answered ${res.status}` };
    const j = (await res.json()) as { connections?: any[] };
    return {
      ok: true,
      connectors: (j.connections ?? []).map((c) => ({ provider: String(c.provider), id: String(c.id), account: c.provider_account_name ?? c.display_name ?? null, gateway_base_url: c.gateway_base_url })),
    };
  } catch (err) {
    return { ok: false, connectors: [], note: String((err as Error).message ?? err).slice(0, 160) };
  }
}
