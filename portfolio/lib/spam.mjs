// Airdrop-spam / phishing-token detection.
// These wallets contain drainer-bait tokens that imitate real ones (e.g. "UЅDС" spelled
// with Cyrillic Ѕ and С). A tracker that values them is worse than useless, so anything
// flagged here is quarantined rather than summed into the total.

var URL_BAIT = /(https?:\/\/|www\.|t\.me|fli\.so|\.gg|\.io\b|\.events|\.com\b|visit |claim|airdrop|reward.*claim|\bvoucher\b)/i;
var DATE_BAIT = /claim until|expires?\b|\b\d{2}\.\d{2}\.\d{2}\b/i;

// Names that promise a return. Deliberately narrow — these phrases appear in scam
// token names and essentially nowhere in a real asset's name, so the false-positive
// risk is low, and anything caught is still visible in the quarantine tab and
// rescuable via the allowlist.
var PROMISE_BAIT = /\b(get rich|double your|guaranteed (returns?|profits?)|risk[- ]free|1000x|x1000)\b/i;

// Latin letters that attackers substitute with lookalikes from other scripts.
var NON_LATIN_LETTER = /[Ͱ-ϿЀ-ӿԀ-ԯⲀ-⳿＀-￯]/;
var LATIN_LETTER = /[A-Za-z]/;

/**
 * Mixed-script detection: a symbol that is mostly Latin but smuggles in Cyrillic/Greek
 * lookalikes is impersonating something. Pure non-Latin names are fine (legitimate
 * tokens exist in other scripts) - it's the MIX that signals an attack.
 */
export function hasHomoglyphs(s) {
  if (!s) return false;
  return NON_LATIN_LETTER.test(s) && LATIN_LETTER.test(s);
}

/**
 * Classify a raw token into: "ok" | "spam" | "dust" | "unpriced".
 * Only "ok" contributes to portfolio totals.
 */
export function classify(tok, opts) {
  var o = opts || {};
  var dustUsd = o.dustUsd == null ? 1 : o.dustUsd;
  var deny = o.denylist || [];
  var allow = o.allowlist || [];

  var id = String(tok.contract || tok.mint || "").toLowerCase();
  var text = [tok.symbol, tok.name].filter(Boolean).join(" ");

  if (allow.indexOf(id) !== -1) return { bucket: "ok", reasons: [] };

  var reasons = [];
  if (deny.indexOf(id) !== -1) reasons.push("denylisted");
  if (URL_BAIT.test(text)) reasons.push("url-in-name");
  if (DATE_BAIT.test(text)) reasons.push("claim-deadline-in-name");
  if (PROMISE_BAIT.test(text)) reasons.push("promises-a-return-in-name");
  if (hasHomoglyphs(text)) reasons.push("mixed-script-homoglyph");
  if (reasons.length) return { bucket: "spam", reasons: reasons };

  if (tok.usdValue == null) return { bucket: "unpriced", reasons: ["no-price-source"] };
  if (tok.usdValue < dustUsd) return { bucket: "dust", reasons: ["below-$" + dustUsd] };
  return { bucket: "ok", reasons: [] };
}
