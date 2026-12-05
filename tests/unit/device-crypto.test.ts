import { describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import { DeviceJwk, deviceLabel, deviceMessage, verifyDeviceSignature } from "@/lib/signin/device-crypto";

// A device key as a browser makes it: P-256, the public half as a JWK, signatures as raw r‖s.
const device = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" }) as Record<string, string>;
  const jwk = DeviceJwk.parse({ kty, crv, x, y });
  const signs = (message: string) => sign("sha256", Buffer.from(message), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return { jwk, signs, privateJwk: privateKey.export({ format: "jwk" }) };
};

describe("device keys", () => {
  const origin = "https://agentme.app", challenge = "c".repeat(43);

  it("accept the device's own signature over the message for that purpose", () => {
    const d = device();
    const message = deviceMessage("device-login", origin, challenge);
    expect(verifyDeviceSignature(d.jwk, message, d.signs(message))).toBe(true);
  });

  it("reject another key, another purpose, another site or another challenge", () => {
    const d = device(), other = device();
    const message = deviceMessage("device-login", origin, challenge);
    const signature = d.signs(message);
    expect(verifyDeviceSignature(other.jwk, message, signature)).toBe(false);
    expect(verifyDeviceSignature(d.jwk, deviceMessage("signup", origin, challenge), signature)).toBe(false);
    expect(verifyDeviceSignature(d.jwk, deviceMessage("device-login", "https://evil.example", challenge), signature)).toBe(false);
    expect(verifyDeviceSignature(d.jwk, deviceMessage("device-login", origin, "d".repeat(43)), signature)).toBe(false);
  });

  it("reject malformed signatures without throwing", () => {
    const d = device();
    for (const bad of ["", "not base64!", "A".repeat(86), "A".repeat(200)]) expect(verifyDeviceSignature(d.jwk, "x", bad)).toBe(false);
  });

  it("only take the public half of a P-256 key", () => {
    const d = device();
    expect(DeviceJwk.safeParse(d.privateJwk).success).toBe(false); // has "d"
    expect(DeviceJwk.safeParse({ ...d.jwk, crv: "P-384" }).success).toBe(false);
    expect(DeviceJwk.safeParse({ ...d.jwk, kty: "RSA" }).success).toBe(false);
    expect(DeviceJwk.safeParse({ ...d.jwk, x: "short" }).success).toBe(false);
  });

  it("name the device from what the browser reports", () => {
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("iPhone");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Windows computer");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile")).toBe("Android phone");
    expect(deviceLabel(null)).toBe("This device");
  });
});
