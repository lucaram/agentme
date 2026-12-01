import { describe, expect, it } from "vitest";
import { AP2_VERSION, approvalChallenge, buildCartMandate, canonicalJson, mandateHash, mandateProblem, type CartMandateInput } from "@/lib/mandates/cart";

const input = (p: Partial<CartMandateInput> = {}): CartMandateInput => ({
  orderId: "o1", merchant: { agent_id: "m1", handle: "trattoria", name: "Trattoria Sole" }, buyer: { agent_id: "b1" }, currency: "GBP",
  lines: [{ product_id: "gid://agentme/Product/p", variant_id: "gid://agentme/ProductVariant/v12", title: "Margherita (12-inch)", quantity: 2, unit_amount: 850 }, { product_id: "gid://agentme/Product/t", variant_id: "gid://agentme/ProductVariant/t", title: "Tiramisù", quantity: 1, unit_amount: 600 }],
  fulfilment: { type: "pickup", at: "2026-12-04T19:00:00.000Z" }, shared: { name: "Luca" }, expiresAt: "2026-12-04T18:10:00.000Z", ...p,
});

describe("AP2 cart mandates", () => {
  it("are AP2 CartMandates with a W3C PaymentRequest inside, and AGENTME's context", () => {
    const m = buildCartMandate(input());
    expect(m.ap2_version).toBe(AP2_VERSION);
    expect(m.contents).toMatchObject({
      id: "cart_o1", user_cart_confirmation_required: true, merchant_name: "Trattoria Sole", cart_expiry: "2026-12-04T18:10:00.000Z",
      payment_request: {
        details: {
          id: "order_o1",
          display_items: [{ label: "Margherita (12-inch) × 2", amount: { currency: "GBP", value: "17.00" } }, { label: "Tiramisù", amount: { currency: "GBP", value: "6.00" } }],
          total: { label: "Total", amount: { currency: "GBP", value: "23.00" } },
        },
        options: { request_payer_name: true, request_shipping: false },
      },
    });
    expect(m.total_amount).toBe(2300);
    expect(buildCartMandate(input({ currency: "JPY", lines: [{ product_id: "p", variant_id: "v", title: "Ramen", quantity: 1, unit_amount: 1200 }] })).contents.payment_request.details.total.amount.value).toBe("1200");
    expect(mandateProblem(m)).toBeNull();
  });

  it("one fingerprint for exactly one cart: key order doesn't matter, a penny does", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: "x" }], z: undefined })).toBe('{"a":[{"c":"x","d":2}],"b":1}');
    const m = buildCartMandate(input());
    // The same mandate with every object's keys in reverse order (as a database may hand them back).
    const reverse = (v: unknown): unknown => (Array.isArray(v) ? v.map(reverse) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverse(x)])) : v);
    const reordered = reverse(m);
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(m));
    expect(mandateHash(reordered)).toBe(mandateHash(m));
    const penny = buildCartMandate(input({ lines: [{ ...input().lines[0], unit_amount: 851 }, input().lines[1]] }));
    expect(mandateHash(penny)).not.toBe(mandateHash(m));
    expect(mandateHash(buildCartMandate(input({ merchant: { ...input().merchant, agent_id: "m2" } })))).not.toBe(mandateHash(m));
    // The passkey signs the fingerprint bound to a one-time nonce: a new nonce, a new challenge.
    expect(approvalChallenge(mandateHash(m), "n1")).not.toBe(approvalChallenge(mandateHash(m), "n2"));
  });

  it("a cart whose total doesn't add up, or with a bad line, is refused", () => {
    const m = buildCartMandate(input());
    expect(mandateProblem({ ...m, total_amount: 2299 })).toBe("The total doesn't add up.");
    expect(mandateProblem({ ...m, line_items: [{ ...m.line_items[0], quantity: 0 }] })).toBe("A line in the cart isn't valid.");
    expect(mandateProblem({ ...m, line_items: [] })).toBe("The cart is empty.");
    expect(mandateProblem({ ...m, contents: { ...m.contents, payment_request: { ...m.contents.payment_request, details: { ...m.contents.payment_request.details, total: { label: "Total", amount: { currency: "GBP", value: "1.00" } } } } } })).toBe("The total doesn't match.");
  });
});
