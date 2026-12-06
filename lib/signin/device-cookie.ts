import "server-only";
import { cookies } from "next/headers";

/**
 * Which device key this browser signed in with (just its id, not a secret), so logging out can forget
 * the device: that key is revoked on the server and deleted in the browser. HttpOnly: page scripts can't read it.
 */
const NAME = "agentme-device-key";

export async function rememberDeviceKey(keyId: string) {
  (await cookies()).set(NAME, keyId, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 400 * 86_400 });
}

/** The key this browser signed in with, to mark "This device" (it stays). */
export async function currentDeviceKey(): Promise<string | null> {
  return (await cookies()).get(NAME)?.value ?? null;
}

/** The key this browser signed in with (and forgets it). */
export async function takeDeviceKey(): Promise<string | null> {
  const store = await cookies();
  const keyId = store.get(NAME)?.value ?? null;
  if (keyId) store.delete(NAME);
  return keyId;
}
