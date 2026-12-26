/** Tiny 3×5 pixel font (uppercase, digits, common punctuation) for game UI labels. Lowercase maps to uppercase. */
const G: Record<string, string> = {
  A: "010101111101101", B: "110101110101110", C: "011100100100011", D: "110101101101110", E: "111100110100111",
  F: "111100110100100", G: "011100101101011", H: "101101111101101", I: "111010010010111", J: "001001001101010",
  K: "101101110101101", L: "100100100100111", M: "101111111101101", N: "110101101101101", O: "010101101101010",
  P: "110101110100100", Q: "010101101110011", R: "110101110101101", S: "011100010001110", T: "111010010010010",
  U: "101101101101111", V: "101101101101010", W: "101101111111101", X: "101101010101101", Y: "101101010010010",
  Z: "111001010100111", "0": "111101101101111", "1": "010110010010111", "2": "110001010100111", "3": "110001010001110",
  "4": "101101111001001", "5": "111100110001110", "6": "011100111101111", "7": "111001010010010", "8": "111101111101111",
  "9": "111101111001110", " ": "000000000000000", ".": "000000000000010", ",": "000000000010100", ":": "000010000010000",
  "!": "010010010000010", "?": "110001010000010", "-": "000000111000000", "+": "000010111010000", "/": "001001010100100",
  "'": "010010000000000", "(": "001010010010001", ")": "100010010010100", "%": "101001010100101", "[": "011010010010011",
  "]": "110010010010110", "<": "001010100010001", ">": "100010001010100", "=": "000111000111000", "#": "101111101111101",
  "*": "000101010101000", "_": "000000000000111", "&": "010101010101011",
};

/** Glyph rows for one character (3 wide, 5 tall), or null if unknown. */
export function glyph3x5(ch: string): string[] | null {
  const g = G[ch.toUpperCase()];
  return g ? [g.slice(0, 3), g.slice(3, 6), g.slice(6, 9), g.slice(9, 12), g.slice(12, 15)] : null;
}

/**
 * Rasterize text (supports `\n` line breaks): 1 = ink.
 * Width = 4 px per char − 1 (1 px letter spacing); line step = 6 px. Unknown chars render as '?'.
 */
export function textMask(str: string, scale = 1): { w: number; h: number; mask: Uint8Array } {
  if (!Number.isInteger(scale) || scale < 1) throw new Error("scale must be a positive integer");
  const lines = str.split("\n").map((line) => [...line]);
  const maxChars = Math.max(0, ...lines.map((l) => l.length));
  const w = Math.max(1, (maxChars * 4 - 1) * scale);
  const h = Math.max(5 * scale, (lines.length * 6 - 1) * scale);
  const mask = new Uint8Array(w * h);
  lines.forEach((chars, li) => {
    const oy = li * 6 * scale;
    chars.forEach((c, k) => {
      const g = glyph3x5(c) ?? glyph3x5("?")!;
      for (let y = 0; y < 5; y++)
        for (let x = 0; x < 3; x++)
          if (g[y]![x] === "1")
            for (let sy = 0; sy < scale; sy++)
              for (let sx = 0; sx < scale; sx++) mask[(oy + y * scale + sy) * w + (k * 4 + x) * scale + sx] = 1;
    });
  });
  return { w, h, mask };
}
