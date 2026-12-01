import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const sessionLifetime = 7 * 24 * 60 * 60;
export const newToken = () => randomBytes(32).toString("hex");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

function derive(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 ** 2 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

export async function hashPassword(password: string) {
  const salt = newToken();
  const key = await derive(password, salt);
  return `${salt}:${key.toString("hex")}`;
}

export async function checkPassword(password: string, stored?: string) {
  const [salt, hash] = (stored ?? `${"0".repeat(64)}:${"0".repeat(128)}`).split(":") as [string, string];
  const key = await derive(password, salt);
  return timingSafeEqual(key, Buffer.from(hash, "hex")) && Boolean(stored);
}
