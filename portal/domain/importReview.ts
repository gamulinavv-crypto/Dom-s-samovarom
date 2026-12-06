import { formatKopecks } from "./money";

export type RowClass = "expense" | "plan" | "snapshot" | "total" | "skip";

export interface ImportRow {
  sheet: string;
  row: number;
  rawText: string;
  rawAmount: string;
  amount: number | null;
  fingerprint: string;
  cls: RowClass;
}

export interface KnownImport {
  fingerprint: string;
  sheet: string;
  row: number;
}

export interface ReviewedImportRow extends ImportRow {
  disposition: "create" | "duplicate" | "conflict" | "ignore";
}

export function suggestClass(rawText: string): RowClass {
  const text = rawText.trim();
  if (/^(?:итог(?:о)?|всего)(?:\s|$|[.:·])/i.test(text)) return "total";
  if (!text) return "skip";
  return "expense";
}

export function totalWarning(rows: Pick<ImportRow, "cls" | "amount">[]): string | null {
  const totals = rows.filter((row) => row.cls === "total" && row.amount != null);
  if (totals.length !== 1) return null;
  const declared = totals[0].amount!;
  const sum = rows
    .filter((row) => row.cls === "expense" && row.amount != null)
    .reduce((total, row) => total + (row.amount ?? 0), 0);
  if (sum === declared) return null;
  const delta = sum - declared;
  return `Сумма строк расходов ${formatKopecks(sum)} не сходится с указанным итогом ${formatKopecks(declared)}. Разница ${formatKopecks(delta)}. Проверьте лист перед подтверждением.`;
}

export function reviewImport(rows: ImportRow[], known: KnownImport[]): {
  warning: string | null;
  rows: ReviewedImportRow[];
} {
  return {
    warning: totalWarning(rows),
    rows: rows.map((row) => {
      if (row.cls === "total" || row.cls === "skip" || row.amount == null) {
        return { ...row, disposition: "ignore" as const };
      }
      if (known.some((item) => item.fingerprint === row.fingerprint)) {
        return { ...row, disposition: "duplicate" as const };
      }
      const sameCell = known.find((item) => item.sheet === row.sheet && item.row === row.row);
      if (sameCell && sameCell.fingerprint !== row.fingerprint) {
        return { ...row, disposition: "conflict" as const };
      }
      return { ...row, disposition: "create" as const };
    })
  };
}
