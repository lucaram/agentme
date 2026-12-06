"use client";

/**
 * This device's key for AGENTME: an ECDSA P-256 key pair made by the browser with its private half marked
 * non-extractable, so it can sign but can never be read or copied out (not even by AGENTME's own code).
 * It's kept in the browser's IndexedDB, next to whose account it opens ("Continue as Luca").
 * Everything here fails quietly: without storage (private windows, cleared data) there's simply no key,
 * and the passkey signs in instead.
 */

export type StoredKey = { id: string; userId: string; handle: string | null; name: string | null; privateKey: CryptoKey; createdAt: number };
export type NewDeviceKey = { privateKey: CryptoKey; jwk: { kty: string; crv: string; x: string; y: string } };

const DB = "agentme-device", STORE = "keys";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

/** The keys kept on this device, newest first. */
export async function storedKeys(): Promise<StoredKey[]> {
  try {
    return ((await run("readonly", (s) => s.getAll())) as StoredKey[]).sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

/** Keeps a key (one per account on this device: a newer one replaces the old). */
export async function keepKey(key: NewDeviceKey, signedIn: { keyId: string; userId: string; handle: string | null; name: string | null }) {
  try {
    for (const old of (await storedKeys()).filter((k) => k.userId === signedIn.userId)) await run("readwrite", (s) => s.delete(old.id));
    await run("readwrite", (s) => s.put({ id: signedIn.keyId, userId: signedIn.userId, handle: signedIn.handle, name: signedIn.name, privateKey: key.privateKey, createdAt: Date.now() } satisfies StoredKey));
  } catch { /* no storage: the passkey signs in next time */ }
}

/** Updates the name shown on "Continue as …" (after onboarding, or a new handle). */
export async function renameKey(id: string, handle: string | null, name: string | null) {
  try {
    const key = (await storedKeys()).find((k) => k.id === id);
    if (key) await run("readwrite", (s) => s.put({ ...key, handle, name }));
  } catch { /* nothing to update */ }
}

export async function forgetKey(id: string) {
  try { await run("readwrite", (s) => s.delete(id)); } catch { /* already gone */ }
}

/** A new key pair; the private half can sign, and can't be exported. */
export async function newDeviceKey(): Promise<NewDeviceKey | null> {
  try {
    if (!globalThis.crypto?.subtle || !("indexedDB" in globalThis)) return null;
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const { kty, crv, x, y } = await crypto.subtle.exportKey("jwk", pair.publicKey);
    return kty && crv && x && y ? { privateKey: pair.privateKey, jwk: { kty, crv, x, y } } : null;
  } catch {
    return null;
  }
}

/** What a device signs (the same text the server checks: lib/signin/device-crypto.ts). */
export const deviceMessage = (purpose: "signup" | "device-login" | "passkey-login" | "link" | "device-request" | "device-claim", challenge: string) => `AGENTME ${purpose}\n${window.location.origin}\n${challenge}`;

/** Signs `message` with the key: the raw r‖s signature, base64url. */
export async function signWith(privateKey: CryptoKey, message: string): Promise<string> {
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(message)));
  let binary = "";
  for (const byte of signature) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** What unlocks this device, for the button: "Face ID", "Windows Hello"… */
export function unlockName(): string {
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return "Face ID";
  if (/Macintosh/.test(ua)) return "Touch ID";
  if (/Windows/.test(ua)) return "Windows Hello";
  if (/Android/.test(ua)) return "your fingerprint";
  return "your device";
}

/** Signed out on purpose on this device: don't sign straight back in. */
const SIGNED_OUT = "agentme:signed-out";
export const markSignedOut = (on: boolean) => { try { if (on) localStorage.setItem(SIGNED_OUT, "1"); else localStorage.removeItem(SIGNED_OUT); } catch { /* fine */ } };
export const signedOutHere = () => { try { return localStorage.getItem(SIGNED_OUT) === "1"; } catch { return false; } };
