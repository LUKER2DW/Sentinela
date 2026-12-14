package casa.sentinela.app;

import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.text.format.DateUtils;
import android.text.format.Formatter;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;

/** Confirms downloads and shows their progress while the paired page is open. */
final class Downloads {
    private static final String MP4 = "video/mp4";
    private static final String BINARY = "application/octet-stream";
    private static final String FOLDER = "Sentinela";

    private record Request(String url, String name, String mime, String userAgent) {}
    private record Saved(Uri uri, String mime, long bytes) {}
    private record Result(Saved file, int saved, int failed, boolean cancelled, long duration) {}

    private static final class Transfer {
        final Request request;
        final int number;
        volatile long received;
        volatile long total = -1;
        volatile long started;

        Transfer(Request request, int number) {
            this.request = request;
            this.number = number;
        }
    }

    private static final class Batch {
        final long started = SystemClock.elapsedRealtime();
        final int count;
        volatile Transfer current;
        volatile HttpURLConnection connection;
        volatile boolean cancelled;

        Batch(List<Request> requests) {
            count = requests.size();
            current = new Transfer(requests.get(0), 1);
        }

        void cancel() {
            if (cancelled) return;
            cancelled = true;
            HttpURLConnection active = connection;
            if (active != null) new Thread(active::disconnect, "cancel-download").start();
        }
    }

    private final MainActivity activity;
    private final BooleanSupplier locked;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final List<Request> pending = new ArrayList<>();
    private final Runnable tick = this::refresh;
    private AlertDialog confirmation, progress;
    private ProgressBar bar;
    private TextView details;
    private Batch batch;
    private Result result;
    private boolean visible;

    Downloads(MainActivity activity, BooleanSupplier locked) {
        this.activity = activity;
        this.locked = locked;
    }

    void install(WebView web, String server) {
        web.setDownloadListener((url, agent, disposition, mime, length) -> {
            if (AppLinks.sameOrigin(server, url)) {
                enqueue(new Request(url, URLUtil.guessFileName(url, disposition, mime), mime, agent));
            }
        });
    }

    /** The SPA can ask for confirmation before requesting an MP4 from the server. */
    boolean video(String server, String path, String name, String agent) {
        String url = AppLinks.onServer(server, path);
        if (url == null || !AppLinks.sameOrigin(server, activity.getBridge().getWebView().getUrl())) return false;
        return enqueue(new Request(url, name, MP4, agent));
    }

    void resume() {
        visible = true;
        showProgress();
    }

    void pause() {
        visible = false;
        if (confirmation != null) confirmation.dismiss();
        closeProgress();
    }

    void destroy() {
        pause();
        if (batch != null) batch.cancel();
        batch = null;
    }

    private String string(int id, Object... args) {
        return activity.getString(id, args);
    }

    private boolean enqueue(Request request) {
        if (!visible || locked.getAsBoolean() || batch != null || pending.size() >= 50) return false;
        pending.add(request);
        int count = pending.size();
        int shown = Math.min(count, 5);
        int destination = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                ? R.string.download_confirm_text : R.string.download_confirm_private;
        StringBuilder message = new StringBuilder(string(destination));
        for (int i = 0; i < shown; i++) message.append("\n\n• ").append(pending.get(i).name());
        if (count > shown) message.append('\n').append(string(R.string.download_more, count - shown));
        String title = activity.getResources().getQuantityString(R.plurals.download_confirm_title, count, count);
        if (confirmation != null) {
            confirmation.setTitle(title);
            confirmation.setMessage(message);
        } else {
            confirmation = new AlertDialog.Builder(activity)
                    .setTitle(title)
                    .setMessage(message)
                    .setNegativeButton(R.string.cancel, null)
                    .setPositiveButton(R.string.download_save, (d, w) -> start(new ArrayList<>(pending)))
                    .setOnDismissListener(d -> {
                        pending.clear();
                        confirmation = null;
                    }).show();
        }
        return true;
    }

