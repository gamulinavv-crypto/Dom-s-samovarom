import { useEffect, useState, type FormEvent } from "react";
import { ApiError, api, download } from "./api";
import { formatKopecks } from "../domain/money";

type User = {
  id: string;
  displayName: string;
  role: string;
  familyName: string;
  stage: string;
  familyVersion: number;
};

type Meta = {
  objects: { id: string; name: string; archived: boolean }[];
  categories: { id: string; name: string; archived: boolean }[];
  accounts: { id: string; name: string }[];
  items: { id: string; name: string }[];
  contracts: { id: string; title: string }[];
};

type BudgetItem = {
  id: string;
  name: string;
  parentId: string | null;
  isGroup: boolean;
  approvedPlan: number | null;
  originalPlan: number | null;
  confirmed: number;
  pending: number;
  due: number | null;
  forecast: number | null;
  forecastUnknown: boolean;
  contractRemainder: number | null;
  priority: string | null;
};

type Payment = {
  id: string;
  title: string;
  amount: number;
  type: string;
  status: string;
  paidOn: string | null;
  payerName: string | null;
  authorName: string | null;
  payee: string | null;
  deleted: boolean;
  version: number;
  comment: string | null;
};

const FUTURE = [
  ["documents", "Документы"],
  ["project", "Проект дома"],
  ["diary", "Дневник стройки"],
  ["photos", "Фотоархив"],
  ["garden", "Сад и благоустройство"],
  ["decor", "Декор и уют"],
  ["plans", "Планы"]
] as const;

const NAV = [
  ["#/", "Главная"],
  ["#/budget", "Бюджет"],
  ["#/expenses", "Расходы"],
  ["#/offers", "Сравнение предложений"],
  ["#/funding", "Деньги"],
  ["#/import", "Импорт"]
] as const;

function moneyOrUnset(value: number | null | undefined): string {
  return value == null ? "не задан" : formatKopecks(value);
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [route, setRoute] = useState(window.location.hash || "#/");
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(!navigator.onLine);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    api<{ user: User }>("/api/me").then((data) => setUser(data.user)).catch(() => setUser(null)).finally(() => setReady(true));
    const onHash = () => setRoute(window.location.hash || "#/");
    const onNet = () => setOffline(!navigator.onLine);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("online", onNet);
    window.addEventListener("offline", onNet);
    const timer = window.setInterval(() => setTick((value) => value + 1), 8000);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("online", onNet);
      window.removeEventListener("offline", onNet);
      window.clearInterval(timer);
    };
  }, []);

  function theme() {
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    const next = dark ? "light" : "dark";
    if (next === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
    localStorage.setItem("dom-samovar-theme", next);
    setTick((value) => value + 1);
  }

  if (!ready) return <main className="shell"><p>Открываем семейный портал…</p></main>;
  if (!user) return <Auth onUser={setUser} />;

  const future = FUTURE.find((entry) => route === `#/future/${entry[0]}`);
  return (
    <>
      <header className="shell topbar">
        <a className="brand" href="#/">Дом с самоваром</a>
        <nav className="nav" aria-label="Разделы">
          {NAV.map(([href, label]) => <a key={href} href={href} aria-current={route === href ? "page" : undefined}>{label}</a>)}
          <button className="theme-toggle" type="button" onClick={theme}>
            {document.documentElement.getAttribute("data-theme") === "dark" ? "Светлая тема" : "Тёмная тема"}
          </button>
        </nav>
      </header>
      <main className="shell">
        {offline && <p className="banner">Нет сети. Новые записи не попадут ко второму участнику, пока сервер не подтвердит сохранение.</p>}
        {notice && <p className="banner" role="status">{notice}</p>}
        {route === "#/" && <Home user={user} tick={tick} onUser={setUser} onNotice={setNotice} />}
        {route === "#/budget" && <Budget tick={tick} />}
        {route === "#/expenses" && <Expenses tick={tick} onChanged={() => setTick((value) => value + 1)} />}
        {route === "#/offers" && <Offers />}
        {route === "#/funding" && <Funding />}
        {route === "#/import" && <ImportPage onImported={() => setNotice("Импорт записан. Оплаты стоят на сверке и ещё не входят в факт.")} />}
        {future && <Future title={future[1]} />}
        <p className="muted">Учебный калькулятор по-прежнему доступен: <a href="/kalkulyator/index.html">открыть прежнюю смету</a>.</p>
      </main>
      <button className="plus" type="button" onClick={() => setExpenseOpen(true)}>+ Расход</button>
      {expenseOpen && <ExpenseDialog user={user} onClose={() => setExpenseOpen(false)} onSaved={() => { setExpenseOpen(false); setNotice("Расход сохранён на сервере."); setTick((value) => value + 1); }} />}
    </>
  );
}

