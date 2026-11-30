// Outbound alerting. An ops agent that decides "a human is needed" and tells nobody is not
// an ops agent. Slack goes through the connector gateway, so no bot token lives here.
export interface Notifier {
  name: string;
  configured(): boolean;
  send(input: { incidentId: string; title: string; text: string }): Promise<{ ok: boolean; note?: string }>;
}

export class SlackNotifier implements Notifier {
  name = "slack";
  private base: string;
  private channel: string;
  constructor(opts: { base: string; channel: string }) {
    this.base = opts.base.replace(/\/$/, "");
    this.channel = opts.channel;
  }
  configured() {
    return true;
  }
  async send(input: { incidentId: string; title: string; text: string }) {
    try {
      const res = await fetch(`${this.base}/chat.postMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channel: this.channel, text: `${input.title}\n${input.text}` }),
        signal: AbortSignal.timeout(10_000),
      });
      const body = await res.text();
      if (!res.ok) return { ok: false, note: `Slack ${res.status}: ${body.slice(0, 160)}` };
      const json = JSON.parse(body) as { ok?: boolean; error?: string };
      return json.ok ? { ok: true } : { ok: false, note: `Slack rejected: ${json.error ?? "unknown"}` };
    } catch (err) {
      return { ok: false, note: `Slack call failed: ${String((err as Error).message ?? err).slice(0, 160)}` };
    }
  }
}

export class NoNotifier implements Notifier {
  name = "none";
  private reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
  configured() {
    return false;
  }
  async send() {
    return { ok: false, note: this.reason };
  }
}
