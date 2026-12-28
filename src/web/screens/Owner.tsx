import type { ReactNode } from "react";
import type { BusinessType, FactKey, Level, Role } from "../../shared/catalog";
import { go, Link, Loading, Logo, useLoad, useUrl } from "../lib";
import { Customers } from "./Customers";
import { Found } from "./Found";
import { Insights } from "./Insights";
import { Settings } from "./Settings";
import { Setup } from "./Setup";
import { Today } from "./Today";

export type Me = {
  email: string; name: string | null; checkin: boolean; admin: boolean;
  businesses: { id: string; name: string; type: BusinessType; website: string | null; account_id: string; role: Role }[];
  accounts: { id: string; closes_at: number | null; role: Role }[];
};
export type Biz = {
  id: string; name: string; type: BusinessType; website: string | null; timezone: string; role: Role; tagKey: string; tagSeenAt: number | null;
  facts: Partial<Record<FactKey, string>>;
  agents: { agent: string; level: Level; last_run_at: number | null; last_result: string | null; last_error: string | null; next_run_at: number }[];
  connections: { provider: string; status: "choose" | "connected" | "signed_out"; label: string; error: string | null; instagram: boolean; choices?: { id: string; name: string; place: string }[] }[];
};
export type Screen = { me: Me; biz: Biz; sub: string; reload: () => Promise<void>; reloadMe: () => Promise<void> };

const TABS = [["today", "Today"], ["insights", "Insights"], ["found", "Get found"], ["customers", "Customers"], ["settings", "Settings"]] as const;

export function Owner() {
  const url = useUrl();
  const me = useLoad<Me>("/me");
  const [, , tab = "today", sub = ""] = url.pathname.split("/");
  const asked = url.searchParams.get("business");
  const list = me.data?.businesses ?? [];
  const everyone = asked === "all" || (!asked && list.length > 1 && tab === "today");
  const current = list.find((b) => b.id === asked) ?? list[0];
  const biz = useLoad<Biz>(current && !everyone ? `/businesses/${current.id}` : null);

  if (!me.data) return <div className="narrow"><Loading error={me.error} /></div>;
  if (tab === "setup" || !list.length) return <Setup me={me.data} reloadMe={me.reload} />;

  const to = (t: string, b = everyone ? "" : current!.id) => `/app/${t}${b ? `?business=${b}` : ""}`;
  const screen = (): ReactNode => {
    if (tab === "today") return <Today me={me.data!} biz={everyone ? null : biz.data ?? null} businessId={everyone ? null : current!.id} sub={sub} />;
    if (!biz.data) return <><Title>{TABS.find(([k]) => k === tab)?.[1] ?? "Not found"}</Title><main className="wrap" style={{ paddingTop: 24 }}>{everyone ? <p>Choose one business above to see this.</p> : <Loading error={biz.error} />}</main></>;
    const p: Screen = { me: me.data!, biz: biz.data, sub, reload: biz.reload, reloadMe: me.reload };
    if (tab === "insights") return <Insights {...p} />;
    if (tab === "found") return <Found {...p} />;
    if (tab === "customers") return <Customers {...p} />;
    if (tab === "settings") return <Settings {...p} />;
    return <><Title>There's nothing here</Title><main /></>;
  };
  return (
    <div className="app">
      <div className="top"><div className="wrap" style={{ paddingBottom: 0 }}>
        <div className="row between">
          <Logo to="/app" />
          <div className="switch">
            <label htmlFor="business" className="sr">Business</label>
            <select id="business" value={everyone ? "all" : current!.id} onChange={(e) => go(to(everyone || tab === "today" ? "today" : tab, e.target.value))}>
              {list.length > 1 && <option value="all">All businesses</option>}
              {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <Link to="/app/setup" className="btn">Add</Link>
          </div>
        </div>
        <nav className="tabs" aria-label="Screens">
          {TABS.map(([k, label]) => <Link key={k} to={to(k, everyone && k !== "today" ? current!.id : undefined)} aria-current={tab === k ? "page" : undefined}>{label}</Link>)}
        </nav>
      </div></div>
      {screen()}
    </div>
  );
}

/** The blue heading that says the one thing to know on this screen. */
export const Title = ({ children, sub }: { children: ReactNode; sub?: ReactNode }) => (
  <header className="top"><div className="wrap title tight"><h1>{children}</h1>{sub && <p>{sub}</p>}</div></header>
);

export function Subs({ tab, now, items, businessId }: { tab: string; now: string; items: readonly (readonly [string, string])[]; businessId: string | null }) {
  return (
    <nav className="subs" aria-label="Parts of this screen">
      {items.map(([k, label]) => <Link key={k} to={`/app/${tab}/${k}?business=${businessId ?? "all"}`} aria-current={now === k ? "page" : undefined}>{label}</Link>)}
    </nav>
  );
}
