package com.teledrive.cloud;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.MediaStore;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

public class DownloadForegroundService extends Service {
    public static final String CHANNEL_DL_PROGRESS = "teledrive_downloads";
    public static final String CHANNEL_DL_ALERTS = "teledrive_downloads_done";
    public static final String GROUP_DOWNLOADS = "com.teledrive.cloud.GROUP_DOWNLOADS";

    public static final String ACTION_START_DOWNLOAD = "com.teledrive.cloud.START_DOWNLOAD";
    public static final String ACTION_PAUSE_DOWNLOAD = "com.teledrive.cloud.PAUSE_DOWNLOAD";
    public static final String ACTION_RESUME_DOWNLOAD = "com.teledrive.cloud.RESUME_DOWNLOAD";
    public static final String ACTION_CANCEL_DOWNLOAD = "com.teledrive.cloud.CANCEL_DOWNLOAD";

    private static final int NOTIF_ID_SUMMARY = 1002;
    private static final ConcurrentHashMap<String, DownloadJobInfo> activeJobs = new ConcurrentHashMap<>();
    private static final Set<String> pausedJobIds = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    private static final Set<String> cancelledJobIds = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    private static final AtomicInteger jobIdSeq = new AtomicInteger(0);
    private static final AtomicInteger notifIdSeq = new AtomicInteger(5000);
    private static final AtomicInteger alertIdSeq = new AtomicInteger(6000);
    private static volatile DownloadForegroundService activeInstance;

    private NotificationManager notifManager;
    private PowerManager.WakeLock wakeLock;
    private ExecutorService executor;

    private final Object schedulerLock = new Object();
    private final Set<String> activeSlotJobIds = new HashSet<>();
    private final ArrayDeque<DownloadJobInfo> pendingDownloadQueue = new ArrayDeque<>();
    private final Map<String, DownloadJobInfo> pausedQueuedJobs = new HashMap<>();
    private final ArrayDeque<String> resumeWaitQueue = new ArrayDeque<>();

    private static class DownloadJobInfo {
        String jobId;
        int notifId;
        String url;
        String fileName;
        String mimeType;
        String cookies;
        long totalBytes = -1;
        long downloadedBytes = 0;
        int progress = 0;
    }

    private static class PausedDownloadException extends Exception {
    }

    private static class CancelledDownloadException extends Exception {
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        notifManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        executor = Executors.newCachedThreadPool();
        createNotificationChannels();
    }

    public static void onConcurrencyLimitChanged() {
        DownloadForegroundService svc = activeInstance;
        if (svc == null) return;
        synchronized (svc.schedulerLock) {
            svc.dispatchPendingDownloads();
            svc.schedulerLock.notifyAll();
        }
    }