function Auth({ onUser }: { onUser: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("register");
  const [error, setError] = useState("");
  const [form, setForm] = useState({ email: "", password: "", displayName: "", inviteCode: "" });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const path = mode === "login" ? "/api/login" : "/api/register";
      const data = await api<{ user: User }>(path, { method: "POST", body: JSON.stringify(form) });
      onUser(data.user);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось войти.");
    }
  }

  return (
    <main className="shell auth">
      <button className="theme-toggle" type="button" onClick={() => {
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        if (dark) document.documentElement.removeAttribute("data-theme");
        else document.documentElement.setAttribute("data-theme", "dark");
        localStorage.setItem("dom-samovar-theme", dark ? "light" : "dark");
      }}>Сменить тему</button>
      <p className="kicker">Семейная стройка</p>
      <h1>Дом с самоваром</h1>
      <svg className="mark" viewBox="0 0 220 120" aria-hidden="true">
        <polygon points="10,70 110,18 210,70" fill="#243528"/>
        <rect x="36" y="70" width="148" height="40" fill="none" stroke="currentColor" strokeWidth="3"/>
        <rect x="96" y="84" width="24" height="26" fill="#9c4e2c"/>
        <rect x="52" y="82" width="26" height="16" fill="#f6efe4" stroke="currentColor"/>
        <rect className="lamp" x="142" y="82" width="26" height="16"/>
      </svg>
      <p className="muted">Общий бюджет стройки для двух участников. Данные остаются на вашем сервере, в коде проекта их нет.</p>
      <form className="panel form-grid" onSubmit={submit}>
        {mode === "register" && <label>Как к вам обращаться<input value={form.displayName} onChange={(event) => setForm({ ...form, displayName: event.target.value })} required /></label>}
        <label>Почта<input type="email" autoComplete="username" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required /></label>
        <label>Пароль<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} required /></label>
        {mode === "register" && <label className="wide">Код приглашения, если вас зовут в уже созданную семью<input value={form.inviteCode} onChange={(event) => setForm({ ...form, inviteCode: event.target.value })} /></label>}
        {error && <p className="wide" role="alert">{error}</p>}
        <div className="actions wide">
          <button type="submit">{mode === "login" ? "Войти" : "Создать вход"}</button>
          <button className="ghost" type="button" onClick={() => setMode(mode === "login" ? "register" : "login")}>
            {mode === "login" ? "Нужна регистрация" : "Уже есть вход"}
          </button>
        </div>
      </form>
    </main>
  );
}

