import { useEffect, useState } from "react";
import { EntryFrame } from "../components/EntryFrame";
import { LighthouseMark } from "../components/Lighthouse";
import { api, type User } from "../lib/api";
import { t } from "../lib/i18n";
import { href } from "../lib/router";

export function TvApprove({ id, user }: { id: string; user: User }) {
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<"loading" | "review" | "sending" | "approved" | "declined" | "error">("loading");
  useEffect(() => {
    let current = true;
    void api<{ code: string }>("POST", "/api/me/tv-login", { id }).then((result) => {
      if (current) {
        setCode(result.code);
        setStatus("review");
      }
    }).catch(() => current && setStatus("error"));
    return () => { current = false; };
  }, [id]);

  const decide = async (approve: boolean) => {
    setStatus("sending");
    try {
      await api("POST", "/api/me/tv-login", { id, approve });
      setStatus(approve ? "approved" : "declined");
    } catch {
      setStatus("error");
    }
  };

  return (
    <EntryFrame>
      <div className="auth-brand"><LighthouseMark still /><h1>{t("Sign in on the TV")}</h1></div>
      <div className="auth-form">
        {status === "loading" ? <p role="status">{t("Checking the TV code…")}</p> :
          status === "review" || status === "sending" ? (
            <>
              <p>{t("Confirm that the TV in front of you shows this code.")}</p>
              <strong className="tv-verify-code">{code}</strong>
              <p>{t("Account on the TV")}{" "}<b>{user.username}</b></p>
              <button className="btn primary block" disabled={status === "sending"} onClick={() => void decide(true)}>{t("Approve TV sign-in")}</button>
              <button className="btn block" disabled={status === "sending"} onClick={() => void decide(false)}>{t("Decline")}</button>
            </>
          ) : (
            <>
              <p role="status">{status === "approved" ? t("Approved. The TV will sign in automatically.") : status === "declined" ? t("TV sign-in was declined.") : t("This TV sign-in request is unavailable. Open a new QR code on the TV.")}</p>
              <a className="btn block" href={href("live")}>{t("Back to live")}</a>
            </>
          )}
      </div>
    </EntryFrame>
  );
}
