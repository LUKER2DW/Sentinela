import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, get, type ReviewItem, type ReviewList } from "../lib/api";
import { navigate } from "../lib/router";
import { useToast } from "../lib/session";
import { eventLabel, fmtDay, fmtDuration, fmtHM, fmtTime, startOfDay, useNow } from "../lib/time";
import { useCameras } from "../lib/cameras";
import { Fish } from "../components/Doodles";
import { Icon } from "../components/Icon";
import { ModeCard } from "../components/Notifications";

import { t, plural } from "../lib/i18n";
type Severity = "" | "alert" | "detection";

const SEVERITY: { value: Severity; label: string }[] = [
  { value: "", label: t("Everything") },
  { value: "alert", label: t("Alerts") },
  { value: "detection", label: t("Detections") },
];

const typeLabel = (t: string) => eventLabel[t] ?? t;

/** Review items (ADR-0015 snapshots, internal/review grouping). */
export function EventsPage() {
  const cams = useCameras();
  const qc = useQueryClient();
  const toast = useToast();
  const [cam, setCam] = useState("");
  const [days, setDays] = useState(1);
  const [severity, setSeverity] = useState<Severity>("");
  const [onlyUnseen, setOnlyUnseen] = useState(false);
  const [kind, setKind] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const today = startOfDay(useNow()).getTime();
  const from = useMemo(() => new Date(today - (days - 1) * 86_400_000).toISOString(), [today, days]);
  const range = `from=${from}${cam ? `&camera=${cam}` : ""}`;
  const q = useQuery({
    queryKey: ["review", range, severity, onlyUnseen],
    queryFn: () => get<ReviewList>(`/api/review?${range}${severity ? `&severity=${severity}` : ""}${onlyUnseen ? "&unseen=1" : ""}`),
    refetchInterval: 30_000,
  });
  const camName = (id: string) => cams.data?.find((c) => c.id === id)?.name ?? id;
  const multi = (cams.data?.length ?? 0) > 1;

  const seen = useMutation({
    mutationFn: (body: { ids?: number[]; all?: boolean }) => api("POST", `/api/review/seen?${range}`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["review"] }),
    onError: (e: Error) => toast(e.message, true),
  });

  const kinds = useMemo(() => [...new Set((q.data?.items ?? []).flatMap((it) => it.types))], [q.data]);
  const items = useMemo(() => (q.data?.items ?? []).filter((it) => !kind || it.types.includes(kind)), [q.data, kind]);
  const groups = useMemo(() => {
    const m = new Map<number, ReviewItem[]>();
    for (const it of items) {
      const d = startOfDay(new Date(it.start)).getTime();
      m.set(d, [...(m.get(d) ?? []), it]);
    }
    return [...m.entries()].sort((a, b) => b[0] - a[0]);
  }, [items]);

  const show = (it: ReviewItem) => {
    if (!it.seen) seen.mutate({ ids: [it.id] });
    setOpen(it.id);
  };
  // A tap on an event opens its recording, a few seconds before it began.
  const watch = (it: ReviewItem) => {
    if (!it.seen) seen.mutate({ ids: [it.id] });
    watchEvent(it);
  };
  const unseen = q.data?.unseen ?? 0;
  const counts = useMemo(() => {
    const all = q.data?.items ?? [];
    return { alerts: all.filter((i) => i.severity === "alert").length, total: all.length };
  }, [q.data]);
  const current = open !== null ? items.find((i) => i.id === open) : undefined;

  return (
    <>
      <header className="page-head">
        <div className="title">
          <h1>{t("Events")}</h1>
          <span className="sub">
            {counts.total === 0
              ? t("Nothing in the period.")
              : `${plural(counts.total, "{n} event", "{n} events")}, ${plural(counts.alerts, "{n} alert", "{n} alerts")}${unseen ? ` · ${plural(unseen, "{n} new", "{n} new")}` : t(" · all seen")}`}
          </span>
        </div>
        {multi && (
          <select className="input" value={cam} onChange={(e) => setCam(e.target.value)} aria-label={t("Camera")}>
            <option value="">{t("All cameras")}</option>
            {cams.data!.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <div className="segmented" role="group" aria-label={t("Period")}>
          {[1, 7, 30].map((d) => (
            <button key={d} aria-pressed={days === d} onClick={() => setDays(d)}>
              {d === 1 ? t("Today") : t("{d} days", { d })}
            </button>
          ))}
        </div>
      </header>

      <ModeCard />

      <div className="review-bar">
        <div className="segmented" role="group" aria-label={t("Severity")}>
          {SEVERITY.map((s) => (
            <button key={s.value} aria-pressed={severity === s.value} onClick={() => setSeverity(s.value)}>
              {s.label}
            </button>
          ))}
        </div>
        {kinds.length > 1 && (
          <div className="chip-row" role="group" aria-label={t("Type")}>
            <button className={`chip small${kind === "" ? " on" : ""}`} onClick={() => setKind("")}>
              {t("All types")}
            </button>
            {kinds.map((k) => (
              <button key={k} className={`chip small${kind === k ? " on" : ""}`} onClick={() => setKind(kind === k ? "" : k)}>
                <span className={`type-dot ${k}`} /> {typeLabel(k)}
              </button>
            ))}
          </div>
        )}
        <button className={`btn small${onlyUnseen ? " on" : ""}`} aria-pressed={onlyUnseen} onClick={() => setOnlyUnseen((v) => !v)}>
          <Icon name="eye" />{" "}{t("Unseen only")}
        </button>
        <span className="grow" />
        {unseen > 0 && (
          <button className="btn small" disabled={seen.isPending} onClick={() => seen.mutate({ all: true })}>
            <Icon name="check" />{" "}{t("Mark everything as seen")}
          </button>
        )}
      </div>

      {q.isLoading && <p className="muted">{t("Loading…")}</p>}
      {q.isError && <p className="notice error">{t("Could not load the events.")}</p>}
      {q.data && items.length === 0 && (
        <div className="card empty">
          <Fish />
          <strong>{onlyUnseen || severity || kind ? t("Nothing with this filter") : t("All quiet here")}</strong>
          <p>
            {t("The camera reports motion and the detector marks people, vehicles and animals. Motion less than 30 s apart becomes one event.")}
          </p>
        </div>
      )}

      <div className="stack">
        {groups.map(([day, list]) => (
          <section key={day}>
            <h2 className="review-day">
              {fmtDay(day)} <span className="muted small">· {list.length}</span>
            </h2>
            <ul className="review-grid">
              {list.map((it) => (
                <li key={it.id} className="review-cell">
                  <button className={`review-item ${it.severity}${it.seen ? " seen" : ""}`} onClick={() => watch(it)} title={t("Watch this event's recording")}>
                    <span className="review-shot">
                      {it.snapshot_event ? <img src={`/api/events/${it.snapshot_event}/snapshot`} alt="" loading="lazy" decoding="async" /> : <Fish />}
                      {!it.seen && <span className="review-new">{t("New")}</span>}
                      {it.severity === "alert" && <span className="review-alert">{t("Alert")}</span>}
                    </span>
                    <span className="review-text">
                      <span className="review-when">
                        {fmtHM(it.start)}
                        <span className="muted small">{it.end ? ` · ${fmtDuration(new Date(it.end).getTime() - new Date(it.start).getTime())}` : t(" · now")}</span>
                      </span>
                      <span className="review-tags">
                        {it.types.map((t) => (
                          <span key={t} className="tag">
                            <span className={`type-dot ${t}`} />
                            {typeLabel(t)}
                          </span>
                        ))}
                        {it.events > 1 && <span className="muted small">{t("{n} triggers", { n: it.events })}</span>}
                      </span>
                      {multi && <span className="muted small">{camName(it.camera_id)}</span>}
                    </span>
                  </button>
                  <button className="review-zoom" onClick={() => show(it)} aria-label={t("View the event picture")} title={t("View the event picture")}>
                    <Icon name="fullscreen" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      {current && (
        <EventDialog
          item={current}
          camName={camName(current.camera_id)}
          items={items}
          onGo={(it) => show(it)}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

/** Opens the recording of an event, 5 s before it started. */
function watchEvent(it: ReviewItem) {
  navigate("recordings", { cam: it.camera_id, t: new Date(new Date(it.start).getTime() - 5000).toISOString(), ev: String(it.id) }, { push: true });
}

/** One event large: the snapshot, what it was, and a jump to the recording. */
function EventDialog({ item, camName, items, onGo, onClose }: { item: ReviewItem; camName: string; items: ReviewItem[]; onGo: (it: ReviewItem) => void; onClose: () => void }) {
  const i = items.findIndex((x) => x.id === item.id);
  // The list is newest first: "anterior" is the older one.
  const older = i >= 0 && i < items.length - 1 ? items[i + 1] : null;
  const newer = i > 0 ? items[i - 1] : null;
  const watch = () => watchEvent(item);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && older) onGo(older);
      if (e.key === "ArrowRight" && newer) onGo(newer);
      if (e.key === "Enter") watch();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  return (
    <div className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="ev-title" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog wide event-dialog">
        <div className="dialog-head">
          <div>
            <h2 id="ev-title">
              {item.types.map(typeLabel).join(", ")} · {fmtTime(item.start)}
            </h2>
            <p className="muted small">
              {camName} · {fmtDay(item.start)}
              {item.end ? t(" · lasted {v0}", { v0: fmtDuration(new Date(item.end).getTime() - new Date(item.start).getTime()) }) : t(" · happening now")}
              {item.events > 1 ? t(" · {events} triggers grouped", { events: item.events }) : ""}
            </p>
          </div>
          <button className="btn ghost icon small" aria-label={t("Close")} onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div className="event-shot">
          {item.snapshot_event ? (
            <img src={`/api/events/${item.snapshot_event}/snapshot`} alt={t("Event image at {v0}", { v0: fmtTime(item.start) })} />
          ) : (
            <div className="event-noshot">
              <Fish />
              <p>{t("No picture for this event.")}</p>
            </div>
          )}
          {older && (
            <button className="viewer-nav prev" aria-label={t("Previous event")} title={t("Previous (←)")} onClick={() => onGo(older)}>
              <Icon name="chevronLeft" />
            </button>
          )}
          {newer && (
            <button className="viewer-nav next" aria-label={t("Next event")} title={t("Next (→)")} onClick={() => onGo(newer)}>
              <Icon name="chevronRight" />
            </button>
          )}
        </div>
        <div className="dialog-actions">
          {item.severity === "alert" ? <span className="tag alert">{t("Alert")}</span> : <span className="muted small">{t("Detection")}</span>}
          <span className="grow" />
          {item.snapshot_event && (
            <a className="btn" href={`/api/events/${item.snapshot_event}/snapshot`} download={`event-${item.id}.jpg`}>
              <Icon name="download" />{" "}{t("Image")}
            </a>
          )}
          <button className="btn primary" onClick={watch}>
            <Icon name="play" />{" "}{t("Watch the recording")}
          </button>
        </div>
      </div>
    </div>
  );
}
