/**
 * Remembers whether any order might still be `pending`, so the 15-minute
 * pending-order-sweep can skip its database query (and so let Neon stay asleep)
 * when there is nothing to sweep.
 *
 * Safety rules — a real pending order must never be silently missed:
 *  - A fresh process starts with "possible = true", so the first sweep after any
 *    cold start always checks the database for orders created before it started.
 *  - Creating an order flips it back to "possible".
 *  - Orders can be created on another instance, so even when the flag is false
 *    every SAFETY_RECHECK_EVERY-th sweep still checks the database.
 *  - The flag only goes false after a COUNT of pending orders returned 0.
 */
export const SAFETY_RECHECK_EVERY = 4; // 4 × 15 min = hourly

export class PendingOrderTracker {
  private possible = true;
  private skippedSinceCheck = 0;

  /** An order was just created in the pending state (or may have become pending). */
  markPossible(): void {
    this.possible = true;
    this.skippedSinceCheck = 0;
  }

  /** Should this sweep tick query the database? */
  shouldCheck(): boolean {
    if (this.possible) return true;
    this.skippedSinceCheck++;
    if (this.skippedSinceCheck >= SAFETY_RECHECK_EVERY) {
      this.skippedSinceCheck = 0;
      return true;
    }
    return false;
  }

  /** Record how many pending orders (stale or not) a database check found. */
  recordPendingCount(count: number): void {
    this.possible = count > 0;
    this.skippedSinceCheck = 0;
  }

  /** Test helper: back to the start-of-process state. */
  reset(): void {
    this.possible = true;
    this.skippedSinceCheck = 0;
  }
}

/** Process-wide instance (state is per Cloud Run instance, by design). */
export const pendingOrderTracker = new PendingOrderTracker();
