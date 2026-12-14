import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TvPage } from "./TvPage";

const { cameras } = vi.hoisted(() => ({ cameras: vi.fn() }));
vi.mock("../lib/cameras", () => ({ useCameras: cameras }));
vi.mock("../lib/i18n", async (load) => ({ ...await load<typeof import("../lib/i18n")>(), t: (s: string) => s }));

describe("TV live viewer", () => {
  it("starts with one muted full-screen feed and keeps the controls hidden", () => {
    cameras.mockReturnValue({ data: Array.from({ length: 5 }, (_, i) => ({ id: `cam${i}`, name: `Camera ${i + 1}` })) });
    const html = renderToStaticMarkup(<TvPage native />);
    expect(html.match(/<video\b/g)).toHaveLength(1);
    expect(html).toContain('class="tv-shell tv-fullscreen"');
    expect(html).toContain('class="tv-bar" hidden');
    expect(html).toMatch(/<video[^>]+muted/);
    expect(html).toContain("Unmute");
    expect(html).toContain("Grid");
    expect(html).toContain("Detailed");
    expect(html).not.toContain("Sign out");
  });

  it("reports an empty camera list without showing viewing controls", () => {
    cameras.mockReturnValue({ data: [] });
    const html = renderToStaticMarkup(<TvPage native={false} />);
    expect(html).toContain("No cameras available.");
    expect(html).not.toContain('class="tv-bar"');
  });

  it("uses the branded loading screen while the camera list opens", () => {
    cameras.mockReturnValue({ isPending: true });
    const html = renderToStaticMarkup(<TvPage native />);
    expect(html).toContain("auth tv-auth auth-loading");
    expect(html).toContain('class="pano ');
    expect(html).toContain("Loading cameras…");
    expect(html).not.toContain("<video");
  });

  it("only offers QR authorization on the TV", async () => {
    vi.stubGlobal("window", { location: { hash: "#/tv" } });
    try {
      const { AuthPage } = await import("./AuthPage");
      const html = renderToStaticMarkup(<AuthPage mode="login" tv onDone={() => {}} />);
      expect(html).toContain('class="pano ');
      expect(html).toContain("Open Sentinela over HTTPS");
      expect(html).not.toContain('name="username"');
      expect(html).not.toContain('type="password"');
      expect(html).not.toContain("<video");
      window.location.protocol = "https:";
      const secure = renderToStaticMarkup(<AuthPage mode="login" tv onDone={() => {}} />);
      expect(secure).toContain("Preparing the TV login QR code…");
      expect(secure).not.toContain('type="password"');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
