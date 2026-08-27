/**
 * Tiny self-contained captcha: a random code drawn as a distorted inline SVG.
 * The answer is kept in the session and checked (case-insensitively) on login.
 * No third-party service, no tracking, works offline.
 */

// Ambiguous characters (0/O, 1/I/L) are omitted so it's easy to read.
const CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function rand(n: number): number {
  return Math.floor(Math.random() * n);
}

export function makeCaptcha(): { text: string; svg: string } {
  let text = "";
  for (let i = 0; i < 5; i++) text += CHARS[rand(CHARS.length)];

  const w = 168;
  const h = 56;
  let glyphs = "";
  for (let i = 0; i < text.length; i++) {
    const x = 20 + i * 29;
    const y = 38 + (rand(9) - 4);
    const rot = (rand(31) - 15).toFixed(1);
    const hue = 315 + rand(45); // pinks/purples to match the brand
    glyphs +=
      `<text x="${x}" y="${y}" font-family="Fredoka, Nunito, sans-serif" font-size="30" ` +
      `font-weight="700" fill="hsl(${hue},55%,45%)" transform="rotate(${rot} ${x} ${y})">${text[i]}</text>`;
  }
  let noise = "";
  for (let i = 0; i < 5; i++) {
    noise +=
      `<line x1="${rand(w)}" y1="${rand(h)}" x2="${rand(w)}" y2="${rand(h)}" ` +
      `stroke="hsl(${rand(360)},45%,72%)" stroke-width="1.4"/>`;
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" ` +
    `role="img" aria-label="Security code image">` +
    `<rect width="${w}" height="${h}" rx="10" fill="#fff" stroke="#e6d5cc"/>${noise}${glyphs}</svg>`;

  return { text, svg };
}

/** Constant-time-ish comparison, case-insensitive. */
export function checkCaptcha(expected: string | undefined, got: string | undefined): boolean {
  if (!expected || !got) return false;
  return expected.toUpperCase() === got.trim().toUpperCase();
}
