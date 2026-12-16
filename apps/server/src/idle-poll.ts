/** Bound discovery latency while reducing repeated empty polls. Active work resets immediately. */
export class IdlePoll {
  private waitMs = 250;
  next(idle: boolean): number {
    if (!idle) { this.waitMs = 250; return 0; }
    const wait = this.waitMs;
    this.waitMs = Math.min(1000, wait * 2);
    return wait;
  }
}