    private void dispatchPendingDownloads() {
        int limit = TransferPrefs.getMaxDownloads(this);

        while (activeSlotJobIds.size() < limit && !resumeWaitQueue.isEmpty()) {
            String waitingId = resumeWaitQueue.pollFirst();
            if (waitingId == null) continue;
            if (cancelledJobIds.contains(waitingId) || pausedJobIds.contains(waitingId)) {
                continue;
            }
            if (!activeJobs.containsKey(waitingId)) {
                continue;
            }
            activeSlotJobIds.add(waitingId);
            schedulerLock.notifyAll();
        }

        while (activeSlotJobIds.size() < limit && !pendingDownloadQueue.isEmpty()) {
            final DownloadJobInfo job = pendingDownloadQueue.pollFirst();
            if (job == null) continue;
            if (cancelledJobIds.contains(job.jobId)) {
                activeJobs.remove(job.jobId);
                cancelledJobIds.remove(job.jobId);
                continue;
            }
            if (pausedJobIds.contains(job.jobId)) {
                pausedQueuedJobs.put(job.jobId, job);
                continue;
            }
            activeSlotJobIds.add(job.jobId);
            executor.submit(() -> runDownloadJob(job));
        }
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel progressChannel = new NotificationChannel(
                    CHANNEL_DL_PROGRESS,
                    "Cloud Downloads (Progress)",
                    NotificationManager.IMPORTANCE_LOW
            );
            progressChannel.setDescription("Ongoing file downloads from TeleDrive Cloud");
            progressChannel.setShowBadge(false);
            notifManager.createNotificationChannel(progressChannel);

            NotificationChannel alertChannel = new NotificationChannel(
                    CHANNEL_DL_ALERTS,
                    "Cloud Downloads (Completed)",
                    NotificationManager.IMPORTANCE_DEFAULT
            );
            alertChannel.setDescription("Notifications when downloads finish or fail");
            notifManager.createNotificationChannel(alertChannel);
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TeleDrive::DownloadWakeLock");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) {
                wakeLock.acquire(2 * 60 * 60 * 1000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private PendingIntent createOpenDownloadsAppIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(this, 200, intent, flags);
    }

    private PendingIntent createServiceActionIntent(String action, String jobId, int requestCode) {
        Intent intent = new Intent(this, DownloadForegroundService.class);
        intent.setAction(action);
        intent.putExtra("jobId", jobId);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private void startForegroundCompat(Notification notif) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID_SUMMARY, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID_SUMMARY, notif);
        }
    }

    private Notification buildSummaryNotification(int count) {
        String text = count <= 1
                ? "Downloading 1 file from TeleDrive Cloud"
                : "Downloading " + count + " files from TeleDrive Cloud";
        return new NotificationCompat.Builder(this, CHANNEL_DL_PROGRESS)
                .setContentTitle("TeleDrive Cloud Downloads")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP_DOWNLOADS)
                .setGroupSummary(true)
                .setContentIntent(createOpenDownloadsAppIntent())
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private Notification buildJobNotification(DownloadJobInfo job, String text, boolean paused, boolean indeterminate) {
        String displayText = paused ? ("Paused • " + text) : text;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_DL_PROGRESS)
                .setContentTitle(job.fileName)
                .setContentText(displayText)
                .setSmallIcon(paused ? android.R.drawable.ic_media_pause : android.R.drawable.stat_sys_download)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP_DOWNLOADS)
                .setContentIntent(createOpenDownloadsAppIntent())
                .setProgress(100, Math.max(0, Math.min(100, job.progress)), indeterminate && !paused)
                .setPriority(NotificationCompat.PRIORITY_LOW);

        if (paused) {
            builder.addAction(
                    android.R.drawable.ic_media_play,
                    "Resume",
                    createServiceActionIntent(ACTION_RESUME_DOWNLOAD, job.jobId, job.notifId * 10 + 1)
            );
        } else {
            builder.addAction(
                    android.R.drawable.ic_media_pause,
                    "Pause",
                    createServiceActionIntent(ACTION_PAUSE_DOWNLOAD, job.jobId, job.notifId * 10 + 2)
            );
        }
        builder.addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "Cancel",
                createServiceActionIntent(ACTION_CANCEL_DOWNLOAD, job.jobId, job.notifId * 10 + 3)
        );
        return builder.build();
    }

    private void syncForegroundState(boolean startIfNeeded) {
        int count = activeJobs.size();
        if (count <= 0) {
            releaseWakeLock();
            stopForeground(true);
            stopSelf();
            return;
        }
        Notification summary = buildSummaryNotification(count);
        if (startIfNeeded) {
            acquireWakeLock();
            startForegroundCompat(summary);
        } else {
            notifManager.notify(NOTIF_ID_SUMMARY, summary);
        }
    }

    private void postAlertNotification(String title, String text) {
        Notification n = new NotificationCompat.Builder(this, CHANNEL_DL_ALERTS)
                .setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setAutoCancel(true)
                .setContentIntent(createOpenDownloadsAppIntent())
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build();
        notifManager.notify(alertIdSeq.incrementAndGet(), n);
    }

    private static String sanitizeFileName(String raw) {
        String s = raw != null ? raw.trim() : "download.bin";
        s = s.replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_");
        if (s.isEmpty() || ".".equals(s) || "..".equals(s)) {
            s = "download.bin";
        }
        return s;
    }

    private static String formatStatus(long done, long total, long speedBps) {
        double doneMb = done / (1024.0 * 1024.0);
        double speedMb = speedBps / (1024.0 * 1024.0);
        if (total > 0) {
            int pct = Math.min(100, (int) ((done * 100L) / total));
            double totalMb = total / (1024.0 * 1024.0);
            return String.format(Locale.US, "%d%% • %.1f / %.1f MB (%.1f MB/s)", pct, doneMb, totalMb, speedMb);
        }
        return String.format(Locale.US, "%.1f MB downloaded (%.1f MB/s)", doneMb, speedMb);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_START_DOWNLOAD.equals(action)) {
            String url = intent.getStringExtra("url");
            String fileName = sanitizeFileName(intent.getStringExtra("fileName"));
            String mimeType = intent.getStringExtra("mimeType");
            String cookies = intent.getStringExtra("cookies");
            if (url == null || url.isEmpty()) {
                syncForegroundState(false);
                return START_NOT_STICKY;
            }
            if (mimeType == null || mimeType.isEmpty()) {
                mimeType = "application/octet-stream";
            }

            DownloadJobInfo job = new DownloadJobInfo();
            job.jobId = "dl_" + System.currentTimeMillis() + "_" + jobIdSeq.incrementAndGet();
            job.notifId = notifIdSeq.incrementAndGet();
            job.url = url;
            job.fileName = fileName;
            job.mimeType = mimeType;
            job.cookies = cookies != null ? cookies : "";

            activeJobs.put(job.jobId, job);
            notifManager.notify(job.notifId, buildJobNotification(job, "Queued for download...", false, true));
            syncForegroundState(true);

            synchronized (schedulerLock) {
                pendingDownloadQueue.addLast(job);
                dispatchPendingDownloads();
            }
        } else if (ACTION_PAUSE_DOWNLOAD.equals(action)) {
            String jobId = intent.getStringExtra("jobId");
            if (jobId != null && !jobId.isEmpty()) {
                pausedJobIds.add(jobId);
                DownloadJobInfo job = activeJobs.get(jobId);
                if (job != null) {
                    notifManager.notify(
                            job.notifId,
                            buildJobNotification(job, formatStatus(job.downloadedBytes, job.totalBytes, 0), true, false)
                    );
                }
                synchronized (schedulerLock) {
                    activeSlotJobIds.remove(jobId);
                    resumeWaitQueue.remove(jobId);
                    Iterator<DownloadJobInfo> it = pendingDownloadQueue.iterator();
                    while (it.hasNext()) {
                        DownloadJobInfo qj = it.next();
                        if (qj.jobId.equals(jobId)) {
                            it.remove();
                            pausedQueuedJobs.put(jobId, qj);
                            break;
                        }
                    }
                    dispatchPendingDownloads();
                    schedulerLock.notifyAll();
                }
            }
        } else if (ACTION_RESUME_DOWNLOAD.equals(action)) {
            String jobId = intent.getStringExtra("jobId");
            if (jobId != null && !jobId.isEmpty()) {
                pausedJobIds.remove(jobId);
                DownloadJobInfo job = activeJobs.get(jobId);
                if (job != null) {
                    notifManager.notify(
                            job.notifId,
                            buildJobNotification(job, "Queued (resuming)...", false, job.totalBytes <= 0)
                    );
                }
                synchronized (schedulerLock) {
                    DownloadJobInfo pausedJob = pausedQueuedJobs.remove(jobId);
                    if (pausedJob != null) {
                        pendingDownloadQueue.addFirst(pausedJob);
                    }
                    dispatchPendingDownloads();
                    schedulerLock.notifyAll();
                }
            }
        } else if (ACTION_CANCEL_DOWNLOAD.equals(action)) {
            String jobId = intent.getStringExtra("jobId");
            Set<String> targets = (jobId != null && !jobId.isEmpty())
                    ? Collections.singleton(jobId)
                    : new HashSet<>(activeJobs.keySet());
            for (String tid : targets) {
                pausedJobIds.remove(tid);
                cancelledJobIds.add(tid);
                DownloadJobInfo job = activeJobs.get(tid);
                if (job != null) {
                    notifManager.cancel(job.notifId);
                }
            }
            synchronized (schedulerLock) {
                for (String tid : targets) {
                    activeSlotJobIds.remove(tid);
                    resumeWaitQueue.remove(tid);
                    boolean removedQueuedOnly = pausedQueuedJobs.remove(tid) != null;
                    if (!removedQueuedOnly) {
                        Iterator<DownloadJobInfo> it = pendingDownloadQueue.iterator();
                        while (it.hasNext()) {
                            if (it.next().jobId.equals(tid)) {
                                it.remove();
                                removedQueuedOnly = true;
                                break;
                            }
                        }
                    }
                    if (removedQueuedOnly) {
                        activeJobs.remove(tid);
                        cancelledJobIds.remove(tid);
                    }
                }
                dispatchPendingDownloads();
                schedulerLock.notifyAll();
            }
            syncForegroundState(false);
        }

        return START_NOT_STICKY;
    }

    private void runDownloadJob(DownloadJobInfo job) {
        File cacheDir = new File(getCacheDir(), "downloads");
        if (!cacheDir.exists()) {
            cacheDir.mkdirs();
        }
        File partFile = new File(cacheDir, job.jobId + ".part");

        try {
            while (true) {
                if (cancelledJobIds.contains(job.jobId)) {
                    throw new CancelledDownloadException();
                }
                if (pausedJobIds.contains(job.jobId)) {
                    synchronized (schedulerLock) {
                        if (activeSlotJobIds.remove(job.jobId)) {
                            dispatchPendingDownloads();
                        }
                        resumeWaitQueue.remove(job.jobId);
                        schedulerLock.notifyAll();
                    }
                    notifManager.notify(
                            job.notifId,
                            buildJobNotification(job, formatStatus(job.downloadedBytes, job.totalBytes, 0), true, false)
                    );
                    synchronized (schedulerLock) {
                        while (pausedJobIds.contains(job.jobId) && !cancelledJobIds.contains(job.jobId)) {
                            try {
                                schedulerLock.wait(1000L);
                            } catch (InterruptedException ie) {
                                Thread.currentThread().interrupt();
                                throw new CancelledDownloadException();
                            }
                        }
                    }
                    continue;
                }

                boolean hasSlot;
                synchronized (schedulerLock) {
                    if (activeSlotJobIds.contains(job.jobId)) {
                        hasSlot = true;
                    } else if (activeSlotJobIds.size() < TransferPrefs.getMaxDownloads(this)) {
                        activeSlotJobIds.add(job.jobId);
                        hasSlot = true;
                    } else {
                        if (!resumeWaitQueue.contains(job.jobId)) {
                            resumeWaitQueue.addLast(job.jobId);
                        }
                        hasSlot = false;
                    }
                }
                if (!hasSlot) {
                    notifManager.notify(
                            job.notifId,
                            buildJobNotification(job, "Queued (waiting for slot)...", false, true)
                    );
                    synchronized (schedulerLock) {
                        while (!activeSlotJobIds.contains(job.jobId)
                                && !pausedJobIds.contains(job.jobId)
                                && !cancelledJobIds.contains(job.jobId)) {
                            try {
                                schedulerLock.wait(1000L);
                            } catch (InterruptedException ie) {
                                Thread.currentThread().interrupt();
                                throw new CancelledDownloadException();
                            }
                        }
                    }
                    continue;
                }

                try {
                    boolean finished = streamSegmentToPart(job, partFile);
                    if (finished) {
                        break;
                    }
                } catch (PausedDownloadException pde) {
                    // Loop back to release slot and wait in paused state
                }
            }

            if (cancelledJobIds.contains(job.jobId)) {
                throw new CancelledDownloadException();
            }

            savePartToDownloads(partFile, job.fileName, job.mimeType);
            notifManager.cancel(job.notifId);
            postAlertNotification("Download Complete ✓", job.fileName + " saved to Downloads");
        } catch (CancelledDownloadException ce) {
            notifManager.cancel(job.notifId);
        } catch (Exception e) {
            notifManager.cancel(job.notifId);
            postAlertNotification("Download Failed", job.fileName + ": " + (e.getMessage() != null ? e.getMessage() : "Error"));
        } finally {
            if (partFile.exists()) {
                partFile.delete();
            }
            activeJobs.remove(job.jobId);
            pausedJobIds.remove(job.jobId);
            cancelledJobIds.remove(job.jobId);
            synchronized (schedulerLock) {
                activeSlotJobIds.remove(job.jobId);
                resumeWaitQueue.remove(job.jobId);
                dispatchPendingDownloads();
                schedulerLock.notifyAll();
            }
            syncForegroundState(false);
        }
    }

    private boolean streamSegmentToPart(DownloadJobInfo job, File partFile) throws Exception {
        long existingBytes = partFile.exists() ? partFile.length() : 0L;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(job.url).openConnection();
            conn.setRequestMethod("GET");
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(30000);
            conn.setReadTimeout(120000);
            if (job.cookies != null && !job.cookies.isEmpty()) {
                conn.setRequestProperty("Cookie", job.cookies);
            }
            if (existingBytes > 0) {
                conn.setRequestProperty("Range", "bytes=" + existingBytes + "-");
            }

            int code = conn.getResponseCode();
            if (code == 416 && existingBytes > 0 && job.totalBytes > 0 && existingBytes >= job.totalBytes) {
                return true;
            }
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code);
            }

            boolean append = (code == 206 && existingBytes > 0);
            if (!append && existingBytes > 0) {
                existingBytes = 0L;
            }

            long contentLen = -1L;
            try {
                String clHeader = conn.getHeaderField("Content-Length");
                if (clHeader != null && !clHeader.isEmpty()) {
                    contentLen = Long.parseLong(clHeader.trim());
                }
            } catch (Exception ignored) {
            }

            if (contentLen > 0) {
                job.totalBytes = append ? (existingBytes + contentLen) : contentLen;
            }
            job.downloadedBytes = existingBytes;

            byte[] buffer = new byte[64 * 1024];
            long segmentStartMs = System.currentTimeMillis();
            long segmentBytes = 0L;
            long lastNotifMs = 0L;

            try (InputStream is = conn.getInputStream();
                 FileOutputStream fos = new FileOutputStream(partFile, append)) {
                int read;
                while ((read = is.read(buffer)) != -1) {
                    if (cancelledJobIds.contains(job.jobId)) {
                        throw new CancelledDownloadException();
                    }
                    if (pausedJobIds.contains(job.jobId)) {
                        fos.flush();
                        throw new PausedDownloadException();
                    }
                    fos.write(buffer, 0, read);
                    job.downloadedBytes += read;
                    segmentBytes += read;

                    long now = System.currentTimeMillis();
                    if (now - lastNotifMs > 600L) {
                        lastNotifMs = now;
                        double sec = Math.max(0.25, (now - segmentStartMs) / 1000.0);
                        long speedBps = (long) (segmentBytes / sec);
                        job.progress = job.totalBytes > 0
                                ? Math.min(99, (int) ((job.downloadedBytes * 100L) / job.totalBytes))
                                : 0;
                        notifManager.notify(
                                job.notifId,
                                buildJobNotification(
                                        job,
                                        formatStatus(job.downloadedBytes, job.totalBytes, speedBps),
                                        false,
                                        job.totalBytes <= 0
                                )
                        );
                    }
                }
                fos.flush();
            }

            job.progress = 100;
            return true;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private void savePartToDownloads(File partFile, String fileName, String mimeType) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            Uri itemUri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (itemUri == null) {
                throw new Exception("Unable to create file in Downloads");
            }
            try (InputStream in = new FileInputStream(partFile);
                 OutputStream out = cr.openOutputStream(itemUri)) {
                if (out == null) throw new Exception("Unable to write to Downloads");
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            cr.update(itemUri, values, null, null);
        } else {
            File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
            if (!downloadsDir.exists()) {
                downloadsDir.mkdirs();
            }
            File outFile = uniqueFileInDir(downloadsDir, fileName);
            try (InputStream in = new FileInputStream(partFile);
                 OutputStream out = new FileOutputStream(outFile)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) != -1) {
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            MediaScannerConnection.scanFile(
                    this,
                    new String[]{outFile.getAbsolutePath()},
                    new String[]{mimeType},
                    null
            );
        }
    }

    private File uniqueFileInDir(File dir, String fileName) {
        File candidate = new File(dir, fileName);
        if (!candidate.exists()) return candidate;
        int dot = fileName.lastIndexOf('.');
        String stem = dot > 0 ? fileName.substring(0, dot) : fileName;
        String ext = dot > 0 ? fileName.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            File next = new File(dir, stem + " (" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, stem + "_" + System.currentTimeMillis() + ext);
    }

    @Override
    public void onDestroy() {
        activeInstance = null;
        synchronized (schedulerLock) {
            schedulerLock.notifyAll();
        }
        releaseWakeLock();
        if (executor != null) executor.shutdownNow();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
