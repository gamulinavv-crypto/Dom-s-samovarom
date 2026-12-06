// 1. Начальные позиции. Здесь можно изменить пример для первого запуска.
const exampleItems = [
  { name: "Фундамент дома", unit: "компл.", quantity: 1, price: 420000 },
  { name: "Клеёный брус для стен", unit: "м³", quantity: 24, price: 48000 },
  { name: "Кровельные материалы", unit: "м²", quantity: 115, price: 2100 },
  { name: "Доставка материалов", unit: "рейс", quantity: 2, price: 28000 }
];

const storageKey = "dom-samovar-estimate";
const items = document.querySelector("#items");
const template = document.querySelector("#item-template");
const addButton = document.querySelector("#add-item");
const resetButton = document.querySelector("#reset-estimate");
const printButton = document.querySelector("#print-estimate");
const reserve = document.querySelector("#reserve");
const feedback = document.querySelector("#feedback");
const subtotalOutput = document.querySelector("#subtotal");
const reserveOutput = document.querySelector("#reserve-total");
const grandTotalOutput = document.querySelector("#grand-total");

const rubles = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB"
});

// 2. Читаем десятичные числа точно: «2,5» становится дробью 25 / 10.
// Пробел разрешён между группами из трёх цифр. Пустое поле равно нулю.
function readNumber(input) {
  const raw = input.value.trim();
  const valid = raw === "" ||
    /^(?:(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d*)?|[.,]\d+)$/.test(raw);

  input.setAttribute("aria-invalid", String(!valid));
  if (!valid) return null;

  const [whole, fraction = ""] = raw.replace(/[ \u00a0\u202f]/g, "").split(/[.,]/);
  return {
    numerator: BigInt(whole + fraction || "0"),
    denominator: 10n ** BigInt(fraction.length)
  };
}

// Все дроби неотрицательные. При половине копейки округляем вверх.
function roundDivision(numerator, denominator) {
  return (numerator + denominator / 2n) / denominator;
}

// Форматируем рубли и копейки без преобразования в дробный Number.
function formatMoney(kopecks) {
  const fraction = String(kopecks % 100n).padStart(2, "0");
  return rubles.formatToParts(kopecks / 100n)
    .map(part => part.type === "fraction" ? fraction : part.value)
    .join("");
}

function positionsWord(count) {
  const n10 = count % 10;
  const n100 = count % 100;
  if (n10 === 1 && n100 !== 11) return "позиция";
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "позиции";
  return "позиций";
}

function readStoredEstimate() {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey));
    if (!data || data.version !== 1 || !Array.isArray(data.items)) return null;
    return data;
  } catch (error) {
    return null;
  }
}

function rememberEstimate(valid) {
  const snapshot = {
    version: 1,
    reserve: reserve.value,
    items: [...items.rows].map(row => ({
      name: row.querySelector(".name").value,
      unit: row.querySelector(".unit").value,
      quantity: row.querySelector(".quantity").value,
      price: row.querySelector(".price").value
    })),
    summaryLabel: ""
  };
  const count = snapshot.items.length;

  if (count === 0) {
    snapshot.summaryLabel = "В смете пока нет позиций.";
  } else if (!valid) {
    snapshot.summaryLabel = `В смете ${count} ${positionsWord(count)}, но часть чисел ещё нужно поправить.`;
  } else {
    snapshot.summaryLabel = `В смете ${count} ${positionsWord(count)}: всего ${grandTotalOutput.textContent}.`;
  }

  try {
    localStorage.setItem(storageKey, JSON.stringify(snapshot));
  } catch (error) {
    /* Смета всё равно считается, просто не переживёт закрытие вкладки. */
  }
}

// 3. Округляем каждую позицию до копеек, затем суммируем строки.
// Резерв считаем от этой суммы и тоже округляем до копеек.
function calculate() {
  let subtotal = 0n;
  let invalidRow = false;

  for (const row of items.rows) {
    const quantity = readNumber(row.querySelector(".quantity"));
    const price = readNumber(row.querySelector(".price"));
    const output = row.querySelector(".line-total");

    if (quantity === null || price === null) {
      output.textContent = "—";
      invalidRow = true;
      continue;
    }

    const lineTotal = roundDivision(
      quantity.numerator * price.numerator * 100n,
      quantity.denominator * price.denominator
    );
    output.textContent = formatMoney(lineTotal);
    subtotal += lineTotal;
  }

  const reservePercent = readNumber(reserve);
  const reserveAmount = invalidRow || reservePercent === null
    ? null
    : roundDivision(
      subtotal * reservePercent.numerator,
      100n * reservePercent.denominator
    );

  subtotalOutput.textContent = invalidRow ? "—" : formatMoney(subtotal);
  reserveOutput.textContent = reserveAmount === null ? "—" : formatMoney(reserveAmount);
  grandTotalOutput.textContent = reserveAmount === null
    ? "—"
    : formatMoney(subtotal + reserveAmount);

  const message = invalidRow || reservePercent === null
    ? "Проверь отмеченные поля. Вводи неотрицательные числа, например 2,5 или 12 000."
    : "Смета сохранена в этом браузере.";
  if (feedback.textContent !== message) feedback.textContent = message;
  rememberEstimate(!(invalidRow || reservePercent === null));
}

// 4. Добавляем строку и присваиваем её полям подписи для экранных читалок.
let nextRowId = 1;

function addItem(item = { name: "", unit: "шт.", quantity: 1, price: "" }) {
  const row = template.content.firstElementChild.cloneNode(true);
  const rowId = nextRowId++;
  const fields = [
    [".name", "Название позиции", item.name],
    [".unit", "Единица измерения", item.unit],
    [".quantity", "Количество", item.quantity],
    [".price", "Цена за единицу в рублях", item.price]
  ];

  for (const [selector, label, value] of fields) {
    const field = row.querySelector(selector);
    field.value = value;
    field.setAttribute("aria-label", `${label}, позиция ${rowId}`);
  }

  const removeButton = row.querySelector(".remove");
  removeButton.setAttribute("aria-label", `Удалить позицию ${rowId}`);
  removeButton.addEventListener("click", () => {
    const nearbyRow = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    calculate();
    (nearbyRow ? nearbyRow.querySelector(".remove") : addButton).focus();
  });

  items.append(row);
  return row.querySelector(".name");
}

function fillEstimate(sourceItems, reserveValue) {
  items.replaceChildren();
  nextRowId = 1;
  reserve.value = reserveValue;
  for (const item of sourceItems) addItem(item);
  calculate();
}

// 5. Подключаем события и показываем исходную смету.
addButton.addEventListener("click", () => {
  const nameInput = addItem();
  calculate();
  nameInput.focus();
});

resetButton.addEventListener("click", () => {
  const confirmed = window.confirm("Заменить текущую смету учебным примером?");
  if (!confirmed) return;
  fillEstimate(exampleItems, "10");
  addButton.focus();
});

printButton.addEventListener("click", () => window.print());

items.addEventListener("input", calculate);
reserve.addEventListener("input", calculate);

const stored = readStoredEstimate();
if (stored) {
  fillEstimate(stored.items, stored.reserve ?? "10");
} else {
  fillEstimate(exampleItems, "10");
}