    private void start(List<Request> requests) {
        if (locked.getAsBoolean() || requests.isEmpty()) return;
        Session.Bound session = Session.web(activity, activity.getBridge().getServerUrl());
        if (session == null) {
            Toast.makeText(activity, R.string.download_start_failed, Toast.LENGTH_LONG).show();
            return;
        }
        Batch work = new Batch(requests);
        batch = work;
        showProgress();
        new Thread(() -> {
            int saved = 0, failed = 0;
            Saved file = null;
            for (int i = 0; i < requests.size() && !work.cancelled; i++) {
                Transfer transfer = new Transfer(requests.get(i), i + 1);
                work.current = transfer;
                try {
                    file = transfer(session, work, transfer);
                    saved++;
                } catch (Exception e) {
                    if (!work.cancelled) failed++;
                }
            }
            Result done = new Result(file, saved, failed, work.cancelled, SystemClock.elapsedRealtime() - work.started);
            ui.post(() -> {
                if (batch != work) return;
                closeProgress();
                batch = null;
                result = done;
                showProgress();
            });
        }, "download").start();
    }

    private Saved transfer(Session.Bound session, Batch work, Transfer transfer) throws Exception {
        Request req = transfer.request;
        HttpURLConnection c = session.openUrl(req.url());
        work.connection = c;
        try {
            if (work.cancelled) throw new IOException("cancelled");
            c.setConnectTimeout(10_000);
            c.setReadTimeout(120_000); // includes time for the server to prepare the MP4
            if (req.userAgent() != null) c.setRequestProperty("User-Agent", req.userAgent());
            c.setRequestProperty("Accept-Encoding", "identity");
            if (c.getResponseCode() != HttpURLConnection.HTTP_OK) throw new IOException("download request failed");
            String mime = c.getContentType();
            if (mime != null) mime = mime.split(";", 2)[0].trim();
            if (MP4.equals(req.mime()) && !MP4.equalsIgnoreCase(mime)) throw new IOException("expected an MP4");
            if (mime == null || mime.isEmpty()) mime = req.mime() == null ? BINARY : req.mime();
            if (work.cancelled) throw new IOException("cancelled");
            transfer.total = c.getContentLengthLong();
            transfer.started = SystemClock.elapsedRealtime();
            String disposition = c.getHeaderField("Content-Disposition");
            String name = disposition == null ? req.name() : URLUtil.guessFileName(req.url(), disposition, mime);
            name = name.replaceAll("[\\p{Cntrl}/\\\\]", "_").trim();
            if (name.isEmpty() || name.equals(".") || name.equals("..")) throw new IOException("invalid file name");
            try (InputStream in = c.getInputStream()) {
                return save(name, mime, in, work, transfer);
            }
        } finally {
            work.connection = null;
            c.disconnect();
        }
    }

