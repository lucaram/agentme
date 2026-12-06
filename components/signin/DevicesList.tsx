"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LocalTime } from "@/components/LocalTime";
import { withFaceId } from "@/lib/client/face-id";
import { removeDeviceAction } from "@/app/(app)/device-actions";

type Device = { id: string; label: string; createdAt: string; lastUsedAt: string | null };

/** Settings → Devices: where you're signed in. Removing one stops its key working straight away. */
export function DevicesList({ devices, current }: { devices: Device[]; current: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const remove = (device: Device) => {
    if (!window.confirm(`Remove ${device.label}?\n\nIt's signed out at once, and can sign in again only with Face ID or your approval. Your other devices sign back in by themselves.`)) return;
    start(async () => {
      const result = await withFaceId(() => removeDeviceAction(device.id));
      setMessage("error" in result ? { ok: false, text: result.error } : { ok: true, text: `${device.label} was removed.` });
      router.refresh();
    });
  };

  if (!devices.length) return <p className="text-sm text-muted">No devices yet. Sign in with Face ID or Windows Hello on a device to add it here.</p>;
  return (
    <div className="space-y-2">
      <ul className="divide-y divide-border rounded-xl border border-border" data-testid="devices-list">
        {devices.map((device) => (
          <li key={device.id} className="flex items-center gap-3 px-3 py-2.5 text-sm">
            <span className="text-xl" aria-hidden>{/phone|iPhone/i.test(device.label) ? "📱" : /iPad|tablet/i.test(device.label) ? "📲" : "💻"}</span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{device.label}{device.id === current && <span className="ml-2 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-normal">This device</span>}</span>
              <span className="block text-xs text-muted">Added <LocalTime iso={device.createdAt} />{device.lastUsedAt ? <> · last used <LocalTime iso={device.lastUsedAt} /></> : null}</span>
            </span>
            {device.id === current
              ? <span className="text-xs text-muted">Log out to forget it</span>
              : <button type="button" className="text-xs text-danger hover:underline disabled:opacity-40" disabled={pending} onClick={() => remove(device)} data-testid="remove-device">Remove</button>}
          </li>
        ))}
      </ul>
      {message && <p className={`text-sm ${message.ok ? "text-accent" : "text-danger"}`} role={message.ok ? "status" : "alert"}>{message.text}</p>}
    </div>
  );
}