function Home({ user, tick, onUser, onNotice }: { user: User; tick: number; onUser: (user: User) => void; onNotice: (text: string) => void }) {
  const [data, setData] = useState<{ totals: { approvedPlan: number | null; confirmed: number; pending: number; forecast: number | null; forecastUnknown: boolean }; deficit: { amount: number; partial: boolean; meaning: string }; events: { text: string; at: string; actor: string }[] } | null>(null);
  const [members, setMembers] = useState<{ id: string; displayName: string; role: string; disabled: boolean }[]>([]);
  const [invite, setInvite] = useState("");
  const [photoStamp, setPhotoStamp] = useState(0);
  const [hasPhoto, setHasPhoto] = useState(true);
  const [stage, setStage] = useState(user.stage);

  useEffect(() => {
    api<NonNullable<typeof data>>("/api/dashboard").then(setData).catch((error) => onNotice(error.message));
    api<{ members: typeof members }>("/api/members").then((result) => setMembers(result.members)).catch(() => undefined);
  }, [tick, onNotice]);

  return (
    <>
      <h1>{user.familyName}</h1>
      <div className="cards">
        <section className="panel">
          <h2>Дом</h2>
          {hasPhoto ? <img className="photo" alt="Фотография дома" src={`/api/family/photo?v=${photoStamp}`} onError={() => setHasPhoto(false)} /> : <p className="muted">Фото дома ещё не загружено. Его можно добавить с телефона или компьютера.</p>}
          <label className="actions">Загрузить своё фото
            <input type="file" accept="image/*" onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              const body = new FormData();
              body.set("photo", file);
              try {
                await api("/api/family/photo", { method: "POST", body });
                setHasPhoto(true);
                setPhotoStamp(Date.now());
              } catch (error) {
                onNotice(error instanceof Error ? error.message : "Фото не сохранилось.");
              }
            }} />
          </label>
        </section>
        <section className="panel">
          <h2>Сейчас</h2>
          <form onSubmit={async (event) => {
            event.preventDefault();
            const saved = await api<{ user: User }>("/api/family", { method: "PATCH", body: JSON.stringify({ stage, version: user.familyVersion }) });
            onUser(saved.user);
            onNotice("Этап обновлён.");
          }}>
            <label>Текущий этап<input value={stage} onChange={(event) => setStage(event.target.value)} /></label>
            <button type="submit">Сохранить этап</button>
          </form>
          <h2>Участники</h2>
          <ul>{members.map((member) => <li key={member.id}>{member.displayName} · {member.role === "owner" ? "владелец" : "участник"}{member.disabled ? " · доступ закрыт" : ""}</li>)}</ul>
          {user.role === "owner" && <button type="button" onClick={async () => {
            const result = await api<{ code: string }>("/api/invites", { method: "POST" });
            setInvite(result.code);
          }}>Пригласить второго</button>}
          {invite && <p role="status">Код приглашения: <strong>{invite}</strong>. Он показывается один раз.</p>}
        </section>
      </div>
      {data && (
        <section className="grid" aria-label="Карточки бюджета">
          <article className="panel"><h2>План</h2><p className="money">{moneyOrUnset(data.totals.approvedPlan)}</p></article>
          <article className="panel"><h2>Факт</h2><p className="money">{formatKopecks(data.totals.confirmed)}</p><p className="muted">На сверке: {formatKopecks(data.totals.pending)}</p></article>
          <article className="panel"><h2>Прогноз</h2><p className="money">{data.totals.forecastUnknown ? "есть суммы без плана" : moneyOrUnset(data.totals.forecast)}</p></article>
          <article className="panel"><h2>{data.deficit.meaning === "дефицит" ? "Дефицит" : "Запас"}</h2><p className="money">{formatKopecks(data.deficit.amount)}</p>{data.deficit.partial && <p className="muted">Прогноз неполный: часть расходов без суммы.</p>}</article>
        </section>
      )}
      <section className="panel">
        <h2>Последние события</h2>
        <ul>{data?.events.map((event, index) => <li key={index}>{event.text} · {event.actor}</li>)}</ul>
        <div className="actions">
          <button className="ghost" type="button" onClick={() => download("/api/backup", "rezervnaya-kopiya.json")}>Скачать резервную копию</button>
          <label className="button ghost">Восстановить
            <input type="file" accept="application/json" onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              const payload = JSON.parse(await file.text());
              await api("/api/restore", { method: "POST", body: JSON.stringify(payload) });
              onNotice("Копия восстановлена.");
            }} />
          </label>
        </div>
      </section>
      <nav className="nav" aria-label="Будущие разделы">
        {FUTURE.map(([id, title]) => <a key={id} href={`#/future/${id}`}>{title}</a>)}
      </nav>
    </>
  );
}