    private Saved save(String name, String mime, InputStream in, Batch work, Transfer transfer) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            var resolver = activity.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new IOException("no downloads entry");
            boolean saved = false;
            try {
                try (OutputStream out = resolver.openOutputStream(item)) {
                    if (out == null) throw new IOException("cannot write download");
                    copy(in, out, work, transfer, mime);
                }
                if (work.cancelled) throw new IOException("cancelled");
                ContentValues complete = new ContentValues();
                complete.put(MediaStore.Downloads.IS_PENDING, 0);
                if (resolver.update(item, complete, null, null) != 1) throw new IOException("cannot publish download");
                saved = true;
                return new Saved(item, mime, transfer.received);
            } finally {
                if (!saved) resolver.delete(item, null, null);
            }
        }

        File dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) throw new IOException("download storage unavailable");
        dir = new File(dir, FOLDER);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("cannot create download folder");
        File part = File.createTempFile("download-", ".part", dir);
        try {
            try (OutputStream out = new FileOutputStream(part)) {
                copy(in, out, work, transfer, mime);
            }
            if (work.cancelled) throw new IOException("cancelled");
            File file = new File(dir, name);
            int ext = name.lastIndexOf('.');
            String base = ext > 0 ? name.substring(0, ext) : name;
            String suffix = ext > 0 ? name.substring(ext) : "";
            for (int n = 1; file.exists(); n++) file = new File(dir, base + " (" + n + ")" + suffix);
            Uri item = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
            if (!part.renameTo(file)) throw new IOException("cannot publish download");
            return new Saved(item, mime, transfer.received);
        } finally {
            part.delete();
        }
    }

    private static void copy(InputStream in, OutputStream out, Batch work, Transfer transfer, String mime) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        while (!work.cancelled) {
            int n = in.read(buffer);
            if (n < 0) break;
            out.write(buffer, 0, n);
            transfer.received += n;
        }
        if (work.cancelled || (transfer.total >= 0 && transfer.received != transfer.total)
                || (MP4.equalsIgnoreCase(mime) && transfer.received == 0)) {
            throw new IOException("incomplete download");
        }
    }

    void showProgress() {
        if (!visible || locked.getAsBoolean() || progress != null || activity.isFinishing()) return;
        if (batch == null) {
            if (result != null) showResult();
            return;
        }
        int pad = Math.round(24 * activity.getResources().getDisplayMetrics().density);
        LinearLayout view = new LinearLayout(activity);
        view.setOrientation(LinearLayout.VERTICAL);
        view.setPaddingRelative(pad, pad, pad, 0);
        bar = new ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setContentDescription(string(R.string.download_progress));
        details = new TextView(activity);
        details.setPadding(0, pad / 2, 0, 0);
        view.addView(bar);
        view.addView(details);
        progress = new AlertDialog.Builder(activity)
                .setTitle(R.string.download_progress)
                .setView(view)
                .setNegativeButton(R.string.cancel, null)
                .setCancelable(false)
                .show();
        progress.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener(v -> {
            batch.cancel();
            ui.removeCallbacks(tick);
            refresh();
        });
        refresh();
    }

    private void refresh() {
        if (progress == null || batch == null) return;
        Transfer current = batch.current;
        long now = SystemClock.elapsedRealtime(), total = current.total, received = current.received;
        boolean known = total > 0;
        int percent = known ? Math.min(100, (int) (100.0 * received / total)) : 0;
        bar.setIndeterminate(!known);
        if (known) bar.setProgress(percent);
        StringBuilder text = new StringBuilder(current.request.name());
        if (batch.count > 1) text.append('\n').append(string(R.string.download_item, current.number, batch.count));
        text.append("\n\n");
        if (batch.cancelled) {
            text.append(string(R.string.download_cancelling));
            progress.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
        } else if (current.started == 0) {
            text.append(string(R.string.download_waiting));
        } else {
            text.append(known ? string(R.string.download_size, size(received), size(total), percent) : size(received));
            long elapsed = now - current.started;
            if (received > 0 && elapsed >= 1_000) {
                double rate = received * 1_000.0 / elapsed;
                text.append('\n').append(string(R.string.download_speed, size((long) rate)));
                if (known && received < total) {
                    text.append('\n').append(string(R.string.download_remaining, DateUtils.formatElapsedTime((long) Math.ceil((total - received) / rate))));
                }
            }
        }
        text.append('\n').append(string(R.string.download_elapsed, DateUtils.formatElapsedTime((now - batch.started) / 1_000)));
        details.setText(text);
        ui.postDelayed(tick, 1_000);
    }

    private String size(long bytes) { return Formatter.formatShortFileSize(activity, bytes); }

    private void showResult() {
        Result done = result;
        Saved file = done.file();
        String message = string(R.string.download_result, done.saved(), done.failed());
        if (done.cancelled()) message += "\n" + string(R.string.download_cancelled);
        if (done.saved() > 0) {
            message += "\n" + string(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? R.string.download_saved : R.string.download_saved_private);
        }
        if (file != null && done.saved() == 1) message += "\n" + size(file.bytes());
        message += "\n" + string(R.string.download_elapsed, DateUtils.formatElapsedTime(done.duration() / 1_000));
        var builder = new AlertDialog.Builder(activity)
                .setTitle(R.string.download_result_title)
                .setMessage(message)
                .setNegativeButton(android.R.string.ok, (d, w) -> result = null)
                .setOnCancelListener(d -> result = null);
        if (file != null && done.saved() == 1) {
            builder.setPositiveButton(R.string.download_open, (d, w) -> {
                result = null;
                if (!locked.getAsBoolean()) open(file);
            });
        }
        progress = builder.show();
        progress.setOnDismissListener(d -> progress = null);
    }

    private void closeProgress() {
        ui.removeCallbacks(tick);
        if (progress != null) {
            progress.setOnDismissListener(null);
            progress.dismiss();
            progress = null;
        }
    }

    private void open(Saved file) {
        Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(file.uri(), file.mime())
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            activity.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            Toast.makeText(activity, R.string.download_no_viewer, Toast.LENGTH_LONG).show();
        }
    }
}
