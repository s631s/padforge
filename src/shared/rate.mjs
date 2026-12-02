/**
 * Reports per second in each complete 1-second bucket. The newest bucket is still
 * filling, so it is left out. Leading empty buckets are dropped so the first
 * second of a new connection is not reported as 0. A zero after reports have
 * started is kept: that is a real gap. `now` is on the same clock as `times`.
 */
export function secondRates(times, { seconds = 5, now = 0 } = {}) {
  if (seconds < 2 || !times?.length) return null;
  const start = now - seconds * 1000;
  const buckets = new Array(seconds).fill(0);
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (t < start || t > now) continue;
    buckets[Math.min(seconds - 1, Math.floor((t - start) / 1000))]++;
  }
  const complete = buckets.slice(0, seconds - 1);
  const first = complete.findIndex(v => v > 0);
  if (first < 0) return null;
  const used = complete.slice(first);
  const sum = used.reduce((a, b) => a + b, 0);
  return { min: Math.min(...used), max: Math.max(...used), avg: sum / used.length, seconds: used.length, buckets: used };
}