function Budget({ tick }: { tick: number }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [items, setItems] = useState<BudgetItem[]>([]);
  const [totals, setTotals] = useState<{ confirmed: number; pending: number; approvedPlan: number | null; expectedFuture: number } | null>(null);
  const [filters, setFilters] = useState({ objectId: "", categoryId: "", from: "", to: "", payerId: "" });
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");

  async function reload(next = filters) {
    const query = new URLSearchParams(Object.entries(next).filter(([, value]) => value));
    const [budget, fresh] = await Promise.all([
      api<{ items: BudgetItem[]; totals: NonNullable<typeof totals> }>(`/api/budget?${query}`),
      api<Meta>("/api/meta")
    ]);
    setItems(budget.items);
    setTotals(budget.totals);
    setMeta(fresh);
  }

  useEffect(() => { reload().catch((reason) => setError(reason.message)); }, [tick]);

  return (
    <>
      <h1>Бюджет</h1>
      <p className="muted">Факт — только подтверждённые оплаты минус возвраты. Пустой план показан как «не задан», а не как ноль.</p>
      {error && <p role="alert">{error}</p>}
      <form className="form-grid panel" onSubmit={(event) => { event.preventDefault(); reload().catch((reason) => setError(reason.message)); }}>
        <label>Объект<select value={filters.objectId} onChange={(event) => setFilters({ ...filters, objectId: event.target.value })}><option value="">Все</option>{meta?.objects.map((object) => <option key={object.id} value={object.id}>{object.name}</option>)}</select></label>
        <label>Категория<select value={filters.categoryId} onChange={(event) => setFilters({ ...filters, categoryId: event.target.value })}><option value="">Все</option>{meta?.categories.filter((category) => !category.archived).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        <label>Период с<input type="date" value={filters.from} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></label>
        <label>Период по<input type="date" value={filters.to} onChange={(event) => setFilters({ ...filters, to: event.target.value })} /></label>
        <div className="actions wide"><button type="submit">Показать</button></div>
      </form>
      {totals && <p>Подтверждено {formatKopecks(totals.confirmed)}. На сверке {formatKopecks(totals.pending)}. Ожидается ещё {formatKopecks(totals.expectedFuture)}.</p>}
      <div className="scroll panel">
        <table>
          <thead><tr><th>Статья</th><th>План</th><th>Факт</th><th>К оплате</th><th>Прогноз</th></tr></thead>
          <tbody>
            {items.filter((item) => !item.parentId || !closed[item.parentId]).map((item) => (
              <tr key={item.id}>
                <td>
                  {item.isGroup && <button className="ghost" type="button" onClick={() => setClosed({ ...closed, [item.id]: !closed[item.id] })}>{closed[item.id] ? "Развернуть" : "Свернуть"}</button>}
                  {item.name}
                  <div className="bar" aria-hidden="true"><span style={{ width: `${Math.min(100, ((item.confirmed || 0) / Math.max(item.approvedPlan || item.confirmed || 1, 1)) * 100)}%` }} /></div>
                </td>
                <td className="money">{moneyOrUnset(item.approvedPlan)}</td>
                <td className="money">{formatKopecks(item.confirmed)}{item.pending ? <div className="muted">сверка {formatKopecks(item.pending)}</div> : null}</td>
                <td className="money">{moneyOrUnset(item.contractRemainder ?? item.due)}</td>
                <td className="money">{item.forecastUnknown ? "не задан" : moneyOrUnset(item.forecast)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ItemForm meta={meta} onCreated={() => reload()} />
      <div className="actions">
        <button className="ghost" type="button" onClick={() => download("/api/export/budget.csv", "byudzhet.csv")}>Скачать CSV</button>
        <button className="ghost" type="button" onClick={() => download("/api/export/budget.xlsx", "byudzhet.xlsx")}>Скачать Excel</button>
        <a className="button ghost" href="#/import">Импорт Excel</a>
      </div>
    </>
  );
}

function ItemForm({ meta, onCreated }: { meta: Meta | null; onCreated: () => void }) {
  const [form, setForm] = useState({ name: "", approvedPlan: "", objectId: "", categoryId: "", priority: "required" });
  const [message, setMessage] = useState("");
  return (
    <form className="panel form-grid" onSubmit={async (event) => {
      event.preventDefault();
      try {
        await api("/api/budget-items", { method: "POST", body: JSON.stringify({ ...form, approvedPlan: form.approvedPlan || null }) });
        setForm({ ...form, name: "", approvedPlan: "" });
        setMessage("Статья добавлена.");
        onCreated();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Не сохранилось.");
      }
    }}>
      <h2 className="wide">Новая статья</h2>
      <label>Название<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required /></label>
      <label>Утверждённый план, ₽<input inputMode="decimal" placeholder="пусто, если ещё не задан" value={form.approvedPlan} onChange={(event) => setForm({ ...form, approvedPlan: event.target.value })} /></label>
      <label>Объект<select value={form.objectId} onChange={(event) => setForm({ ...form, objectId: event.target.value })}><option value="">Не распределено</option>{meta?.objects.map((object) => <option key={object.id} value={object.id}>{object.name}</option>)}</select></label>
      <label>Категория<select value={form.categoryId} onChange={(event) => setForm({ ...form, categoryId: event.target.value })}><option value="">Без категории</option>{meta?.categories.filter((category) => !category.archived).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
      <label>Приоритет<select value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })}><option value="required">обязательное</option><option value="deferrable">можно отложить</option><option value="desired">желательное</option></select></label>
      <div className="actions wide"><button type="submit">Добавить статью</button>{message && <span role="status">{message}</span>}</div>
    </form>
  );
}

function Expenses({ tick, onChanged }: { tick: number; onChanged: () => void }) {
  const [payments, setPayments] = useState<Payment[]>([]);
  const [error, setError] = useState("");
  useEffect(() => { api<{ payments: Payment[] }>("/api/payments").then((data) => setPayments(data.payments)).catch((reason) => setError(reason.message)); }, [tick]);
  return (
    <>
      <h1>Расходы</h1>
      {error && <p role="alert">{error}</p>}
      <div className="scroll panel">
        <table>
          <thead><tr><th>Дата</th><th>Название</th><th>Сумма</th><th>Кто внёс / кто платил</th><th>Статус</th><th></th></tr></thead>
          <tbody>
            {payments.filter((payment) => !payment.deleted).map((payment) => (
              <tr key={payment.id}>
                <td>{payment.paidOn ?? "дата неизвестна"}</td>
                <td>{payment.title}<div className="muted">{payment.payee}</div></td>
                <td className="money">{formatKopecks(payment.type === "refund" ? -payment.amount : payment.amount)}</td>
                <td>{payment.authorName} / {payment.payerName ?? "не указан"}</td>
                <td>{payment.status === "confirmed" ? "подтверждено" : payment.status === "pending" ? "на сверке" : "черновик"}</td>
                <td>
                  {payment.status !== "confirmed" && payment.type === "expense" && <button type="button" onClick={async () => { await api(`/api/payments/${payment.id}`, { method: "PATCH", body: JSON.stringify({ version: payment.version, status: "confirmed" }) }); onChanged(); }}>Подтвердить</button>}
                  {payment.type === "expense" && <button className="ghost" type="button" onClick={async () => {
                    const amount = window.prompt("Сумма возврата, ₽", "");
                    if (!amount) return;
                    await api(`/api/payments/${payment.id}/refund`, { method: "POST", body: JSON.stringify({ amount, paidOn: new Date().toISOString().slice(0, 10) }) });
                    onChanged();
                  }}>Возврат</button>}
                  <button className="danger" type="button" onClick={async () => { await api(`/api/payments/${payment.id}/delete`, { method: "POST" }); onChanged(); }}>Скрыть</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ExpenseDialog({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: () => void }) {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [members, setMembers] = useState<{ id: string; displayName: string }[]>([]);
  const [error, setError] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const [form, setForm] = useState({
    title: "", amount: "", paidOn: new Date().toISOString().slice(0, 10), payerId: user.id,
    objectId: "", categoryId: "", budgetItemId: "", accountId: "", payee: "", kind: "materials", comment: "", confirmed: true
  });

  useEffect(() => {
    api<Meta>("/api/meta").then(setMeta).catch(() => undefined);
    api<{ members: { id: string; displayName: string }[] }>("/api/members").then((data) => setMembers(data.members)).catch(() => undefined);
    const draft = localStorage.getItem("dom-samovar-draft-expense");
    if (draft) setForm({ ...form, ...JSON.parse(draft) });
  }, []);

  async function save(confirmDistinct: boolean) {
    setError("");
    const payload = { ...form, status: form.confirmed ? "confirmed" : "pending", confirmDistinct };
    try {
      await api("/api/payments", { method: "POST", body: JSON.stringify(payload) });
      localStorage.removeItem("dom-samovar-draft-expense");
      onSaved();
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        setDuplicate(true);
        setError(reason.message);
        return;
      }
      if (reason instanceof ApiError && reason.status === 0) {
        localStorage.setItem("dom-samovar-draft-expense", JSON.stringify(form));
      }
      setError(reason instanceof Error ? `${reason.message} Черновик на этом устройстве не заменяет сохранение на сервере.` : "Не сохранилось.");
    }
  }

  return (
    <div className="dialog-back">
      <form className="dialog form-grid" role="dialog" aria-modal="true" aria-labelledby="expense-title" onSubmit={(event) => { event.preventDefault(); save(false); }}>
        <h2 id="expense-title" className="wide">Новый расход</h2>
        <label>Сумма, ₽<input inputMode="decimal" value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} required /></label>
        <label>Название<input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} required /></label>
        <label>Дата оплаты<input type="date" value={form.paidOn} onChange={(event) => setForm({ ...form, paidOn: event.target.value })} /></label>
        <label>Объект<select value={form.objectId} onChange={(event) => setForm({ ...form, objectId: event.target.value })}><option value="">Не распределено</option>{meta?.objects.map((object) => <option key={object.id} value={object.id}>{object.name}</option>)}</select></label>
        <label>Категория<select value={form.categoryId} onChange={(event) => setForm({ ...form, categoryId: event.target.value })}><option value="">Без категории</option>{meta?.categories.filter((category) => !category.archived).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
        <label>Плательщик<select value={form.payerId} onChange={(event) => setForm({ ...form, payerId: event.target.value })}>{members.map((member) => <option key={member.id} value={member.id}>{member.displayName}</option>)}</select></label>
        <label>Источник<select value={form.accountId} onChange={(event) => setForm({ ...form, accountId: event.target.value })}><option value="">Не выбран</option>{meta?.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Статья<select value={form.budgetItemId} onChange={(event) => setForm({ ...form, budgetItemId: event.target.value })}><option value="">Без статьи</option>{meta?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Получатель<input value={form.payee} onChange={(event) => setForm({ ...form, payee: event.target.value })} /></label>
        <label className="wide">Комментарий<textarea value={form.comment} onChange={(event) => setForm({ ...form, comment: event.target.value })} /></label>
        <label className="wide"><input type="checkbox" checked={form.confirmed} onChange={(event) => setForm({ ...form, confirmed: event.target.checked })} /> Оплата уже подтверждена</label>
        {error && <p className="wide" role="alert">{error}</p>}
        <div className="actions wide">
          <button type="submit">Сохранить</button>
          {duplicate && <button type="button" onClick={() => save(true)}>Это другой платёж</button>}
          <button className="ghost" type="button" onClick={onClose}>Закрыть</button>
        </div>
      </form>
    </div>
  );
}

function Offers() {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [data, setData] = useState<{ procurements: { id: string; title: string }[]; offers: { id: string; procurementId: string; supplier: string; total: number | null; complete: boolean; unknown: string[]; status: string; pros: string | null; cons: string | null }[] }>({ procurements: [], offers: [] });
  const [message, setMessage] = useState("");
  const [procurement, setProcurement] = useState({ title: "", budgetItemId: "", requirements: "", volume: "", unit: "" });
  const [offer, setOffer] = useState({ procurementId: "", supplier: "", quantity: "", unitPrice: "", discount: "", delivery: "", unloading: "", install: "", otherRequired: "", pros: "", cons: "" });

  async function reload() {
    setMeta(await api<Meta>("/api/meta"));
    setData(await api("/api/offers"));
  }
  useEffect(() => { reload().catch((error) => setMessage(error.message)); }, []);

  return (
    <>
      <h1>Сравнение предложений</h1>
      <p className="muted">Пустое поле остаётся неизвестным расходом и не превращается в ноль. Факт появится только когда вы запишете оплату.</p>
      {message && <p role="status">{message}</p>}
      <form className="panel form-grid" onSubmit={async (event) => {
        event.preventDefault();
        const created = await api<{ id: string }>("/api/procurements", { method: "POST", body: JSON.stringify(procurement) });
        setOffer({ ...offer, procurementId: created.id });
        setMessage("Закупка создана. Добавьте предложения.");
        reload();
      }}>
        <h2 className="wide">Закупка</h2>
        <label>Что покупаем<input value={procurement.title} onChange={(event) => setProcurement({ ...procurement, title: event.target.value })} required /></label>
        <label>Статья<select value={procurement.budgetItemId} onChange={(event) => setProcurement({ ...procurement, budgetItemId: event.target.value })}><option value="">Пока не привязана</option>{meta?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="wide">Требования<textarea value={procurement.requirements} onChange={(event) => setProcurement({ ...procurement, requirements: event.target.value })} /></label>
        <label>Объём<input value={procurement.volume} onChange={(event) => setProcurement({ ...procurement, volume: event.target.value })} /></label>
        <label>Единица<input value={procurement.unit} onChange={(event) => setProcurement({ ...procurement, unit: event.target.value })} /></label>
        <div className="wide"><button type="submit">Создать закупку</button></div>
      </form>
      <form className="panel form-grid" onSubmit={async (event) => {
        event.preventDefault();
        await api("/api/offers", { method: "POST", body: JSON.stringify({ ...offer, quantity: offer.quantity ? Number(offer.quantity) : null }) });
        setMessage("Предложение добавлено.");
        reload();
      }}>
        <h2 className="wide">Предложение</h2>
        <label>Закупка<select value={offer.procurementId} onChange={(event) => setOffer({ ...offer, procurementId: event.target.value })} required><option value="">Выберите</option>{data.procurements.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label>Поставщик<input value={offer.supplier} onChange={(event) => setOffer({ ...offer, supplier: event.target.value })} required /></label>
        <label>Количество<input value={offer.quantity} onChange={(event) => setOffer({ ...offer, quantity: event.target.value })} /></label>
        <label>Цена за единицу<input value={offer.unitPrice} onChange={(event) => setOffer({ ...offer, unitPrice: event.target.value })} placeholder="неизвестно, если пусто" /></label>
        <label>Скидка<input value={offer.discount} onChange={(event) => setOffer({ ...offer, discount: event.target.value })} /></label>
        <label>Доставка<input value={offer.delivery} onChange={(event) => setOffer({ ...offer, delivery: event.target.value })} /></label>
        <label>Разгрузка<input value={offer.unloading} onChange={(event) => setOffer({ ...offer, unloading: event.target.value })} /></label>
        <label>Монтаж<input value={offer.install} onChange={(event) => setOffer({ ...offer, install: event.target.value })} /></label>
        <label>Прочие обязательные<input value={offer.otherRequired} onChange={(event) => setOffer({ ...offer, otherRequired: event.target.value })} /></label>
        <label>Плюсы<input value={offer.pros} onChange={(event) => setOffer({ ...offer, pros: event.target.value })} /></label>
        <label>Минусы<input value={offer.cons} onChange={(event) => setOffer({ ...offer, cons: event.target.value })} /></label>
        <div className="wide"><button type="submit">Добавить предложение</button></div>
      </form>
      <div className="cards">
        {data.offers.map((item) => (
          <article className="panel" key={item.id}>
            <h2>{item.supplier}</h2>
            <p>{item.complete ? formatKopecks(item.total) : `Итог неизвестен: ${item.unknown.join(", ")}`}</p>
            <p className="muted">{item.pros} {item.cons}</p>
            <p>Статус: {item.status === "chosen" ? "выбрано" : item.status === "rejected" ? "отклонено" : "сравнивается"}</p>
            {item.status !== "chosen" && <button type="button" onClick={async () => {
              const reason = window.prompt("Почему это предложение лучше?", "");
              if (!reason) return;
              await api(`/api/offers/${item.id}/choose`, { method: "POST", body: JSON.stringify({ reason }) });
              reload();
            }}>Выбрать</button>}
            {item.status === "chosen" && <button type="button" onClick={async () => {
              if (!window.confirm("Перенести полную стоимость в план? Оплата от этого не появится.")) return;
              await api(`/api/offers/${item.id}/apply-plan`, { method: "POST", body: JSON.stringify({ confirm: true, reason: "Перенос выбранного предложения в план" }) });
              setMessage("План обновлён. Первоначальная цифра сохранена в истории.");
              reload();
            }}>Перенести в план</button>}
          </article>
        ))}
      </div>
    </>
  );
}

function Funding() {
  const [data, setData] = useState<{ available: number; calculated: number | null; note: string; snapshots: { asOf: string; amount: number; note: string | null }[]; accounts: { id: string; name: string }[] } | null>(null);
  const [form, setForm] = useState({ name: "", kind: "cash", countsAsAvailable: false, balanceIncludesCredit: false });
  const [snapshot, setSnapshot] = useState({ accountId: "", asOf: "", amount: "" });
  const [message, setMessage] = useState("");

  async function reload() {
    setData(await api("/api/funding"));
  }
  useEffect(() => { reload().catch((error) => setMessage(error.message)); }, []);

  return (
    <>
      <h1>Откуда деньги</h1>
      <p className="muted">{data?.note}</p>
      <p>Доступно к тратам: {formatKopecks(data?.available ?? 0)}. Расчётный остаток по операциям: {data?.calculated == null ? "истории движения нет" : formatKopecks(data.calculated)}.</p>
      <ul>{data?.snapshots.map((item, index) => <li key={index}>{item.asOf}: {formatKopecks(item.amount)} {item.note}</li>)}</ul>
      <form className="panel form-grid" onSubmit={async (event) => {
        event.preventDefault();
        await api("/api/accounts", { method: "POST", body: JSON.stringify(form) });
        setMessage("Счёт добавлен. Кредитный лимит не считается доступными деньгами, пока вы сами это не включите.");
        reload();
      }}>
        <label>Название<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required /></label>
        <label>Тип<select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
          <option value="cash">наличные</option><option value="own">свои</option><option value="bank">счёт</option>
          <option value="mortgage">ипотека</option><option value="maternity">маткапитал</option><option value="loan">кредит</option>
        </select></label>
        <label className="wide"><input type="checkbox" checked={form.countsAsAvailable} onChange={(event) => setForm({ ...form, countsAsAvailable: event.target.checked })} /> Эти деньги можно тратить на стройку</label>
        <label className="wide"><input type="checkbox" checked={form.balanceIncludesCredit} onChange={(event) => setForm({ ...form, balanceIncludesCredit: event.target.checked })} /> В остатке уже сидит кредит, второй раз его не прибавлять</label>
        <div className="wide"><button type="submit">Добавить источник</button></div>
      </form>
      <form className="panel form-grid" onSubmit={async (event) => {
        event.preventDefault();
        await api("/api/snapshots", { method: "POST", body: JSON.stringify(snapshot) });
        setMessage("Снимок остатка сохранён отдельно от других дат.");
        reload();
      }}>
        <label>Счёт<select value={snapshot.accountId} onChange={(event) => setSnapshot({ ...snapshot, accountId: event.target.value })} required><option value="">Выберите</option>{data?.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Дата<input type="date" value={snapshot.asOf} onChange={(event) => setSnapshot({ ...snapshot, asOf: event.target.value })} required /></label>
        <label>Остаток, ₽<input value={snapshot.amount} onChange={(event) => setSnapshot({ ...snapshot, amount: event.target.value })} required /></label>
        <div className="wide"><button type="submit">Сохранить снимок</button></div>
      </form>
      {message && <p role="status">{message}</p>}
    </>
  );
}

function ImportPage({ onImported }: { onImported: () => void }) {
  const [preview, setPreview] = useState<{ warning: string | null; rows: { fingerprint: string; sheet: string; row: number; rawText: string; cls: string; disposition: string }[] } | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [message, setMessage] = useState("");

  return (
    <>
      <h1>Импорт Excel</h1>
      <p className="muted">Файл остаётся у вашей семьи. Строки «Итого» не становятся платежами. Дата и плательщик не выдумываются: такие строки попадают на сверку.</p>
      <input type="file" accept=".xlsx" onChange={async (event) => {
        const next = event.target.files?.[0];
        if (!next) return;
        setFile(next);
        const body = new FormData();
        body.set("file", next);
        setPreview(await api("/api/import/preview", { method: "POST", body }));
      }} />
      {preview?.warning && <p className="banner" role="alert">{preview.warning}</p>}
      {preview && (
        <div className="scroll panel">
          <table>
            <thead><tr><th>Строка</th><th>Текст</th><th>Как поняли</th><th>Что будет</th></tr></thead>
            <tbody>{preview.rows.slice(0, 80).map((row) => <tr key={row.fingerprint}><td>{row.sheet}:{row.row}</td><td>{row.rawText}</td><td>{row.cls}</td><td>{row.disposition === "create" ? "добавим" : row.disposition === "duplicate" ? "уже было" : row.disposition === "conflict" ? "нужна сверка" : "пропустим"}</td></tr>)}</tbody>
          </table>
          <button type="button" onClick={async () => {
            if (!file) return;
            const body = new FormData();
            body.set("file", file);
            const result = await api<{ created: number; warning: string | null }>("/api/import/commit", { method: "POST", body });
            setMessage(`Добавлено записей: ${result.created}. ${result.warning ?? ""}`);
            onImported();
          }}>Подтвердить импорт</button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}

function Future({ title }: { title: string }) {
  return (
    <section className="panel future">
      <h1>{title}</h1>
      <p>Этот раздел запланирован и пока не ведёт учёт. Семейные суммы здесь не публикуются.</p>
    </section>
  );
}
