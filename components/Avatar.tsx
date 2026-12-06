"use client";

import Image from "next/image";
import { useState } from "react";
import { avatarText, isImageAvatar, presetImage } from "@/lib/profile/avatar";

/**
 * Shared renderer for avatars: an uploaded photo or logo, a preset (its Fluent 3D picture, so it looks the same
 * on every device), or any other emoji as text.
 */
export function Avatar({ value, className = "", label }: { value?: string | null; className?: string; label?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const image = isImageAvatar(value) && failed !== value;
  const text = avatarText(value) || "👤";
  const preset = image ? null : presetImage(text);
  return <span className={`inline-flex shrink-0 items-center justify-center align-middle ${preset ? "" : "overflow-hidden rounded-full"} ${className}`} style={{ width: "1.25em", height: "1.25em" }} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    {image ? <Image src={value!} alt="" width={512} height={512} unoptimized className="h-full w-full object-cover" loading="lazy" decoding="async" onError={() => setFailed(value!)} />
      : preset && failed !== preset ? <Image src={preset} alt="" width={160} height={160} unoptimized draggable={false} className="h-full w-full object-contain" loading="lazy" decoding="async" onError={() => setFailed(preset)} />
      : text}
  </span>;
}
