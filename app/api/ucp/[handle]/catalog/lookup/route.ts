import { MAX_LOOKUP, lookupCatalog, ucpMeta } from "@/lib/ordering/catalog";
import { ucpRequest } from "@/lib/ordering/ucp-http";

/** UCP catalog lookup: POST /api/ucp/{handle}/catalog/lookup ({ ids: [product or variant ids] }). */
export async function POST(request: Request, ctx: RouteContext<"/api/ucp/[handle]/catalog/lookup">) {
  const { handle } = await ctx.params;
  const ready = await ucpRequest(request, handle, true);
  if (ready instanceof Response) return ready;
  const ids = Array.isArray(ready.body.ids) ? ready.body.ids.filter((id): id is string => typeof id === "string") : [];
  if (!ids.length) return Response.json({ messages: [{ type: "error", code: "invalid_request", content: "ids is required." }] }, { status: 400 });
  if (ids.length > MAX_LOOKUP) return Response.json({ messages: [{ type: "error", code: "request_too_large", content: `At most ${MAX_LOOKUP} ids at a time.` }] }, { status: 400 });
  const { products, missing } = lookupCatalog(ready.catalog.products, ids);
  return Response.json({
    ucp: ucpMeta(),
    products,
    ...(missing.length ? { messages: missing.map((id) => ({ type: "info", code: "not_found", path: `$.ids[${ids.indexOf(id)}]`, content: `Not in the catalogue: ${id}` })) } : {}),
  });
}
