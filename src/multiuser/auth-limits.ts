import { isIP } from "node:net";

const windowMs = 15 * 60_000;
const maxEntries = 10_000;

export function authenticationAddress(address: string, edgeAddress: string | string[] | undefined, render: boolean) {
  if (render && typeof edgeAddress === "string" && isIP(edgeAddress)) return edgeAddress;
  return address;
}

export function createAuthLimits() {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  let inFlight = 0;
  function begin(ip: string, accountKey?: string, now = Date.now()) {
    const keys = [[`ip:${ip}`, 20]] as [string, number][];
    if (accountKey) keys.push([`login:${accountKey}`, 5]);
    const entries = keys.map(([key, limit]) => {
      const existing = attempts.get(key);
      return { key, limit, entry: existing && existing.resetAt > now ? existing : { count: 0, resetAt: now + windowMs } };
    });
    const blocked = entries.filter(({ limit, entry }) => entry.count >= limit);
    if (blocked.length) return Math.max(...blocked.map(({ entry }) => Math.ceil((entry.resetAt - now) / 1000)));
    if (inFlight >= 4 || attempts.size + entries.filter(({ key }) => !attempts.has(key)).length > maxEntries) return 15;
    for (const { key, entry } of entries) attempts.set(key, { ...entry, count: entry.count + 1 });
    inFlight++;
    return 0;
  }

  return {
    begin,
    finish: () => { inFlight--; },
    acceptLogin: (accountKey: string) => attempts.delete(`login:${accountKey}`),
    cleanup: (now: number) => {
      for (const [key, entry] of attempts) if (entry.resetAt <= now) attempts.delete(key);
    },
  };
}
