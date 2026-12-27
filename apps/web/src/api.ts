import { useCallback, useEffect, useState } from "react";
let csrfToken = "";
export const setCsrf = (value: string) => {
  csrfToken = value;
};
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
export async function api<T = any>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const form = options.body instanceof FormData;
  const response = await fetch(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    signal: options.signal,
    headers: {
      accept: "application/json",
      ...(options.body !== undefined && !form
        ? { "content-type": "application/json" }
        : {}),
      ...(csrfToken ? { "x-csrf-token": csrfToken } : {}),
    },
    body:
      options.body === undefined
        ? undefined
        : form
          ? (options.body as FormData)
          : JSON.stringify(options.body),
  }).catch(() => {
    throw new ApiError(
      "Нет соединения с сервисом. Проверьте сеть и повторите запрос.",
      0,
    );
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && !path.endsWith("/login"))
      window.dispatchEvent(new Event("gateway:unauthorized"));
    throw new ApiError(
      path.endsWith("/login") && response.status === 401
        ? "Неверный email или пароль."
        : (data?.error?.message ??
            "Не удалось выполнить запрос. Попробуйте ещё раз."),
      response.status,
    );
  }
  return data as T;
}
export function useLoad<T = any>(path: string | null, poll = 0) {
  const [data, setData] = useState<T>(),
    [error, setError] = useState<string>(),
    [loading, setLoading] = useState(true),
    [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(undefined);
    const load = () =>
      api<T>(path, { signal: controller.signal })
        .then((value) => {
          if (active) {
            setData(value);
            setError(undefined);
          }
        })
        .catch((error) => {
          if (active) setError(error.message);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    void load();
    const timer = poll ? setInterval(load, poll) : undefined;
    return () => {
      active = false;
      controller.abort();
      if (timer) clearInterval(timer);
    };
  }, [path, revision, poll]);
  return { data, error, loading, reload };
}
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Не удалось выполнить действие.",
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}
