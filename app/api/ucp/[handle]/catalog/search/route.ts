import { searchCatalog, ucpMeta, type SearchRequest } from "@/lib/ordering/catalog";
import { ucpRequest } from "@/lib/ordering/ucp-http";

/** UCP catalog search: POST /api/ucp/{handle}/catalog/search ({ query?, filters?, pagination? }). */
export async function POST(request: Request, ctx: RouteContext<"/api/ucp/[handle]/catalog/search">) {
  const { handle } = await ctx.params;
  const ready = await ucpRequest(request, handle, true);
  if (ready instanceof Response) return ready;
  const { body, catalog } = ready;
  const query = typeof body.query === "string" ? body.query.slice(0, 200) : undefined;
  const filters = (body.filters && typeof body.filters === "object" ? body.filters : undefined) as SearchRequest["filters"];
  const pagination = (body.pagination && typeof body.pagination === "object" ? body.pagination : undefined) as SearchRequest["pagination"];
  // Browsing by filters alone is allowed; with nothing at all, the whole catalogue (it's small).
  return Response.json({ ucp: ucpMeta(), ...searchCatalog(catalog.products, { query, filters, pagination }) });
}
