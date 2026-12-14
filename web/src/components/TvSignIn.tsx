import { useEffect, useState } from "react";
import { ApiError, api, type User } from "../lib/api";
import { t } from "../lib/i18n";

interface Request {
  id: string;
  device: string;
  code: string;
  qr_svg: string;
  interval: number;
  expires_in: number;
  deadline: number;
}

export function TvSignIn({ onDone }: { onDone: (user: User) => void }) {
  const secure = window.location.protocol === "https:";
  const [request, setRequest] = useState<Request>();
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(true);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!secure) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api<Omit<Request, "deadline">>("POST", "/api/login/tv/start").then((q) => {
        if (active) {
          setRequest({ ...q, deadline: Date.now() + q.expires_in * 1_000 });
        } else {
          void api("POST", "/api/login/tv/poll", { id: q.id, device: q.device, cancel: true }).catch(() => {});
        }
      }).catch(() => {
        if (active) setMessage(t("Could not show the TV login QR code."));
      }).finally(() => {
        if (active) setCreating(false);
      });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [secure, attempt]);

  useEffect(() => {
    if (!request) return;
    let stopped = false;
    let timer: number;
    const interval = request.interval * 1_000 + 100;
    const poll = async () => {
      if (Date.now() >= request.deadline) {
        setRequest(undefined);
        setMessage(t("The TV login QR code expired. Show a new one."));
        return;
      }
      try {
        const reply = await api<{ user?: User } | null>("POST", "/api/login/tv/poll", { id: request.id, device: request.device });
        if (stopped) return;
        if (reply?.user) {
          onDone(reply.user);
          return;
        }
        if (!reply) {
          setRequest(undefined);
          setMessage(t("TV sign-in was declined."));
          return;
        }
      } catch (err) {
        if (stopped) return;
        if (err instanceof ApiError && err.status === 410) {
          setRequest(undefined);
          setMessage(t("The TV login QR code expired. Show a new one."));
          return;
        }
      }
      timer = window.setTimeout(poll, interval);
    };
    timer = window.setTimeout(poll, interval);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [onDone, request]);

  return (
    <div className="auth-form tv-signin">
      {!secure ? (
        <p className="notice error">{t("Open Sentinela over HTTPS to display the TV login QR code.")}</p>
      ) : request ? (
        <div className="tv-qr">
          <img width="192" height="192" alt={t("TV login QR code")} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(request.qr_svg)}`} />
          <div>
            <p>{t("Scan with your phone camera or use the Sentinela scanner in Live.")}</p>
            <strong className="tv-verify-code">{request.code}</strong>
            <p className="muted" role="status">{t("Waiting for approval on your phone…")}</p>
          </div>
        </div>
      ) : creating ? (
        <p className="auth-loading-status" role="status"><span className="spinner small" aria-hidden="true" />{t("Preparing the TV login QR code…")}</p>
      ) : (
        <>
          <p className="notice error" role="alert">{message}</p>
          <button className="btn primary block" onClick={() => { setCreating(true); setAttempt((n) => n + 1); }} autoFocus>{t("Show a new QR code")}</button>
        </>
      )}
    </div>
  );
}
