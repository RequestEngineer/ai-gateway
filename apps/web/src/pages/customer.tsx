import { useState } from "react";
import { Link } from "react-router-dom";
import { api, useAction, useLoad } from "../api";
import { useAuth } from "../auth";
import {
  CodePanel,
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

export function RequestTable({
  rows,
  admin = false,
}: {
  rows: any[];
  admin?: boolean;
}) {
  const [expanded, setExpanded] = useState<string>();
  if (!rows.length)
    return (
      <Empty title="Запросов пока нет">
        Подключите ключ к приложению или создайте первую генерацию. Здесь
        появятся расход и результаты запросов.
      </Empty>
    );
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Время</th>
            {admin && <th>Клиент</th>}
            <th>Модель</th>
            <th>Токены</th>
            <th>Кеш</th>
            <th>Статус</th>
            <th className="right">
              {admin ? "Списано / прибыль" : "Стоимость"}
            </th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td colSpan={admin ? 8 : 7} style={{ padding: 0 }}>
                <table>
                  <colgroup>
                    <col style={{ width: "15%" }} />
                    {admin && <col style={{ width: "15%" }} />}
                    <col style={{ width: "22%" }} />
                    <col />
                    <col />
                    <col style={{ width: "17%" }} />
                    <col />
                    <col style={{ width: 55 }} />
                  </colgroup>
                  <tbody>
                    <tr>
                      <td className="nowrap muted">{time(row.createdAt)}</td>
                      {admin && <td>{row.customerName}</td>}
                      <td>
                        <span className="table-primary">{row.model}</span>
                        <div className="sub">{row.protocol}</div>
                      </td>
                      <td className="nums nowrap">
                        {row.usage
                          ? (
                              row.usage.inputTokens + row.usage.outputTokens
                            ).toLocaleString("ru-RU")
                          : "—"}
                        <div className="sub">
                          {row.latencyMs != null
                            ? `${(row.latencyMs / 1000).toFixed(1)} с`
                            : "—"}
                        </div>
                      </td>
                      <td className="nums">
                        {row.usage
                          ? row.usage.cachedInputTokens.toLocaleString("ru-RU")
                          : "—"}
                      </td>
                      <td>
                        <Status value={row.status} />
                      </td>
                      <td className="right nums nowrap">
                        {money(row.cost, true)}
                        {admin && (
                          <div className="sub">{money(row.profit, true)}</div>
                        )}
                      </td>
                      <td>
                        <button
                          className="btn ghost small"
                          aria-label={`Детали запроса ${row.id}`}
                          aria-expanded={expanded === row.id}
                          onClick={() =>
                            setExpanded(
                              expanded === row.id ? undefined : row.id,
                            )
                          }
                        >
                          ···
                        </button>
                      </td>
                    </tr>
                  </tbody>
                </table>
                {expanded === row.id && (
                  <div className="details">
                    <dl>
                      <dt>ID запроса</dt>
                      <dd className="code">{row.id}</dd>
                      <dt>Вход / выход</dt>
                      <dd>
                        {row.usage
                          ? `${row.usage.inputTokens} / ${row.usage.outputTokens}`
                          : "Пока не сообщено"}
                      </dd>
                      <dt>Чтение / запись кеша</dt>
                      <dd>
                        {row.usage
                          ? `${row.usage.cachedInputTokens} / ${row.usage.cacheWriteTokens}`
                          : "Пока не сообщено"}
                      </dd>
                      <dt>Резерв при запуске</dt>
                      <dd>{money(row.reserved, true)}</dd>
                      {row.errorCode && (
                        <>
                          <dt>Состояние обработки</dt>
                          <dd>{row.errorCode}</dd>
                        </>
                      )}
                      {admin && (
                        <>
                          <dt>Себестоимость</dt>
                          <dd>{money(row.wholesale, true)}</dd>
                        </>
                      )}
                    </dl>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Overview() {
  const query = useLoad("/api/dashboard/overview", 10000);
  if (query.loading && !query.data) return <Loading />;
  const data = query.data;
  return (
    <>
      <PageHead
        title="Обзор"
        description="Ваш баланс, последние запросы и расход за месяц."
        action={
          <Link className="btn secondary" to="/connect">
            <Icon name="connect" />
            Подключить приложение
          </Link>
        }
      />
      <ErrorNotice message={query.error} />
      {data && (
        <>
          {Number(data.wallet.available) === 0 && (
            <div className="surface section-body funding-notice">
              <strong>Чтобы начать работу, пополните баланс</strong>
              <p>
                Пополнение сейчас оформляет владелец сервиса. Передайте ему
                email вашего аккаунта и согласуйте сумму. После зачисления
                выпустите API-ключ в разделе «API-ключи».
              </p>
            </div>
          )}
          <div className="balance-strip">
            <div className="balance-main">
              <div className="balance-label">Доступно для запросов</div>
              <div className="balance-value" data-testid="available-balance">
                {money(data.wallet.available)}
                <small>USD</small>
              </div>
            </div>
            <div className="balance-meta">
              <div className="balance-label">В резерве</div>
              <div className="value">{money(data.wallet.reserved)}</div>
              <p>Задачи в работе и ожидающие расчёта</p>
            </div>
            <div className="balance-meta">
              <div className="balance-label">Расход за 30 дней</div>
              <div className="value">{money(data.stats.spent, true)}</div>
              <p>
                {data.stats.requests.toLocaleString("ru-RU")} запросов за период
              </p>
            </div>
          </div>
          <div className="overview-grid">
            <section className="surface">
              <div className="section-head">
                <div>
                  <h2>Расход по дням</h2>
                  <small>Последние 30 дней · UTC</small>
                </div>
                <span className="nums muted" style={{ fontSize: 12 }}>
                  {money(data.stats.spent, true)}
                </span>
              </div>
              <div className="section-body" style={{ paddingTop: 0 }}>
                <ExpenseChart rows={data.daily} />
              </div>
            </section>
            <section className="surface">
              <div className="section-head">
                <h2>Состояние аккаунта</h2>
              </div>
              <div className="section-body" style={{ paddingTop: 0 }}>
                <div className="metric-line">
                  <span className="muted">Всего средств</span>
                  <span className="value">{money(data.wallet.balance)}</span>
                </div>
                <div className="metric-line">
                  <span className="muted">Запросов за месяц</span>
                  <span className="value">{data.stats.requests}</span>
                </div>
                <div className="metric-line">
                  <span className="muted">Ожидают расчёта</span>
                  <span className="value">{data.stats.pending}</span>
                </div>
                <p
                  className="muted"
                  style={{ fontSize: 11, margin: "17px 0 0" }}
                >
                  После завершения запроса резерв заменяется фактическим
                  списанием.
                </p>
              </div>
            </section>
          </div>
          <section className="surface">
            <div className="section-head">
              <h2>Последние запросы</h2>
              <Link to="/usage" style={{ fontSize: 12 }}>
                Вся история
              </Link>
            </div>
            <RequestTable rows={data.requests} />
          </section>
        </>
      )}
    </>
  );
}
function ExpenseChart({ rows }: { rows: any[] }) {
  const values = new Map(rows.map((row) => [row.day, Number(row.cost)]));
  const days = Array.from({ length: 30 }, (_, i) =>
    new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10),
  );
  const max = Math.max(0, ...values.values());
  return (
    <>
      <div className="chart" aria-label="График расходов за месяц">
        {max ? (
          days.map((day) => (
            <div
              key={day}
              className="chart-bar"
              style={{
                height: `${Math.max(1, ((values.get(day) ?? 0) / max) * 100)}%`,
              }}
              title={`${day}: ${money(values.get(day) ?? 0, true)}`}
            />
          ))
        ) : (
          <div className="chart-empty">Расходов за этот период пока нет</div>
        )}
      </div>
      <div className="chart-days">
        <span>{days[0]}</span>
        <span>Сегодня</span>
      </div>
    </>
  );
}

export function Keys() {
  const query = useLoad<any[]>("/api/dashboard/keys"),
    models = useLoad<any[]>("/api/dashboard/models"),
    action = useAction();
  const [create, setCreate] = useState(false),
    [secret, setSecret] = useState<any>(),
    [revoking, setRevoking] = useState<any>();
  const [name, setName] = useState(""),
    [rpm, setRpm] = useState(60),
    [concurrency, setConcurrency] = useState(4),
    [budget, setBudget] = useState(""),
    [selected, setSelected] = useState<string[]>([]);
  return (
    <>
      <PageHead
        title="API-ключи"
        description="Отдельный ключ для каждого приложения. Ограничивайте расход и отзывайте доступ в любой момент."
        action={
          <button className="btn" onClick={() => setCreate(true)}>
            <Icon name="plus" />
            Создать ключ
          </button>
        }
      />
      <ErrorNotice message={query.error} />
      {query.loading && !query.data ? (
        <Loading />
      ) : (
        <section className="surface">
          {query.data?.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Название</th>
                    <th>Ключ</th>
                    <th>Лимиты</th>
                    <th>Статус</th>
                    <th>Создан</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {query.data.map((key) => (
                    <tr key={key.id}>
                      <td className="table-primary">{key.name}</td>
                      <td className="token-mask">
                        {key.prefix}••••{key.last4}
                      </td>
                      <td className="nums">
                        {key.rpm} / мин
                        <div className="sub">
                          {key.budget
                            ? `Бюджет ${money(key.budget)}`
                            : `До ${key.concurrency} одновременно`}
                        </div>
                      </td>
                      <td>
                        <Status value={key.revokedAt ? "revoked" : "active"} />
                      </td>
                      <td className="muted nowrap">{time(key.createdAt)}</td>
                      <td className="right">
                        <button
                          className="btn secondary small"
                          disabled={Boolean(key.revokedAt)}
                          aria-label={`Отозвать ${key.name}`}
                          onClick={() => setRevoking(key)}
                        >
                          Отозвать
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="Создайте первый API-ключ">
              Подключите его к CLI, редактору или чат-приложению. После создания
              полный ключ будет показан один раз.
            </Empty>
          )}
        </section>
      )}
      {create && (
        <Modal
          title="Новый API-ключ"
          busy={action.busy}
          onClose={() => setCreate(false)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void action.run(async () => {
                const result = await api("/api/dashboard/keys", {
                  method: "POST",
                  body: {
                    name,
                    rpm,
                    concurrency,
                    ...(budget ? { budget } : {}),
                    ...(selected.length ? { allowedModels: selected } : {}),
                  },
                });
                setSecret(result);
                setCreate(false);
                setName("");
                query.reload();
              });
            }}
          >
            <ErrorNotice message={action.error} />
            <label className="field">
              Название ключа
              <input
                autoFocus
                required
                placeholder="Например, Codex на ноутбуке"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <div className="form-grid">
              <label className="field">
                Запросов в минуту
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={rpm}
                  onChange={(e) => setRpm(Number(e.target.value))}
                />
              </label>
              <label className="field">
                Одновременных запросов
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value))}
                />
              </label>
            </div>
            <label className="field" style={{ marginTop: 18 }}>
              Бюджет ключа, USD
              <input
                inputMode="decimal"
                placeholder="В пределах баланса аккаунта"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
              <small>
                Необязательно. Лимит учитывает уже потраченные и
                зарезервированные средства.
              </small>
            </label>
            {Boolean(models.data?.length) && (
              <fieldset
                style={{
                  border: "1px solid #dce4ef",
                  borderRadius: 7,
                  padding: 14,
                }}
              >
                <legend style={{ fontSize: 11 }}>
                  Разрешённые модели · пусто означает все доступные
                </legend>
                <div className="check-grid">
                  {models.data!.map((model) => (
                    <label className="checkbox" key={model.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(model.id)}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked
                              ? [...selected, model.id]
                              : selected.filter((v) => v !== model.id),
                          )
                        }
                      />
                      {model.id}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            <div className="form-actions">
              <button
                type="button"
                className="btn secondary"
                onClick={() => setCreate(false)}
                disabled={action.busy}
              >
                Отмена
              </button>
              <button className="btn" disabled={action.busy}>
                {action.busy ? "Создание…" : "Выпустить ключ"}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {secret && (
        <Modal title="Ключ создан" onClose={() => setSecret(undefined)}>
          <div className="note warning secret-warning">
            Сохраните ключ сейчас. После закрытия полный секрет больше не будет
            доступен.
          </div>
          <CopyField label="Новый API-ключ" value={secret.key} />
          <div className="form-actions">
            <button className="btn" onClick={() => setSecret(undefined)}>
              Я сохранил ключ
            </button>
          </div>
        </Modal>
      )}
      {revoking && (
        <Modal
          title="Отозвать API-ключ"
          busy={action.busy}
          onClose={() => setRevoking(undefined)}
        >
          <p style={{ fontSize: 13 }}>
            Ключ «{revoking.name}» перестанет принимать новые запросы. Для
            повторного подключения потребуется выпустить новый ключ.
          </p>
          <ErrorNotice message={action.error} />
          <div className="form-actions">
            <button
              className="btn secondary"
              disabled={action.busy}
              onClick={() => setRevoking(undefined)}
            >
              Отмена
            </button>
            <button
              className="btn danger"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await api(`/api/dashboard/keys/${revoking.id}`, {
                    method: "DELETE",
                  });
                  setRevoking(undefined);
                  query.reload();
                })
              }
            >
              Подтвердить отзыв
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function Models() {
  const query = useLoad<any[]>("/api/dashboard/models"),
    [search, setSearch] = useState(""),
    [kind, setKind] = useState("");
  const rows = (query.data ?? []).filter(
    (m) =>
      (!kind || m.kind === kind) &&
      `${m.id} ${m.label}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      <PageHead
        title="Модели"
        description="Доступные модели и ваши тарифы. Для текста цены указаны за миллион токенов."
      />
      <ErrorNotice message={query.error} />
      <section className="surface">
        <div className="filters">
          <input
            className="search"
            aria-label="Поиск модели"
            placeholder="Найти модель"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Тип модели"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="">Все направления</option>
            <option value="text">Текст и код</option>
            <option value="image">Изображения</option>
            <option value="video">Видео</option>
          </select>
        </div>
        {query.loading && !query.data ? (
          <Loading />
        ) : !rows.length ? (
          <Empty title="Доступных моделей пока нет">
            Администратор настраивает каталог и тарифы. Повторите проверку
            позже.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Модель</th>
                  <th>Контекст</th>
                  <th>Вход / единица</th>
                  <th>Чтение кеша</th>
                  <th>Выход</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((model) => (
                  <tr key={model.id}>
                    <td>
                      <div className="model-name">{model.label}</div>
                      <div className="sub">{model.id}</div>
                      <div className="tags">
                        {model.capabilities.tools && (
                          <span className="tag">Инструменты</span>
                        )}
                        {model.capabilities.cache && (
                          <span className="tag">Кеш</span>
                        )}
                        <span className="tag">
                          {model.kind === "text"
                            ? "Текст"
                            : model.kind === "image"
                              ? "Изображения"
                              : "Видео"}
                        </span>
                      </div>
                    </td>
                    <td className="nums">
                      {model.kind === "text"
                        ? model.context_length.toLocaleString("ru-RU")
                        : "—"}
                    </td>
                    <td className="nums nowrap">
                      {money(model.pricing.input ?? model.pricing.unit, true)}
                      <div className="sub">
                        {model.kind === "text"
                          ? "за 1M токенов"
                          : model.kind === "image"
                            ? "за изображение"
                            : "за секунду"}
                      </div>
                    </td>
                    <td className="nums">
                      {money(model.pricing.cachedInput, true)}
                    </td>
                    <td className="nums">
                      {money(model.pricing.output, true)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p className="muted" style={{ fontSize: 11, marginTop: 16 }}>
        Итоговое списание зависит от фактического расхода, кеширования и
        действующего тарифа. Перед запросом сервис проверяет доступный баланс.
      </p>
    </>
  );
}

export function Usage() {
  const [model, setModel] = useState(""),
    [status, setStatus] = useState(""),
    [days, setDays] = useState("30"),
    models = useLoad<any[]>("/api/dashboard/models");
  const query = useLoad<any[]>(
    `/api/dashboard/requests?${new URLSearchParams({ model, status, days })}`,
  );
  return (
    <>
      <PageHead
        title="Расходы"
        description="История запросов, кешированных токенов и списаний. Ожидающие расчёта операции показаны отдельно."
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
            aria-label="Период"
            value={days}
            onChange={(e) => setDays(e.target.value)}
          >
            <option value="7">7 дней</option>
            <option value="30">30 дней</option>
            <option value="90">90 дней</option>
          </select>
          <select
            aria-label="Фильтр модели"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          >
            <option value="">Все модели</option>
            {models.data?.map((m) => (
              <option key={m.id}>{m.id}</option>
            ))}
          </select>
          <select
            aria-label="Фильтр статуса"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">Все статусы</option>
            <option value="settled">Списано</option>
            <option value="pending_settlement">Ожидает расчёта</option>
            <option value="reserved">В работе</option>
            <option value="released">Резерв снят</option>
          </select>
        </div>
        {query.loading && !query.data ? (
          <Loading />
        ) : (
          <RequestTable rows={query.data ?? []} />
        )}
      </section>
    </>
  );
}

export function Generations() {
  const { user } = useAuth(),
    models = useLoad<any[]>("/api/dashboard/models"),
    jobs = useLoad<any[]>("/api/dashboard/media/jobs", 3000),
    action = useAction(),
    uploadAction = useAction();
  const [selected, setSelected] = useState(""),
    [prompt, setPrompt] = useState(""),
    [seconds, setSeconds] = useState(5),
    [options, setOptions] = useState<Record<string, unknown>>({}),
    [reference, setReference] = useState<any>();
  const media = (models.data ?? []).filter((m) => m.kind !== "text"),
    model = media.find((m) => m.id === selected) ?? media[0];
  return (
    <>
      <PageHead
        title="Генерации"
        description="Создавайте изображения и видео. Задания продолжают выполняться после закрытия страницы."
      />
      <ErrorNotice message={models.error ?? jobs.error} />
      <div className="generation-grid">
        <form
          className="surface generation-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!model) return;
            void action.run(async () => {
              await api("/api/dashboard/media/jobs", {
                method: "POST",
                body: {
                  model: model.id,
                  prompt,
                  options,
                  ...(model.kind === "video" ? { seconds } : {}),
                  ...(reference ? { referenceAssetId: reference.id } : {}),
                },
              });
              jobs.reload();
            });
          }}
        >
          <h2>Новая генерация</h2>
          <ErrorNotice message={action.error ?? uploadAction.error} />
          <label className="field">
            Модель
            <select
              value={model?.id ?? ""}
              onChange={(e) => {
                setSelected(e.target.value);
                setOptions({});
                setReference(undefined);
                setSeconds(5);
              }}
            >
              {!media.length && <option value="">Нет доступных моделей</option>}
              {media.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} · {m.kind === "image" ? "изображение" : "видео"}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Промпт
            <textarea
              required
              placeholder="Опишите сцену, стиль и детали результата"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              maxLength={20000}
            />
          </label>
          {model?.kind === "video" && (
            <label className="field">
              Длительность
              <select
                value={seconds}
                onChange={(e) => setSeconds(Number(e.target.value))}
              >
                {(model.capabilities.durations ?? [5, 10]).map((n: number) => (
                  <option key={n} value={n}>
                    {n} секунд
                  </option>
                ))}
              </select>
            </label>
          )}
          {Object.entries(model?.capabilities.mediaOptions ?? {}).map(
            ([name, values]) => (
              <label className="field" key={name}>
                {(
                  {
                    aspect_ratio: "Соотношение сторон",
                    resolution: "Разрешение",
                    quality: "Качество",
                  } as any
                )[name] ?? name}
                <select
                  value={String(options[name] ?? "")}
                  onChange={(e) =>
                    setOptions({
                      ...options,
                      [name]: (values as any[]).find(
                        (v) => String(v) === e.target.value,
                      ),
                    })
                  }
                >
                  <option value="">По умолчанию</option>
                  {(values as any[]).map((v) => (
                    <option key={String(v)} value={String(v)}>
                      {String(v)}
                    </option>
                  ))}
                </select>
              </label>
            ),
          )}
          <div className="upload-box">
            {reference
              ? "Референс загружен"
              : "Референс для моделей с поддержкой редактирования"}
            <input
              aria-label="Изображение-референс"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={uploadAction.busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void uploadAction.run(async () => {
                  const form = new FormData();
                  form.append("image", file);
                  setReference(
                    await api("/api/dashboard/uploads", {
                      method: "POST",
                      body: form,
                    }),
                  );
                });
              }}
            />
          </div>
          <div className="cost-preview">
            Оценка по тарифу
            <strong>
              {model
                ? money(
                    Number(model.pricing.unit) *
                      (model.kind === "video" ? seconds : 1),
                    true,
                  )
                : "—"}
            </strong>
          </div>
          <button
            className="btn"
            disabled={!model || action.busy || uploadAction.busy}
          >
            {action.busy ? "Отправка…" : "Создать генерацию"}
          </button>
          {!media.length && user?.role === "owner" && (
            <p style={{ fontSize: 11, marginTop: 15, marginBottom: 0 }}>
              <Link to="/admin/routes">Добавьте медиа-модель в маршрутах</Link>
            </p>
          )}
        </form>
        <section>
          {jobs.loading && !jobs.data ? (
            <Loading />
          ) : !jobs.data?.length ? (
            <div className="surface">
              <Empty title="Здесь появятся ваши результаты">
                Создайте первую генерацию. Для видео будет доступен статус
                выполнения, а готовые файлы можно открыть и скачать.
              </Empty>
            </div>
          ) : (
            <div className="jobs">
              {jobs.data.map((job) => (
                <article className="job" key={job.id}>
                  <div className="job-preview">
                    {job.result ? (
                      job.result.content_type.startsWith("video/") ? (
                        <video
                          controls
                          preload="metadata"
                          src={job.result.url}
                        />
                      ) : (
                        <img src={job.result.url} alt="Результат генерации" />
                      )
                    ) : (
                      <Icon name="media" />
                    )}
                  </div>
                  <div className="job-info">
                    <div className="job-meta">
                      <Status value={job.status} />
                      <time>{time(job.created_at)}</time>
                    </div>
                    <p title={job.prompt}>
                      {job.prompt.length > 110
                        ? `${job.prompt.slice(0, 110)}…`
                        : job.prompt}
                    </p>
                    <div className="row spread">
                      <small>{job.model}</small>
                      {job.result && (
                        <a
                          href={job.result.url}
                          target="_blank"
                          rel="noreferrer"
                          style={{ fontSize: 11 }}
                        >
                          Открыть файл
                        </a>
                      )}
                    </div>
                    {job.error && (
                      <small style={{ display: "block", marginTop: 10 }}>
                        {job.status === "unknown"
                          ? "Статус проверяется. Повторная генерация автоматически не создаётся."
                          : "Генерация не завершилась. Проверьте состояние расчёта в истории."}
                      </small>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

export function Connection() {
  const query = useLoad("/api/dashboard/connection"),
    models = useLoad<any[]>("/api/dashboard/models"),
    [client, setClient] = useState("Codex"),
    [selected, setSelected] = useState("");
  const text = (models.data ?? []).filter((m) => m.kind === "text"),
    model = text.find((m) => m.id === selected) ?? text[0],
    base = query.data?.baseUrl ?? "",
    id = model?.id ?? "YOUR_MODEL_ID";
  const clients = [
    "Codex",
    "Claude Code",
    "Python SDK",
    "JavaScript SDK",
    "Cursor",
    "Cline / Roo Code",
    "Continue",
    "Chatbox / Cherry Studio",
    "NextChat / OpenWebUI",
  ];
  let code = "",
    description = "Укажите адрес сервиса, ваш API-ключ и публичный ID модели.";
  if (client === "Codex") {
    description =
      "Добавьте провайдера в пользовательский ~/.codex/config.toml и задайте ключ в переменной GATEWAY_API_KEY.";
    code = `model = "${id}"\nmodel_provider = "gateway"\nweb_search = "disabled"\n${model ? `model_context_window = ${model.context_length}\nmodel_auto_compact_token_limit = ${Math.floor(model.context_length * 0.75)}\n` : ""}\n[model_providers.gateway]\nname = "Gateway"\nbase_url = "${base}"\nenv_key = "GATEWAY_API_KEY"\nwire_api = "responses"\nsupports_websockets = false\nrequires_openai_auth = false`;
  } else if (client === "Claude Code") {
    description =
      'Задайте переменные окружения перед запуском Claude Code. В PowerShell используйте $env:ИМЯ = "значение".';
    code = `ANTHROPIC_BASE_URL=${query.data?.anthropicBaseUrl ?? ""}\nANTHROPIC_AUTH_TOKEN=YOUR_API_KEY\nANTHROPIC_MODEL=${id}`;
  } else if (client === "Python SDK")
    code = `from openai import OpenAI\n\nclient = OpenAI(base_url="${base}", api_key="YOUR_API_KEY")\nresponse = client.chat.completions.create(\n    model="${id}",\n    messages=[{"role": "user", "content": "Привет!"}],\n)\nprint(response.choices[0].message.content)`;
  else if (client === "JavaScript SDK")
    code = `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${base}",\n  apiKey: "YOUR_API_KEY",\n});\nconst response = await client.chat.completions.create({\n  model: "${id}",\n  messages: [{ role: "user", content: "Привет!" }],\n});\nconsole.log(response.choices[0].message.content);`;
  else if (client === "Continue")
    code = `models:\n  - name: Gateway\n    provider: openai\n    model: ${id}\n    apiBase: ${base}\n    apiKey: YOUR_API_KEY`;
  else
    code = `Провайдер: OpenAI-compatible\nBase URL: ${base}\nAPI key: YOUR_API_KEY\nModel ID: ${id}`;
  return (
    <>
      <PageHead
        title="Подключение"
        description="Настройки для CLI, редакторов, SDK и чат-приложений."
      />
      <ErrorNotice message={query.error ?? models.error} />
      <section className="surface section-body">
        <div className="connection-grid">
          <nav className="client-list" aria-label="Выбор приложения">
            {clients.map((name) => (
              <button
                key={name}
                className={client === name ? "active" : ""}
                onClick={() => setClient(name)}
              >
                {name}
              </button>
            ))}
          </nav>
          <div>
            <div className="row spread">
              <h2 style={{ margin: 0 }}>{client}</h2>
              <select
                aria-label="Модель для примера"
                value={model?.id ?? ""}
                onChange={(e) => setSelected(e.target.value)}
              >
                <option value="">Выберите модель</option>
                {text.map((m) => (
                  <option key={m.id}>{m.id}</option>
                ))}
              </select>
            </div>
            <p className="muted" style={{ fontSize: 12, marginTop: 16 }}>
              {description}
            </p>
            <CodePanel value={code} />
            {client === "Cursor" && (
              <div className="note" style={{ marginTop: 20 }}>
                Включите свой OpenAI API-ключ и Override OpenAI Base URL.
                Возможности встроенного автодополнения определяет сам Cursor.
              </div>
            )}
            <div className="note" style={{ marginTop: 20 }}>
              Ключ выпускается в разделе <Link to="/keys">API-ключи</Link>.
              Каждый клиент поддерживает свой набор функций; указанные настройки
              подключения не заменяют проверку выбранной модели в приложении.
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
