// GitHub through the Sprites connector gateway. The credential never enters the Sprite:
// the gateway attaches it and checks the connector's access policy on every call.
//
// Used for the one thing an ops agent should do when it refuses to act: leave a ticket a
// human will actually see, with the evidence attached.
export interface IssueSink {
  name: string;
  configured(): boolean;
  file(input: { incidentId: string; title: string; body: string; labels?: string[] }): Promise<{ ok: boolean; url?: string; note?: string }>;
}

export class GitHubIssues implements IssueSink {
  name = "github";
  private base: string;
  private repo: string;
  constructor(opts: { base: string; repo: string }) {
    this.base = opts.base.replace(/\/$/, "");
    this.repo = opts.repo;
  }
  configured() {
    return true;
  }
  async file(input: { incidentId: string; title: string; body: string; labels?: string[] }) {
    try {
      const res = await fetch(`${this.base}/repos/${this.repo}/issues`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: input.title.slice(0, 240), body: input.body.slice(0, 60_000), labels: input.labels ?? [] }),
        signal: AbortSignal.timeout(15_000),
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, note: `GitHub ${res.status}: ${text.slice(0, 200)}` };
      const json = JSON.parse(text) as { html_url?: string; number?: number };
      return { ok: true, url: json.html_url, note: `issue #${json.number}` };
    } catch (err) {
      return { ok: false, note: `GitHub call failed: ${String((err as Error).message ?? err).slice(0, 200)}` };
    }
  }
}

export class NoIssueSink implements IssueSink {
  name = "none";
  private reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
  configured() {
    return false;
  }
  async file() {
    return { ok: false, note: this.reason };
  }
}
