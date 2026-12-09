/** Seconds since the epoch, as the webhook tolerance check reads them; tests replace it. */
export const webhookClock: { now(): number } = {
  now: () => Date.now() / 1000,
};
