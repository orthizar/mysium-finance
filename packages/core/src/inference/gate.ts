/**
 * The availability gate: the worker claims `llm` jobs only while this is open, so they wait without
 * spending attempts while the provider is down. The answer of `check` is kept for `ttlMs`.
 */
export class Gate {
  private up = false;
  private until = -Infinity;

  constructor(
    private readonly check: (signal: AbortSignal) => Promise<boolean>,
    private readonly ttlMs = 30_000,
    private readonly now: () => number = () => performance.now(),
  ) {}

  async open(): Promise<boolean> {
    if (this.now() < this.until) return this.up;
    let up = false;
    try {
      up = await this.check(AbortSignal.timeout(10_000));
    } catch {
      // down
    }
    this.up = up;
    this.until = this.now() + this.ttlMs;
    return up;
  }

  /** The provider asked to be left alone: closed until the next check is due. */
  trip(): void {
    this.up = false;
    this.until = this.now() + this.ttlMs;
  }

  /** Ask now, whatever is cached: after a failed call, to tell a provider that is down from a job that fails. */
  recheck(): Promise<boolean> {
    this.until = -Infinity;
    return this.open();
  }
}
