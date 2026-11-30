/* На лендинге показываем смету, если она уже сохранена калькулятором. */
(function () {
  const output = document.querySelector("#saved-summary");
  if (!output) return;

  let data = null;
  try {
    data = JSON.parse(localStorage.getItem("dom-samovar-estimate"));
  } catch (error) {
    data = null;
  }

  output.textContent = data && data.version === 1 && data.summaryLabel
    ? data.summaryLabel
    : "Смета в этом браузере ещё не открывалась. В калькуляторе уже лежит учебный пример — его можно сразу править.";
})();
