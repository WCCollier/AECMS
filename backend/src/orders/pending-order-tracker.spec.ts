import { PendingOrderTracker, SAFETY_RECHECK_EVERY } from './pending-order-tracker';

describe('PendingOrderTracker', () => {
  it('checks the database on a fresh process (orders may predate this instance)', () => {
    expect(new PendingOrderTracker().shouldCheck()).toBe(true);
  });

  it('stops checking once a count shows no pending orders', () => {
    const t = new PendingOrderTracker();
    t.recordPendingCount(0);
    expect(t.shouldCheck()).toBe(false);
  });

  it('keeps checking while pending orders remain', () => {
    const t = new PendingOrderTracker();
    t.recordPendingCount(2);
    expect(t.shouldCheck()).toBe(true);
    expect(t.shouldCheck()).toBe(true);
  });

  it('resumes immediately when an order is created', () => {
    const t = new PendingOrderTracker();
    t.recordPendingCount(0);
    t.markPossible();
    expect(t.shouldCheck()).toBe(true);
  });

  it('still rechecks periodically while idle, to catch orders created on another instance', () => {
    const t = new PendingOrderTracker();
    t.recordPendingCount(0);
    const results = Array.from({ length: SAFETY_RECHECK_EVERY }, () => t.shouldCheck());
    expect(results.slice(0, -1).every((r) => r === false)).toBe(true);
    expect(results[results.length - 1]).toBe(true);
  });

  it('keeps the flag set when an order is created while a sweep is counting', () => {
    const t = new PendingOrderTracker();
    const gen = t.generation(); // sweep starts
    t.markPossible(); // checkout commits mid-sweep
    t.recordPendingCount(0, gen); // sweep's count (taken before the insert) says 0
    expect(t.shouldCheck()).toBe(true);
    expect(t.shouldCheck()).toBe(true);
  });

  it('clears the flag when nothing changed during the sweep', () => {
    const t = new PendingOrderTracker();
    const gen = t.generation();
    t.recordPendingCount(0, gen);
    expect(t.shouldCheck()).toBe(false);
  });
});
