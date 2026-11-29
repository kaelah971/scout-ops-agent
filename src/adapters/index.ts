// Adapter wiring. Real Jev / Pinecone / Sprite implementations plug in here once their
// current APIs are verified against official docs. Until then, these report "unavailable"
// rather than inventing answers.
import type { Assessor, MemoryStore, SpriteRuntime } from "./types.ts";

export const QUESTION_SET_VERSION = "scout-q1";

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

export function adaptersFromEnv(): Adapters {
  return {
    assessor: new UnavailableAssessor("jev", "Jev (TypeSafe AI) is not configured: assessment unavailable."),
    memory: new UnavailableMemory("pinecone", "Pinecone is not configured: incident memory skipped."),
    sprite: new UnavailableSprite("Fly Sprite adapter is not configured."),
  };
}
