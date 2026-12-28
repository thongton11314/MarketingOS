import { createContext, type FormEvent, type MouseEvent, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from "react";

// ---- Talking to the Worker

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function call<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("We couldn't reach the app. Check your internet and try again.", 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new ApiError(data?.error ?? "Something went wrong. Try again.", res.status);
  return data as T;
}

/** Loads from the Worker, again whenever the path changes or reload() is called. */
export function useLoad<T = any>(path: string | null) {
  const [state, set] = useState<{ path: string | null; data?: T; error?: string }>({ path: null });
  const newest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++newest.current;
    try {
      const data = await call<T>(path);
      if (mine === newest.current) set({ path, data });
    } catch (e) {
      if (mine !== newest.current) return;
      if ((e as ApiError).status === 401 && location.pathname.startsWith("/app")) return go("/login");
      set({ path, error: (e as Error).message });
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, reload };
}

// ---- Moving between screens

const Route = createContext(new URL("http://x/"));
export function Router({ children }: { children: ReactNode }) {
  const [url, set] = useState(() => new URL(location.href));
  useEffect(() => {
    const update = () => set(new URL(location.href));
    addEventListener("popstate", update);
    return () => removeEventListener("popstate", update);
  }, []);
  return <Route.Provider value={url}>{children}</Route.Provider>;
}
export const useUrl = () => useContext(Route);
export function go(to: string) {
  history.pushState(null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
  scrollTo(0, 0);
}
export function Link({ to, children, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page" }) {
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    go(to);
  };
  return <a href={to} onClick={onClick} {...rest}>{children}</a>;
}

// ---- Small pieces

const Toast = createContext<(message: string) => void>(() => {});
export function Toaster({ children }: { children: ReactNode }) {
  const [message, set] = useState("");
  const timer = useRef(0);
  const say = useCallback((m: string) => {
    set(m);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => set(""), 6000);
  }, []);
  return <Toast.Provider value={say}>{children}<div role="status">{message && <div className="toast">{message}</div>}</div></Toast.Provider>;
}
export const useToast = () => useContext(Toast);

/** Runs one action at a time and shows what went wrong next to the button. */
export function useAction() {
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const running = useRef(false);
  const run = async (name: string, job: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(name);
    setProblem("");
    try {
      await job();
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      running.current = false;
      setBusy("");
    }
  };
  return { busy, problem, run, alert: problem ? <p role="alert" className="note bad">{problem}</p> : null };
}

export function Field(p: { label: string; hint?: string; value: string; set: (v: string) => void; long?: boolean; type?: string; placeholder?: string; autoComplete?: string; inputMode?: "numeric" | "url" | "email"; required?: boolean; max?: number }) {
  const id = useId();
  const shared = { id, value: p.value, required: p.required, maxLength: p.max, placeholder: p.placeholder, onChange: (e: { target: { value: string } }) => p.set(e.target.value) };
  return (
    <div>
      <label htmlFor={id}>{p.label} {p.hint && <small>{p.hint}</small>}</label>
      {p.long ? <textarea rows={3} {...shared} /> : <input type={p.type ?? "text"} autoComplete={p.autoComplete} inputMode={p.inputMode} {...shared} />}
    </div>
  );
}

export function Pick<T extends string>(p: { label: string; value: T; set: (v: T) => void; options: [T, string][]; hideLabel?: boolean }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={p.hideLabel ? "sr" : ""}>{p.label}</label>
      <select id={id} value={p.value} onChange={(e) => p.set(e.target.value as T)}>{p.options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    </div>
  );
}

export const submit = (job: () => void) => (e: FormEvent) => { e.preventDefault(); job(); };
export const Loading = ({ error }: { error?: string }) => (error ? <p role="alert" className="note bad">{error}</p> : <p className="muted" role="status">Loading...</p>);
export const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
export const when = (t: number) => new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const day = (t: number) => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
export const dollars = (micros: number) => (micros / 1_000_000).toLocaleString(undefined, { style: "currency", currency: "USD" });
export const Logo = ({ to = "/" }: { to?: string }) => <Link to={to} className="logo"><img src="/icon.svg" alt="" />MarketingOS</Link>;
