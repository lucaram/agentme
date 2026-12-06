import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { siteImageUrls } from "@/lib/business/site";
import { bannerFromBytes, logoFromBytes } from "@/lib/business/site-images";

const base = new URL("https://cafe.example/shop/index.html");
const png = (width: number, height: number, alpha = false) =>
  sharp({ create: { width, height, channels: alpha ? 4 : 3, background: alpha ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 120, g: 70, b: 40 } } }).png().toBuffer();

describe("a website's own pictures", () => {
  it("the logo: the Apple touch icon first, else the largest icon; never .ico or .svg; addresses made absolute", () => {
    expect(siteImageUrls(`<link rel="icon" href="/favicon.ico"><link rel="icon" sizes="32x32" href="small.png"><link rel="icon" sizes="192x192" href="big.png"><link rel="apple-touch-icon" href="/touch.png">`, base).logo).toBe("https://cafe.example/touch.png");
    expect(siteImageUrls(`<link rel="icon" sizes="32x32" href="small.png"><link sizes="192x192" rel="icon" href='big.png'>`, base).logo).toBe("https://cafe.example/shop/big.png");
    expect(siteImageUrls(`<link rel="icon" href="logo.svg"><link rel="shortcut icon" href="favicon.ico">`, base).logo).toBeNull();
    expect(siteImageUrls(`<link rel="apple-touch-icon" href="javascript:alert(1)">`, base).logo).toBeNull();
  });

  it("the banner: the picture the page shares (og:image, else twitter:image)", () => {
    expect(siteImageUrls(`<meta property="og:image" content="share.jpg">`, base).banner).toBe("https://cafe.example/shop/share.jpg");
    expect(siteImageUrls(`<meta content="https://cdn.example/x.webp" name="twitter:image">`, base).banner).toBe("https://cdn.example/x.webp");
    expect(siteImageUrls(`<meta property="og:image" content="data:image/png;base64,AAAA">`, base).banner).toBeNull();
    expect(siteImageUrls(`<p>no pictures</p>`, base)).toEqual({ logo: null, banner: null });
  });

  it("an opaque square icon fills the logo square; a transparent or oblong logo sits on a white tile", async () => {
    const filled = await logoFromBytes(await png(180, 180));
    const { data: corner } = await sharp(filled!).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    // WebP is lossy: the icon's own colour, give or take a shade.
    [120, 70, 40].forEach((value, i) => expect(Math.abs(corner[i] - value)).toBeLessThanOrEqual(3));
    // Opaque by its pixels even with a transparency channel (as many icons are): it fills too.
    const withChannel = await sharp({ create: { width: 180, height: 180, channels: 4, background: { r: 120, g: 70, b: 40, alpha: 1 } } }).png().toBuffer();
    const { data: filledCorner } = await sharp((await logoFromBytes(withChannel))!).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    [120, 70, 40].forEach((value, i) => expect(Math.abs(filledCorner[i] - value)).toBeLessThanOrEqual(3));
    const tiled = await logoFromBytes(await png(400, 200, true));
    const meta = await sharp(tiled!).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([512, 512, "webp"]);
    const { data: edge } = await sharp(tiled!).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    [255, 255, 255].forEach((value, i) => expect(Math.abs(edge[i] - value)).toBeLessThanOrEqual(3));
  });

  it("too small to look sharp, or not a real picture: skipped (the business keeps its emoji)", async () => {
    expect(await logoFromBytes(await png(48, 48))).toBeNull();
    expect(await logoFromBytes(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(await bannerFromBytes(await png(400, 200))).toBeNull();
  });

  it("the shared picture becomes a 3:1 banner, like an uploaded cover", async () => {
    const banner = await bannerFromBytes(await png(1200, 630));
    const meta = await sharp(banner!).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1200, 400, "webp"]);
  });
});
