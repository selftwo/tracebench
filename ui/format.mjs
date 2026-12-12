const pluralRules = new Intl.PluralRules('en');
const absDateFormat = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** Format a count with proper English singular/plural form via Intl.PluralRules. */
export function plural(count, one, other) {
  const n = Number(count) || 0;
  const word = pluralRules.select(n) === 'one' ? one : other;
  return `${n.toLocaleString('en-US')} ${word}`;
}

/** Format recent dates (< 7d) as crisp relative strings, older dates as "Dec 12, 2026". */
export function formatDate(value, nowMs = Date.now()) {
  if (!value) return 'Date unavailable';
  const ts = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(ts)) return 'Date unavailable';
  const diff = nowMs - ts;
  if (diff >= 0 && diff < SEVEN_DAYS_MS) {
    if (diff < 60_000) return 'Just now';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    return `${Math.floor(diff / 86_400_000)}d ago`;
  }
  return absDateFormat.format(new Date(ts));
}

/** Apple-style rubber-band damping past canvas bounds. */
export function rubberband(over, dim, c = 0.55) {
  if (!over || dim <= 0) return 0;
  return (over * dim * c) / (dim + c * Math.abs(over));
}

/** Clamp a coordinate within [min, max] while returning rubber-banded live drag position. */
export function clampWithRubberband(raw, min, max, dim, c = 0.55) {
  if (raw < min) {
    const over = raw - min;
    return { pos: min + rubberband(over, dim, c), clamped: min, overshot: true };
  }
  if (raw > max) {
    const over = raw - max;
    return { pos: max + rubberband(over, dim, c), clamped: max, overshot: true };
  }
  return { pos: raw, clamped: raw, overshot: false };
}

/** Detect macOS at runtime without embedding Mac-only glyphs in source files. */
export function isMacPlatform() {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /mac/i.test(platform);
}

/** Return a platform-appropriate shortcut label (uses codepoint at runtime for Mac). */
export function shortcutLabel(key) {
  const mod = isMacPlatform() ? String.fromCodePoint(0x2318) : 'Ctrl';
  return `${mod} ${key}`;
}
