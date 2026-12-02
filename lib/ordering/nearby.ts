import "server-only";

/**
 * Postcode districts near a business, for "Suggest districts near you" (Delivery). From postcodes.io,
 * the free, open UK postcode service: only the business's own district ("SW1A") is sent, nothing about
 * customers. POSTCODES_API_BASE points tests at a local stand-in.
 */
const base = () => (process.env.POSTCODES_API_BASE?.trim() || "https://api.postcodes.io").replace(/\/$/, "");

export async function nearbyDistricts(district: string, radiusMetres = 2000): Promise<string[] | null> {
  if (!/^[A-Z]{1,2}\d[A-Z\d]?$/.test(district)) return null;
  try {
    const res = await fetch(`${base()}/outcodes/${encodeURIComponent(district)}/nearest?limit=12&radius=${Math.min(25000, Math.max(500, radiusMetres))}`, { signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) return null;
    const body = (await res.json()) as { result?: { outcode?: string }[] | null };
    const found = (body.result ?? []).map((r) => String(r.outcode ?? "").toUpperCase()).filter((o) => /^[A-Z]{1,2}\d[A-Z\d]?$/.test(o));
    return [...new Set([district, ...found])].slice(0, 12);
  } catch {
    return null;
  }
}
