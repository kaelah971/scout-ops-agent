// Evidence export to Box. The passport is the product's artefact, so being able to file it
// where a team already keeps documents matters more than another dashboard tab.
export interface Vault {
  name: string;
  configured(): boolean;
  upload(input: { name: string; content: string }): Promise<{ ok: boolean; id?: string; note?: string }>;
}

export class BoxVault implements Vault {
  name = "box";
  private base: string;
  private folder: string;
  constructor(opts: { base: string; folderId?: string }) {
    this.base = opts.base.replace(/\/$/, "");
    this.folder = opts.folderId ?? "0";
  }
  configured() {
    return true;
  }
  async upload(input: { name: string; content: string }) {
    try {
      const form = new FormData();
      form.append("attributes", JSON.stringify({ name: input.name, parent: { id: this.folder } }));
      form.append("file", new Blob([input.content], { type: "text/markdown" }), input.name);
      const res = await fetch(`${this.base}/upload/files/content`, { method: "POST", body: form, signal: AbortSignal.timeout(20_000) });
      const body = await res.text();
      if (!res.ok) return { ok: false, note: `Box ${res.status}: ${body.slice(0, 180)}` };
      const json = JSON.parse(body) as { entries?: Array<{ id?: string }> };
      return { ok: true, id: json.entries?.[0]?.id };
    } catch (err) {
      return { ok: false, note: `Box upload failed: ${String((err as Error).message ?? err).slice(0, 180)}` };
    }
  }
}

export class NoVault implements Vault {
  name = "none";
  private reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
  configured() {
    return false;
  }
  async upload() {
    return { ok: false, note: this.reason };
  }
}
