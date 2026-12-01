import "server-only";
import { hit } from "@/lib/limits";
import { ipTrustFromEnv, trustedClientIp } from "@/lib/a2a/client-ip";
import { publicCatalog } from "./store";
import { ucpMeta } from "./catalog";

type Catalog = NonNullable<Awaited<ReturnType<typeof publicCatalog>>>;

/** A UCP business error: HTTP 200 with ucp.status "error" (the spec's convention). */
export const ucpError = (code: string, content: string, status = 200) =>
  Response.json({ ucp: { ...ucpMeta(), status: "error" }, messages: [{ type: "error", code, content }] }, { status });

/**
 * The shared steps of a public UCP request: a rate limit per caller (and per business), the business's
 * catalogue (404 when it doesn't take orders), and the JSON body.
 */
export async function ucpRequest(request: Request, handle: string, readBody: boolean): Promise<{ catalog: Catalog; body: Record<string, unknown> } | Response> {
  const ip = trustedClientIp(request.headers, ipTrustFromEnv()) ?? "untrusted";
  let limit = await hit("ucpPerIp", `${ip}->${handle.toLowerCase()}`);
  if (limit.allowed) limit = await hit("ucpPerBusiness", handle.toLowerCase());
  if (!limit.allowed) return Response.json({ messages: [{ type: "error", code: "rate_limited", content: "Too many requests. Try again shortly." }] }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } });
  const catalog = await publicCatalog(handle);
  if (!catalog) return Response.json({ messages: [{ type: "error", code: "not_found", content: "This business doesn't take orders through AGENTME." }] }, { status: 404 });
  if (!readBody) return { catalog, body: {} };
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ messages: [{ type: "error", code: "invalid_request", content: "The request body must be a JSON object." }] }, { status: 400 });
  return { catalog, body: body as Record<string, unknown> };
}
