package com.teledrive.cloud;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.OpenableColumns;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

public class UploadForegroundService extends Service {
    public static final String CHANNEL_PROGRESS = "teledrive_uploads";
    public static final String CHANNEL_ALERTS = "teledrive_uploads_done";
    public static final String ACTION_BROADCAST_DONE = "com.teledrive.cloud.UPLOAD_DONE";
    public static final String ACTION_BROADCAST_PROGRESS = "com.teledrive.cloud.UPLOAD_PROGRESS";
    public static final String ACTION_BROADCAST_CONTROL = "com.teledrive.cloud.UPLOAD_CONTROL";

    public static final String ACTION_WEB_START = "com.teledrive.cloud.WEB_START";
    public static final String ACTION_WEB_UPDATE = "com.teledrive.cloud.WEB_UPDATE";
    public static final String ACTION_WEB_FINISH = "com.teledrive.cloud.WEB_FINISH";
    public static final String ACTION_NATIVE_UPLOAD = "com.teledrive.cloud.NATIVE_UPLOAD";
    public static final String ACTION_PAUSE_UPLOAD = "com.teledrive.cloud.PAUSE_UPLOAD";
    public static final String ACTION_RESUME_UPLOAD = "com.teledrive.cloud.RESUME_UPLOAD";
    public static final String ACTION_CANCEL_UPLOAD = "com.teledrive.cloud.CANCEL_UPLOAD";

    private static final int NOTIF_ID_ONGOING = 1001;
    private static final int CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB aligned to Telegram MTProto

    private static final ConcurrentHashMap<String, JSONObject> activeNativeJobs = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Long> recentUriUploads = new ConcurrentHashMap<>();
    private static final long SHARE_DEDUP_WINDOW_MS = 15000L;
    private static final Set<String> cancelledJobIds = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    private static final Object pauseLock = new Object();
    private static final AtomicInteger jobIdSeq = new AtomicInteger(0);
    private static volatile boolean isPaused = false;
    private static volatile boolean isCancelled = false;
    private static volatile String activeMode = "none";
    private static volatile String lastWebTitle = "Uploading to TeleDrive Cloud";
    private static volatile String lastWebText = "Preparing upload...";
    private static volatile int lastWebProgress = 0;

    private NotificationManager notifManager;
    private PowerManager.WakeLock wakeLock;
    private ExecutorService executor;
    private final AtomicInteger pendingNativeJobs = new AtomicInteger(0);
    private final AtomicInteger alertIdSeq = new AtomicInteger(2000);

    public static JSONArray getActiveJobsJson() {
        JSONArray arr = new JSONArray();
        for (JSONObject job : activeNativeJobs.values()) {
            arr.put(job);
        }
        return arr;
    }

    public static boolean isCurrentlyPaused() {
        return isPaused;
    }

    private static class CancelledUploadException extends Exception {
    }

