export const RUN_TIMEOUT_MS = 60 * 60 * 1000;
export const RUN_IDLE_NOTICE_MS = 10 * 60 * 1000;

export function runTimeoutMs(requested) {
  return Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, RUN_TIMEOUT_MS) : RUN_TIMEOUT_MS;
}
