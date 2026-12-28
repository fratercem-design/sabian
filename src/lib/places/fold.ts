/**
 * One spelling for matching place names, whatever was typed.
 *
 * "São Paulo", "sao paulo" and "SAO-PAULO" all fold to "sao paulo"; "St. Louis"
 * and "Saint Louis" to "saint louis". Used both when the city list is built
 * and when it is searched, so the two can never disagree.
 */

/** Letters that Unicode decomposition does not split into a base letter. */
const LETTERS: Record<string, string> = {
  ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ð: "d", þ: "th", ł: "l", ı: "i", ŋ: "n", ħ: "h", ə: "e",
};

const WORDS: Record<string, string> = { st: "saint", ste: "sainte", mt: "mount", ft: "fort" };

export function foldPlaceName(text: string): string {
  const lower = text.toLowerCase();
  // Most names are plain letters already, and there are 172,000 of them.
  if (/^[a-z]{3,}$/.test(lower)) return lower === "ste" ? WORDS.ste : lower;
  return lower
    .normalize("NFD")
    // Accents, and letter-like marks such as the ʻokina in "Haʻikū".
    .replace(/[\p{M}\p{Lm}]/gu, "")
    .replace(/[ßæœøđðþłıŋħə]/g, (letter) => LETTERS[letter])
    .replace(/['’‘ʼ`´.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .map((word) => WORDS[word] ?? word)
    .join(" ");
}
