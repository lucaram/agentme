import { describe, expect, it } from "vitest";
import { courierFrom, siteOf, trackingLink } from "@/lib/ordering/courier";

describe("who's delivering an order", () => {
  it("a tracking link is shown only if it's a real https address", () => {
    expect(trackingLink("")).toBeNull();
    expect(trackingLink("  https://www.ubereats.com/orders/track/abc?x=1 ")).toBe("https://www.ubereats.com/orders/track/abc?x=1");
    for (const bad of ["http://deliveroo.co.uk/track/1", "javascript:alert(1)", "data:text/html,hi", "deliveroo.co.uk/track", "https://localhost/x", "https://user:pw@evil.example/x", `https://x.com/${"a".repeat(500)}`]) expect(trackingLink(bad)).toBe("invalid");
    expect(siteOf("https://www.stuart.com/track/9")).toBe("stuart.com");
  });

  it("own staff, or a service by name (any courier), with an optional link", () => {
    expect(courierFrom({ own: true })).toEqual({ courier: { own: true, name: "own staff" } });
    expect(courierFrom({ name: "  Uber   Direct ", tracking_url: "https://t.uber.com/abc" })).toEqual({ courier: { own: false, name: "Uber Direct", tracking_url: "https://t.uber.com/abc" } });
    expect(courierFrom({ name: "Fast Bikes" })).toEqual({ courier: { own: false, name: "Fast Bikes" } });
    expect(courierFrom({ name: "" })).toEqual({ error: "Which courier service is delivering it?" });
    expect(courierFrom({ name: "x".repeat(41) })).toEqual({ error: "Keep the courier's name to 40 characters." });
    expect(courierFrom({ name: "Deliveroo", tracking_url: "javascript:alert(1)" })).toEqual({ error: "The tracking link must be a full https:// address." });
    expect(courierFrom(null)).toEqual({ error: "Say who's delivering it." });
  });
});

describe("reading a courier's message (the mock reader, no AI)", () => {
  it("who, picked up, when and the link written in it", async () => {
    const { mockCourierRead, linksIn } = await import("@/lib/ordering/courier");
    expect(mockCourierRead("Your Deliveroo rider Sam has picked up the order. ETA 19:42. Track: https://deliveroo.co.uk/track/xyz.")).toEqual({
      is_courier_update: true, service: "Deliveroo", own_staff: false, tracking_url: "https://deliveroo.co.uk/track/xyz", arrival_time: "19:42", arrives_in_minutes: 0, picked_up: true,
    });
    expect(mockCourierRead("Stuart courier booked, arriving in 15 mins")).toMatchObject({ service: "Stuart", arrives_in_minutes: 15, picked_up: false });
    expect(mockCourierRead("What's our busiest day?").is_courier_update).toBe(false);
    expect(linksIn("see (https://t.uber.com/a?b=1), or http://x.com")).toEqual(["https://t.uber.com/a?b=1"]);
  });
});
