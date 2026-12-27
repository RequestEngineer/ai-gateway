import { useState } from "react";
import { api, useAction, useLoad } from "../api";
import {
  CopyField,
  Empty,
  ErrorNotice,
  Icon,
  Loading,
  Modal,
  PageHead,
  Status,
  money,
  time,
} from "../ui";
import { RequestTable } from "./customer";

export function Customers() {
  const query = useLoad<any[]>("/api/admin/customers"),
    action = useAction();
  const [create, setCreate] = useState(false),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [activation, setActivation] = useState<string>();
  const [credit, setCredit] = useState<any>(),
    [amount, setAmount] = useState(""),
    [reason, setReason] = useState("Ручное пополнение"),
    [reference, setReference] = useState(""),
    [search, setSearch] = useState("");
  const rows = (query.data ?? []).filter((row) =>
    `${row.name} ${row.email}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      <PageHead
        title="Клиенты"
        description="Аккаунты, доступ к сервису и ручные пополнения баланса."
        action={
          <button className="btn" onClick={() => setCreate(true)}>
            <Icon name="plus" />
            Добавить клиента
          </button>
        }
      />
      <ErrorNotice
        message={query.error ?? (!create && !credit ? action.error : undefined)}
      />
      <section className="surface">
        <div className="filters">
          <input
            className="search"
            aria-label="Поиск клиента"
            placeholder="Имя или email"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <small>{rows.length} аккаунтов</small>
        </div>
        {query.loading && !query.data ? (
          <Loading />
        ) : !rows.length ? (
          <Empty title="Клиенты не найдены">
            Добавьте аккаунт или измените поиск.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Клиент</th>
                  <th>Доступно</th>
                  <th>В резерве</th>
                  <th>Доступ</th>
                  <th>Действия</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <span className="table-primary">{row.name}</span>
                      <div className="sub">
                        {row.email}
                        {row.role === "owner" ? " · владелец" : ""}
                      </div>
                    </td>
                    <td className="nums nowrap">{money(row.available)}</td>
                    <td className="nums nowrap">{money(row.reserved)}</td>
                    <td>
                      <Status value={row.status} />
                      <div className="sub">
                        {row.activated
                          ? "Активирован"
                          : row.signupSource === "public"
                            ? "Ожидает подтверждения email"
                            : "Ожидает активации"}
                      </div>
                    </td>
                    <td>
                      <div className="row wrap">
                        <button
                          className="btn secondary small"
                          onClick={() => {
                            setCredit(row);
                            setAmount("");
                            setReference(crypto.randomUUID());
                          }}
                        >
                          Пополнить
                        </button>
                        {row.role !== "owner" && (
                          <>
                            <button
                              className="btn ghost small"
                              disabled={action.busy}
                              onClick={() =>
                                void action.run(async () => {
                                  const result = await api(
                                    `/api/admin/customers/${row.id}/activation`,
                                    { method: "POST" },
                                  );
                                  setActivation(result.activationUrl);
                                })
                              }
                            >
                              Новая ссылка
                            </button>
                            <button
                              className="btn ghost small"
                              disabled={action.busy}
                              onClick={() =>
                                void action.run(async () => {
                                  await api(`/api/admin/customers/${row.id}`, {
                                    method: "PATCH",
                                    body: {
                                      name: row.name,
                                      status:
                                        row.status === "active"
                                          ? "blocked"
                                          : "active",
                                      rpm: row.rpm,
                                      concurrency: row.concurrency,
                                    },
                                  });
                                  query.reload();
                                })
                              }
                            >
                              {row.status === "active"
                                ? "Заблокировать"
                                : "Разблокировать"}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {create && (
        <Modal
          title="Добавить клиента"
          busy={action.busy}
          onClose={() => setCreate(false)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                const result = await api("/api/admin/customers", {
                  method: "POST",
                  body: { name, email },
                });
                setActivation(result.activationUrl);
                setCreate(false);
                setName("");
                setEmail("");
                query.reload();
              });
            }}
          >
            <ErrorNotice message={action.error} />
            <label className="field">
              Имя клиента
              <input
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              Email клиента
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            <div className="note">
              Клиент задаст пароль по одноразовой ссылке. Передайте ссылку
              самостоятельно — письма автоматически не отправляются.
            </div>
            <div className="form-actions">
              <button
                className="btn secondary"
                type="button"
                disabled={action.busy}
                onClick={() => setCreate(false)}
              >
                Отмена
              </button>
              <button className="btn" disabled={action.busy}>
                Создать аккаунт
              </button>
            </div>
          </form>
        </Modal>
      )}
      {activation && (
        <Modal
          title="Доступ к аккаунту"
          onClose={() => setActivation(undefined)}
        >
          <p className="muted" style={{ fontSize: 12 }}>
            Ссылка действует 24 часа и используется один раз. Новая ссылка
            отзывает прежнюю и завершает активные сессии клиента.
          </p>
          <CopyField label="Ссылка активации" value={activation} />
          <div className="form-actions">
            <button className="btn" onClick={() => setActivation(undefined)}>
              Готово
            </button>
          </div>
        </Modal>
      )}
      {credit && (
        <Modal
          title={`Пополнение: ${credit.name}`}
          busy={action.busy}
          onClose={() => setCredit(undefined)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                await api(`/api/admin/customers/${credit.id}/credits`, {
                  method: "POST",
                  body: { amount, reference, reason },
                });
                setCredit(undefined);
                query.reload();
              });
            }}
          >
            <ErrorNotice message={action.error} />
            <p className="muted" style={{ fontSize: 12 }}>
              {credit.email} · сейчас доступно {money(credit.available)}
            </p>
            <label className="field">
              Сумма, USD
              <input
                autoFocus
                required
                inputMode="decimal"
                pattern="[0-9]+([.][0-9]{1,9})?"
                placeholder="0.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label className="field">
              Причина
              <input
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <div className="note">
              На баланс будет зачислено {money(amount || "0", true)}. Операция
              сохраняется в журнале; повторная отправка этого пополнения не
              создаст второе зачисление.
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={action.busy}
                onClick={() => setCredit(undefined)}
              >
                Отмена
              </button>
              <button className="btn" disabled={action.busy}>
                Зачислить средства
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function MarkupCard({
  scope,
  title,
  description,
  value,
  reload,
}: {
  scope: string;
  title: string;
  description: string;
  value: number | null;
  reload: () => void;
}) {
  const [input, setInput] = useState(value === null ? "" : String(value / 100)),
    [saved, setSaved] = useState(false),
    action = useAction();
  return (
    <form
      className="pricing-card"
      onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => {
          let markupBps: number | null = null;
          if (input.trim()) {
            if (!/^\d{1,5}(?:[.,]\d{1,2})?$/.test(input))
              throw new Error("Введите процент с точностью до двух знаков.");
            const [a, b = ""] = input.replace(",", ".").split(".");
            markupBps = Number(a) * 100 + Number(b.padEnd(2, "0"));
          }
          await api(`/api/admin/pricing/${scope}`, {
            method: "PUT",
            body: { markupBps },
          });
          setSaved(true);
          reload();
        });
      }}
    >
      <h2>{title}</h2>
      <p>{description}</p>
      <ErrorNotice message={action.error} />
      <div className="row">
        <label className="field">
          Наценка, %
          <input
            aria-label={`Наценка: ${title}`}
            inputMode="decimal"
            placeholder={
              scope === "global" ? "Не настроено" : "Наследовать общую"
            }
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setSaved(false);
            }}
          />
        </label>
        <button className="btn" disabled={action.busy}>
          Сохранить
        </button>
      </div>
      {saved && (
        <div className="inline-message" role="status">
          Новая наценка сохранена.
        </div>
      )}
    </form>
  );
}
export function Pricing() {
  const query = useLoad<any[]>("/api/admin/pricing");
  return (
    <>
      <PageHead
        title="Тарифы"
        description="Наценка применяется к подтверждённой стоимости. Настройка модели имеет приоритет над направлением и общей настройкой."
      />
      <ErrorNotice message={query.error} />
      <div className="note" style={{ marginBottom: 24 }}>
        Новые значения действуют на следующие запросы. Принятые задачи сохраняют
        наценку, установленную в момент запуска. Без заданного тарифа платный
        маршрут недоступен.
      </div>
      {query.loading && !query.data ? (
        <Loading />
      ) : (
        <div className="pricing-layout">
          {[
            [
              "global",
              "Общая наценка",
              "Используется, если у направления и модели нет своего значения.",
            ],
            ["text", "Текст и код", "Вход, выход и операции с кешем."],
            ["image", "Изображения", "Генерация и редактирование изображений."],
            ["video", "Видео", "Наценка на подтверждённую стоимость видео."],
          ].map(([scope, title, description]) => (
            <MarkupCard
              key={scope}
              scope={scope!}
              title={title!}
              description={description!}
              value={
                query.data?.find((row) => row.key === `markup:${scope}`)?.value
                  ?.bps ?? null
              }
              reload={query.reload}
            />
          ))}
        </div>
      )}
    </>
  );
}

const blankRoute = () => ({
  id: "",
  label: "",
  kind: "text",
  upstreamId: "",
  enabled: false,
  contextLength: 200000,
  maxOutputTokens: 8192,
  markup: "",
  input: "",
  output: "",
  cachedInput: "",
  cacheWrite: "",
  unit: "",
  minimum: "0",
  verified: false,
  billingMode: "receipt",
  maxAgeSeconds: 86400,
  tools: true,
  customTools: true,
  cache: true,
  reasoning: true,
  structuredOutput: true,
  mediaJson: '{"defaults":{},"allowedParameters":{}}',
});
export function ModelRoutes() {
  const query = useLoad<any[]>("/api/admin/models"),
    action = useAction();
  const [form, setForm] = useState<ReturnType<typeof blankRoute>>();
  const edit = (row: any) =>
    setForm({
      ...blankRoute(),
      ...row,
      markup: row.markupBps === null ? "" : String(row.markupBps / 100),
      ...row.pricing,
      ...row.capabilities,
      mediaJson: JSON.stringify(
        row.capabilities.media ?? { defaults: {}, allowedParameters: {} },
        null,
        2,
      ),
    });
  const field = (key: string, label: string, type = "text") => (
    <label className="field">
      {label}
      <input
        type={type}
        value={(form as any)?.[key] ?? ""}
        required={["id", "label", "upstreamId"].includes(key)}
        onChange={(e) =>
          setForm({
            ...form!,
            [key]: type === "number" ? Number(e.target.value) : e.target.value,
          })
        }
      />
    </label>
  );
  return (
    <>
      <PageHead
        title="Маршруты"
        description="Публичные модели, внутренние подключения, возможности и проверенные ставки поставщиков."
        action={
          <button className="btn" onClick={() => setForm(blankRoute())}>
            <Icon name="plus" />
            Добавить модель
          </button>
        }
      />
      <ErrorNotice message={query.error} />
      <section className="surface">
        {query.loading && !query.data ? (
          <Loading />
        ) : !query.data?.length ? (
          <Empty title="Маршруты ещё не настроены">
            Добавьте модель, задайте внутренний ID и тариф. Ключи поставщиков
            подключаются в окружении сервера.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Публичная модель</th>
                  <th>Направление / поставщик</th>
                  <th>Тариф</th>
                  <th>Маршрут</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {query.data.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <span className="table-primary">{row.label}</span>
                      <div className="sub">{row.id}</div>
                    </td>
                    <td>
                      {row.kind === "text" ? "Текст" : "Медиа"}
                      <div className="sub">
                        {row.providerLabel ?? "Поставщик"}
                      </div>
                    </td>
                    <td>
                      {row.pricing.verified
                        ? "Подтверждён оператором"
                        : "Требует проверки"}
                      <div className="sub">
                        {row.markupBps === null
                          ? "Общая наценка"
                          : `Наценка ${row.markupBps / 100}%`}
                      </div>
                    </td>
                    <td>
                      <Status value={row.enabled ? "active" : "blocked"} />
                    </td>
                    <td className="right">
                      <button
                        className="btn secondary small"
                        onClick={() => edit(row)}
                      >
                        Настроить
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {form && (
        <Modal
          title={
            query.data?.some((row) => row.id === form.id)
              ? "Настройка модели"
              : "Новая модель"
          }
          wide
          busy={action.busy}
          onClose={() => setForm(undefined)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                let markupBps: number | null = null;
                if (form.markup) {
                  if (!/^\d+(?:[.]\d{1,2})?$/.test(form.markup))
                    throw new Error("Некорректная наценка.");
                  const [a, b = ""] = form.markup.split(".");
                  markupBps = Number(a) * 100 + Number(b.padEnd(2, "0"));
                }
                const pricing: any = {
                  verified: form.verified,
                  billingMode: form.billingMode,
                  maxAgeSeconds: form.maxAgeSeconds,
                  minimum: form.minimum || "0",
                  updatedAt: new Date().toISOString(),
                };
                for (const name of form.kind === "text"
                  ? ["input", "output", "cachedInput", "cacheWrite"]
                  : ["unit"])
                  if ((form as any)[name] !== "")
                    pricing[name] = (form as any)[name];
                const capabilities: any =
                  form.kind === "text"
                    ? {
                        tools: form.tools,
                        customTools: form.customTools,
                        cache: form.cache,
                        reasoning: form.reasoning,
                        structuredOutput: form.structuredOutput,
                      }
                    : { media: JSON.parse(form.mediaJson) };
                await api("/api/admin/models", {
                  method: "PUT",
                  body: {
                    id: form.id,
                    label: form.label,
                    kind: form.kind,
                    upstreamId: form.upstreamId,
                    enabled: form.enabled,
                    contextLength:
                      form.kind === "text" ? form.contextLength : 0,
                    maxOutputTokens:
                      form.kind === "text" ? form.maxOutputTokens : 1,
                    markupBps,
                    capabilities,
                    pricing,
                  },
                });
                setForm(undefined);
                query.reload();
              });
            }}
          >
            <ErrorNotice message={action.error} />
            <div className="form-grid">
              {field("id", "Публичный ID модели")}
              {field("label", "Название в интерфейсе")}
              <label className="field">
                Направление
                <select
                  value={form.kind}
                  onChange={(e) => setForm({ ...form, kind: e.target.value })}
                >
                  <option value="text">Текст и код</option>
                  <option value="image">Изображения</option>
                  <option value="video">Видео</option>
                </select>
              </label>
              {field("upstreamId", "Внутренний ID модели")}
              {form.kind === "text" ? (
                <>
                  {field("contextLength", "Окно контекста", "number")}
                  {field("maxOutputTokens", "Максимум вывода", "number")}
                  {field("input", "Вход, USD / 1M")}
                  {field("output", "Выход, USD / 1M")}
                  {field("cachedInput", "Чтение кеша, USD / 1M")}
                  {field("cacheWrite", "Запись кеша, USD / 1M")}
                </>
              ) : (
                field(
                  "unit",
                  form.kind === "image"
                    ? "USD за изображение"
                    : "USD за секунду",
                )
              )}
              {field("markup", "Своя наценка, % (пусто — общая)")}
              {field("minimum", "Минимальное списание поставщика, USD")}
              <label className="field">
                Источник расчёта
                <select
                  value={form.billingMode}
                  onChange={(e) =>
                    setForm({ ...form, billingMode: e.target.value })
                  }
                >
                  <option value="receipt">Фактический чек поставщика</option>
                  <option value="verified_rates">
                    Проверенные фиксированные ставки
                  </option>
                </select>
              </label>
              {field(
                "maxAgeSeconds",
                "Срок актуальности тарифа, секунд",
                "number",
              )}
              {form.kind === "text" ? (
                <div className="full-width check-grid">
                  {[
                    ["tools", "Инструменты"],
                    ["customTools", "Custom tools"],
                    ["cache", "Кеш"],
                    ["reasoning", "Reasoning"],
                    ["structuredOutput", "JSON Schema"],
                  ].map(([key, label]) => (
                    <label className="checkbox" key={key}>
                      <input
                        type="checkbox"
                        checked={Boolean((form as any)[key!])}
                        onChange={(e) =>
                          setForm({ ...form!, [key!]: e.target.checked })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              ) : (
                <label className="field full-width">
                  Параметры медиа-модели (JSON)
                  <textarea
                    className="code"
                    rows={7}
                    value={form.mediaJson}
                    onChange={(e) =>
                      setForm({ ...form, mediaJson: e.target.value })
                    }
                  />
                  <small>
                    defaults — неизменные параметры; allowedParameters —
                    разрешённые значения; durations — секунды; durationField /
                    referenceField — внутренние поля модели.
                  </small>
                </label>
              )}
            </div>
            <div
              className="note warning"
              style={{ marginTop: 20, marginBottom: 18 }}
            >
              Используйте верхние ставки в пределах настроенного бюджета
              поставщика. Для плавающих цен выбирайте фактический чек; поток без
              подтверждённого расхода останется на сверке. Значения в этой форме
              не подтверждают реальные cache hits или совместимость CLI.
            </div>
            <div className="stack" style={{ gap: 12 }}>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={form.verified}
                  onChange={(e) =>
                    setForm({ ...form, verified: e.target.checked })
                  }
                />
                Тариф и верхняя граница стоимости проверены
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) =>
                    setForm({ ...form, enabled: e.target.checked })
                  }
                />
                Разрешить клиентские запросы к модели
              </label>
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={action.busy}
                onClick={() => setForm(undefined)}
              >
                Отмена
              </button>
              <button className="btn" disabled={action.busy}>
                Сохранить маршрут
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

export function AdminRequests() {
  const [status, setStatus] = useState(""),
    query = useLoad<any[]>(
      `/api/admin/requests?${new URLSearchParams({ status })}`,
    ),
    action = useAction();
  const [selected, setSelected] = useState(""),
    [mode, setMode] = useState<"settle" | "release">(),
    [cost, setCost] = useState(""),
    [evidence, setEvidence] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  const pending = (query.data ?? []).filter(
      (row) => row.status === "pending_settlement",
    ),
    row = pending.find((r) => r.id === selected);
  return (
    <>
      <PageHead
        title="Расчёты"
        description="Списания клиентов, подтверждённая себестоимость и операции, ожидающие сверки."
        action={
          <button className="btn secondary" onClick={query.reload}>
            Обновить
          </button>
        }
      />
      <ErrorNotice message={query.error} />
      <section className="surface">
        <div className="filters">
          <select
            aria-label="Статус расчёта"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">Все операции</option>
            <option value="pending_settlement">Ожидают сверки</option>
            <option value="settled">Рассчитаны</option>
            <option value="reserved">В работе</option>
            <option value="released">Резерв снят</option>
          </select>
        </div>
        {query.loading && !query.data ? (
          <Loading />
        ) : (
          <RequestTable rows={query.data ?? []} admin />
        )}
      </section>
      {Boolean(pending.length) && (
        <section className="surface section-body" style={{ marginTop: 22 }}>
          <h2>Ручная сверка</h2>
          <p className="muted" style={{ fontSize: 12 }}>
            Используйте подтверждённый чек или отчёт поставщика. Отсутствующий
            usage сам по себе не означает бесплатный запрос.
          </p>
          <div className="row wrap">
            <select
              aria-label="Операция для сверки"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Выберите запрос</option>
              {pending.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} · {r.customerName} · {r.model}
                </option>
              ))}
            </select>
            <button
              className="btn"
              disabled={!row}
              onClick={() => {
                setMode("settle");
                setCost("");
                setEvidence("");
              }}
            >
              Подтвердить расход
            </button>
            <button
              className="btn secondary"
              disabled={!row}
              onClick={() => {
                setMode("release");
                setEvidence("");
                setConfirmed(false);
              }}
            >
              Снять резерв
            </button>
          </div>
        </section>
      )}
      {mode && row && (
        <Modal
          title={mode === "settle" ? "Подтвердить расход" : "Снять резерв"}
          busy={action.busy}
          onClose={() => setMode(undefined)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                await api(`/api/admin/requests/${row.id}/${mode}`, {
                  method: "POST",
                  body:
                    mode === "settle"
                      ? { wholesale: cost, evidence }
                      : { confirmedNoCharge: confirmed, evidence },
                });
                setMode(undefined);
                query.reload();
              });
            }}
          >
            <p className="muted code">{row.id}</p>
            <ErrorNotice message={action.error} />
            {mode === "settle" ? (
              <label className="field">
                Фактическая себестоимость, USD
                <input
                  required
                  inputMode="decimal"
                  value={cost}
                  onChange={(e) => setCost(e.target.value)}
                />
              </label>
            ) : (
              <label className="checkbox" style={{ marginBottom: 18 }}>
                <input
                  type="checkbox"
                  required
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                Подтверждаю отсутствие списания поставщиком
              </label>
            )}
            <label className="field">
              Основание сверки
              <textarea
                required
                minLength={5}
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
              />
              <small>
                Номер чека, запись из отчёта или другое проверенное основание.
              </small>
            </label>
            <div className="form-actions">
              <button
                className="btn secondary"
                type="button"
                onClick={() => setMode(undefined)}
                disabled={action.busy}
              >
                Отмена
              </button>
              <button className="btn" disabled={action.busy}>
                Сохранить результат сверки
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

export function ServiceStatus() {
  const query = useLoad("/api/admin/status", 10000),
    audit = useLoad<any[]>("/api/admin/audit");
  return (
    <>
      <PageHead
        title="Состояние сервиса"
        description="Подключения, готовность проверок и журнал административных изменений."
      />
      <ErrorNotice message={query.error} />
      {query.data && (
        <div className="stack">
          <section className="surface section-body">
            <h2>Подключения</h2>
            <div className="health-row">
              <div>
                Почта
                <p>
                  {query.data.email?.mode === "preview"
                    ? "Локальный предпросмотр"
                    : query.data.email?.enabled
                      ? "SMTP настроен"
                      : "Отправка отключена"}
                </p>
              </div>
              <span className="tag">
                В очереди: {query.data.email?.queue?.queued ?? 0} · Не
                доставлено: {query.data.email?.queue?.failed ?? 0}
              </span>
            </div>
            {[
              [
                "PostgreSQL",
                "Источник состояния и денежных операций",
                "Готова",
              ],
              ...query.data.providers.map((provider: any) => [
                provider.label,
                provider.kind === "text"
                  ? "Текстовые модели"
                  : "Изображения и видео",
                provider.configured ? "Ключ настроен" : "Нет ключа",
              ]),
              [
                "Очередь заданий",
                "Redis и фоновые задачи",
                query.data.redis.configured ? "Настроена" : "Не настроена",
              ],
              [
                "Файлы",
                "Хранение результатов генерации",
                query.data.storage.configured
                  ? "S3 настроен"
                  : "Локальный volume",
              ],
            ].map(([title, description, value]) => (
              <div className="health-row" key={title}>
                <div>
                  {title}
                  <p>{description}</p>
                </div>
                <span className="tag">{value}</span>
              </div>
            ))}
          </section>
          <div className="note warning">
            Наличие ключа не подтверждает доступность модели или реальный
            расход. Проверки CLI, cache hits и биллинга на реальных поставщиках
            пока не подтверждены.
          </div>
          <section className="surface">
            <div className="section-head">
              <h2>Журнал изменений</h2>
            </div>
            {audit.data?.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Время</th>
                      <th>Действие</th>
                      <th>Объект</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audit.data.map((row) => (
                      <tr key={row.id}>
                        <td className="muted nowrap">{time(row.created_at)}</td>
                        <td>{row.action}</td>
                        <td className="code">{row.target}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty title="Журнал пока пуст">
                Создание клиентов, пополнения и настройка тарифов появятся
                здесь.
              </Empty>
            )}
          </section>
        </div>
      )}
    </>
  );
}
