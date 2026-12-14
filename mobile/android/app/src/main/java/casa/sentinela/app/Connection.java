package casa.sentinela.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;

import com.getcapacitor.CapConfig;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * How the app reaches the house. After the ADR-0019 trial only the home's
 * public address (port-forward, self-signed certificate pinned by Pin) is
 * left: the Tailscale VPN, the embedded tailnet and Funnel paths are gone.
 * The start screen (www/index.html, ConnectionPlugin) edits the address;
 * it becomes Capacitor's server.url for this launch, so cookies, the
 * plugins and the offline state behave as with a fixed server.
 */
final class Connection {
    static final String PREFS = "connection";
    /** The only mode left; older installs may still say tailscale/tailnet/funnel. */
    static final String MODE = "domain";

    static boolean television(Context c) {
        int type = c.getResources().getConfiguration().uiMode & Configuration.UI_MODE_TYPE_MASK;
        return type == Configuration.UI_MODE_TYPE_TELEVISION
                || c.getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK);
    }

    /**
     * Set when the chosen server did not answer (MainActivity): the next
     * launch shows the bundled start screen in its "no connection" state,
     * which has the app's look and a working bridge. Cleared by "Tentar de
     * novo" or a new address.
     */
    static volatile String offline = null;

    private Connection() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The saved address (or the build default), "" when none. */
    static String url(Context c) {
        String saved = prefs(c).getString("url." + MODE, "");
        return saved.isEmpty() ? BuildConfig.DOMAIN_URL : saved;
    }

    /**
     * The certificate pin (SHA-256, hex) saved with the address, or the
     * build's default pin while the address is the build's default; ""
     * means the server's certificate must be publicly trusted.
     */
    static String pin(Context c) {
        SharedPreferences p = prefs(c);
        String saved = trimSlashes(p.getString("url." + MODE, ""));
        String savedPin = p.getString("pin." + MODE, "");
        if (!savedPin.isEmpty()) return savedPin;
        if (saved.isEmpty()) return BuildConfig.PUBLIC_CERT_SHA256; // the build's own address
        return knownPin(c, saved);
    }

    /**
     * A pin this app already trusts for url, or "": the build's default pin
     * for the build's own address, else the pin the house itself listed for
     * that address over a verified connection (alternatives). So an address
     * saved without its pin (typed, or saved before pairing codes) keeps its
     * certificate, also after an update to the generic APK, which has no
     * default. Never a pin learned from the server being contacted.
     */
    static String knownPin(Context c, String url) {
        url = trimSlashes(url);
        if (url.isEmpty()) return "";
        if (url.equals(trimSlashes(BuildConfig.DOMAIN_URL)) && !BuildConfig.PUBLIC_CERT_SHA256.isEmpty()) {
            return BuildConfig.PUBLIC_CERT_SHA256;
        }
        org.json.JSONArray alts = alternatives(c);
        for (int i = 0; i < alts.length(); i++) {
            org.json.JSONObject o = alts.optJSONObject(i);
            if (o != null && trimSlashes(o.optString("url", "")).equals(url) && !o.optString("pin", "").isEmpty()) {
                return o.optString("pin", "");
            }
        }
        return "";
    }

    static final java.util.regex.Pattern URL = java.util.regex.Pattern.compile("https://[A-Za-z0-9.-]+(:\\d{1,5})?/?");
    static final java.util.regex.Pattern PIN = java.util.regex.Pattern.compile("[0-9a-fA-F]{64}");

    /**
     * The short "home code" of a certificate pin: its first 80 bits as
     * XXXX-XXXX-XXXX-XXXX-XXXX (what System -> App shows), "" for no pin.
     */
    static String homeCode(String pin) {
        if (pin == null || !PIN.matcher(pin).matches()) return "";
        String h = pin.substring(0, 20).toUpperCase(java.util.Locale.ROOT);
        return h.substring(0, 4) + "-" + h.substring(4, 8) + "-" + h.substring(8, 12) + "-" + h.substring(12, 16) + "-" + h.substring(16, 20);
    }

    /** s without its trailing slashes; a loop, so no regex can run slow on a long address. */
    static String trimSlashes(String s) {
        int end = s.length();
        while (end > 0 && s.charAt(end - 1) == '/') end--;
        return s.substring(0, end);
    }

    /**
     * The house's other ways in (Tailscale, public address...), as the house
     * itself listed them over the current, verified connection
     * (/api/app/pairing). JSON array of {kind, url, pin}.
     */
    static org.json.JSONArray alternatives(Context c) {
        try {
            return new org.json.JSONArray(prefs(c).getString("alts", "[]"));
        } catch (org.json.JSONException e) {
            return new org.json.JSONArray();
        }
    }

    /** Remembers the house's current ways in (only well-formed entries). */
    static void saveAlternatives(Context c, org.json.JSONArray options) {
        org.json.JSONArray keep = new org.json.JSONArray();
        for (int i = 0; i < options.length(); i++) {
            org.json.JSONObject o = options.optJSONObject(i);
            if (o == null) continue;
            String u = o.optString("url", ""), p = o.optString("pin", "");
            if (!URL.matcher(u).matches() || (!p.isEmpty() && !PIN.matcher(p).matches())) continue;
            try {
                keep.put(new org.json.JSONObject().put("kind", o.optString("kind", "")).put("url", u).put("pin", p.toLowerCase(java.util.Locale.ROOT)));
            } catch (org.json.JSONException ignored) {
            }
        }
        prefs(c).edit().putString("alts", keep.toString()).apply();
    }

    /** Switches to one of the house's remembered ways in; error or null. */
    static String useAlternative(Context c, String url) {
        org.json.JSONArray alts = alternatives(c);
        for (int i = 0; i < alts.length(); i++) {
            org.json.JSONObject o = alts.optJSONObject(i);
            if (o != null && o.optString("url").equals(url)) return save(c, url, o.optString("pin", ""));
        }
        return c.getString(R.string.err_unknown_address);
    }

    /**
     * Saves a server and its pin ("" = publicly trusted certificate).
     * Returns an error message, or null when saved.
     */
    static String save(Context c, String url, String pin) {
        if (url == null || !URL.matcher(url).matches()) {
            return c.getString(R.string.err_https_address);
        }
        pin = pin == null ? "" : pin.replace(":", "").trim();
        if (!pin.isEmpty() && !PIN.matcher(pin).matches()) {
            return c.getString(R.string.err_bad_pin);
        }
        // An address typed without a pin: keep the one already trusted for it,
        // so it is saved with the address and survives any later update.
        if (pin.isEmpty()) pin = knownPin(c, url);
        pin = pin.toLowerCase(java.util.Locale.ROOT);
        offline = null;
        boolean known = sameHouse(c, url, pin);
        // Another house (or the same address with another certificate):
        // nothing of the current one's session may reach it.
        if (!known) Session.switchedHouse(c);
        SharedPreferences.Editor ed = prefs(c).edit();
        if (!known) ed.remove("alts");
        ed.apply();
        prefs(c).edit()
                .putString("mode", MODE)
                .putString("url." + MODE, trimSlashes(url))
                .putString("pin." + MODE, pin)
                .apply();
        return null;
    }

    /**
     * True when url with pin is the house the app is paired with now: the
     * current address and certificate, or one of the ways in the house itself
     * listed over a verified connection (alternatives), with its pin. A
     * first pairing, a typed address or a code for anything else is another
     * house.
     */
    static boolean sameHouse(Context c, String url, String pin) {
        java.util.List<String[]> listed = new java.util.ArrayList<>();
        org.json.JSONArray alts = alternatives(c);
        for (int i = 0; i < alts.length(); i++) {
            org.json.JSONObject o = alts.optJSONObject(i);
            if (o != null) listed.add(new String[] {o.optString("url", ""), o.optString("pin", "")});
        }
        return AppLinks.sameHouse(url(c), pin(c), listed, url, pin);
    }

    /** What the pairing dialog shows as the house being left, or null when nothing is left. */
    static String leaving(Context c, String url, String pin) {
        String current = trimSlashes(url(c));
        if (current.isEmpty()) return null;
        String p = pin == null ? "" : pin.replace(":", "").trim();
        if (p.isEmpty()) p = knownPin(c, url); // as save() does
        return sameHouse(c, url, p) ? null : current;
    }

    /** The server to talk to in the background (notifications), or null. */
    static String savedUrl(Context c) {
        if (!MODE.equals(prefs(c).getString("mode", ""))) return null;
        String u = url(c);
        return u.startsWith("https://") ? trimSlashes(u) : null;
    }

    /** The server URL for this launch, or null for the start screen. */
    static String serverUrl(Context c) {
        return offline != null ? null : savedUrl(c);
    }

    /**
     * One-time clean-up of the removed paths: a phone that used the
     * Tailscale VPN, the embedded tailnet or Funnel goes back to the start
     * screen, and the embedded node's state (keys, logs) is deleted.
     */
    static void migrate(Context c) {
        SharedPreferences p = prefs(c);
        // A household TV build already has an address and its trusted pin.
        // Use that pair on first launch without changing a previously chosen server.
        if (!p.contains("mode") && television(c) && URL.matcher(BuildConfig.DOMAIN_URL).matches()
                && PIN.matcher(BuildConfig.PUBLIC_CERT_SHA256).matches()) {
            p.edit().putString("mode", MODE).putString("url." + MODE, trimSlashes(BuildConfig.DOMAIN_URL))
                    .putString("pin." + MODE, BuildConfig.PUBLIC_CERT_SHA256).apply();
        }
        // Every launch: a pin in use but not saved (the build's default, or
        // the house's own listing) is saved with its address. A household
        // build's pin otherwise lived only in the APK, and updating to the
        // generic release APK (no default) made the home's own certificate
        // look invalid (2026-11-08).
        if (MODE.equals(p.getString("mode", "")) && p.getString("pin." + MODE, "").isEmpty()) {
            String url = trimSlashes(url(c));
            String pin = url.isEmpty() ? "" : pin(c);
            if (!pin.isEmpty()) {
                p.edit().putString("url." + MODE, url).putString("pin." + MODE, pin.toLowerCase(java.util.Locale.ROOT)).apply();
            }
        }
        // Pairing codes (v18): a phone that uses the build's default server
        // keeps it, with its pin, so a later generic APK (no default) still
        // knows the house.
        if (!p.getBoolean("migrated.v18", false)) {
            SharedPreferences.Editor e = p.edit().putBoolean("migrated.v18", true);
            String url = p.getString("url." + MODE, "");
            if (MODE.equals(p.getString("mode", "")) && url.isEmpty() && !BuildConfig.DOMAIN_URL.isEmpty()) {
                e.putString("url." + MODE, trimSlashes(BuildConfig.DOMAIN_URL))
                        .putString("pin." + MODE, BuildConfig.PUBLIC_CERT_SHA256);
            } else if (!url.isEmpty() && p.getString("pin." + MODE, "").isEmpty()
                    && url.equals(trimSlashes(BuildConfig.DOMAIN_URL))) {
                e.putString("pin." + MODE, BuildConfig.PUBLIC_CERT_SHA256);
            }
            e.apply();
        }
        if (p.getBoolean("migrated.v17", false)) return;
        String mode = p.getString("mode", "");
        SharedPreferences.Editor e = p.edit()
                .remove("tailnet.enrolled").remove("tailnet.hostname").remove("lanUrl")
                .remove("url.tailscale").remove("url.funnel")
                .putBoolean("migrated.v17", true);
        if (!mode.isEmpty() && !MODE.equals(mode)) e.putString("mode", "");
        e.apply();
        deleteTree(new File(c.getFilesDir(), "tailnet"));
    }

    private static void deleteTree(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    /**
     * Capacitor's config from the bundled capacitor.config.json with
     * server.url replaced by this launch's choice.
     */
    @SuppressWarnings("deprecation")
    static CapConfig capConfig(Context c) {
        JSONObject json;
        try (InputStream in = c.getAssets().open("capacitor.config.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            json = new JSONObject(out.toString(StandardCharsets.UTF_8.name()));
            JSONObject server = json.optJSONObject("server");
            if (server == null) {
                server = new JSONObject();
                json.put("server", server);
            }
            String url = serverUrl(c);
            if (url != null) server.put("url", url);
            else server.remove("url");
            // Failures are handled natively (MainActivity), not by an error page.
            server.remove("errorPath");
            JSONObject android = json.optJSONObject("android");
            if (android == null) {
                android = new JSONObject();
                json.put("android", android);
            }
            // The JSON constructor cannot tell a debug build: say it here.
            android.put("webContentsDebuggingEnabled", BuildConfig.DEBUG);
            if (television(c)) android.put("appendUserAgent", android.optString("appendUserAgent", "SentinelaApp/1") + " SentinelaTV/1");
        } catch (Exception e) {
            return CapConfig.loadDefault(c);
        }
        return new CapConfig(c.getAssets(), json);
    }
}
