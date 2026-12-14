import type { KeyboardEventHandler, ReactNode } from "react";
import { ChartBackdrop } from "./Chart";
import { Panorama } from "./Panorama";
import { LighthouseMark } from "./Lighthouse";
import { t } from "../lib/i18n";

export function EntryFrame({ tv, loading, tools, children, onKeyDown }: {
  tv?: boolean;
  loading?: boolean;
  tools?: ReactNode;
  children: ReactNode;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
}) {
  return (
    <main className={`auth${tv ? " tv-auth" : ""}${loading ? " auth-loading" : ""}`} onKeyDown={onKeyDown}>
      <div className="auth-art" aria-hidden="true"><Panorama /></div>
      <div className="auth-panel">
        <ChartBackdrop className="auth-chart" />
        {tools}
        <div className="auth-card">{children}</div>
      </div>
    </main>
  );
}

export function LoadingScreen({ tv, message = t("Loading Sentinela…") }: { tv?: boolean; message?: string }) {
  return (
    <EntryFrame tv={tv} loading>
      <div className="auth-brand"><LighthouseMark /><h1>Sentinela</h1></div>
      <p className="auth-loading-status" role="status"><span className="spinner small" aria-hidden="true" />{message}</p>
    </EntryFrame>
  );
}
