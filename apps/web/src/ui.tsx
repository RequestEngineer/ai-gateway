import { useEffect, useId, useRef, useState, type ReactNode } from "react";
export function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    overview: (
      <>
        <path d="M3 3h7v7H3zM14 3h7v5h-7zM3 14h7v7H3zM14 12h7v9h-7z" />
      </>
    ),
    key: (
      <>
        <circle cx="8" cy="9" r="5" />
        <path d="m12 13 9 9m-5-5 3-3m-6 0 3-3" />
      </>
    ),
    models: (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />
      </>
    ),
    usage: (
      <>
        <path d="M4 3v18h17M9 16v-4m5 4V6m5 10v-7" />
      </>
    ),
    media: (
      <>
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <circle cx="8" cy="8" r="1.5" />
        <path d="m3 17 5-5 4 4 4-6 5 7" />
      </>
    ),
    connect: (
      <>
        <path d="m8 4-6 8 6 8m8-16 6 8-6 8m-3-16-2 16" />
      </>
    ),
    users: (
      <>
        <circle cx="9" cy="7" r="4" />
        <path d="M2 21v-3a7 7 0 0 1 14 0v3m1-18a4 4 0 0 1 0 8m5 10v-3a6 6 0 0 0-4-5" />
      </>
    ),
    pricing: (
      <>
        <path d="M3 5h18M3 12h18M3 19h18m5-17v6m9 1v6M7 16v6" />
      </>
    ),
    routes: (
      <>
        <circle cx="5" cy="5" r="2" />
        <circle cx="19" cy="5" r="2" />
        <circle cx="19" cy="19" r="2" />
        <path d="M5 7v8a4 4 0 0 0 4 4h8M7 5h10" />
      </>
    ),
    health: (
      <>
        <path d="M3 12h4l3-8 4 16 3-8h4" />
      </>
    ),
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    plus: <path d="M12 5v14M5 12h14" />,
    copy: (
      <>
        <rect x="8" y="8" width="12" height="13" rx="2" />
        <path d="M16 8V3H3v13h5" />
      </>
    ),
    close: <path d="m6 6 12 12M6 18 18 6" />,
    logout: (
      <>
        <path d="M10 3H4v18h6m5-15 6 6-6 6m-7-6h13" />
      </>
    ),
  };
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name] ?? paths.overview}
    </svg>
  );
}
export function PageHead({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {action}
    </header>
  );
}
export function ErrorNotice({ message }: { message?: string }) {
  return message ? (
    <div className="error" role="alert">
      {message}
    </div>
  ) : null;
}
export function Loading() {
  return (
    <div className="loading" role="status">
      Загрузка данных…
    </div>
  );
}
export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      <p>{children}</p>
      {action}
    </div>
  );
}
export function Status({ value }: { value: string }) {
  const labels: Record<string, string> = {
    active: "Активен",
    blocked: "Заблокирован",
    revoked: "Отозван",
    settled: "Списано",
    released: "Резерв снят",
    reserved: "В работе",
    pending_settlement: "Ожидает расчёта",
    queued: "В очереди",
    running: "Создаётся",
    succeeded: "Готово",
    failed: "Ошибка",
    unknown: "Проверка статуса",
  };
  return (
    <span className={`status status--${value}`}>{labels[value] ?? value}</span>
  );
}
export function money(
  value: string | number | null | undefined,
  precise = false,
) {
  if (value === null || value === undefined) return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits:
      precise || (Math.abs(number) > 0 && Math.abs(number) < 0.01) ? 6 : 2,
  }).format(number);
}
export function time(value: string | number) {
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(typeof value === "number" ? value * 1000 : value));
}
export function Modal({
  title,
  children,
  onClose,
  busy = false,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    id = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? "wide" : ""}`}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="btn ghost small"
          aria-label="Закрыть"
          disabled={busy}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}
export function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false),
    id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="copy-field">
        <input
          id={id}
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
        />
        <button
          type="button"
          className="btn secondary"
          onClick={() =>
            void navigator.clipboard
              .writeText(value)
              .then(() => setCopied(true))
              .catch(() => setCopied(false))
          }
        >
          <Icon name="copy" />
          {copied ? "Готово" : "Копировать"}
        </button>
      </div>
    </div>
  );
}
export function CodePanel({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-panel">
      <button
        className="btn secondary small"
        type="button"
        onClick={() =>
          void navigator.clipboard
            .writeText(value)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        {copied ? "Скопировано" : "Копировать"}
      </button>
      <pre>{value}</pre>
    </div>
  );
}
