import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setZone } from "./lib/access";
import { api, get, onUnauthorized, setCsrf, type User } from "./lib/api";
import { useLang } from "./lib/i18n";
import { LiveEventsProvider } from "./lib/liveEvents";
import { useRoute } from "./lib/router";
import { SessionProvider, ToastProvider } from "./lib/session";
import { isNativeTv } from "./lib/tv";
import { AuthPage } from "./pages/AuthPage";
import { TvPage } from "./pages/TvPage";
import { LoadingScreen } from "./components/EntryFrame";
import { TvApprove } from "./pages/TvApprove";

const Shell = lazy(() => import("./Shell"));

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1, staleTime: 5_000 } },
});

type Boot =
  | { kind: "loading" }
  | { kind: "setup" }
  | { kind: "login" }
  | { kind: "ready"; user: User }
  | { kind: "down"; message: string };

// Version the page was loaded with; a later deploy shows an "update" notice.
let loadedVersion = "";

async function bootstrap(): Promise<Boot> {
  try {
    const s = await get<{ needs_setup: boolean; version?: string; zone?: string }>("/api/setup");
    loadedVersion ||= s.version ?? "";
    setZone(s.zone);
    if (s.needs_setup) return { kind: "setup" };
    const me = await get<{ user: User; csrf: string }>("/api/me", { allowSignedOut: true }).catch(() => null);
    if (!me) return { kind: "login" };
    setCsrf(me.csrf);
    return { kind: "ready", user: me.user };
  } catch (e) {
    return { kind: "down", message: (e as Error).message };
  }
}

export function App() {
  const lang = useLang();
  const route = useRoute();
  const nativeTv = isNativeTv();
  const tv = nativeTv || route.page === "tv";
  const [boot, setBoot] = useState<Boot>({ kind: "loading" });

  const load = useCallback(() => {
    void bootstrap().then(setBoot);
  }, []);

  useEffect(() => {
    let live = true;
    void bootstrap().then((b) => live && setBoot(b));
    const off = onUnauthorized(() => {
      queryClient.clear();
      setBoot({ kind: "login" });
      void bootstrap().then(setBoot);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  if (boot.kind === "loading") return <LoadingScreen tv={tv} />;
  if (boot.kind === "down")
    return (
      <AuthPage mode="login" tv={tv} onDone={() => {}} downMessage={boot.message} onRetry={load} />
    );
  if (boot.kind !== "ready")
    return <AuthPage key={lang} mode={boot.kind} tv={tv} onRetry={load} onDone={(user) => setBoot({ kind: "ready", user })} />;

  const logout = () => {
    void api("POST", "/api/logout").finally(() => {
      queryClient.clear();
      void bootstrap().then(setBoot);
    });
  };

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SessionProvider user={boot.user} onLogout={logout}>
          {tv ? <TvPage key={lang} native={nativeTv} /> : route.page === "tv-approve" ? (
            <TvApprove key={route.params.get("c")} id={route.params.get("c") ?? ""} user={boot.user} />
          ) : (
            <Suspense fallback={<LoadingScreen />}>
              <LiveEventsProvider>
                <Shell key={lang} loadedVersion={loadedVersion} />
              </LiveEventsProvider>
            </Suspense>
          )}
        </SessionProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
