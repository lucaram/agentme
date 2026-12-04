/**
 * AP2 cart mandates: exactly what a person approves (items, prices, total, the business, how they get
 * it, what's shared with the business), in the Agent Payments Protocol's CartMandate shape with a
 * W3C PaymentRequest inside, plus AGENTME's context (who buys, from whom, which catalogue items).
 *
 * The whole mandate is reduced to one fingerprint (SHA-256 of its canonical JSON), and the person's
 * passkey signs a challenge made from that fingerprint and a one-time nonce. Change one penny, one
 * item or the business, and the fingerprint (and so the signature) no longer matches.
 */
import { createHash } from "node:crypto";
import { UCP_VERSION, exponent, fromMinor } from "@/lib/ordering/catalog";

export const AP2_VERSION = "0.2";
export const MANDATE_TYPE = "agentme.ap2.cart_mandate";

export type CartLine = { product_id: string; variant_id: string; title: string; quantity: number; /** Minor units. */ unit_amount: number };
export type CartMandateInput = {
  orderId: string;
  merchant: { agent_id: string | null; handle: string; name: string };
  buyer: { agent_id: string | null };
  currency: string;
  lines: CartLine[];
  /** When: from `at` (to `until`, a delivery's window); `asap` for "as soon as possible" (kept that soon from when it's paid). */
  fulfilment: { type: "pickup"; at: string; asap?: boolean } | { type: "delivery"; at: string; until?: string; asap?: boolean; district: string } | { type: "test" };
  /**
   * What the business will receive about the person: the name (pickup); the name, address and a phone
   * number for this delivery; and whether they agreed to hear about offers (unticked unless they chose it).
   */
  shared: { name?: string; phone?: string; address?: { line1: string; line2: string; city: string; postcode: string; instructions: string }; offers?: boolean };
  expiresAt: string;
};

type Money = { currency: string; value: string };
export type CartMandate = {
  type: typeof MANDATE_TYPE;
  ap2_version: string;
  ucp_version: string;
  contents: {
    id: string;
    user_cart_confirmation_required: true;
    payment_request: {
      method_data: { supported_methods: string }[];
      details: { id: string; display_items: { label: string; amount: Money }[]; total: { label: string; amount: Money } };
      options: { request_payer_name: boolean; request_payer_email: boolean; request_payer_phone: boolean; request_shipping: boolean };
    };
    cart_expiry: string;
    merchant_name: string;
  };
  merchant: CartMandateInput["merchant"];
  buyer: CartMandateInput["buyer"];
  line_items: CartLine[];
  total_amount: number;
  currency: string;
  fulfilment: CartMandateInput["fulfilment"];
  shared: CartMandateInput["shared"];
};

/** PaymentRequest amounts are decimal strings ("17.00"; "1200" for yen). */
const decimal = (minor: number, currency: string) => fromMinor(minor, currency).toFixed(exponent(currency));

export const totalOf = (lines: CartLine[]) => lines.reduce((n, l) => n + l.unit_amount * l.quantity, 0);

export function buildCartMandate(input: CartMandateInput): CartMandate {
  const total = totalOf(input.lines);
  const money = (minor: number): Money => ({ currency: input.currency, value: decimal(minor, input.currency) });
  return {
    type: MANDATE_TYPE,
    ap2_version: AP2_VERSION,
    ucp_version: UCP_VERSION,
    contents: {
      id: `cart_${input.orderId}`,
      user_cart_confirmation_required: true,
      payment_request: {
        method_data: [{ supported_methods: "CARD" }],
        details: {
          id: `order_${input.orderId}`,
          display_items: input.lines.map((l) => ({ label: `${l.title}${l.quantity > 1 ? ` × ${l.quantity}` : ""}`, amount: money(l.unit_amount * l.quantity) })),
          total: { label: "Total", amount: money(total) },
        },
        options: { request_payer_name: Boolean(input.shared.name), request_payer_email: false, request_payer_phone: Boolean(input.shared.phone), request_shipping: input.fulfilment.type === "delivery" },
      },
      cart_expiry: input.expiresAt,
      merchant_name: input.merchant.name,
    },
    merchant: input.merchant,
    buyer: input.buyer,
    line_items: input.lines,
    total_amount: total,
    currency: input.currency,
    fulfilment: input.fulfilment,
    shared: input.shared,
  };
}

/** JSON with keys in a fixed order and no spaces: the same mandate always gives the same text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("base64url");

/** The mandate's fingerprint. */
export const mandateHash = (mandate: unknown) => sha256(canonicalJson(mandate));

/** What the passkey signs: the fingerprint, bound to a one-time nonce (so a signature can't be replayed). */
export const approvalChallenge = (hash: string, nonce: string) => sha256(`agentme-ap2-approval:${hash}:${nonce}`);

/** Is this a well-formed cart mandate whose total adds up? (Checked again whenever one is used.) */
export function mandateProblem(m: CartMandate): string | null {
  if (m.type !== MANDATE_TYPE) return "Not a cart mandate.";
  if (!m.line_items.length) return "The cart is empty.";
  if (m.line_items.some((l) => !Number.isInteger(l.unit_amount) || l.unit_amount < 0 || !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 99)) return "A line in the cart isn't valid.";
  if (totalOf(m.line_items) !== m.total_amount) return "The total doesn't add up.";
  if (m.contents.payment_request.details.total.amount.value !== decimal(m.total_amount, m.currency)) return "The total doesn't match.";
  return null;
}
