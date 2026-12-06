/** Целые копейки. Пустая строка — «не задано», а не ноль. */

const NUMBER_RE =
  /^(?:(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d*)?|[.,]\d+)$/;

export function parseRublesToKopecks(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "" || !NUMBER_RE.test(trimmed)) return null;
  const [wholeRaw, fraction = ""] = trimmed.replace(/[ \u00a0\u202f]/g, "").split(/[.,]/);
  const whole = wholeRaw || "0";
  const frac = (fraction + "00").slice(0, 2);
  const extra = fraction.slice(2);
  let kopecks = BigInt(whole) * 100n + BigInt(frac || "0");
  if (extra[0] !== undefined && extra[0] >= "5") kopecks += 1n;
  if (kopecks > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(kopecks);
}

export function formatKopecks(kopecks: number | null | undefined): string {
  if (kopecks == null || !Number.isFinite(kopecks)) return "не задан";
  const sign = kopecks < 0 ? "−" : "";
  const abs = Math.abs(Math.trunc(kopecks));
  const rub = Math.trunc(abs / 100);
  const kop = String(abs % 100).padStart(2, "0");
  const body = new Intl.NumberFormat("ru-RU").format(rub);
  return `${sign}${body},${kop} ₽`;
}

export function rub(rubles: number): number {
  return Math.round(rubles * 100);
}