    @Override
    public void onCreate() {
        super.onCreate();
        notifManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        executor = Executors.newSingleThreadExecutor();
        createNotificationChannels();
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel progressChannel = new NotificationChannel(
                    CHANNEL_PROGRESS,
                    "Cloud Uploads (Progress)",
                    NotificationManager.IMPORTANCE_LOW
            );
            progressChannel.setDescription("Ongoing file uploads to TeleDrive Cloud");
            progressChannel.setShowBadge(false);
            notifManager.createNotificationChannel(progressChannel);

            NotificationChannel alertChannel = new NotificationChannel(
                    CHANNEL_ALERTS,
                    "Cloud Uploads (Completed)",
                    NotificationManager.IMPORTANCE_DEFAULT
            );
            alertChannel.setDescription("Notifications when uploads finish or fail");
            notifManager.createNotificationChannel(alertChannel);
        }
    }

    private PendingIntent createOpenAppIntent() {
        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(this, 0, intent, flags);
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TeleDrive::UploadWakeLock");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) {
                wakeLock.acquire(3 * 60 * 60 * 1000L);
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

    private void startForegroundCompat(Notification notif) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID_ONGOING, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID_ONGOING, notif);
        }
    }

    private PendingIntent createServiceActionIntent(String action, int requestCode) {
        Intent intent = new Intent(this, UploadForegroundService.class);
        intent.setAction(action);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private Notification buildProgressNotification(String title, String text, int progress, boolean indeterminate, boolean paused) {
        String displayText = paused ? ("Paused • " + (text != null ? text : "")) : text;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_PROGRESS)
                .setContentTitle(title)
                .setContentText(displayText)
                .setSmallIcon(paused ? android.R.drawable.ic_media_pause : android.R.drawable.stat_sys_upload)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setContentIntent(createOpenAppIntent())
                .setProgress(100, Math.max(0, Math.min(100, progress)), indeterminate && !paused)
                .setPriority(NotificationCompat.PRIORITY_LOW);

        if (paused) {
            builder.addAction(
                    android.R.drawable.ic_media_play,
                    "Resume",
                    createServiceActionIntent(ACTION_RESUME_UPLOAD, 101)
            );
        } else {
            builder.addAction(
                    android.R.drawable.ic_media_pause,
                    "Pause",
                    createServiceActionIntent(ACTION_PAUSE_UPLOAD, 102)
            );
        }
        builder.addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "Cancel",
                createServiceActionIntent(ACTION_CANCEL_UPLOAD, 103)
        );
        return builder.build();
    }

    private void broadcastProgress(JSONObject jobJson) {
        try {
            Intent intent = new Intent(ACTION_BROADCAST_PROGRESS);
            intent.setPackage(getPackageName());
            if (jobJson != null) {
                intent.putExtra("job", jobJson.toString());
            }
            intent.putExtra("jobs", getActiveJobsJson().toString());
            sendBroadcast(intent);
        } catch (Exception ignored) {
        }
    }

    private void broadcastWebControl(String command) {
        try {
            Intent intent = new Intent(ACTION_BROADCAST_CONTROL);
            intent.setPackage(getPackageName());
            intent.putExtra("command", command);
            sendBroadcast(intent);
        } catch (Exception ignored) {
        }
    }

    private JSONObject updateNativeJobState(
            String jobId,
            String name,
            long size,
            long uploadedBytes,
            int progress,
            long speedBps,
            String status,
            String folderId,
            String errorMsg
    ) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("localId", jobId);
            obj.put("name", name);
            obj.put("size", Math.max(0L, size));
            obj.put("uploadedBytes", Math.max(0L, uploadedBytes));
            obj.put("progress", Math.max(0, Math.min(100, progress)));
            obj.put("speedBps", Math.max(0L, speedBps));
            obj.put("status", status);
            obj.put("folderId", folderId != null && !folderId.isEmpty() ? folderId : JSONObject.NULL);
            obj.put("source", "native");
            if (errorMsg != null && !errorMsg.isEmpty()) {
                obj.put("error", errorMsg);
            }
            if ("done".equals(status) || "error".equals(status) || "cancelled".equals(status)) {
                activeNativeJobs.remove(jobId);
            } else {
                activeNativeJobs.put(jobId, obj);
            }
            broadcastProgress(obj);
        } catch (Exception ignored) {
        }
        return obj;
    }

    private void postAlertNotification(String title, String text) {
        Notification n = new NotificationCompat.Builder(this, CHANNEL_ALERTS)
                .setContentTitle(title)
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_upload_done)
                .setAutoCancel(true)
                .setContentIntent(createOpenAppIntent())
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build();
        notifManager.notify(alertIdSeq.incrementAndGet(), n);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || intent.getAction() == null) {
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_WEB_START.equals(action)) {
            acquireWakeLock();
            activeMode = "web";
            isPaused = false;
            isCancelled = false;
            lastWebTitle = intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "Uploading to TeleDrive Cloud";
            lastWebText = intent.getStringExtra("text") != null ? intent.getStringExtra("text") : "Preparing upload...";
            lastWebProgress = intent.getIntExtra("progress", 0);
            startForegroundCompat(buildProgressNotification(
                    lastWebTitle,
                    lastWebText,
                    lastWebProgress,
                    lastWebProgress <= 0,
                    false
            ));
        } else if (ACTION_WEB_UPDATE.equals(action)) {
            if (!"native".equals(activeMode)) {
                activeMode = "web";
            }
            lastWebTitle = intent.getStringExtra("title") != null ? intent.getStringExtra("title") : "Uploading to TeleDrive Cloud";
            lastWebText = intent.getStringExtra("text") != null ? intent.getStringExtra("text") : "";
            lastWebProgress = intent.getIntExtra("progress", 0);
            boolean indet = intent.getBooleanExtra("indeterminate", false);
            boolean pausedExtra = intent.getBooleanExtra("isPaused", isPaused);
            isPaused = pausedExtra;
            if (pendingNativeJobs.get() <= 0) {
                notifManager.notify(NOTIF_ID_ONGOING, buildProgressNotification(
                        lastWebTitle,
                        lastWebText,
                        lastWebProgress,
                        indet,
                        pausedExtra
                ));
            }
        } else if (ACTION_WEB_FINISH.equals(action)) {
            String title = intent.getStringExtra("title");
            String text = intent.getStringExtra("text");
            if (title != null && !title.isEmpty()) {
                postAlertNotification(title, text != null ? text : "");
            }
            if (pendingNativeJobs.get() <= 0) {
                activeMode = "none";
                isPaused = false;
                isCancelled = false;
                releaseWakeLock();
                stopForeground(true);
                stopSelf();
            }
        } else if (ACTION_PAUSE_UPLOAD.equals(action)) {
            isPaused = true;
            if ("web".equals(activeMode)) {
                notifManager.notify(NOTIF_ID_ONGOING, buildProgressNotification(
                        lastWebTitle,
                        lastWebText,
                        lastWebProgress,
                        false,
                        true
                ));
                broadcastWebControl("pause");
            }
            if (pendingNativeJobs.get() > 0) {
                for (JSONObject job : activeNativeJobs.values()) {
                    try {
                        if ("uploading".equals(job.optString("status"))) {
                            job.put("status", "paused");
                            notifManager.notify(NOTIF_ID_ONGOING, buildProgressNotification(
                                    "Uploading " + job.optString("name", "file"),
                                    job.optInt("progress", 0) + "%",
                                    job.optInt("progress", 0),
                                    false,
                                    true
                            ));
                            broadcastProgress(job);
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
        } else if (ACTION_RESUME_UPLOAD.equals(action)) {
            isPaused = false;
            synchronized (pauseLock) {
                pauseLock.notifyAll();
            }
            if ("web".equals(activeMode)) {
                notifManager.notify(NOTIF_ID_ONGOING, buildProgressNotification(
                        lastWebTitle,
                        lastWebText,
                        lastWebProgress,
                        false,
                        false
                ));
                broadcastWebControl("resume");
            }
            if (pendingNativeJobs.get() > 0) {
                for (JSONObject job : activeNativeJobs.values()) {
                    try {
                        if ("paused".equals(job.optString("status"))) {
                            job.put("status", "uploading");
                            broadcastProgress(job);
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
        } else if (ACTION_CANCEL_UPLOAD.equals(action)) {
            String targetJobId = intent.getStringExtra("jobId");
            if (targetJobId != null && !targetJobId.isEmpty()) {
                cancelledJobIds.add(targetJobId);
                isPaused = false;
                synchronized (pauseLock) {
                    pauseLock.notifyAll();
                }
                JSONObject existing = activeNativeJobs.get(targetJobId);
                if (existing != null) {
                    updateNativeJobState(
                            targetJobId,
                            existing.optString("name", "file"),
                            existing.optLong("size", 0),
                            existing.optLong("uploadedBytes", 0),
                            existing.optInt("progress", 0),
                            0,
                            "cancelled",
                            existing.optString("folderId", ""),
                            "Cancelled by user"
                    );
                }
            } else {
                isCancelled = true;
                isPaused = false;
                synchronized (pauseLock) {
                    pauseLock.notifyAll();
                }
                if ("web".equals(activeMode)) {
                    broadcastWebControl("cancel");
                    if (pendingNativeJobs.get() <= 0) {
                        activeMode = "none";
                        releaseWakeLock();
                        stopForeground(true);
                        stopSelf();
                    }
                }
                if (pendingNativeJobs.get() > 0) {
                    for (String jid : new ArrayList<>(activeNativeJobs.keySet())) {
                        cancelledJobIds.add(jid);
                        JSONObject existing = activeNativeJobs.get(jid);
                        if (existing != null) {
                            updateNativeJobState(
                                    jid,
                                    existing.optString("name", "file"),
                                    existing.optLong("size", 0),
                                    existing.optLong("uploadedBytes", 0),
                                    existing.optInt("progress", 0),
                                    0,
                                    "cancelled",
                                    existing.optString("folderId", ""),
                                    "Cancelled by user"
                            );
                        }
                    }
                }
            }
        } else if (ACTION_NATIVE_UPLOAD.equals(action)) {
            ArrayList<Uri> uris = intent.getParcelableArrayListExtra("uris");
            String folderId = intent.getStringExtra("folderId");
            String cookies = intent.getStringExtra("cookies");
            String baseUrl = intent.getStringExtra("baseUrl");
            if (baseUrl == null || baseUrl.isEmpty()) {
                baseUrl = "https://teledrive-cloud.onrender.com";
            }

            if (uris == null || uris.isEmpty()) {
                if (pendingNativeJobs.get() <= 0) stopSelf();
                return START_NOT_STICKY;
            }

            long now = System.currentTimeMillis();
            for (String oldKey : new ArrayList<>(recentUriUploads.keySet())) {
                Long ts = recentUriUploads.get(oldKey);
                if (ts == null || (now - ts) > SHARE_DEDUP_WINDOW_MS) {
                    recentUriUploads.remove(oldKey);
                }
            }

            ArrayList<Uri> uniqueUris = new ArrayList<>();
            Set<String> batchSeen = new HashSet<>();
            for (Uri u : uris) {
                if (u == null) continue;
                String key = u.toString();
                if (!batchSeen.add(key)) continue;
                Long recentTs = recentUriUploads.get(key);
                if (recentTs != null && (now - recentTs) < SHARE_DEDUP_WINDOW_MS) {
                    continue;
                }
                recentUriUploads.put(key, now);
                uniqueUris.add(u);
            }

            if (uniqueUris.isEmpty()) {
                if (pendingNativeJobs.get() <= 0) stopSelf();
                return START_NOT_STICKY;
            }

            activeMode = "native";
            isPaused = false;
            isCancelled = false;
            acquireWakeLock();
            startForegroundCompat(buildProgressNotification(
                    "Uploading to TeleDrive Cloud",
                    "Starting background upload (" + uniqueUris.size() + " file" + (uniqueUris.size() > 1 ? "s" : "") + ")...",
                    0,
                    true,
                    false
            ));

            final String finalBaseUrl = baseUrl.replaceAll("/+$", "");
            pendingNativeJobs.addAndGet(uniqueUris.size());

            for (Uri uri : uniqueUris) {
                final String jobId = "native_" + System.currentTimeMillis() + "_" + jobIdSeq.incrementAndGet();
                MetaInfo preMeta = readUriMetadata(uri);
                updateNativeJobState(jobId, preMeta.name, preMeta.size, 0, 0, 0, "queued", folderId, null);

                executor.submit(() -> {
                    try {
                        uploadUriInBackground(jobId, uri, folderId, cookies, finalBaseUrl, preMeta);
                    } finally {
                        if (pendingNativeJobs.decrementAndGet() <= 0) {
                            activeMode = "none";
                            isPaused = false;
                            isCancelled = false;
                            cancelledJobIds.clear();
                            releaseWakeLock();
                            stopForeground(true);
                            stopSelf();
                        }
                    }
                });
            }
        }

        return START_NOT_STICKY;
    }

    private static class MetaInfo {
        String name = "upload.bin";
        long size = -1;
        String mimeType = "application/octet-stream";
    }

    private MetaInfo readUriMetadata(Uri uri) {
        MetaInfo info = new MetaInfo();
        ContentResolver cr = getContentResolver();
        String detectedMime = cr.getType(uri);
        if (detectedMime != null && !detectedMime.isEmpty()) {
            info.mimeType = detectedMime;
        }
        try (Cursor cursor = cr.query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (nameIdx != -1) {
                    String n = cursor.getString(nameIdx);
                    if (n != null && !n.isEmpty()) info.name = n;
                }
                if (sizeIdx != -1 && !cursor.isNull(sizeIdx)) {
                    info.size = cursor.getLong(sizeIdx);
                }
            }
        } catch (Exception ignored) {
        }
        return info;
    }

    private void waitIfPausedOrThrowCancelled(
            String jobId,
            String fileName,
            long fileSize,
            long uploadedBytes,
            int pct,
            String statusText,
            String folderId
    ) throws CancelledUploadException {
        if (isCancelled || cancelledJobIds.contains(jobId)) {
            throw new CancelledUploadException();
        }
        while (isPaused) {
            updateNativeJobState(jobId, fileName, fileSize, uploadedBytes, pct, 0, "paused", folderId, null);
            notifManager.notify(
                    NOTIF_ID_ONGOING,
                    buildProgressNotification("Uploading " + fileName, statusText, pct, false, true)
            );
            synchronized (pauseLock) {
                try {
                    pauseLock.wait(1000L);
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw new CancelledUploadException();
                }
            }
            if (isCancelled || cancelledJobIds.contains(jobId)) {
                throw new CancelledUploadException();
            }
        }
    }

    private void uploadUriInBackground(String jobId, Uri uri, String folderId, String cookies, String baseUrl, MetaInfo meta) {
        String fileName = meta.name;
        long fileSize = meta.size;
        String mimeType = meta.mimeType;
        ContentResolver cr = getContentResolver();

        if (fileSize < 0) {
            updateNativeJobState(jobId, fileName, 0, 0, 0, 0, "error", folderId, "Could not read file size");
            postAlertNotification("Upload Failed", "Could not read file size for " + fileName);
            return;
        }

        try {
            waitIfPausedOrThrowCancelled(jobId, fileName, fileSize, 0, 0, "Waiting...", folderId);
            updateNativeJobState(jobId, fileName, fileSize, 0, 0, 0, "uploading", folderId, null);

            int totalChunks = Math.max(1, (int) Math.ceil((double) fileSize / CHUNK_SIZE));
            String fingerprint = fileName + ":" + fileSize + ":native:" + (folderId != null ? folderId : "root");

            JSONObject initBody = new JSONObject();
            if (folderId != null && !folderId.isEmpty()) {
                initBody.put("folderId", folderId);
            }
            initBody.put("name", fileName);
            initBody.put("size", fileSize);
            initBody.put("mimeType", mimeType);
            initBody.put("totalChunks", totalChunks);
            initBody.put("chunkSize", CHUNK_SIZE);
            initBody.put("fingerprint", fingerprint);

            JSONObject initRes = postJson(baseUrl + "/api/files/upload/init", initBody.toString(), cookies);
            String uploadId = initRes.getString("uploadId");

            Set<Integer> doneChunks = new HashSet<>();
            JSONArray uploadedArr = initRes.optJSONArray("uploadedChunks");
            if (uploadedArr != null) {
                for (int i = 0; i < uploadedArr.length(); i++) {
                    doneChunks.add(uploadedArr.getInt(i));
                }
            }

            byte[] buffer = new byte[CHUNK_SIZE];
            long uploadedBytes = 0;
            long startTime = System.currentTimeMillis();

            try (InputStream is = cr.openInputStream(uri)) {
                if (is == null) throw new Exception("Unable to open file stream");

                for (int chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
                    int readTotal = 0;
                    while (readTotal < CHUNK_SIZE) {
                        int r = is.read(buffer, readTotal, CHUNK_SIZE - readTotal);
                        if (r == -1) break;
                        readTotal += r;
                    }
                    if (readTotal == 0 && chunkIdx > 0) break;

                    if (doneChunks.contains(chunkIdx)) {
                        uploadedBytes += readTotal;
                        continue;
                    }

                    int curPct = fileSize > 0 ? Math.min(99, (int) ((uploadedBytes * 100) / fileSize)) : 0;
                    String curStatus = String.format(
                            Locale.US,
                            "%d%% • %.1f / %.1f MB",
                            curPct,
                            uploadedBytes / (1024.0 * 1024.0),
                            fileSize / (1024.0 * 1024.0)
                    );
                    waitIfPausedOrThrowCancelled(jobId, fileName, fileSize, uploadedBytes, curPct, curStatus, folderId);

                    postChunkWithRetry(
                            baseUrl + "/api/files/upload/" + uploadId + "/chunk?index=" + chunkIdx,
                            buffer,
                            readTotal,
                            cookies
                    );

                    uploadedBytes += readTotal;
                    int pct = fileSize > 0 ? Math.min(99, (int) ((uploadedBytes * 100) / fileSize)) : 100;
                    double elapsedSec = Math.max(0.25, (System.currentTimeMillis() - startTime) / 1000.0);
                    double speedMb = (uploadedBytes / (1024.0 * 1024.0)) / elapsedSec;
                    long speedBps = (long) (uploadedBytes / elapsedSec);

                    String statusText = String.format(
                            Locale.US,
                            "%d%% • %.1f / %.1f MB (%.1f MB/s)",
                            pct,
                            uploadedBytes / (1024.0 * 1024.0),
                            fileSize / (1024.0 * 1024.0),
                            speedMb
                    );
                    updateNativeJobState(jobId, fileName, fileSize, uploadedBytes, pct, speedBps, "uploading", folderId, null);
                    notifManager.notify(
                            NOTIF_ID_ONGOING,
                            buildProgressNotification("Uploading " + fileName, statusText, pct, false, isPaused)
                    );
                }
            }

            if (isCancelled || cancelledJobIds.contains(jobId)) {
                throw new CancelledUploadException();
            }

            notifManager.notify(
                    NOTIF_ID_ONGOING,
                    buildProgressNotification("Finalizing " + fileName, "Saving to Telegram Cloud...", 100, true, false)
            );
            postJson(baseUrl + "/api/files/upload/" + uploadId + "/complete", "{}", cookies);

            updateNativeJobState(jobId, fileName, fileSize, fileSize, 100, 0, "done", folderId, null);
            postAlertNotification("Upload Complete ✓", fileName + " saved to TeleDrive Cloud");
            Intent broadcast = new Intent(ACTION_BROADCAST_DONE);
            broadcast.setPackage(getPackageName());
            sendBroadcast(broadcast);
        } catch (CancelledUploadException ce) {
            updateNativeJobState(jobId, fileName, fileSize, 0, 0, 0, "cancelled", folderId, "Cancelled");
            postAlertNotification("Upload Cancelled", fileName + " upload cancelled");
        } catch (Exception e) {
            updateNativeJobState(jobId, fileName, fileSize, 0, 0, 0, "error", folderId, e.getMessage());
            postAlertNotification("Upload Failed", fileName + ": " + (e.getMessage() != null ? e.getMessage() : "Error"));
        }
    }

    private void postChunkWithRetry(String urlStr, byte[] buf, int len, String cookies) throws Exception {
        int attempt = 0;
        while (true) {
            attempt++;
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(30000);
                conn.setReadTimeout(120000);
                conn.setFixedLengthStreamingMode(len);
                conn.setRequestProperty("Content-Type", "application/octet-stream");
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }

                try (OutputStream os = conn.getOutputStream()) {
                    os.write(buf, 0, len);
                }

                int code = conn.getResponseCode();
                conn.disconnect();
                if (code >= 200 && code < 300) {
                    return;
                }
                throw new Exception("HTTP " + code);
            } catch (Exception e) {
                if (attempt >= 4) throw e;
                Thread.sleep(1000L * attempt);
            }
        }
    }

    private JSONObject postJson(String urlStr, String jsonBody, String cookies) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(120000);
        conn.setRequestProperty("Content-Type", "application/json");
        if (cookies != null && !cookies.isEmpty()) {
            conn.setRequestProperty("Cookie", cookies);
        }

        byte[] bodyBytes = jsonBody.getBytes(StandardCharsets.UTF_8);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(bodyBytes);
        }

        int code = conn.getResponseCode();
        InputStream respStream = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (respStream != null) {
            try (BufferedReader br = new BufferedReader(new InputStreamReader(respStream, StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }
        }
        conn.disconnect();

        if (code < 200 || code >= 300) {
            String errMsg = "HTTP " + code;
            try {
                errMsg = new JSONObject(sb.toString()).optString("error", errMsg);
            } catch (Exception ignored) {
            }
            throw new Exception(errMsg);
        }
        return new JSONObject(sb.toString());
    }

    @Override
    public void onDestroy() {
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
