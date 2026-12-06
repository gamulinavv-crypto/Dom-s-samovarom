export interface OfferParts {
  quantity: number | null;
  unitPrice: number | null;
  discount: number | null;
  delivery: number | null;
  unloading: number | null;
  install: number | null;
  otherRequired: number | null;
}

export interface OfferTotal {
  complete: boolean;
  total: number | null;
  unknown: string[];
}

const LABELS: Record<keyof OfferParts, string> = {
  quantity: "количество",
  unitPrice: "цена",
  discount: "скидка",
  delivery: "доставка",
  unloading: "разгрузка",
  install: "монтаж",
  otherRequired: "прочие обязательные расходы"
};

/** Неизвестное поле остаётся неизвестным и не подменяется нулём. */
export function offerTotal(parts: OfferParts): OfferTotal {
  const unknown = (Object.keys(LABELS) as (keyof OfferParts)[])
    .filter((key) => parts[key] == null)
    .map((key) => LABELS[key]);
  if (parts.quantity == null || parts.unitPrice == null) {
    return { complete: false, total: null, unknown };
  }
  const base = Math.round(parts.quantity * parts.unitPrice);
  if (unknown.length > 0) return { complete: false, total: null, unknown };
  return {
    complete: true,
    total: base - (parts.discount ?? 0) + (parts.delivery ?? 0) + (parts.unloading ?? 0)
      + (parts.install ?? 0) + (parts.otherRequired ?? 0),
    unknown
  };
}

export function compareOffer(total: number | null, plan: number | null): number | null {
  if (total == null || plan == null) return null;
  return total - plan;
}

export function cheapestComplete(offers: { total: number | null; complete: boolean }[]): number | null {
  const known = offers.filter((offer) => offer.complete && offer.total != null).map((offer) => offer.total!);
  if (!known.length) return null;
  return Math.min(...known);
}
