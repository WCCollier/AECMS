import { Dataset } from './dataset.schema';
import { checksumOf } from './identity/public-payload';

/**
 * The server-side content hash of a dataset (Phase A idempotency): SHA-256 of the canonical, validated payload
 * WITHOUT `generated_at` (restamped on every export run) and `wave` (a label, never identity). Callers must hash
 * the output of parseDataset(), so unknown keys are already stripped and defaults applied.
 */
export function datasetContentHash(dataset: Dataset | Record<string, unknown>): string {
  const { generated_at: _g, wave: _w, ...rest } = dataset as Record<string, unknown>;
  return checksumOf(rest);
}
