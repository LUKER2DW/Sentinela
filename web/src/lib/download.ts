type DownloadBridge = {
  isNativePlatform?: () => boolean;
  isPluginAvailable?: (name: string) => boolean;
  nativePromise?: (plugin: string, method: string, options: object) => Promise<void>;
};

/** Let the Android app confirm the download before the server prepares the file. */
export function nativeVideoDownload(path: string, name: string): Promise<void> | undefined {
  const cap = (window as Window & { Capacitor?: DownloadBridge }).Capacitor;
  const plugin = "SentinelaDownload";
  if (cap?.isNativePlatform?.() && cap.isPluginAvailable?.(plugin)) {
    return cap.nativePromise?.(plugin, "video", { path, name });
  }
}
