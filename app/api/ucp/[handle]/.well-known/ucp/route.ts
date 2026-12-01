import { ucpProfile } from "@/lib/ordering/catalog";
import { agentCardUrl, ucpEndpoint } from "@/lib/ordering/store";
import { ucpRequest } from "@/lib/ordering/ucp-http";

/** UCP business profile: GET /api/ucp/{handle}/.well-known/ucp (only while the business takes orders). */
export async function GET(request: Request, ctx: RouteContext<"/api/ucp/[handle]/.well-known/ucp">) {
  const { handle } = await ctx.params;
  const ready = await ucpRequest(request, handle, false);
  if (ready instanceof Response) return ready;
  return Response.json(ucpProfile(ucpEndpoint(ready.catalog.handle), agentCardUrl(ready.catalog.handle)), { headers: { "Cache-Control": "public, max-age=300" } });
}
