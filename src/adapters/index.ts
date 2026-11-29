// Adapter wiring. Real Jev / Pinecone / Sprite implementations plug in here once their
// current APIs are verified against official docs. Until then, these report "unavailable"
// rather than inventing answers.
import { QUESTION_SET_VERSION, type Assessor, type MemoryStore, type SpriteRuntime } from "./types.ts";
import { JevAssessor, OpenRouterAssessor, PineconeMemory, FlySprite } from "./real.ts";

export { QUESTION_SET_VERSION };

export class UnavailableAssessor implements Assessor {
  name: string;
  private reason: string;
  constructor(name: string, reason: string) {
    this.name = name;
    this.reason = reason;
  }
  configured() {
    return false;
  }
  async assess() {
    return {
      status: "unavailable" as const,
      provider: this.name,
      question_set_version: QUESTION_SET_VERSION,
      note: this.reason,
    };
  }
}

export class UnavailableMemory implements MemoryStore {
  name: string;
  private reason: string;
  constructor(name: string, reason: string) {
    this.name = name;
    this.reason = reason;
  }
  configured() {
    return false;
  }
  async query() {
    return { status: "unavailable" as const, hits: [], note: this.reason };
  }
  async upsert() {
    return { status: "unavailable" as const, note: this.reason };
  }
}

export class UnavailableSprite implements SpriteRuntime {
  name = "fly-sprite";
  private reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
  configured() {
    return false;
  }
  async health() {
    return { ok: false, note: this.reason };
  }
  async exec() {
    return { available: false, note: this.reason };
  }
  async checkpoint() {
    return { available: false, note: this.reason };
  }
}

export interface Adapters {
  assessor: Assessor;
  memory: MemoryStore;
  sprite: SpriteRuntime;
}

/**
 * Connector (preferred, on a Sprite):  OPENROUTER_CONNECTOR_URL / TYPESAFE_CONNECTOR_URL / PINECONE_CONNECTOR_URL
 *   = https://api.sprites.dev/v1/gateway/<provider>/<connection_id>   (no key in this process)
 * Direct key (local dev):              TYPESAFE_API_KEY, or PINECONE_API_KEY + PINECONE_INDEX_HOST
 */
export function adaptersFromEnv(env: Record<string, string | undefined> = process.env): Adapters {
  let assessor: Assessor;
  if (env.OPENROUTER_CONNECTOR_URL)
    assessor = new OpenRouterAssessor({ base: env.OPENROUTER_CONNECTOR_URL, model: env.ASSESSOR_MODEL });
  else if (env.TYPESAFE_CONNECTOR_URL) assessor = new JevAssessor({ base: env.TYPESAFE_CONNECTOR_URL, model: env.JEV_MODEL, via: "connector" });
  else if (env.TYPESAFE_API_KEY)
    assessor = new JevAssessor({ base: env.TYPESAFE_BASE_URL ?? "https://api.typesafe.ai", apiKey: env.TYPESAFE_API_KEY, model: env.JEV_MODEL, via: "api_key" });
  else assessor = new UnavailableAssessor("jev", "No assessor configured (set OPENROUTER_CONNECTOR_URL): assessment unavailable.");

  let memory: MemoryStore;
  if (env.PINECONE_CONNECTOR_URL) memory = new PineconeMemory({ base: env.PINECONE_CONNECTOR_URL, namespace: env.PINECONE_NAMESPACE, via: "connector" });
  else if (env.PINECONE_API_KEY && env.PINECONE_INDEX_HOST) {
    const host = env.PINECONE_INDEX_HOST.startsWith("http") ? env.PINECONE_INDEX_HOST : `https://${env.PINECONE_INDEX_HOST}`;
    memory = new PineconeMemory({ base: host, apiKey: env.PINECONE_API_KEY, namespace: env.PINECONE_NAMESPACE, via: "api_key" });
  } else memory = new UnavailableMemory("pinecone", "Pinecone is not configured: incident memory skipped.");

  const spriteToken = env.SPRITE_TOKEN ?? env.SPRITES_TOKEN;
  const sprite: SpriteRuntime =
    spriteToken && env.SCOUT_TARGET_SPRITE
      ? new FlySprite({ token: spriteToken, target: env.SCOUT_TARGET_SPRITE, baseURL: env.SPRITES_API_URL })
      : new UnavailableSprite("Fly Sprite adapter is not configured (set SPRITE_TOKEN and SCOUT_TARGET_SPRITE).");

  return { assessor, memory, sprite };
}
