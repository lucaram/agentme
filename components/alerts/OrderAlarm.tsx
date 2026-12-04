"use client";

import { useEffect } from "react";
import { NOTIFICATION_EVENT, type NotificationState } from "@/lib/notifications/types";

const SEEN_KEY = "agentme-order-alarm-seen";
const ALARM_TITLE = "🔔 New order!";

/**
 * While AGENTME is open (any page): a new order to accept, or a courier job, plays a chime, and the tab's
 * title flashes until you look at it. Checked when the notification counts change, and every 15 seconds
 * (also in a background tab): never just because you moved to another page. A plain GET (/api/alerts/orders),
 * so it never holds up a page change. Each one once per tab. Phones and closed tabs get a device alert instead.
 */
export function OrderAlarm() {
  useEffect(() => {
    let live = true;
    let audio: AudioContext | null = null;
    let flashing: ReturnType<typeof setInterval> | null = null;
    let title = document.title;
    let asking: AbortController | null = null;
    let counts = "";
    const seen = (() => { try { return new Set<string>(JSON.parse(sessionStorage.getItem(SEEN_KEY) ?? "[]")); } catch { return new Set<string>(); } })();
    const remember = () => { try { sessionStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-50))); } catch { /* private mode: once per page instead */ } };

    // Browsers only play sound after you've touched the page: get ready on the first tap or key.
    const unlock = () => {
      try { audio ??= new AudioContext(); void audio.resume(); } catch { /* no sound on this browser */ }
    };
    const chime = () => {
      if (!audio || audio.state !== "running") return;
      const start = audio.currentTime;
      [880, 660, 880].forEach((freq, i) => {
        const tone = audio!.createOscillator();
        const volume = audio!.createGain();
        tone.frequency.value = freq;
        volume.gain.setValueAtTime(0.0001, start + i * 0.28);
        volume.gain.exponentialRampToValueAtTime(0.25, start + i * 0.28 + 0.02);
        volume.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.28 + 0.24);
        tone.connect(volume).connect(audio!.destination);
        tone.start(start + i * 0.28);
        tone.stop(start + i * 0.28 + 0.25);
      });
    };
    const stopFlash = () => {
      if (!flashing) return;
      clearInterval(flashing);
      flashing = null;
      document.title = title;
    };
    const flash = (count: number) => {
      if (flashing) return;
      title = document.title.startsWith("🔔") ? title : document.title;
      let on = false;
      flashing = setInterval(() => {
        on = !on;
        if (!on) title = document.title.startsWith("🔔") ? title : document.title;
        document.title = on ? `${ALARM_TITLE}${count > 1 ? ` (${count})` : ""}` : title;
      }, 1000);
    };
    const looking = () => document.visibilityState === "visible" && document.hasFocus();
    const ask = async (): Promise<{ id: string; text: string; link: string | null }[] | null> => {
      if (asking) return null; // one at a time
      asking = new AbortController();
      try {
        const res = await fetch("/api/alerts/orders", { cache: "no-store", signal: asking.signal });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      } finally {
        asking = null;
      }
    };
    const check = async () => {
      const waiting = await ask();
      if (!live || !waiting) return;
      const fresh = waiting.filter((a) => !seen.has(a.id));
      if (!fresh.length) return;
      fresh.forEach((a) => seen.add(a.id));
      remember();
      chime();
      if (!looking()) flash(waiting.length);
    };
    const onLook = () => { if (looking()) stopFlash(); };
    // The notifications refresh runs on every page change too: ask only when its counts actually changed.
    const onNotifications = (e: Event) => {
      const state = (e as CustomEvent<NotificationState>).detail;
      const now = state?.accounts?.map((a) => `${a.agentId}:${a.notifications.total}:${a.notifications.attention}`).join("|") ?? "";
      if (now === counts) return;
      counts = now;
      void check();
    };

    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    window.addEventListener("focus", onLook);
    document.addEventListener("visibilitychange", onLook);
    window.addEventListener(NOTIFICATION_EVENT, onNotifications);
    void check();
    const timer = setInterval(check, 15_000);
    return () => {
      live = false;
      clearInterval(timer);
      stopFlash();
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("focus", onLook);
      document.removeEventListener("visibilitychange", onLook);
      window.removeEventListener(NOTIFICATION_EVENT, onNotifications);
      asking?.abort();
      void audio?.close().catch(() => undefined);
    };
  }, []);
  return null;
}
