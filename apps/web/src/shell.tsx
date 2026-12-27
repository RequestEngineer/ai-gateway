import { NavLink, Outlet } from "react-router-dom";
import { useState } from "react";
import { useAuth } from "./auth";
import { useAction } from "./api";
import { ErrorNotice, Icon } from "./ui";
const customer = [
  ["/", "Обзор", "overview"],
  ["/keys", "API-ключи", "key"],
  ["/models", "Модели", "models"],
  ["/usage", "Расходы", "usage"],
  ["/generations", "Генерации", "media"],
  ["/connect", "Подключение", "connect"],
  ["/account", "Аккаунт", "users"],
];
const owner = [
  ["/admin/customers", "Клиенты", "users"],
  ["/admin/pricing", "Тарифы", "pricing"],
  ["/admin/routes", "Маршруты", "routes"],
  ["/admin/requests", "Расчёты", "usage"],
  ["/admin/status", "Состояние", "health"],
];
export function Shell() {
  const { user, signOut } = useAuth(),
    [menu, setMenu] = useState(false),
    action = useAction();
  const links = (items: string[][]) =>
    items.map(([path, label, icon]) => (
      <NavLink
        key={path}
        to={path!}
        end={path === "/"}
        className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
        onClick={() => setMenu(false)}
      >
        <Icon name={icon!} />
        {label}
      </NavLink>
    ));
  return (
    <div className="app">
      <button
        type="button"
        className={`nav-overlay ${menu ? "open" : ""}`}
        aria-label="Закрыть меню"
        onClick={() => setMenu(false)}
      />
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <NavLink to="/" className="brand">
          <span className="brand-mark">G</span>Gateway
        </NavLink>
        <nav aria-label="Основная навигация">
          {links(customer)}
          {user?.role === "owner" && (
            <>
              <div className="nav-label">Управление сервисом</div>
              {links(owner)}
            </>
          )}
        </nav>
        <div className="sidebar-footer">
          <strong>Ваш доступ к моделям</strong>Ключи, расходы и результаты
          <br />в одном рабочем пространстве
        </div>
      </aside>
      <main className="main">
        <div className="topbar">
          <div className="row">
            <button
              type="button"
              className="btn ghost menu-toggle"
              aria-label="Открыть меню"
              aria-expanded={menu}
              onClick={() => setMenu((v) => !v)}
            >
              <Icon name="menu" />
            </button>
            <div className="topbar-account">
              {user?.name}
              <span>
                {user?.role === "owner" ? "Владелец сервиса" : "Личный кабинет"}
              </span>
            </div>
          </div>
          <div className="account-menu">
            <span className="account-email">{user?.email}</span>
            <span className="avatar">
              {user?.email.slice(0, 2).toUpperCase()}
            </span>
            <button
              type="button"
              className="btn ghost small"
              disabled={action.busy}
              onClick={() => void action.run(signOut)}
            >
              <Icon name="logout" />
              Выйти
            </button>
          </div>
        </div>
        <div className="content">
          <ErrorNotice message={action.error} />
          <Outlet />
        </div>
      </main>
    </div>
  );
}
