import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const configuredKey = process.env.RESUME_ENCRYPTION_KEY;
if (configuredKey && !/^[a-f0-9]{64}$/i.test(configuredKey)) {
  throw new Error("RESUME_ENCRYPTION_KEY deve ter 64 caracteres hexadecimais.");
}
const key = configuredKey && Buffer.from(configuredKey, "hex");
export const encryptResumes = Boolean(key);

export function seal(value: Buffer, context: string) {
  if (!key) return value;
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

export function unseal(value: Buffer, context: string) {
  if (!key || value.length < 28) throw new Error("Não foi possível descriptografar o currículo.");
  const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]);
}
