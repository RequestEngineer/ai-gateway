import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "./auth";
import { api, useAction, useLoad } from "./api";
import { Empty, ErrorNotice, Icon, Loading, money } from "./ui";

export function Login() {
  const { refresh } = useAuth(),
    location = useLocation(),
    navigate = useNavigate(),
    action = useAction();
  const config = useLoad<{ registrationEnabled: boolean }>("/api/auth/config");
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [sent, setSent] = useState(false),
    [remaining, setRemaining] = useState(0);
  const [token] = useState(
    () =>
      new URLSearchParams(window.location.hash.slice(1)).get("token") ??
      new URLSearchParams(window.location.search).get("token") ??
      "",
  );
  const mode =
    location.pathname === "/register"
      ? "register"
      : location.pathname === "/verify-email"
        ? "verify"
        : location.pathname === "/forgot-password"
          ? "forgot"
          : location.pathname === "/reset-password"
            ? "reset"
            : location.pathname === "/resend-verification"
              ? "resend"
              : location.pathname === "/activate"
                ? "activate"
                : "login";
  useEffect(() => {
    if (token) window.history.replaceState({}, "", window.location.pathname);
  }, [token]);
  useEffect(() => {
    if (!remaining) return;
    const timer = setTimeout(() => setRemaining((v) => v - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);
  useEffect(() => {
    setPassword("");
    setSent(false);
  }, [location.pathname]);
  const title = sent
    ? "Проверьте почту"
    : {
        login: "Вход в кабинет",
        register: "Создать аккаунт",
        verify: "Подтверждение email",
        forgot: "Восстановление доступа",
        reset: "Новый пароль",
        resend: "Новое письмо подтверждения",
        activate: "Активация аккаунта",
      }[mode];
  const description = sent
    ? "Если для этого адреса доступно действие, мы отправим письмо. Проверьте входящие и папку «Спам»."
    : {
        login: "Управляйте ключами, расходами и генерациями.",
        register:
          "Подтвердите email и получите личный кабинет. Начальный баланс — $0.",
        verify:
          "Введите пароль, который вы задали при регистрации. После подтверждения откроется кабинет.",
        forgot: "Отправим одноразовую ссылку для создания нового пароля.",
        reset:
          "Задайте пароль от 12 символов. Остальные сеансы будут завершены.",
        resend: "Введите email аккаунта. Новая ссылка заменит предыдущую.",
        activate:
          "Задайте пароль длиной от 12 символов. Ссылка действует один раз.",
      }[mode];
  const submitLabel = {
    login: "Войти",
    register: "Создать аккаунт",
    verify: "Подтвердить email",
    forgot: "Восстановить доступ",
    reset: "Сохранить пароль",
    resend: "Отправить письмо",
    activate: "Активировать аккаунт",
  }[mode];
  const deliveryMode =
    mode === "register" || mode === "forgot" || mode === "resend";
  const missingToken = ["verify", "reset", "activate"].includes(mode) && !token;
  const submit = async () => {
    if (mode === "login") {
      await api("/api/auth/login", {
        method: "POST",
        body: { email, password },
      });
      await refresh();
      navigate("/", { replace: true });
      return;
    }
    if (deliveryMode) {
      await api(
        "/api/auth/" +
          (mode === "register"
            ? "register"
            : mode === "forgot"
              ? "forgot-password"
              : "resend-verification"),
        {
          method: "POST",
          body: mode === "register" ? { email, password } : { email },
        },
      );
      setSent(true);
      setPassword("");
      setRemaining(60);
      return;
    }
    await api(
      "/api/auth/" +
        (mode === "verify"
          ? "verify-email"
          : mode === "reset"
            ? "reset-password"
            : "activate"),
      { method: "POST", body: { token, password } },
    );
    setPassword("");
    if (mode === "verify") {
      await refresh();
      navigate("/", { replace: true });
    } else
      navigate(
        "/login?notice=" +
          (mode === "activate" ? "activated" : "password-changed"),
        { replace: true },
      );
  };
  return (
    <div className="auth-screen">
      <aside className="auth-story">
        <Link to="/" className="brand">
          <span className="brand-mark">G</span>Gateway
        </Link>
        <div>
          <h1>
            Один ключ.
            <br />
            Все ваши задачи.
          </h1>
          <p>
            Модели для кода, диалогов и генерации медиа — с прозрачным расходом
            и управлением доступом.
          </p>
          <div className="auth-lines">
            <div className="auth-line">
              <Icon name="key" />
              Ключи и лимиты под вашим контролем
            </div>
            <div className="auth-line">
              <Icon name="usage" />
              История запросов и точные списания
            </div>
            <div className="auth-line">
              <Icon name="media" />
              Изображения и видео в одном кабинете
            </div>
          </div>
        </div>
        <Link className="auth-foot" to="/catalog">
          Посмотреть модели и цены →
        </Link>
      </aside>
      <main className="auth-panel">
        <form
          key={mode}
          className="auth-form"
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(submit);
          }}
        >
          <h2>{title}</h2>
          <p>{description}</p>
          {mode === "login" &&
            new URLSearchParams(location.search).get("notice") ===
              "password-changed" && (
              <p className="auth-success" role="status">
                Пароль обновлён. Войдите с новым паролем.
              </p>
            )}
          {mode === "login" &&
            new URLSearchParams(location.search).get("notice") ===
              "activated" && (
              <p className="auth-success" role="status">
                Аккаунт активирован. Войдите с email и новым паролем.
              </p>
            )}
          <ErrorNotice message={action.error} />
          {missingToken ? (
            <div className="auth-links">
              <p>
                В ссылке нет кода подтверждения. Откройте ссылку из письма или
                запросите новую.
              </p>
              <Link
                to={
                  mode === "reset" ? "/forgot-password" : "/resend-verification"
                }
              >
                Запросить новое письмо
              </Link>
            </div>
          ) : sent ? (
            <>
              <p className="auth-recipient">{email}</p>
              <button
                className="btn secondary"
                type="button"
                disabled={action.busy || remaining > 0}
                onClick={() =>
                  void action.run(async () => {
                    await api(
                      "/api/auth/" +
                        (mode === "forgot"
                          ? "forgot-password"
                          : "resend-verification"),
                      { method: "POST", body: { email } },
                    );
                    setRemaining(60);
                  })
                }
              >
                {remaining > 0
                  ? `Повторить через ${remaining} с`
                  : "Отправить письмо повторно"}
              </button>
              <p className="fine">
                Для подтверждения потребуется пароль аккаунта. Если вы его не
                задавали или забыли,{" "}
                <Link to="/forgot-password">восстановите доступ</Link>.
              </p>
            </>
          ) : (
            <>
              {(mode === "login" || deliveryMode) && (
                <label className="field">
                  Email
                  <input
                    type="email"
                    autoComplete="username"
                    required
                    maxLength={254}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
              )}
              {!["forgot", "resend"].includes(mode) && (
                <label className="field">
                  {mode === "verify"
                    ? "Пароль аккаунта"
                    : mode === "activate" || mode === "reset"
                      ? "Новый пароль"
                      : "Пароль"}
                  <input
                    type="password"
                    autoComplete={
                      ["login", "verify"].includes(mode)
                        ? "current-password"
                        : "new-password"
                    }
                    required
                    minLength={mode === "login" ? undefined : 12}
                    maxLength={256}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
              )}
              {["register", "reset", "activate"].includes(mode) && (
                <p className="fine">
                  От 12 символов. Можно использовать менеджер паролей.
                </p>
              )}
              {mode === "register" &&
              config.data &&
              !config.data.registrationEnabled ? (
                <p role="status">
                  Регистрация временно недоступна: отправка писем ещё не
                  настроена.
                </p>
              ) : (
                <button
                  className="btn"
                  disabled={
                    action.busy || (mode === "register" && !config.data)
                  }
                >
                  {action.busy ? "Подождите…" : submitLabel}
                </button>
              )}
            </>
          )}
          <div className="auth-links">
            {mode === "login" ? (
              <>
                <Link to="/forgot-password">Забыли пароль?</Link>
                <Link to="/resend-verification">
                  Подтвердить почту повторно
                </Link>
                {config.data?.registrationEnabled && (
                  <p>
                    Нет аккаунта? <Link to="/register">Создать аккаунт</Link>
                  </p>
                )}
              </>
            ) : (
              <Link to="/login">Вернуться ко входу</Link>
            )}
            {mode === "verify" && (
              <>
                <Link to="/resend-verification">Запросить новую ссылку</Link>
                <Link to="/forgot-password">Не помню пароль</Link>
              </>
            )}
            <Link to="/catalog">Модели и цены</Link>
          </div>
        </form>
      </main>
    </div>
  );
}

export function PublicCatalog() {
  const query = useLoad<any[]>("/api/public/models"),
    config = useLoad<{ registrationEnabled: boolean }>("/api/auth/config");
  return (
    <main className="public-page">
      <header className="public-header">
        <Link className="brand" to="/">
          <span className="brand-mark">G</span>Gateway
        </Link>
        <div className="row">
          <Link className="btn secondary" to="/login">
            Войти
          </Link>
          {config.data?.registrationEnabled && (
            <Link className="btn" to="/register">
              Создать аккаунт
            </Link>
          )}
        </div>
      </header>
      <div className="public-content">
        <h1>Модели и цены</h1>
        <p className="muted">
          Тарифы в USD. Текст — за миллион токенов, изображения — за генерацию,
          видео — за секунду.
        </p>
        <ErrorNotice message={query.error} />
        <section className="surface">
          {query.loading ? (
            <Loading />
          ) : !query.data?.length ? (
            <Empty title="Каталог готовится">
              Модели появятся после настройки тарифов сервиса.
            </Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Модель</th>
                    <th>Назначение</th>
                    <th>Вход / генерация</th>
                    <th>Кеш</th>
                    <th>Выход</th>
                  </tr>
                </thead>
                <tbody>
                  {query.data.map((m) => (
                    <tr key={m.id}>
                      <td>
                        <strong>{m.label}</strong>
                        <div className="muted mono">{m.id}</div>
                      </td>
                      <td>
                        {
                          {
                            text: "Текст и код",
                            image: "Изображения",
                            video: "Видео",
                          }[m.kind as string]
                        }
                      </td>
                      <td>{money(m.pricing.input ?? m.pricing.unit, true)}</td>
                      <td>
                        {m.pricing.cachedInput
                          ? money(m.pricing.cachedInput, true)
                          : "—"}
                      </td>
                      <td>
                        {m.pricing.output ? money(m.pricing.output, true) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <p className="fine">
          Для платных запросов нужны подтверждённый email, API-ключ и средства
          на балансе.
        </p>
      </div>
    </main>
  );
}
