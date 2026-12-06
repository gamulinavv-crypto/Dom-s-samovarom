/* Переключение светлой и тёмной темы. Выбор сохраняется в браузере. */
(function () {
  const themeToggle = document.querySelector("#theme-toggle");
  if (!themeToggle) return;

  const themeKey = "dom-samovar-theme";

  function applyTheme(theme) {
    const dark = theme === "dark";
    if (dark) {
      document.documentElement.setAttribute("data-theme", "dark");
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    themeToggle.setAttribute("aria-pressed", String(dark));
    themeToggle.textContent = dark ? "Светлая тема" : "Тёмная тема";
  }

  applyTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light");

  themeToggle.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark"
      ? "light"
      : "dark";
    applyTheme(next);
    try {
      localStorage.setItem(themeKey, next);
    } catch (error) {
      /* Без хранилища тема всё равно переключается до закрытия страницы. */
    }
  });
})();
