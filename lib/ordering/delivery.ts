/**
 * Delivery by the business's own staff: postcodes, the address that goes into an order, and the fee as
 * its own cart line (so it's in the signed approval, the payment and the receipt). Pure; unit-tested.
 */
import { z } from "zod";
import type { CartLine } from "@/lib/mandates/cart";
import { DISTRICT } from "./catalog";

export type Way = "pickup" | "delivery";

/** "sw1a1aa" → "SW1A 1AA"; null if it isn't a full UK postcode. */
export function normalisePostcode(text: string): string | null {
  const clean = text.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = clean.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
  return m ? `${m[1]} ${m[2]}` : null;
}
/** "SW1A 1AA" → "SW1A": the district a business delivers to. */
export const districtOf = (postcode: string) => {
  const full = normalisePostcode(postcode);
  const district = full?.split(" ")[0] ?? null;
  return district && DISTRICT.test(district) ? district : null;
};

/** An address in My addresses (what the form sends). */
export const AddressInput = z.object({
  label: z.string().trim().min(1, "Give it a name, like Home.").max(40),
  line1: z.string().trim().min(1, "Add the first line of the address.").max(120),
  line2: z.string().trim().max(120).default(""),
  city: z.string().trim().min(1, "Add the town or city.").max(60),
  postcode: z.string().trim().transform((p, ctx) => normalisePostcode(p) ?? (ctx.addIssue({ code: "custom", message: "That doesn't look like a UK postcode." }), z.NEVER)),
  phone: z.string().trim().regex(/^\+?[\d\s()-]{6,24}$/, "Add a phone number the driver can call."),
  instructions: z.string().trim().max(200).default(""),
});
export type AddressFields = z.output<typeof AddressInput>;

/** What a business receives for a delivery: inside the approval the person signs. */
export type SharedAddress = Pick<AddressFields, "line1" | "line2" | "city" | "postcode" | "instructions">;
export const sharedAddress = (a: AddressFields): SharedAddress => ({ line1: a.line1, line2: a.line2, city: a.city, postcode: a.postcode, instructions: a.instructions });
/** "12 High Street, Flat 2, London SW1A 1AA" */
export const addressLine = (a: Pick<AddressFields, "line1" | "line2" | "city" | "postcode">) => [a.line1, a.line2, `${a.city} ${a.postcode}`].filter(Boolean).join(", ");

/** The delivery fee, as a line of the cart. */
export const deliveryLine = (businessAgentId: string, fee: number): CartLine => ({
  product_id: `gid://agentme/Delivery/${businessAgentId}`, variant_id: `gid://agentme/Delivery/${businessAgentId}/fee`, title: "Delivery", quantity: 1, unit_amount: fee,
});
export const isDeliveryLine = (l: Pick<CartLine, "variant_id">) => /^gid:\/\/agentme\/Delivery\//.test(l.variant_id);
/** What the items come to, without the delivery fee (for minimum orders). */
export const itemsTotal = (lines: CartLine[]) => lines.filter((l) => !isDeliveryLine(l)).reduce((n, l) => n + l.unit_amount * l.quantity, 0);

/**
 * The postcode inside a written address, tidied ("12 High St, London sw1a1aa" → "…SW1A 1AA"), and the
 * district it's in. Null postcode when the address has none.
 */
export function addressPostcode(address: string): { address: string; postcode: string | null; district: string | null } {
  const m = address.match(/\b([A-Za-z]{1,2}\d[A-Za-z\d]?)\s*(\d[A-Za-z]{2})\b/);
  const postcode = m ? normalisePostcode(`${m[1]}${m[2]}`) : null;
  if (!m || !postcode) return { address, postcode: null, district: null };
  return { address: address.replace(m[0], postcode), postcode, district: districtOf(postcode) };
}
