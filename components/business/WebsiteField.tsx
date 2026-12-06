"use client";

import { useState, useTransition } from "react";
import { previewWebsiteAction } from "@/app/(app)/business/website-actions";
import type { SitePreview } from "@/lib/business/site";

/** What the homepage gave: the form's fields, and small previews of its logo and banner (null: none usable). */
export type WebsiteFill = SitePreview & { url: string; logo: string | null; banner: string | null };

/**
 * "Have a website? Paste it": fills in the form from the homepage straight
 * away; the whole site is read once the business is created. Submitted as
 * "website".
 */
export function WebsiteField({ onFilled }: { onFilled: (fill: WebsiteFill) => void }) {
  const [value, setValue] = useState("");
  const [result, setResult] = useState<{ ok: true; domain: string } | { ok: false; message: string } | null>(null);
  // The website's own logo and banner: kept at creation unless unticked (submitted as site_logo / site_banner).
  const [pictures, setPictures] = useState<{ logo: string | null; banner: string | null } | null>(null);
  const [useLogo, setUseLogo] = useState(true);
  const [useBanner, setUseBanner] = useState(true);
  const [pending, start] = useTransition();

  const read = () => {
    if (!value.trim() || pending) return;
    start(async () => {
      const r = await previewWebsiteAction(value);
      if (r.preview) {
        onFilled(r.preview);
        setResult({ ok: true, domain: r.preview.domain });
        setPictures({ logo: r.preview.logo, banner: r.preview.banner }); setUseLogo(true); setUseBanner(true);
      } else setResult({ ok: false, message: r.error ?? "Couldn't read that website." });
    });
  };

  return (
    <div className="space-y-2 rounded-2xl border border-accent/50 bg-accent-soft/50 p-4" data-testid="website-field">
      <div>
        <label className="label" htmlFor="website">
          🌐 Have a website? <span className="font-normal text-muted">· optional</span>
        </label>
        <p className="hint">Paste it to fill in this form. Your agent then reads your site, and you review what it learned before customers see it.</p>
      </div>
      <div className="flex gap-2">
        <input
          id="website"
          name="website"
          className="input"
          inputMode="url"
          autoCapitalize="none"
          autoComplete="url"
          spellCheck={false}
          maxLength={300}
          placeholder="e.g. trattoria-camden.co.uk"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setResult(null);
            setPictures(null);
          }}
          onKeyDown={(e) => {
            // Enter reads the website instead of submitting the whole form.
            if (e.key === "Enter") {
              e.preventDefault();
              read();
            }
          }}
        />
        <button type="button" className="btn-ghost shrink-0" onClick={read} disabled={pending || !value.trim()}>
          {pending ? "Reading…" : "Fill in from it"}
        </button>
      </div>
      {result?.ok && (
        <p className="text-xs text-accent" role="status" data-testid="website-filled">
          ✓ Filled in from {result.domain}. Check it below: your agent scans key pages once you create it, then you review and publish the information.
        </p>
      )}
      {result?.ok && pictures && (pictures.logo || pictures.banner) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="website-pictures">
          {/* eslint-disable-next-line @next/next/no-img-element -- an inline preview made by our server, not the website */}
          {pictures.logo && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useLogo} onChange={(e) => setUseLogo(e.target.checked)} /><img src={pictures.logo} alt="" className="h-9 w-9 rounded-[24%] border border-border object-cover" />Use as your logo</label>}
          {/* eslint-disable-next-line @next/next/no-img-element -- an inline preview made by our server, not the website */}
          {pictures.banner && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useBanner} onChange={(e) => setUseBanner(e.target.checked)} /><img src={pictures.banner} alt="" className="aspect-[3/1] h-9 rounded-md border border-border object-cover" />Use as your banner</label>}
        </div>
      )}
      <input type="hidden" name="site_logo" value={result?.ok && pictures?.logo && useLogo ? "on" : ""} />
      <input type="hidden" name="site_banner" value={result?.ok && pictures?.banner && useBanner ? "on" : ""} />
      {result && !result.ok && (
        <p className="text-xs text-danger" role="alert">
          {result.message} You can still create your agent and add the website later in My Business.
        </p>
      )}
    </div>
  );
}
