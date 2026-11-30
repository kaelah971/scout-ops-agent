// Adapter wiring. Everything is optional and reports "unavailable" rather than inventing
// results. On a Sprite, providers are reached through the connector gateway, so no key
// exists in this process.
import { QUESTION_SET_VERSION, type Assessor, type MemoryStore, type SpriteRuntime } from "./types.ts";
import { JevAssessor, OpenRouterAssessor, PineconeMemory, FlySprite } from "./real.ts";
import { GitHubIssues, NoIssueSink, type IssueSink } from "./github.ts";
import { SlackNotifier, NoNotifier, type Notifier } from "./notify.ts";
import { BoxVault, NoVault, type Vault } from "./box.ts";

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
    return { status: "unavailable" as const, provider: this.name, question_set_version: QUESTION_SET_VERSION, note: this.reason };
  }
}

export class UnavailableMemory implements MemoryStore {
  name = "pinecone";
  private reason: string;
  constructor(reason: string) {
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
  issues: IssueSink;
  notifier: Notifier;
  vault: Vault;
}

export function adaptersFromEnv(env: Record<string, string | undefined> = process.env): Adapters {
  let assessor: Assessor;
  if (env.OPENROUTER_CONNECTOR_URL) assessor = new OpenRouterAssessor({ base: env.OPENROUTER_CONNECTOR_URL, model: env.ASSESSOR_MODEL });
  else if (env.TYPESAFE_CONNECTOR_URL) assessor = new JevAssessor({ base: env.TYPESAFE_CONNECTOR_URL, model: env.JEV_MODEL, via: "connector" });
  else if (env.TYPESAFE_API_KEY)
    assessor = new JevAssessor({ base: env.TYPESAFE_BASE_URL ?? "https://api.typesafe.ai", apiKey: env.TYPESAFE_API_KEY, model: env.JEV_MODEL, via: "api_key" });
  else assessor = new UnavailableAssessor("none", "No assessor configured. Assessment recorded as unavailable.");

  let memory: MemoryStore;
  if (env.PINECONE_CONNECTOR_URL) memory = new PineconeMemory({ base: env.PINECONE_CONNECTOR_URL, namespace: env.PINECONE_NAMESPACE, via: "connector" });
  else if (env.PINECONE_API_KEY && env.PINECONE_INDEX_HOST) {
    const host = env.PINECONE_INDEX_HOST.startsWith("http") ? env.PINECONE_INDEX_HOST : `https://${env.PINECONE_INDEX_HOST}`;
    memory = new PineconeMemory({ base: host, apiKey: env.PINECONE_API_KEY, namespace: env.PINECONE_NAMESPACE, via: "api_key" });
  } else memory = new UnavailableMemory("Pinecone is not configured: incident memory skipped.");

  const spriteToken = env.SPRITE_TOKEN ?? env.SPRITES_TOKEN;
  const sprite: SpriteRuntime =
    spriteToken && env.SCOUT_TARGET_SPRITE
      ? new FlySprite({ token: spriteToken, target: env.SCOUT_TARGET_SPRITE, baseURL: env.SPRITES_API_URL })
      : new UnavailableSprite("Sprite actions are not configured (set SPRITE_TOKEN and SCOUT_TARGET_SPRITE).");

  const issues: IssueSink =
    env.GITHUB_CONNECTOR_URL && env.GITHUB_REPO
      ? new GitHubIssues({ base: env.GITHUB_CONNECTOR_URL, repo: env.GITHUB_REPO })
      : new NoIssueSink("GitHub connector is not configured (set GITHUB_CONNECTOR_URL and GITHUB_REPO).");

  const notifier: Notifier =
    env.SLACK_CONNECTOR_URL && env.SLACK_CHANNEL
      ? new SlackNotifier({ base: env.SLACK_CONNECTOR_URL, channel: env.SLACK_CHANNEL })
      : new NoNotifier("Slack is not configured (set SLACK_CONNECTOR_URL and SLACK_CHANNEL).");

  const vault: Vault =
    env.BOX_CONNECTOR_URL
      ? new BoxVault({ base: env.BOX_CONNECTOR_URL, folderId: env.BOX_FOLDER_ID })
      : new NoVault("Box is not configured (set BOX_CONNECTOR_URL).");

  return { assessor, memory, sprite, issues, notifier, vault };
}
