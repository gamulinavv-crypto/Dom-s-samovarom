import { createHash } from "node:crypto";
import * as XLSX from "xlsx";
import { parseRublesToKopecks } from "../domain/money";
import { suggestClass, type ImportRow } from "../domain/importReview";

export function readWorkbook(bytes: Uint8Array): { fileHash: string; rows: ImportRow[] } {
  const fileHash = createHash("sha256").update(bytes).digest("hex");
  const book = XLSX.read(bytes, { type: "array" });
  const rows: ImportRow[] = [];
  for (const sheet of book.SheetNames) {
    const table = XLSX.utils.sheet_to_json<(string | number | null)[]>(book.Sheets[sheet], {
      header: 1,
      raw: true,
      defval: ""
    });
    table.forEach((cells, index) => {
      const list = cells.map((cell) => String(cell ?? "").trim());
      if (list.every((cell) => cell === "")) return;
      const rawText = list.filter(Boolean).join(" · ");
      const amountCell = [...list].reverse().find((cell) => parseRublesToKopecks(cell) != null) ?? "";
      const amount = amountCell ? parseRublesToKopecks(amountCell) : null;
      const row = index + 1;
      const fingerprint = createHash("sha256")
        .update(`${sheet}|${row}|${rawText}|${amountCell}`)
        .digest("hex");
      rows.push({
        sheet,
        row,
        rawText,
        rawAmount: amountCell,
        amount,
        fingerprint,
        cls: suggestClass(list[0] || rawText)
      });
    });
  }
  return { fileHash, rows };
}
