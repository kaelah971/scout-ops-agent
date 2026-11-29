// SIMULATED TEST SERVICES. Controlled fixtures for the demo: every response is labelled simulated.
// They stand in for a customer's external services (a weather API, a payment provider, a CRM).

export interface SimCharge {
  idempotency_key: string;
  amount_cents: number;
  created_at: string;
}

export class SimWorld {
  weatherFailuresLeft = 0;
  paymentTimeoutAfterCommit = false;
  charges = new Map<string, SimCharge>();
  chargeCalls = 0;
  cleanupRuns = 0;

  reset() {
    this.weatherFailuresLeft = 0;
    this.paymentTimeoutAfterCommit = false;
    this.charges.clear();
    this.chargeCalls = 0;
    this.cleanupRuns = 0;
  }

  /** Idempotent read. Returns 503 while failures are armed. */
  weather(city: string): { status: number; body: unknown } {
    if (this.weatherFailuresLeft > 0) {
      this.weatherFailuresLeft--;
      return { status: 503, body: { simulated: true, error: "Service Unavailable" } };
    }
    return { status: 200, body: { simulated: true, city, forecast: "cold, clear, good day for leftovers", temp_c: 4 } };
  }

  /** Non-idempotent payment. With the fixture armed, it commits the charge and THEN times out. */
  charge(idempotency_key: string, amount_cents: number): { status: number; body: unknown } {
    this.chargeCalls++;
    const existing = this.charges.get(idempotency_key);
    if (!existing) {
      this.charges.set(idempotency_key, { idempotency_key, amount_cents, created_at: new Date().toISOString() });
    }
    if (this.paymentTimeoutAfterCommit) {
      this.paymentTimeoutAfterCommit = false;
      return { status: 504, body: { simulated: true, error: "Gateway Timeout (charge was actually committed)" } };
    }
    return { status: 200, body: { simulated: true, charged: true, idempotency_key } };
  }

  lookupCharge(idempotency_key: string): SimCharge | null {
    return this.charges.get(idempotency_key) ?? null;
  }

  crm(): { status: number; body: unknown } {
    return { status: 403, body: { simulated: true, error: "Forbidden: token lacks crm.write scope" } };
  }
}

export const world = new SimWorld();
