import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { LoadingScreen } from "../components/EntryFrame";
import { t } from "../lib/i18n";
import { LivePlayer, type PlayerState } from "../lib/player";
import { moveTvFocus, setNativeTvFullscreen } from "../lib/tv";
import { useCameras } from "../lib/cameras";
import "./tv.css";

const PAGE_SIZE = 4;
const CONTROLS_IDLE_MS = 4_000;

export function TvPage({ native }: { native: boolean }) {
  const cameras = useCameras(60_000);
  const list = cameras.data ?? [];
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const [page, setPage] = useState(0);
  const currentPage = Math.min(page, pages - 1);
  const tiles = list.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const [detail, setDetail] = useState(true);
  const [selected, setSelected] = useState<string>();
  const [controls, setControls] = useState(false);
  const [muted, setMuted] = useState(true);
  const camera = (detail ? list : tiles).find((c) => c.id === selected) ?? tiles[0];
  const cameraIndex = camera ? list.indexOf(camera) : -1;
  const showDetail = detail && !!camera;
  const gridButton = useRef<HTMLButtonElement>(null);
  const detailButton = useRef<HTMLButtonElement>(null);
  const tile = useRef<HTMLButtonElement>(null);
  const shell = useRef<HTMLElement>(null);
  const controlsTimer = useRef<number>(undefined);
  const focusControls = useRef(true);
  const fullscreenWanted = useRef(false);
  const hasCameras = list.length > 0;

  useEffect(() => {
    document.title = `${t("TV mode")} – Sentinela`;
  }, []);

  useEffect(() => {
    if (controls && focusControls.current) gridButton.current?.focus({ preventScroll: true });
    if (!controls) (showDetail ? detailButton.current : tile.current)?.focus({ preventScroll: true });
  }, [controls, showDetail, currentPage, hasCameras, cameras.isPending]);

  useEffect(() => () => window.clearTimeout(controlsTimer.current), []);

  useEffect(() => {
    if (!native || !showDetail) return;
    setNativeTvFullscreen(true);
    return () => setNativeTvFullscreen(false);
  }, [native, showDetail]);

  // A TV used as a monitor should stay awake while its live view is visible.
  useEffect(() => {
    if (native || !hasCameras || !navigator.wakeLock) return;
    let wake: WakeLockSentinel | undefined;
    let disposed = false;
    const keepAwake = () => {
      if (document.hidden || (wake && !wake.released)) return;
      void navigator.wakeLock.request("screen").then((handle) => {
        if (disposed || document.hidden) void handle.release().catch(() => {});
        else wake = handle;
      }).catch(() => {});
    };
    keepAwake();
    document.addEventListener("visibilitychange", keepAwake);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", keepAwake);
      void wake?.release().catch(() => {});
    };
  }, [native, hasCameras]);

  const hideControls = () => {
    window.clearTimeout(controlsTimer.current);
    setControls(false);
  };
  const keepControlsOpen = () => {
    window.clearTimeout(controlsTimer.current);
    controlsTimer.current = window.setTimeout(hideControls, CONTROLS_IDLE_MS);
  };
  const revealControls = (focus = true) => {
    focusControls.current = focus;
    setControls(true);
    keepControlsOpen();
  };
  const fullscreen = () => {
    const el = shell.current;
    if (native || !el?.requestFullscreen || document.fullscreenElement) return;
    fullscreenWanted.current = true;
    void el.requestFullscreen().then(() => {
      if ((!fullscreenWanted.current || !el.isConnected) && document.fullscreenElement === el) {
        void document.exitFullscreen().catch(() => {});
      }
    }).catch(() => {});
  };
  const open = (id: string) => {
    setSelected(id);
    setDetail(true);
    hideControls();
    fullscreen();
  };
  const grid = () => {
    if (showDetail) setPage(Math.floor(cameraIndex / PAGE_SIZE));
    setDetail(false);
    fullscreenWanted.current = false;
    if (shell.current && document.fullscreenElement === shell.current) void document.exitFullscreen().catch(() => {});
    hideControls();
  };
  const toggleMute = () => {
    const next = !muted;
    const video = shell.current?.querySelector<HTMLVideoElement>(".tv-detail video, .tv-tile[data-audio] video");
    if (video) {
      video.muted = next;
      if (!next) void video.play().catch(() => {});
    }
    setMuted(next);
  };

  if (cameras.isPending) return <LoadingScreen tv message={t("Loading cameras…")} />;

  return (
    <main
      ref={shell}
      className={`tv-shell${showDetail ? " tv-fullscreen" : ""}`}
      onClick={() => { if (hasCameras) revealControls(); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && (controls || showDetail)) {
          event.preventDefault();
          if (controls) hideControls();
          else grid();
        } else {
          if (controls) keepControlsOpen();
          moveTvFocus(event, event.currentTarget);
        }
      }}
    >
      {hasCameras && (
        <div className="tv-bar" hidden={!controls} onClick={(event) => { event.stopPropagation(); keepControlsOpen(); }}>
          <div className="tv-switch" role="group" aria-label={t("TV controls")}>
            <button ref={gridButton} aria-pressed={!showDetail} data-tv-back={showDetail || undefined} onClick={grid}>
              <Icon name="grid" /> {t("Grid")}
            </button>
            <button aria-pressed={showDetail} onClick={() => camera && open(camera.id)}>
              <Icon name="video" /> {t("Detailed")}
            </button>
            <button type="button" title={muted ? t("Unmute") : t("Mute")} onClick={toggleMute}>
              <Icon name={muted ? "mute" : "sound"} /> {muted ? t("Unmute") : t("Mute")}
            </button>
          </div>
          {!showDetail && pages > 1 && (
            <div className="tv-nav" role="group" aria-label={t("Camera pages")}>
              <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} aria-label={t("Previous page")}><Icon name="chevronLeft" /></button>
              <span>{currentPage + 1} / {pages}</span>
              <button disabled={currentPage + 1 === pages} onClick={() => setPage(currentPage + 1)} aria-label={t("Next page")}><Icon name="chevronRight" /></button>
            </div>
          )}
        </div>
      )}

      {showDetail && camera ? (
        <button
          type="button"
          className="tv-detail"
          ref={detailButton}
          aria-label={controls ? t("Hide TV controls") : t("Show TV controls")}
          aria-expanded={controls}
          onClick={(event) => {
            event.stopPropagation();
            if (controls) hideControls();
            else { fullscreen(); revealControls(); }
          }}
        >
          <TvFeed key={camera.id} cameraId={camera.id} stream="main" muted={muted} />
        </button>
      ) : hasCameras ? (
        <section className="tv-grid" data-count={tiles.length} aria-label={t("Cameras")}>
          {tiles.map((cam) => (
            <button className="tv-tile" key={cam.id} ref={cam.id === camera?.id ? tile : undefined} data-audio={cam.id === camera?.id || undefined} onClick={(event) => {
              event.stopPropagation();
              if (controls) open(cam.id);
              else { setSelected(cam.id); revealControls(false); }
            }}>
              <TvFeed cameraId={cam.id} stream="sub" muted={muted || cam.id !== camera?.id} />
              <span className="tv-camera-name">{cam.name}</span>
            </button>
          ))}
        </section>
      ) : (
        <div className="tv-empty" role="status">
          <p>{cameras.isError ? t("Could not load the cameras.") : t("No cameras available.")}</p>
          {cameras.isError && <button onClick={() => void cameras.refetch()}>{t("Try again")}</button>}
        </div>
      )}

    </main>
  );
}

function TvFeed({ cameraId, stream, muted }: { cameraId: string; stream: "main" | "sub"; muted: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<PlayerState>("connecting");
  useEffect(() => {
    if (!video.current) return;
    const player = new LivePlayer(video.current, { cameraId, stream, onStatus: (status) => setState(status.state) });
    const visible = () => {
      if (document.hidden) player.stop();
      else player.start();
    };
    document.addEventListener("visibilitychange", visible);
    visible();
    return () => {
      document.removeEventListener("visibilitychange", visible);
      player.stop();
    };
  }, [cameraId, stream]);

  return (
    <span className="tv-preview">
      <video ref={video} autoPlay muted={muted} playsInline tabIndex={-1} />
      {state !== "playing" && (
        <span className="tv-feed-status" role="status">
          {state === "error" ? t("Live video unavailable") : state === "reconnecting" ? t("Reconnecting") : t("Connecting")}
        </span>
      )}
    </span>
  );
}
