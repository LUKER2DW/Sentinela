package casa.sentinela.app;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Starts the same native confirmation used for WebView downloads. */
@CapacitorPlugin(name = "SentinelaDownload")
public class DownloadPlugin extends Plugin {
    @PluginMethod
    public void video(PluginCall call) {
        String path = call.getString("path", "");
        String name = call.getString("name", "");
        if (path == null || !path.matches("/api/cameras/[^/?]+/(export|timelapse)\\?.+")
                || name == null || name.isEmpty() || name.length() > 255) {
            call.reject("invalid video download");
            return;
        }
        getBridge().executeOnMainThread(() -> {
            if (getActivity() instanceof MainActivity activity && activity.requestVideoDownload(path, name)) {
                call.resolve();
            } else {
                call.reject("download unavailable");
            }
        });
    }
}
