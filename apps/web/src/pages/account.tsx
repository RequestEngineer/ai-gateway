import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, useAction } from "../api";
import { useAuth } from "../auth";
import { ErrorNotice, PageHead } from "../ui";
export function Account() {
  const { user, refresh } = useAuth(),
    navigate = useNavigate(),
    action = useAction();
  const [currentPassword, setCurrent] = useState(""),
    [password, setPassword] = useState("");
  return (
    <>
      <PageHead
        title="Аккаунт"
        description="Данные профиля и безопасность входа."
      />
      <ErrorNotice message={action.error} />
      <section className="surface section-body">
        <h2>Ваш профиль</h2>
        <p>{user?.email}</p>
        <span className="badge success">Email подтверждён</span>
      </section>
      <section className="surface section-body account-security">
        <h2>Сменить пароль</h2>
        <p className="muted">
          После смены пароля вход на всех устройствах будет завершён.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(async () => {
              await api("/api/auth/change-password", {
                method: "POST",
                body: { currentPassword, password },
              });
              setCurrent("");
              setPassword("");
              await refresh();
              navigate("/login?notice=password-changed", { replace: true });
            });
          }}
        >
          <label className="field">
            Текущий пароль
            <input
              type="password"
              autoComplete="current-password"
              required
              maxLength={256}
              value={currentPassword}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </label>
          <label className="field">
            Новый пароль
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={256}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <button className="btn" disabled={action.busy}>
            Сменить пароль
          </button>
        </form>
      </section>
      <section className="surface section-body">
        <h2>Вход на устройствах</h2>
        <p className="muted">
          Закройте все сеансы, включая этот. API-ключи продолжат работать:
          отозвать их можно в разделе «API-ключи».
        </p>
        <button
          className="btn secondary"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              await api("/api/auth/logout-all", { method: "POST", body: {} });
              await refresh();
              navigate("/login", { replace: true });
            })
          }
        >
          Выйти на всех устройствах
        </button>
      </section>
    </>
  );
}
