import { useState } from "react";
import { canChangeConnection } from "../lib/access";
import { t } from "../lib/i18n";
import { navigate } from "../lib/router";
import { useToast } from "../lib/session";
import { Icon } from "./Icon";

type Scanner = { nativePromise?: (plugin: string, method: string) => Promise<{ code?: string }> };

export function TvScan() {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  if (!canChangeConnection()) return null;

  const scan = async () => {
    const cap = (window as Window & { Capacitor?: Scanner }).Capacitor;
    setBusy(true);
    try {
      const result = await cap?.nativePromise?.("SentinelaConnection", "scan");
      if (!result?.code) return;
      const qr = new URL(result.code);
      const origin = qr.searchParams.get("origin");
      const id = /^\/#\/tv-approve\?c=([A-Za-z0-9_-]{43})$/.exec(qr.searchParams.get("path") ?? "")?.[1];
      if (qr.protocol !== "sentinela:" || qr.host !== "open" || !origin || new URL(origin).origin !== window.location.origin || !id) {
        throw new Error("invalid TV QR code");
      }
      navigate("tv-approve", { c: id });
    } catch {
      toast(t("Could not read a TV login code for this server."), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button className="btn" disabled={busy} onClick={() => void scan()} aria-label={t("Scan TV QR code")} title={t("Scan TV QR code")}>
      <Icon name="scan" /> <span className="hide-sm">{t("Scan TV QR code")}</span>
    </button>
  );
}
