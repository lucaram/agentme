import "server-only";
import sharp from "sharp";
import { fileTypeFromBuffer } from "file-type";
import { AVATAR_SIZE } from "@/lib/profile/avatar";
import { safeFetch } from "./fetch";
import { siteImageUrls } from "./site";
import { coverFromBytes, saveCover } from "./cover-server";
import { commitAvatar } from "@/lib/profile/avatar-server";

/**
 * A business's logo and banner from its own website (its icon, and the picture it shares on social media).
 * The same care as an upload: fetched like its pages (public addresses only, size- and time-limited), only a
 * real JPG, PNG or WebP (by its bytes, not its name), big enough to look sharp, and re-encoded (which also
 * strips any metadata). Anything else is simply skipped: the business keeps its emoji and can upload later.
 */

const MIN_LOGO = 96;
const MIN_BANNER = 600;
const IMAGES_MS = 8_000;
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const OPENABLE = ["image/jpeg", "image/png", "image/webp"];

type Wanted = { logo: boolean; banner: boolean };
export type SiteImages = { logo: Buffer | null; banner: Buffer | null };

async function fetchPicture(url: string, deadlineAt: number): Promise<Buffer | null> {
  try {
    const got = await safeFetch(url, 0, deadlineAt);
    const type = await fileTypeFromBuffer(got.body).catch(() => undefined);
    return type && OPENABLE.includes(type.mime) ? got.body : null;
  } catch {
    return null;
  }
}

/** An opaque square icon fills the square as it is; a transparent or oblong logo is fitted on a white tile (as "Fit whole logo"). */
export async function logoFromBytes(body: Buffer): Promise<Buffer | null> {
  try {
    const type = await fileTypeFromBuffer(body).catch(() => undefined);
    if (!type || !OPENABLE.includes(type.mime)) return null;
    const image = sharp(body, { limitInputPixels: 16_000_000, animated: false, failOn: "warning" });
    const meta = await image.metadata();
    if ((meta.pages ?? 1) !== 1 || !meta.width || !meta.height || Math.min(meta.width, meta.height) < MIN_LOGO) return null;
    const square = Math.abs(meta.width - meta.height) <= Math.max(meta.width, meta.height) * 0.05;
    // Opaque by its pixels, not its format (many icons carry a transparency channel they never use).
    const opaque = !meta.hasAlpha || (await sharp(body, { limitInputPixels: 16_000_000 }).stats()).isOpaque;
    if (square && opaque) return await image.rotate().resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover" }).webp({ quality: 82 }).toBuffer();
    const inner = Math.round(AVATAR_SIZE * 0.8);
    const fitted = await image.rotate().resize(inner, inner, { fit: "contain", background: WHITE }).flatten({ background: WHITE }).png().toBuffer();
    return await sharp({ create: { width: AVATAR_SIZE, height: AVATAR_SIZE, channels: 3, background: WHITE } }).composite([{ input: fitted, gravity: "center" }]).webp({ quality: 82 }).toBuffer();
  } catch {
    return null;
  }
}

/** Cropped to the banner's 3:1 the same way as an uploaded cover (the interesting part kept). */
export async function bannerFromBytes(body: Buffer): Promise<Buffer | null> {
  try {
    const meta = await sharp(body, { limitInputPixels: 40_000_000, animated: false }).metadata();
    if (!meta.width || meta.width < MIN_BANNER) return null;
    return await coverFromBytes(body);
  } catch {
    return null;
  }
}

/** The pictures a homepage points to, ready to keep. */
export async function imagesOfPage(html: string, base: URL, want: Wanted, deadlineAt = Date.now() + IMAGES_MS): Promise<SiteImages> {
  const urls = siteImageUrls(html, base);
  const [logo, banner] = await Promise.all([
    want.logo && urls.logo ? fetchPicture(urls.logo, deadlineAt).then((b) => (b ? logoFromBytes(b) : null)) : null,
    want.banner && urls.banner ? fetchPicture(urls.banner, deadlineAt).then((b) => (b ? bannerFromBytes(b) : null)) : null,
  ]);
  return { logo, banner };
}

/** Fetches the homepage again (nothing the browser sent is trusted) and its pictures. Never throws. */
export async function siteImages(homeUrl: string, want: Wanted): Promise<SiteImages> {
  if (!want.logo && !want.banner) return { logo: null, banner: null };
  const deadlineAt = Date.now() + IMAGES_MS;
  try {
    const home = await safeFetch(homeUrl, 0, deadlineAt);
    if (!home.contentType.includes("html")) return { logo: null, banner: null };
    return await imagesOfPage(home.body.toString("utf8"), new URL(home.finalUrl), want, deadlineAt);
  } catch {
    return { logo: null, banner: null };
  }
}

/**
 * A new business keeps its website's logo and banner if the owner left them ticked at "Fill in from it"
 * (site_logo / site_banner) and, for the logo, didn't upload one of their own. Best effort: on any failure
 * it keeps its emoji and no banner, and both can be added later.
 */
export async function keepSiteImages(agentId: string, actorId: string, siteUrl: string, form: FormData, uploadedAvatar: boolean): Promise<void> {
  const want = { logo: !uploadedAvatar && form.get("site_logo") === "on", banner: form.get("site_banner") === "on" };
  const found = await siteImages(siteUrl, want);
  if (found.logo) await commitAvatar(agentId, actorId, found.logo, String(form.get("avatar") ?? "")).catch((e) => console.error("website logo not kept", e instanceof Error ? e.message : e));
  if (found.banner) await saveCover(agentId, found.banner).catch((e) => console.error("website banner not kept", e instanceof Error ? e.message : e));
}

/** A small preview for the sign-up form (an inline image: the browser never fetches the website itself). */
export async function previewOf(image: Buffer | null, width: number, height: number): Promise<string | null> {
  if (!image) return null;
  try {
    return `data:image/webp;base64,${(await sharp(image).resize(width, height, { fit: "cover" }).webp({ quality: 72 }).toBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}
