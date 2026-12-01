import { ucpMeta } from "@/lib/ordering/catalog";
import { ucpError, ucpRequest } from "@/lib/ordering/ucp-http";

/** UCP get_product: POST /api/ucp/{handle}/catalog/product ({ id: product id }). */
export async function POST(request: Request, ctx: RouteContext<"/api/ucp/[handle]/catalog/product">) {
  const { handle } = await ctx.params;
  const ready = await ucpRequest(request, handle, true);
  if (ready instanceof Response) return ready;
  const id = typeof ready.body.id === "string" ? ready.body.id : "";
  if (!id) return Response.json({ messages: [{ type: "error", code: "invalid_request", content: "id is required." }] }, { status: 400 });
  const product = ready.catalog.products.find((p) => p.id === id || p.variants.some((v) => v.id === id));
  if (!product) return ucpError("not_found", `Not in the catalogue: ${id}`);
  return Response.json({ ucp: ucpMeta(), product });
}
