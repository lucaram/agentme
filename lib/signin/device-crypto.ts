import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";

/**
 * Device keys: each browser makes an ECDSA P-256 key pair whose private half can't be exported, keeps it,
 * and sends us the public half. To sign in it signs a one-time challenge; we check the signature here.
 * Pure (no database), so it's unit-tested on its own.
 */

const B64URL_32 = /^[A-Za-z0-9_-]{43}$/;

/** The public half of a device key, exactly: no private part ("d"), no extras. */
export const DeviceJwk = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: z.string().regex(B64URL_32), y: z.string().regex(B64URL_32) }).strict();
export type DeviceJwk = z.infer<typeof DeviceJwk>;

export type DevicePurpose = "signup" | "device-login" | "passkey-login" | "link" | "device-request" | "device-claim" | "recovery-request" | "recovery-code" | "recovery-finish";

/**
 * What a device signs: what it's for, the site it's on and the challenge, so a signature made for one
 * purpose (or on another site) can never be used for another.
 */
export const deviceMessage = (purpose: DevicePurpose, origin: string, challenge: string) => `AGENTME ${purpose}\n${origin}\n${challenge}`;

/** Does `signature` (base64url, the raw r‖s a browser makes) sign `message` with this key? Never throws. */
export function verifyDeviceSignature(jwk: DeviceJwk, message: string, signature: string): boolean {
  if (!/^[A-Za-z0-9_-]{80,100}$/.test(signature)) return false;
  try {
    const key = createPublicKey({ key: { ...jwk }, format: "jwk" });
    return verify("sha256", Buffer.from(message, "utf8"), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}

/** A short name for the device ("iPhone", "Windows laptop") from what the browser reports. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows computer";
  if (/CrOS/.test(ua)) return "Chromebook";
  if (/Linux/.test(ua)) return "Linux computer";
  return "This device";
}
