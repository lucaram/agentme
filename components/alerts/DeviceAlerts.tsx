"use client";

import { useEffect, useState, useTransition } from "react";
import { removeDeviceAlertsAction, saveDeviceAlertsAction, testDeviceAlertAction } from "@/app/(app)/alerts/actions";

const PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

/** The VAPID key as the browser wants it. */
function keyBytes(base64: string) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(padded);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

type State = "checking" | "unsupported" | "blocked" | "off" | "on";

/**
 * "Alerts on this device": a new order (or a courier job, or 5 minutes left to accept) shows up on this
 * phone or computer even with AGENTME closed. Per device: turn it on wherever you want to hear about orders.
 */
export function DeviceAlerts() {
  const [state, setState] = useState<State>("checking");
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    (async () => {
      if (!PUBLIC_KEY || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return live && setState("unsupported");
      if (Notification.permission === "denied") return live && setState("blocked");
      try {
        const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
        const existing = await registration.pushManager.getSubscription();
        if (!live) return;
        setSubscription(existing);
        setState(existing ? "on" : "off");
      } catch {
        if (live) setState("unsupported");
      }
    })();
    return () => { live = false; };
  }, []);

  const turnOn = () => start(async () => {
    setMessage(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") { setState(permission === "denied" ? "blocked" : "off"); return; }
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(PUBLIC_KEY) });
      const saved = await saveDeviceAlertsAction(JSON.parse(JSON.stringify(sub)), navigator.userAgent.slice(0, 120));
      if (saved.error) { await sub.unsubscribe(); setMessage({ ok: false, text: saved.error }); return; }
      setSubscription(sub);
      setState("on");
      setMessage({ ok: true, text: "Alerts are on for this device." });
    } catch {
      setMessage({ ok: false, text: "This browser couldn't turn alerts on. Try another browser, or (on iPhone) add AGENTME to your Home Screen first." });
    }
  });
  const turnOff = () => start(async () => {
    setMessage(null);
    if (subscription) {
      await removeDeviceAlertsAction(subscription.endpoint);
      await subscription.unsubscribe().catch(() => false);
    }
    setSubscription(null);
    setState("off");
  });
  const test = () => start(async () => {
    const r = await testDeviceAlertAction();
    setMessage(r.error ? { ok: false, text: r.error } : { ok: true, text: "Sent: it should appear in a moment." });
  });

  if (state === "checking") return null;
  return (
    <div className="rounded-xl border border-border p-3 text-sm" data-testid="device-alerts" data-state={state}>
      {state === "on" ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">🔔 Alerts are on for this device</span>
          <button type="button" className="text-xs text-accent underline" disabled={pending} onClick={test} data-testid="device-alerts-test">Send a test</button>
          <button type="button" className="text-xs text-accent underline" disabled={pending} onClick={turnOff} data-testid="device-alerts-off">Turn off</button>
        </p>
      ) : state === "off" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-0 flex-1"><span className="font-medium">🔔 Never miss an order</span><span className="block text-xs text-muted">Get an alert on this phone or computer the moment an order arrives, even with AGENTME closed.</span></p>
          <button type="button" className="btn-primary" disabled={pending} onClick={turnOn} data-testid="device-alerts-on">Turn on alerts</button>
        </div>
      ) : state === "blocked" ? (
        <p className="text-xs text-muted">🔕 Alerts are blocked for AGENTME in this browser&apos;s settings. Allow notifications for this site to hear about new orders.</p>
      ) : (
        <p className="text-xs text-muted">🔕 This browser can&apos;t show alerts. On an iPhone, add AGENTME to your Home Screen first (Share → Add to Home Screen), then turn them on there.</p>
      )}
      {message && <p className={`mt-1 text-xs ${message.ok ? "text-muted" : "text-danger"}`} role="status">{message.text}</p>}
    </div>
  );
}
