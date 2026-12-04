"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LocalTime } from "@/components/LocalTime";
import { addAddressAction, makeDefaultAddressAction, removeAddressAction, stopOffersAction } from "./actions";

type Address = { id: string; label: string; line: string; phone: string; instructions: string; isDefault: boolean };
type Offer = { businessAgentId: string; name: string; handle: string; grantedAt: string };
const EMPTY = { label: "Home", line1: "", line2: "", city: "", postcode: "", phone: "", instructions: "" };

/** Your delivery addresses, and the businesses you let send you offers: `part` shows one of them (both by default). */
export function AddressBook({ addresses, offers, part = "both" }: { addresses: Address[]; offers: Offer[]; part?: "addresses" | "offers" | "both" }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState(addresses.length === 0);
  const [form, setForm] = useState(EMPTY);
  const run = (fn: () => Promise<{ error?: string }>, ok: string, after?: () => void) =>
    start(async () => {
      const r = await fn();
      setMessage(r.error ? { ok: false, text: r.error } : { ok: true, text: ok });
      if (!r.error) { after?.(); router.refresh(); }
    });
  const field = (key: keyof typeof EMPTY, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block text-sm">
      <span className="label">{label}</span>
      <input className="input" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} {...props} />
    </label>
  );

  return (
    <div className="space-y-5" data-testid="addresses">
      {part !== "offers" && <section className="space-y-2" aria-label="Addresses">
        {addresses.length > 0 && (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {addresses.map((a) => (
              <li key={a.id} className="flex flex-wrap items-start gap-3 px-3 py-2.5 text-sm" data-testid="address">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{a.label}{a.isDefault && <span className="ml-2 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase">Default</span>}</span>
                  <span className="block text-muted">{a.line}</span>
                  <span className="block text-xs text-muted">📞 {a.phone}{a.instructions ? ` · ${a.instructions}` : ""}</span>
                </span>
                <span className="flex shrink-0 gap-3 text-xs">
                  {!a.isDefault && <button type="button" className="text-accent hover:underline" disabled={pending} onClick={() => run(() => makeDefaultAddressAction(a.id), `${a.label} is your default.`)}>Make default</button>}
                  <button type="button" className="text-muted hover:underline" disabled={pending} onClick={() => run(() => removeAddressAction(a.id), "Removed.")}>Remove</button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {adding ? (
          <form
            className="card space-y-3"
            onSubmit={(e) => { e.preventDefault(); run(() => addAddressAction(form), "Address saved.", () => { setForm(EMPTY); setAdding(false); }); }}
            data-testid="address-form"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              {field("label", "Name it", { maxLength: 40, placeholder: "Home, Work…", required: true })}
              {field("phone", "Phone for the driver", { type: "tel", autoComplete: "tel", maxLength: 24, placeholder: "+44 7700 900123", required: true })}
            </div>
            {field("line1", "Address", { autoComplete: "address-line1", maxLength: 120, required: true })}
            {field("line2", "Flat, floor (optional)", { autoComplete: "address-line2", maxLength: 120 })}
            <div className="grid gap-3 sm:grid-cols-2">
              {field("city", "Town or city", { autoComplete: "address-level2", maxLength: 60, required: true })}
              {field("postcode", "Postcode", { autoComplete: "postal-code", maxLength: 10, required: true })}
            </div>
            {field("instructions", "For the driver (optional)", { maxLength: 200, placeholder: "Ring the top bell" })}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn-primary" disabled={pending}>{pending ? "Saving…" : "Save address"}</button>
              {addresses.length > 0 && <button type="button" className="btn-ghost" disabled={pending} onClick={() => setAdding(false)}>Cancel</button>}
            </div>
          </form>
        ) : (
          <button type="button" className="btn-ghost" onClick={() => { setMessage(null); setAdding(true); }} data-testid="add-address">+ Add an address</button>
        )}
        {message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
      </section>}

      {part !== "addresses" && <section className="space-y-2" aria-label="Offers" data-testid="offers">
        {part === "both" && <h2 className="font-medium">Offers</h2>}
        {!offers.length ? (
          <p className="text-sm text-muted">No business can send you offers. You can allow one when you order from it (it&apos;s always unticked to start with).</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {offers.map((o) => (
              <li key={o.businessAgentId} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1">{o.name} <span className="text-xs text-muted">@{o.handle} · since <LocalTime iso={o.grantedAt} /></span></span>
                <button type="button" className="text-xs text-muted hover:underline" disabled={pending} onClick={() => run(() => stopOffersAction(o.businessAgentId), `${o.name} can no longer send you offers.`)}>Stop</button>
              </li>
            ))}
          </ul>
        )}
        {part === "offers" && message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
      </section>}
    </div>
  );
}
