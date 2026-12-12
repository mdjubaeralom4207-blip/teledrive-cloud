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
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class UploadForegroundService extends Service {
    public static final String CHANNEL_PROGRESS = "teledrive_uploads";
    public static final String CHANNEL_ALERTS = "teledrive_uploads_done";
    public static final String GROUP_UPLOADS = "com.teledrive.cloud.GROUP_UPLOADS";
    public static final String ACTION_BROADCAST_DONE = "com.teledrive.cloud.UPLOAD_DONE";
    public static final String ACTION_BROADCAST_PROGRESS = "com.teledrive.cloud.UPLOAD_PROGRESS";
    public static final String ACTION_BROADCAST_CONTROL = "com.teledrive.cloud.UPLOAD_CONTROL";

    public static final String ACTION_WEB_START = "com.teledrive.cloud.WEB_START";
    public static final String ACTION_WEB_UPDATE = "com.teledrive.cloud.WEB_UPDATE";
    public static final String ACTION_WEB_FINISH = "com.teledrive.cloud.WEB_FINISH";
    public static final String ACTION_NATIVE_UPLOAD = "com.teledrive.cloud.NATIVE_UPLOAD";
    public static final String ACTION_NATIVE_FOLDER_UPLOAD = "com.teledrive.cloud.NATIVE_FOLDER_UPLOAD";
    public static final String ACTION_PAUSE_UPLOAD = "com.teledrive.cloud.PAUSE_UPLOAD";
    public static final String ACTION_RESUME_UPLOAD = "com.teledrive.cloud.RESUME_UPLOAD";
    public static final String ACTION_CANCEL_UPLOAD = "com.teledrive.cloud.CANCEL_UPLOAD";
    public static final String ACTION_RETRY_UPLOAD = "com.teledrive.cloud.RETRY_UPLOAD";
    public static final String ACTION_RESOLVE_CONFLICT = "com.teledrive.cloud.RESOLVE_CONFLICT";

    private static final int NOTIF_ID_SUMMARY = 1001;
    private static final int CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB (4 * 512 KB aligned to Telegram MTProto)

    private static final ConcurrentHashMap<String, JSONObject> activeNativeJobs = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, RetrySpec> retryableNativeJobs = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, ConflictDecision> conflictDecisions = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, PendingFolderConflict> pendingFolderConflicts = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, JSONObject> activeWebJobs = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Integer> jobNotifIds = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, Long> recentUriUploads = new ConcurrentHashMap<>();
    private static final long SHARE_DEDUP_WINDOW_MS = 15000L;
    private static final Set<String> pausedJobIds = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    private static final Set<String> cancelledJobIds = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    private static final Object notifIdLock = new Object();
    private static final AtomicInteger jobIdSeq = new AtomicInteger(0);
    private static final AtomicInteger notifIdSeq = new AtomicInteger(3000);
    private static volatile boolean globalCancelRequested = false;
    private static volatile UploadForegroundService activeInstance;

    private NotificationManager notifManager;
    private PowerManager.WakeLock wakeLock;
    private ExecutorService executor;
    private ExecutorService scanExecutor;
    private final AtomicInteger pendingNativeJobs = new AtomicInteger(0);
    private final AtomicInteger alertIdSeq = new AtomicInteger(2000);

    private final Object schedulerLock = new Object();
    private final Set<String> activeSlotJobIds = new HashSet<>();
    private final ArrayDeque<QueuedUploadTask> pendingUploadQueue = new ArrayDeque<>();
    private final Map<String, QueuedUploadTask> pausedQueuedTasks = new HashMap<>();
    private final ArrayDeque<String> resumeWaitQueue = new ArrayDeque<>();

    public static JSONArray getActiveJobsJson() {
        JSONArray arr = new JSONArray();
        for (JSONObject job : activeNativeJobs.values()) {
            arr.put(job);
        }
        return arr;
    }

    public static boolean isCurrentlyPaused() {
        return !pausedJobIds.isEmpty();
    }

    private int getOrCreateNotifId(String jobId) {
        synchronized (notifIdLock) {
            Integer existing = jobNotifIds.get(jobId);
            if (existing != null) return existing;
            int next = notifIdSeq.incrementAndGet();
            jobNotifIds.put(jobId, next);
            return next;
        }
    }

    private void removeJobNotification(String jobId) {
        Integer nid = jobNotifIds.remove(jobId);
        if (nid != null && notifManager != null) {
            notifManager.cancel(nid);
        }
    }

    private static class CancelledUploadException extends Exception {
    }

    private static class SessionExpiredException extends Exception {
        SessionExpiredException(String msg) {
            super(msg);
        }
    }

    private static class HttpStatusException extends Exception {
        final int statusCode;
        final String code;
        final int retryAfterSec;

        HttpStatusException(int statusCode, String message) {
            this(statusCode, message, "", 0);
        }

        HttpStatusException(int statusCode, String message, String code, int retryAfterSec) {
            super(message);
            this.statusCode = statusCode;
            this.code = code != null ? code : "";
            this.retryAfterSec = Math.max(0, retryAfterSec);
        }

        boolean isLongRateLimit() {
            return statusCode == 429 && ("FLOOD_WAIT".equals(code) || retryAfterSec > 20);
        }
    }

    private static class RetrySpec {
        final Uri uri;
        final String folderId;
        final String cookies;
        final String baseUrl;
        final MetaInfo meta;
        final String displayPath;

        RetrySpec(Uri uri, String folderId, String cookies, String baseUrl, MetaInfo meta, String displayPath) {
            this.uri = uri;
            this.folderId = folderId;
            this.cookies = cookies;
            this.baseUrl = baseUrl;
            this.meta = meta;
            this.displayPath = displayPath;
        }
    }

    private static class ConflictDecision {
        final String action;
        final String newName;

        ConflictDecision(String action, String newName) {
            this.action = action != null ? action : "cancel";
            this.newName = newName != null ? newName : "";
        }
    }

    private static class PendingFolderConflict {
        final Uri treeUri;
        final String parentFolderId;
        final String safeRootName;
        final String existingFolderId;
        final String cookies;
        final String baseUrl;

        PendingFolderConflict(Uri treeUri, String parentFolderId, String safeRootName, String existingFolderId, String cookies, String baseUrl) {
            this.treeUri = treeUri;
            this.parentFolderId = parentFolderId;
            this.safeRootName = safeRootName;
            this.existingFolderId = existingFolderId;
            this.cookies = cookies;
            this.baseUrl = baseUrl;
        }
    }

    private interface TaskFinishCallback {
        void onFinish(boolean ok);
    }

    private static class QueuedUploadTask {
        final String jobId;
        final Uri uri;
        final String folderId;
        final String cookies;
        final String baseUrl;
        final MetaInfo meta;
        final String displayPath;
        final boolean suppressDoneAlert;
        final boolean checkDuplicate;
        final TaskFinishCallback callback;
        final AtomicBoolean finished = new AtomicBoolean(false);

        QueuedUploadTask(
                String jobId,
                Uri uri,
                String folderId,
                String cookies,
                String baseUrl,
                MetaInfo meta,
                String displayPath,
                boolean suppressDoneAlert,
                boolean checkDuplicate,
                TaskFinishCallback callback
        ) {
            this.jobId = jobId;
            this.uri = uri;
            this.folderId = folderId;
            this.cookies = cookies;
            this.baseUrl = baseUrl;
            this.meta = meta;
            this.displayPath = displayPath;
            this.suppressDoneAlert = suppressDoneAlert;
            this.checkDuplicate = checkDuplicate;
            this.callback = callback;
        }

        void finishOnce(boolean ok) {
            if (finished.compareAndSet(false, true) && callback != null) {
                callback.onFinish(ok);
            }
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        activeInstance = this;
        notifManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        executor = Executors.newCachedThreadPool();
        scanExecutor = Executors.newSingleThreadExecutor();
        createNotificationChannels();
    }

    public static void onConcurrencyLimitChanged() {
        UploadForegroundService svc = activeInstance;
        if (svc == null) return;
        synchronized (svc.schedulerLock) {
            svc.dispatchPendingUploads();
            svc.schedulerLock.notifyAll();
        }
    }

    private void enqueueNativeUploadTask(QueuedUploadTask task) {
        synchronized (schedulerLock) {
            pendingUploadQueue.addLast(task);
            dispatchPendingUploads();
        }
    }

    private void dispatchPendingUploads() {
        int limit = TransferPrefs.getMaxUploads(this);

        while (activeSlotJobIds.size() < limit && !resumeWaitQueue.isEmpty()) {
            String waitingId = resumeWaitQueue.pollFirst();
            if (waitingId == null) continue;
            if (globalCancelRequested || cancelledJobIds.contains(waitingId) || pausedJobIds.contains(waitingId)) {
                continue;
            }
            if (!activeNativeJobs.containsKey(waitingId)) {
                continue;
            }
            activeSlotJobIds.add(waitingId);
            schedulerLock.notifyAll();
        }

        while (activeSlotJobIds.size() < limit && !pendingUploadQueue.isEmpty()) {
            final QueuedUploadTask task = pendingUploadQueue.pollFirst();
            if (task == null) continue;
            if (globalCancelRequested || cancelledJobIds.contains(task.jobId)) {
                task.finishOnce(false);
                continue;
            }
            if (pausedJobIds.contains(task.jobId)) {
                pausedQueuedTasks.put(task.jobId, task);
                continue;
            }
            activeSlotJobIds.add(task.jobId);
            executor.submit(() -> {
                boolean ok = false;
                try {
                    ok = uploadUriInBackground(
                            task.jobId,
                            task.uri,
                            task.folderId,
                            task.cookies,
                            task.baseUrl,
                            task.meta,
                            task.displayPath,
                            task.suppressDoneAlert,
                            task.checkDuplicate
                    );
                } finally {
                    synchronized (schedulerLock) {
                        activeSlotJobIds.remove(task.jobId);
                        resumeWaitQueue.remove(task.jobId);
                        dispatchPendingUploads();
                        schedulerLock.notifyAll();
                    }
                    task.finishOnce(ok);
                }
            });
        }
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
            startForeground(NOTIF_ID_SUMMARY, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID_SUMMARY, notif);
        }
    }

    private PendingIntent createServiceActionIntent(String action, String jobId, int requestCode) {
        Intent intent = new Intent(this, UploadForegroundService.class);
        intent.setAction(action);
        if (jobId != null && !jobId.isEmpty()) {
            intent.putExtra("jobId", jobId);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, requestCode, intent, flags);
    }

    private Notification buildSummaryNotification(int activeCount) {
        String text = activeCount <= 1
                ? "Uploading 1 file to TeleDrive Cloud"
                : "Uploading " + activeCount + " files to TeleDrive Cloud";
        return new NotificationCompat.Builder(this, CHANNEL_PROGRESS)
                .setContentTitle("TeleDrive Cloud Uploads")
                .setContentText(text)
                .setSmallIcon(android.R.drawable.stat_sys_upload)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP_UPLOADS)
                .setGroupSummary(true)
                .setContentIntent(createOpenAppIntent())
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private void syncForegroundState(boolean startIfNeeded) {
        int totalActive = activeWebJobs.size() + Math.max(activeNativeJobs.size(), pendingNativeJobs.get());
        if (totalActive <= 0) {
            globalCancelRequested = false;
            releaseWakeLock();
            stopForeground(true);
            stopSelf();
            return;
        }
        Notification summary = buildSummaryNotification(totalActive);
        if (startIfNeeded) {
            acquireWakeLock();
            startForegroundCompat(summary);
        } else {
            notifManager.notify(NOTIF_ID_SUMMARY, summary);
        }
    }

    private Notification buildJobNotification(
            String jobId,
            int notifId,
            String title,
            String text,
            int progress,
            boolean indeterminate,
            boolean paused
    ) {
        String displayText = paused ? ("Paused • " + (text != null ? text : "")) : text;
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_PROGRESS)
                .setContentTitle(title)
                .setContentText(displayText)
                .setSmallIcon(paused ? android.R.drawable.ic_media_pause : android.R.drawable.stat_sys_upload)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP_UPLOADS)
                .setContentIntent(createOpenAppIntent())
                .setProgress(100, Math.max(0, Math.min(100, progress)), indeterminate && !paused)
                .setPriority(NotificationCompat.PRIORITY_LOW);

        if (paused) {
            builder.addAction(
                    android.R.drawable.ic_media_play,
                    "Resume",
                    createServiceActionIntent(ACTION_RESUME_UPLOAD, jobId, notifId * 10 + 1)
            );
        } else {
            builder.addAction(
                    android.R.drawable.ic_media_pause,
                    "Pause",
                    createServiceActionIntent(ACTION_PAUSE_UPLOAD, jobId, notifId * 10 + 2)
            );
        }
        builder.addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "Cancel",
                createServiceActionIntent(ACTION_CANCEL_UPLOAD, jobId, notifId * 10 + 3)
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

    private void broadcastWebControl(String command, String jobId) {
        try {
            Intent intent = new Intent(ACTION_BROADCAST_CONTROL);
            intent.setPackage(getPackageName());
            intent.putExtra("command", command);
            if (jobId != null && !jobId.isEmpty()) {
                intent.putExtra("jobId", jobId);
            }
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
        return updateNativeJobState(jobId, name, name, size, uploadedBytes, progress, speedBps, status, folderId, errorMsg);
    }

    private JSONObject updateNativeJobState(
            String jobId,
            String name,
            String displayPath,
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
            obj.put("displayPath", (displayPath != null && !displayPath.isEmpty()) ? displayPath : name);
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
                pausedJobIds.remove(jobId);
                removeJobNotification(jobId);
            } else {
                activeNativeJobs.put(jobId, obj);
            }
            broadcastProgress(obj);
        } catch (Exception ignored) {
        }
        return obj;
    }

    private void updateWebJobNotification(String jobId, String title, String text, int progress, boolean indet, boolean paused) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("jobId", jobId);
            obj.put("title", title);
            obj.put("text", text);
            obj.put("progress", progress);
            obj.put("indeterminate", indet);
            obj.put("isPaused", paused);
            activeWebJobs.put(jobId, obj);
            int nid = getOrCreateNotifId(jobId);
            notifManager.notify(nid, buildJobNotification(jobId, nid, title, text, progress, indet, paused));
        } catch (Exception ignored) {
        }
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
            String jobId = intent.getStringExtra("jobId");
            if (jobId == null || jobId.isEmpty()) jobId = "web_default";
            String title = intent.getStringExtra("title");
            String text = intent.getStringExtra("text");
            int progress = intent.getIntExtra("progress", 0);
            pausedJobIds.remove(jobId);
            updateWebJobNotification(
                    jobId,
                    title != null ? title : "Uploading to TeleDrive Cloud",
                    text != null ? text : "Preparing upload...",
                    progress,
                    progress <= 0,
                    false
            );
            syncForegroundState(true);
        } else if (ACTION_WEB_UPDATE.equals(action)) {
            String jobId = intent.getStringExtra("jobId");
            if (jobId == null || jobId.isEmpty()) jobId = "web_default";
            String title = intent.getStringExtra("title");
            String text = intent.getStringExtra("text");
            int progress = intent.getIntExtra("progress", 0);
            boolean indet = intent.getBooleanExtra("indeterminate", false);
            boolean pausedExtra = intent.getBooleanExtra("isPaused", pausedJobIds.contains(jobId));
            if (pausedExtra) {
                pausedJobIds.add(jobId);
            } else {
                pausedJobIds.remove(jobId);
            }
            updateWebJobNotification(
                    jobId,
                    title != null ? title : "Uploading to TeleDrive Cloud",
                    text != null ? text : "",
                    progress,
                    indet,
                    pausedExtra
            );
            syncForegroundState(false);
        } else if (ACTION_WEB_FINISH.equals(action)) {
            String jobId = intent.getStringExtra("jobId");
            String title = intent.getStringExtra("title");
            String text = intent.getStringExtra("text");
            if (jobId != null && !jobId.isEmpty()) {
                activeWebJobs.remove(jobId);
                pausedJobIds.remove(jobId);
                removeJobNotification(jobId);
            } else {
                for (String wId : new ArrayList<>(activeWebJobs.keySet())) {
                    activeWebJobs.remove(wId);
                    pausedJobIds.remove(wId);
                    removeJobNotification(wId);
                }
            }
            if (title != null && !title.isEmpty()) {
                postAlertNotification(title, text != null ? text : "");
            }
            syncForegroundState(false);
        } else if (ACTION_PAUSE_UPLOAD.equals(action)) {
            String targetJobId = intent.getStringExtra("jobId");
            Set<String> webTargets = targetJobId != null && !targetJobId.isEmpty()
                    ? (activeWebJobs.containsKey(targetJobId) ? Collections.singleton(targetJobId) : Collections.<String>emptySet())
                    : new HashSet<>(activeWebJobs.keySet());
            for (String wid : webTargets) {
                pausedJobIds.add(wid);
                JSONObject wObj = activeWebJobs.get(wid);
                if (wObj != null) {
                    updateWebJobNotification(
                            wid,
                            wObj.optString("title", "Uploading to TeleDrive Cloud"),
                            wObj.optString("text", ""),
                            wObj.optInt("progress", 0),
                            false,
                            true
                    );
                }
                broadcastWebControl("pause", wid);
            }

            Set<String> nativeTargets = targetJobId != null && !targetJobId.isEmpty()
                    ? (activeNativeJobs.containsKey(targetJobId) ? Collections.singleton(targetJobId) : Collections.<String>emptySet())
                    : new HashSet<>(activeNativeJobs.keySet());
            for (String nidKey : nativeTargets) {
                JSONObject job = activeNativeJobs.get(nidKey);
                if (job != null && "conflict".equals(job.optString("status", ""))) {
                    continue;
                }
                pausedJobIds.add(nidKey);
                if (job != null) {
                    try {
                        job.put("status", "paused");
                        int nid = getOrCreateNotifId(nidKey);
                        notifManager.notify(nid, buildJobNotification(
                                nidKey,
                                nid,
                                "Uploading " + job.optString("name", "file"),
                                job.optInt("progress", 0) + "%",
                                job.optInt("progress", 0),
                                false,
                                true
                        ));
                        broadcastProgress(job);
                    } catch (Exception ignored) {
                    }
                }
            }
            synchronized (schedulerLock) {
                for (String nidKey : nativeTargets) {
                    activeSlotJobIds.remove(nidKey);
                    resumeWaitQueue.remove(nidKey);
                    Iterator<QueuedUploadTask> it = pendingUploadQueue.iterator();
                    while (it.hasNext()) {
                        QueuedUploadTask qt = it.next();
                        if (qt.jobId.equals(nidKey)) {
                            it.remove();
                            pausedQueuedTasks.put(nidKey, qt);
                            break;
                        }
                    }
                }
                dispatchPendingUploads();
                schedulerLock.notifyAll();
            }
        } else if (ACTION_RESUME_UPLOAD.equals(action)) {
            String targetJobId = intent.getStringExtra("jobId");
            Set<String> webTargets = targetJobId != null && !targetJobId.isEmpty()
                    ? (activeWebJobs.containsKey(targetJobId) ? Collections.singleton(targetJobId) : Collections.<String>emptySet())
                    : new HashSet<>(activeWebJobs.keySet());
            for (String wid : webTargets) {
                pausedJobIds.remove(wid);
                JSONObject wObj = activeWebJobs.get(wid);
                if (wObj != null) {
                    updateWebJobNotification(
                            wid,
                            wObj.optString("title", "Uploading to TeleDrive Cloud"),
                            wObj.optString("text", ""),
                            wObj.optInt("progress", 0),
                            false,
                            false
                    );
                }
                broadcastWebControl("resume", wid);
            }

            Set<String> nativeTargets = targetJobId != null && !targetJobId.isEmpty()
                    ? (activeNativeJobs.containsKey(targetJobId) ? Collections.singleton(targetJobId) : Collections.<String>emptySet())
                    : new HashSet<>(activeNativeJobs.keySet());
            for (String nidKey : nativeTargets) {
                JSONObject job = activeNativeJobs.get(nidKey);
                if (job != null && "conflict".equals(job.optString("status", ""))) {
                    continue;
                }
                pausedJobIds.remove(nidKey);
                if (job != null) {
                    try {
                        job.put("status", "uploading");
                        int nid = getOrCreateNotifId(nidKey);
                        notifManager.notify(nid, buildJobNotification(
                                nidKey,
                                nid,
                                "Uploading " + job.optString("name", "file"),
                                job.optInt("progress", 0) + "%",
                                job.optInt("progress", 0),
                                false,
                                false
                        ));
                        broadcastProgress(job);
                    } catch (Exception ignored) {
                    }
                }
            }
            synchronized (schedulerLock) {
                for (String nidKey : nativeTargets) {
                    QueuedUploadTask pausedTask = pausedQueuedTasks.remove(nidKey);
                    if (pausedTask != null) {
                        pendingUploadQueue.addFirst(pausedTask);
                    }
                }
                dispatchPendingUploads();
                schedulerLock.notifyAll();
            }
        } else if (ACTION_RESOLVE_CONFLICT.equals(action)) {
            String targetJobId = intent.getStringExtra("jobId");
            String decisionAction = intent.getStringExtra("action");
            String newName = intent.getStringExtra("newName");
            if (targetJobId == null || targetJobId.isEmpty()) {
                return START_NOT_STICKY;
            }
            if (decisionAction == null || decisionAction.isEmpty()) {
                decisionAction = "cancel";
            }

            PendingFolderConflict pfc = pendingFolderConflicts.remove(targetJobId);
            if (pfc != null) {
                removeJobNotification(targetJobId);
                activeNativeJobs.remove(targetJobId);
                if ("cancel".equals(decisionAction)) {
                    JSONObject cancelledObj = new JSONObject();
                    try {
                        cancelledObj.put("localId", targetJobId);
                        cancelledObj.put("status", "cancelled");
                        broadcastProgress(cancelledObj);
                    } catch (Exception ignored) {
                    }
                    syncForegroundState(false);
                    return START_NOT_STICKY;
                }

                String resolvedRootName = "rename".equals(decisionAction) && newName != null && !newName.trim().isEmpty()
                        ? newName.trim().replaceAll("[\\\\/:*?\"<>|]", "_")
                        : pfc.safeRootName;
                if (resolvedRootName.isEmpty()) resolvedRootName = pfc.safeRootName;
                final String finalRootName = resolvedRootName;
                final boolean doReplace = "replace".equals(decisionAction);
                pendingNativeJobs.incrementAndGet();
                syncForegroundState(true);
                scanExecutor.submit(() -> {
                    try {
                        if (doReplace && pfc.existingFolderId != null && !pfc.existingFolderId.isEmpty()) {
                            deleteWithRetry(pfc.baseUrl + "/api/folders/" + pfc.existingFolderId, pfc.cookies);
                        }
                        runFolderUploadScan(
                                pfc.treeUri,
                                pfc.parentFolderId,
                                finalRootName,
                                pfc.cookies,
                                pfc.baseUrl,
                                true
                        );
                    } catch (Exception e) {
                        postAlertNotification(
                                "Folder Upload Failed",
                                finalRootName + ": " + (e.getMessage() != null ? e.getMessage() : "Error")
                        );
                    } finally {
                        pendingNativeJobs.decrementAndGet();
                        syncForegroundState(false);
                    }
                });
                return START_NOT_STICKY;
            }

            conflictDecisions.put(targetJobId, new ConflictDecision(decisionAction, newName));
            if ("cancel".equals(decisionAction)) {
                cancelledJobIds.add(targetJobId);
            }
            synchronized (schedulerLock) {
                schedulerLock.notifyAll();
            }
        } else if (ACTION_CANCEL_UPLOAD.equals(action)) {
            String targetJobId = intent.getStringExtra("jobId");
            if (targetJobId != null && !targetJobId.isEmpty()) {
                pausedJobIds.remove(targetJobId);
                cancelledJobIds.add(targetJobId);
                retryableNativeJobs.remove(targetJobId);
                pendingFolderConflicts.remove(targetJobId);
                conflictDecisions.put(targetJobId, new ConflictDecision("cancel", ""));
                QueuedUploadTask queuedRemoved = null;
                synchronized (schedulerLock) {
                    activeSlotJobIds.remove(targetJobId);
                    resumeWaitQueue.remove(targetJobId);
                    queuedRemoved = pausedQueuedTasks.remove(targetJobId);
                    if (queuedRemoved == null) {
                        Iterator<QueuedUploadTask> it = pendingUploadQueue.iterator();
                        while (it.hasNext()) {
                            QueuedUploadTask qt = it.next();
                            if (qt.jobId.equals(targetJobId)) {
                                it.remove();
                                queuedRemoved = qt;
                                break;
                            }
                        }
                    }
                    dispatchPendingUploads();
                    schedulerLock.notifyAll();
                }
                if (queuedRemoved != null) {
                    queuedRemoved.finishOnce(false);
                }
                if (activeWebJobs.containsKey(targetJobId)) {
                    activeWebJobs.remove(targetJobId);
                    removeJobNotification(targetJobId);
                    broadcastWebControl("cancel", targetJobId);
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
                syncForegroundState(false);
            } else {
                globalCancelRequested = true;
                pausedJobIds.clear();
                retryableNativeJobs.clear();
                pendingFolderConflicts.clear();
                ArrayList<QueuedUploadTask> cancelledQueued = new ArrayList<>();
                synchronized (schedulerLock) {
                    activeSlotJobIds.clear();
                    resumeWaitQueue.clear();
                    cancelledQueued.addAll(pausedQueuedTasks.values());
                    pausedQueuedTasks.clear();
                    while (!pendingUploadQueue.isEmpty()) {
                        cancelledQueued.add(pendingUploadQueue.pollFirst());
                    }
                    schedulerLock.notifyAll();
                }
                for (QueuedUploadTask qt : cancelledQueued) {
                    cancelledJobIds.add(qt.jobId);
                    qt.finishOnce(false);
                }
                for (String wid : new ArrayList<>(activeWebJobs.keySet())) {
                    activeWebJobs.remove(wid);
                    removeJobNotification(wid);
                    broadcastWebControl("cancel", wid);
                }
                for (String jid : new ArrayList<>(activeNativeJobs.keySet())) {
                    cancelledJobIds.add(jid);
                    conflictDecisions.put(jid, new ConflictDecision("cancel", ""));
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
                synchronized (schedulerLock) {
                    schedulerLock.notifyAll();
                }
                syncForegroundState(false);
            }
        } else if (ACTION_RETRY_UPLOAD.equals(action)) {
            String targetJobId = intent.getStringExtra("jobId");
            ArrayList<Map.Entry<String, RetrySpec>> toRetry = new ArrayList<>();
            if (targetJobId != null && !targetJobId.isEmpty()) {
                RetrySpec spec = retryableNativeJobs.remove(targetJobId);
                if (spec != null) {
                    toRetry.add(new java.util.AbstractMap.SimpleEntry<>(targetJobId, spec));
                }
            } else {
                for (String key : new ArrayList<>(retryableNativeJobs.keySet())) {
                    RetrySpec spec = retryableNativeJobs.remove(key);
                    if (spec != null) {
                        toRetry.add(new java.util.AbstractMap.SimpleEntry<>(key, spec));
                    }
                }
            }

            if (toRetry.isEmpty()) {
                syncForegroundState(false);
                return START_NOT_STICKY;
            }

            globalCancelRequested = false;
            pendingNativeJobs.addAndGet(toRetry.size());
            for (Map.Entry<String, RetrySpec> entry : toRetry) {
                String jid = entry.getKey();
                RetrySpec spec = entry.getValue();
                cancelledJobIds.remove(jid);
                pausedJobIds.remove(jid);
                conflictDecisions.remove(jid);
                updateNativeJobState(
                        jid,
                        spec.meta.name,
                        spec.displayPath,
                        spec.meta.size,
                        0,
                        0,
                        0,
                        "queued",
                        spec.folderId,
                        null
                );
            }
            syncForegroundState(true);

            for (Map.Entry<String, RetrySpec> entry : toRetry) {
                final String jid = entry.getKey();
                final RetrySpec spec = entry.getValue();
                enqueueNativeUploadTask(new QueuedUploadTask(
                        jid,
                        spec.uri,
                        spec.folderId,
                        spec.cookies,
                        spec.baseUrl,
                        spec.meta,
                        spec.displayPath,
                        false,
                        false,
                        ok -> {
                            pendingNativeJobs.decrementAndGet();
                            syncForegroundState(false);
                        }
                ));
            }
        } else if (ACTION_NATIVE_UPLOAD.equals(action)) {
            ArrayList<Uri> uris = intent.getParcelableArrayListExtra("uris");
            String folderId = intent.getStringExtra("folderId");
            String cookies = intent.getStringExtra("cookies");
            String baseUrl = intent.getStringExtra("baseUrl");
            if (baseUrl == null || baseUrl.isEmpty()) {
                baseUrl = "https://teledrive-cloud-ci5y.vercel.app";
            }

            if (uris == null || uris.isEmpty()) {
                syncForegroundState(false);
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
                syncForegroundState(false);
                return START_NOT_STICKY;
            }

            globalCancelRequested = false;
            final String finalBaseUrl = baseUrl.replaceAll("/+$", "");
            pendingNativeJobs.addAndGet(uniqueUris.size());

            ArrayList<String> createdJobIds = new ArrayList<>();
            ArrayList<MetaInfo> createdMetas = new ArrayList<>();
            for (Uri uri : uniqueUris) {
                final String jobId = "native_" + System.currentTimeMillis() + "_" + jobIdSeq.incrementAndGet();
                MetaInfo preMeta = readUriMetadata(uri);
                updateNativeJobState(jobId, preMeta.name, preMeta.size, 0, 0, 0, "queued", folderId, null);
                if (uniqueUris.size() <= 10) {
                    int nid = getOrCreateNotifId(jobId);
                    notifManager.notify(nid, buildJobNotification(
                            jobId,
                            nid,
                            "Uploading " + preMeta.name,
                            "Queued for upload...",
                            0,
                            true,
                            false
                    ));
                }
                createdJobIds.add(jobId);
                createdMetas.add(preMeta);
            }

            syncForegroundState(true);

            for (int idx = 0; idx < uniqueUris.size(); idx++) {
                final Uri uri = uniqueUris.get(idx);
                final String jobId = createdJobIds.get(idx);
                final MetaInfo preMeta = createdMetas.get(idx);
                enqueueNativeUploadTask(new QueuedUploadTask(
                        jobId,
                        uri,
                        folderId,
                        cookies,
                        finalBaseUrl,
                        preMeta,
                        preMeta.name,
                        false,
                        true,
                        ok -> {
                            pendingNativeJobs.decrementAndGet();
                            syncForegroundState(false);
                        }
                ));
            }
        } else if (ACTION_NATIVE_FOLDER_UPLOAD.equals(action)) {
            final Uri treeUri = intent.getParcelableExtra("treeUri");
            final String parentFolderId = intent.getStringExtra("folderId");
            final String rawRootName = intent.getStringExtra("rootFolderName");
            final String safeRootName = (rawRootName != null && !rawRootName.trim().isEmpty())
                    ? rawRootName.trim()
                    : "Uploaded Folder";
            final String cookies = intent.getStringExtra("cookies");
            String baseUrl = intent.getStringExtra("baseUrl");
            if (baseUrl == null || baseUrl.isEmpty()) {
                baseUrl = "https://teledrive-cloud-ci5y.vercel.app";
            }
            if (treeUri == null) {
                syncForegroundState(false);
                return START_NOT_STICKY;
            }

            globalCancelRequested = false;
            final String finalBaseUrl = baseUrl.replaceAll("/+$", "");
            pendingNativeJobs.incrementAndGet();
            syncForegroundState(true);

            scanExecutor.submit(() -> {
                try {
                    runFolderUploadScan(treeUri, parentFolderId, safeRootName, cookies, finalBaseUrl, false);
                } catch (Exception e) {
                    postAlertNotification(
                            "Folder Upload Failed",
                            safeRootName + ": " + (e.getMessage() != null ? e.getMessage() : "Error")
                    );
                } finally {
                    pendingNativeJobs.decrementAndGet();
                    syncForegroundState(false);
                }
            });
        }

        return START_NOT_STICKY;
    }

    private void runFolderUploadScan(
            Uri treeUri,
            String parentFolderId,
            String safeRootName,
            String cookies,
            String finalBaseUrl,
            boolean skipRootDuplicateCheck
    ) throws Exception {
        if (!skipRootDuplicateCheck) {
            try {
                JSONObject dupReq = new JSONObject();
                if (parentFolderId != null && !parentFolderId.isEmpty()) {
                    dupReq.put("folderId", parentFolderId);
                }
                JSONArray folderNames = new JSONArray();
                folderNames.put(safeRootName);
                dupReq.put("folderNames", folderNames);
                JSONObject dupRes = postJsonWithRetry(finalBaseUrl + "/api/files/check-duplicates", dupReq.toString(), cookies);
                JSONArray dupFolders = dupRes.optJSONArray("duplicateFolders");
                if (dupFolders != null && dupFolders.length() > 0) {
                    JSONObject first = dupFolders.getJSONObject(0);
                    String existingId = first.optString("id", "");
                    String suggestedName = first.optString("suggestedName", safeRootName + " (1)");
                    String conflictJobId = "native_folder_" + System.currentTimeMillis() + "_" + jobIdSeq.incrementAndGet();
                    pendingFolderConflicts.put(
                            conflictJobId,
                            new PendingFolderConflict(treeUri, parentFolderId, safeRootName, existingId, cookies, finalBaseUrl)
                    );
                    updateNativeConflictJobState(
                            conflictJobId,
                            safeRootName,
                            safeRootName + "/",
                            0L,
                            parentFolderId,
                            "folder",
                            existingId,
                            suggestedName,
                            0L
                    );
                    postAlertNotification(
                            "Duplicate Folder: " + safeRootName,
                            "Folder upload paused — open app to Rename, Replace or Cancel"
                    );
                    return;
                }
            } catch (Exception ignored) {
            }
        }

        ContentResolver cr = getContentResolver();
        String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
        List<FolderFileEntry> foundFiles = new ArrayList<>();
        Set<String> foundDirs = new LinkedHashSet<>();
        scanTreeRecursive(cr, treeUri, treeDocId, "", foundFiles, foundDirs, 0);

        if (globalCancelRequested) {
            return;
        }

        String remoteRootId = createRemoteFolder(finalBaseUrl, safeRootName, parentFolderId, cookies);
        Map<String, String> folderCache = new HashMap<>();
        folderCache.put("", remoteRootId);
        for (String subDir : foundDirs) {
            if (globalCancelRequested) return;
            getOrCreateRemoteFolderPath(finalBaseUrl, subDir, remoteRootId, folderCache, cookies);
        }

        Intent folderDoneBroadcast = new Intent(ACTION_BROADCAST_DONE);
        folderDoneBroadcast.setPackage(getPackageName());
        sendBroadcast(folderDoneBroadcast);

        if (foundFiles.isEmpty()) {
            postAlertNotification("Folder Created ✓", safeRootName + " created (0 files inside)");
            return;
        }

        final boolean suppressPerFileAlert = foundFiles.size() > 3;
        final AtomicInteger remainingFiles = new AtomicInteger(foundFiles.size());
        final AtomicInteger failedFiles = new AtomicInteger(0);

        pendingNativeJobs.addAndGet(foundFiles.size());

        ArrayList<String> targetFolderIds = new ArrayList<>(foundFiles.size());
        ArrayList<String> createdJobIds = new ArrayList<>(foundFiles.size());
        ArrayList<String> displayPaths = new ArrayList<>(foundFiles.size());

        for (FolderFileEntry entry : foundFiles) {
            String targetFolderId = getOrCreateRemoteFolderPath(
                    finalBaseUrl,
                    entry.relDirPath,
                    remoteRootId,
                    folderCache,
                    cookies
            );
            String jobId = "native_" + System.currentTimeMillis() + "_" + jobIdSeq.incrementAndGet();
            String fullDisplayPath = safeRootName + "/" + entry.displayPath;
            targetFolderIds.add(targetFolderId);
            createdJobIds.add(jobId);
            displayPaths.add(fullDisplayPath);
            updateNativeJobState(
                    jobId,
                    entry.meta.name,
                    fullDisplayPath,
                    entry.meta.size,
                    0,
                    0,
                    0,
                    "queued",
                    targetFolderId,
                    null
            );
        }
        syncForegroundState(false);

        for (int idx = 0; idx < foundFiles.size(); idx++) {
            final FolderFileEntry entry = foundFiles.get(idx);
            final String targetFolderId = targetFolderIds.get(idx);
            final String jobId = createdJobIds.get(idx);
            final String fullDisplayPath = displayPaths.get(idx);
            enqueueNativeUploadTask(new QueuedUploadTask(
                    jobId,
                    entry.uri,
                    targetFolderId,
                    cookies,
                    finalBaseUrl,
                    entry.meta,
                    fullDisplayPath,
                    suppressPerFileAlert,
                    true,
                    ok -> {
                        if (!ok) {
                            failedFiles.incrementAndGet();
                        }
                        if (remainingFiles.decrementAndGet() == 0 && suppressPerFileAlert) {
                            int failCount = failedFiles.get();
                            int okCount = foundFiles.size() - failCount;
                            if (failCount == 0) {
                                postAlertNotification(
                                        "Folder Upload Complete ✓",
                                        safeRootName + " (" + okCount + " files saved)"
                                );
                            } else {
                                postAlertNotification(
                                        "Folder Upload Finished",
                                        safeRootName + ": " + okCount + " uploaded, " + failCount + " failed"
                                );
                            }
                        }
                        pendingNativeJobs.decrementAndGet();
                        syncForegroundState(false);
                    }
            ));
        }
    }

    private static class FolderFileEntry {
        final Uri uri;
        final String relDirPath;
        final String displayPath;
        final MetaInfo meta;

        FolderFileEntry(Uri uri, String relDirPath, String displayPath, MetaInfo meta) {
            this.uri = uri;
            this.relDirPath = relDirPath;
            this.displayPath = displayPath;
            this.meta = meta;
        }
    }

    private void scanTreeRecursive(
            ContentResolver cr,
            Uri treeUri,
            String parentDocId,
            String relDirPath,
            List<FolderFileEntry> outFiles,
            Set<String> outDirs,
            int depth
    ) {
        if (depth > 20 || globalCancelRequested) return;
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId);
        String[] projection = new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE
        };
        try (Cursor c = cr.query(childrenUri, projection, null, null, null)) {
            if (c == null) return;
            int idIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID);
            int nameIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME);
            int mimeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE);
            int sizeIdx = c.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE);
            while (c.moveToNext()) {
                if (globalCancelRequested) return;
                String docId = idIdx != -1 ? c.getString(idIdx) : null;
                if (docId == null || docId.isEmpty()) continue;
                String name = nameIdx != -1 ? c.getString(nameIdx) : null;
                if (name == null || name.isEmpty()) name = "unnamed";
                String mime = mimeIdx != -1 ? c.getString(mimeIdx) : null;
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    String subRel = (relDirPath == null || relDirPath.isEmpty())
                            ? name
                            : (relDirPath + "/" + name);
                    outDirs.add(subRel);
                    scanTreeRecursive(cr, treeUri, docId, subRel, outFiles, outDirs, depth + 1);
                } else {
                    Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                    MetaInfo meta = new MetaInfo();
                    meta.name = name;
                    meta.mimeType = (mime != null && !mime.isEmpty()) ? mime : "application/octet-stream";
                    meta.size = (sizeIdx != -1 && !c.isNull(sizeIdx)) ? c.getLong(sizeIdx) : -1L;
                    if (meta.size < 0) {
                        MetaInfo fallback = readUriMetadata(docUri);
                        if (fallback.size >= 0) meta.size = fallback.size;
                    }
                    String disp = (relDirPath == null || relDirPath.isEmpty())
                            ? name
                            : (relDirPath + "/" + name);
                    outFiles.add(new FolderFileEntry(docUri, relDirPath != null ? relDirPath : "", disp, meta));
                }
            }
        } catch (Exception ignored) {
        }
    }

    private String createRemoteFolder(String baseUrl, String name, String parentId, String cookies) throws Exception {
        JSONObject body = new JSONObject();
        body.put("name", name);
        body.put("color", "#2563eb");
        if (parentId != null && !parentId.isEmpty()) {
            body.put("parentId", parentId);
        }
        JSONObject res = postJsonWithRetry(baseUrl + "/api/folders", body.toString(), cookies);
        return res.getJSONObject("folder").getString("id");
    }

    private String getOrCreateRemoteFolderPath(
            String baseUrl,
            String relDirPath,
            String rootFolderId,
            Map<String, String> folderCache,
            String cookies
    ) throws Exception {
        if (relDirPath == null || relDirPath.isEmpty()) {
            return rootFolderId;
        }
        String cached = folderCache.get(relDirPath);
        if (cached != null) return cached;

        String[] segments = relDirPath.split("/");
        String currentPath = "";
        String parentId = rootFolderId;
        for (String seg : segments) {
            if (seg == null || seg.isEmpty()) continue;
            currentPath = currentPath.isEmpty() ? seg : (currentPath + "/" + seg);
            String existingId = folderCache.get(currentPath);
            if (existingId != null) {
                parentId = existingId;
                continue;
            }
            parentId = createRemoteFolder(baseUrl, seg, parentId, cookies);
            folderCache.put(currentPath, parentId);
        }
        return parentId;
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

    private void updateNativeConflictJobState(
            String jobId,
            String name,
            String displayPath,
            long size,
            String folderId,
            String conflictType,
            String existingId,
            String suggestedName,
            long existingSize
    ) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("localId", jobId);
            obj.put("name", name);
            obj.put("displayPath", (displayPath != null && !displayPath.isEmpty()) ? displayPath : name);
            obj.put("size", Math.max(0L, size));
            obj.put("uploadedBytes", 0);
            obj.put("progress", 0);
            obj.put("speedBps", 0);
            obj.put("status", "conflict");
            obj.put("folderId", folderId != null && !folderId.isEmpty() ? folderId : JSONObject.NULL);
            obj.put("source", "native");
            obj.put("conflictType", conflictType);
            obj.put("existingId", existingId != null ? existingId : "");
            obj.put("existingName", name);
            obj.put("suggestedName", suggestedName != null && !suggestedName.isEmpty() ? suggestedName : name);
            obj.put("existingSize", Math.max(0L, existingSize));
            obj.put("error", "folder".equals(conflictType)
                    ? "Duplicate folder detected — Choose action"
                    : "Duplicate file detected — Choose action");
            activeNativeJobs.put(jobId, obj);
            removeJobNotification(jobId);
            broadcastProgress(obj);
        } catch (Exception ignored) {
        }
    }

    private void waitIfPausedOrThrowCancelled(
            String jobId,
            String fileName,
            String displayPath,
            long fileSize,
            long uploadedBytes,
            int pct,
            String statusText,
            String folderId
    ) throws CancelledUploadException {
        if (globalCancelRequested || cancelledJobIds.contains(jobId)) {
            throw new CancelledUploadException();
        }
        int nid = getOrCreateNotifId(jobId);
        while (true) {
            if (globalCancelRequested || cancelledJobIds.contains(jobId)) {
                throw new CancelledUploadException();
            }
            if (pausedJobIds.contains(jobId)) {
                synchronized (schedulerLock) {
                    if (activeSlotJobIds.remove(jobId)) {
                        dispatchPendingUploads();
                    }
                    resumeWaitQueue.remove(jobId);
                    schedulerLock.notifyAll();
                }
                updateNativeJobState(jobId, fileName, displayPath, fileSize, uploadedBytes, pct, 0, "paused", folderId, null);
                notifManager.notify(
                        nid,
                        buildJobNotification(jobId, nid, "Uploading " + fileName, statusText, pct, false, true)
                );
                synchronized (schedulerLock) {
                    while (pausedJobIds.contains(jobId) && !globalCancelRequested && !cancelledJobIds.contains(jobId)) {
                        try {
                            schedulerLock.wait(1000L);
                        } catch (InterruptedException ie) {
                            Thread.currentThread().interrupt();
                            throw new CancelledUploadException();
                        }
                    }
                }
                continue;
            }

            synchronized (schedulerLock) {
                if (activeSlotJobIds.contains(jobId)) {
                    return;
                }
                int limit = TransferPrefs.getMaxUploads(this);
                if (activeSlotJobIds.size() < limit) {
                    activeSlotJobIds.add(jobId);
                    return;
                }
                if (!resumeWaitQueue.contains(jobId)) {
                    resumeWaitQueue.addLast(jobId);
                }
            }

            updateNativeJobState(jobId, fileName, displayPath, fileSize, uploadedBytes, pct, 0, "queued", folderId, null);
            notifManager.notify(
                    nid,
                    buildJobNotification(jobId, nid, "Uploading " + fileName, "Queued (waiting for slot)...", pct, true, false)
            );
            synchronized (schedulerLock) {
                while (!activeSlotJobIds.contains(jobId)
                        && !pausedJobIds.contains(jobId)
                        && !globalCancelRequested
                        && !cancelledJobIds.contains(jobId)) {
                    try {
                        schedulerLock.wait(1000L);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        throw new CancelledUploadException();
                    }
                }
            }
        }
    }

    private boolean uploadUriInBackground(
            String jobId,
            Uri uri,
            String folderId,
            String cookies,
            String baseUrl,
            MetaInfo meta,
            String displayPath,
            boolean suppressDoneAlert,
            boolean checkDuplicate
    ) {
        String fileName = meta.name;
        String safeDisplayPath = (displayPath != null && !displayPath.isEmpty()) ? displayPath : fileName;
        long fileSize = meta.size;
        String mimeType = meta.mimeType;
        ContentResolver cr = getContentResolver();

        if (fileSize < 0) {
            MetaInfo refreshed = readUriMetadata(uri);
            if (refreshed.size >= 0) {
                fileSize = refreshed.size;
            }
        }
        if (fileSize < 0) {
            try (AssetFileDescriptor afd = cr.openAssetFileDescriptor(uri, "r")) {
                if (afd != null && afd.getLength() >= 0) {
                    fileSize = afd.getLength();
                }
            } catch (Exception ignored) {
            }
        }

        if (fileSize < 0) {
            updateNativeJobState(jobId, fileName, safeDisplayPath, 0, 0, 0, 0, "error", folderId, "Could not read file size");
            postAlertNotification("Upload Failed", "Could not read file size for " + fileName);
            return false;
        }

        try {
            if (checkDuplicate) {
                try {
                    JSONObject dupReq = new JSONObject();
                    if (folderId != null && !folderId.isEmpty()) {
                        dupReq.put("folderId", folderId);
                    }
                    JSONArray names = new JSONArray();
                    names.put(fileName);
                    dupReq.put("names", names);
                    JSONObject dupRes = postJsonWithRetry(baseUrl + "/api/files/check-duplicates", dupReq.toString(), cookies);
                    JSONArray dupFiles = dupRes.optJSONArray("duplicateFiles");
                    if (dupFiles != null && dupFiles.length() > 0) {
                        JSONObject match = dupFiles.getJSONObject(0);
                        String existingId = match.optString("id", "");
                        String suggestedName = match.optString("suggestedName", fileName);
                        long existingSize = match.optLong("size", 0L);

                        synchronized (schedulerLock) {
                            activeSlotJobIds.remove(jobId);
                            resumeWaitQueue.remove(jobId);
                            dispatchPendingUploads();
                            schedulerLock.notifyAll();
                        }

                        conflictDecisions.remove(jobId);
                        updateNativeConflictJobState(
                                jobId,
                                fileName,
                                safeDisplayPath,
                                fileSize,
                                folderId,
                                "file",
                                existingId,
                                suggestedName,
                                existingSize
                        );
                        postAlertNotification(
                                "Duplicate Found: " + fileName,
                                "Upload paused — open app to Rename, Replace or Cancel"
                        );

                        ConflictDecision decision;
                        synchronized (schedulerLock) {
                            while ((decision = conflictDecisions.remove(jobId)) == null
                                    && !globalCancelRequested
                                    && !cancelledJobIds.contains(jobId)) {
                                try {
                                    schedulerLock.wait(1000L);
                                } catch (InterruptedException ie) {
                                    Thread.currentThread().interrupt();
                                    throw new CancelledUploadException();
                                }
                            }
                        }

                        if (globalCancelRequested || cancelledJobIds.contains(jobId) || decision == null || "cancel".equals(decision.action)) {
                            throw new CancelledUploadException();
                        }

                        if ("rename".equals(decision.action)) {
                            String candidate = decision.newName.trim().replaceAll("[\\\\/:*?\"<>|]", "_");
                            if (candidate.isEmpty()) candidate = suggestedName;
                            fileName = candidate;
                            int lastSlash = safeDisplayPath.lastIndexOf('/');
                            safeDisplayPath = lastSlash >= 0
                                    ? (safeDisplayPath.substring(0, lastSlash + 1) + fileName)
                                    : fileName;
                        } else if ("replace".equals(decision.action) && existingId != null && !existingId.isEmpty()) {
                            waitIfPausedOrThrowCancelled(jobId, fileName, safeDisplayPath, fileSize, 0, 0, "Removing existing...", folderId);
                            deleteWithRetry(baseUrl + "/api/files/" + existingId, cookies);
                        }
                    }
                } catch (CancelledUploadException ce) {
                    throw ce;
                } catch (Exception ignored) {
                }
            }

            for (int sessionAttempt = 0; sessionAttempt <= 1; sessionAttempt++) {
                try {
                    waitIfPausedOrThrowCancelled(jobId, fileName, safeDisplayPath, fileSize, 0, 0, "Waiting...", folderId);
                    updateNativeJobState(jobId, fileName, safeDisplayPath, fileSize, 0, 0, 0, "uploading", folderId, null);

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

                    JSONObject initRes = postJsonWithRetry(baseUrl + "/api/files/upload/init", initBody.toString(), cookies);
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
                            waitIfPausedOrThrowCancelled(jobId, fileName, safeDisplayPath, fileSize, uploadedBytes, curPct, curStatus, folderId);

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
                            int nid = getOrCreateNotifId(jobId);
                            updateNativeJobState(jobId, fileName, safeDisplayPath, fileSize, uploadedBytes, pct, speedBps, "uploading", folderId, null);
                            notifManager.notify(
                                    nid,
                                    buildJobNotification(jobId, nid, "Uploading " + fileName, statusText, pct, false, pausedJobIds.contains(jobId))
                            );
                        }
                    }

                    if (globalCancelRequested || cancelledJobIds.contains(jobId)) {
                        throw new CancelledUploadException();
                    }

                    int nidFinal = getOrCreateNotifId(jobId);
                    notifManager.notify(
                            nidFinal,
                            buildJobNotification(jobId, nidFinal, "Finalizing " + fileName, "Saving to Telegram Cloud...", 100, true, false)
                    );
                    postJsonWithRetry(baseUrl + "/api/files/upload/" + uploadId + "/complete", "{}", cookies);

                    retryableNativeJobs.remove(jobId);
                    updateNativeJobState(jobId, fileName, safeDisplayPath, fileSize, fileSize, 100, 0, "done", folderId, null);
                    if (!suppressDoneAlert) {
                        postAlertNotification("Upload Complete ✓", fileName + " saved to TeleDrive Cloud");
                    }
                    Intent broadcast = new Intent(ACTION_BROADCAST_DONE);
                    broadcast.setPackage(getPackageName());
                    sendBroadcast(broadcast);
                    return true;
                } catch (SessionExpiredException see) {
                    if (sessionAttempt < 1 && !globalCancelRequested && !cancelledJobIds.contains(jobId)) {
                        Thread.sleep(2500L);
                        continue;
                    }
                    throw see;
                }
            }
            return false;
        } catch (CancelledUploadException ce) {
            retryableNativeJobs.remove(jobId);
            updateNativeJobState(jobId, fileName, safeDisplayPath, fileSize, 0, 0, 0, "cancelled", folderId, "Cancelled");
            if (!suppressDoneAlert) {
                postAlertNotification("Upload Cancelled", fileName + " upload cancelled");
            }
            return false;
        } catch (Exception e) {
            retryableNativeJobs.put(jobId, new RetrySpec(uri, folderId, cookies, baseUrl, meta, safeDisplayPath));
            updateNativeJobState(jobId, fileName, safeDisplayPath, fileSize, 0, 0, 0, "error", folderId, e.getMessage());
            postAlertNotification("Upload Failed", fileName + ": " + (e.getMessage() != null ? e.getMessage() : "Error"));
            return false;
        }
    }

    private int parseRetryAfterHeader(HttpURLConnection conn) {
        try {
            String raw = conn.getHeaderField("Retry-After");
            if (raw != null && !raw.trim().isEmpty()) {
                int parsed = Integer.parseInt(raw.trim());
                if (parsed > 0) return parsed;
            }
        } catch (Exception ignored) {
        }
        return 0;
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
                if (code >= 200 && code < 300) {
                    conn.disconnect();
                    return;
                }
                int headerRetryAfter = parseRetryAfterHeader(conn);
                StringBuilder errBody = new StringBuilder();
                InputStream errStream = conn.getErrorStream();
                if (errStream != null) {
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(errStream, StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) errBody.append(line);
                    }
                }
                conn.disconnect();
                String rawErr = errBody.toString();
                if (code == 400 && (rawErr.contains("SESSION_EXPIRED") || rawErr.contains("Upload session not found"))) {
                    throw new SessionExpiredException("Upload session not found");
                }
                String errMsg = "HTTP " + code;
                String errCode = "";
                int retryAfterSec = headerRetryAfter;
                try {
                    JSONObject errJson = new JSONObject(rawErr);
                    errMsg = errJson.optString("error", errMsg);
                    errCode = errJson.optString("code", "");
                    int jsonRetry = errJson.optInt("retryAfter", 0);
                    if (jsonRetry > 0) retryAfterSec = jsonRetry;
                } catch (Exception ignored) {
                }
                throw new HttpStatusException(code, errMsg, errCode, retryAfterSec);
            } catch (SessionExpiredException see) {
                throw see;
            } catch (Exception e) {
                if (e instanceof HttpStatusException) {
                    HttpStatusException hse = (HttpStatusException) e;
                    if (hse.isLongRateLimit()) {
                        throw hse;
                    }
                    boolean retryable = hse.statusCode == 408 || hse.statusCode == 429 || hse.statusCode >= 500;
                    if (!retryable || attempt >= 7) throw hse;
                    long sleepMs = (hse.statusCode == 429 && hse.retryAfterSec > 0 && hse.retryAfterSec <= 20)
                            ? (hse.retryAfterSec + 1L) * 1000L
                            : Math.min(12000L, 2000L * attempt);
                    Thread.sleep(sleepMs);
                } else {
                    if (attempt >= 7) throw e;
                    Thread.sleep(Math.min(12000L, 2000L * attempt));
                }
            }
        }
    }

    private JSONObject postJsonWithRetry(String urlStr, String jsonBody, String cookies) throws Exception {
        int attempt = 0;
        while (true) {
            attempt++;
            try {
                return postJson(urlStr, jsonBody, cookies);
            } catch (HttpStatusException hse) {
                if (hse.isLongRateLimit()) {
                    throw hse;
                }
                boolean retryable = hse.statusCode == 408 || hse.statusCode == 429 || hse.statusCode >= 500;
                if (!retryable || attempt >= 6) throw hse;
                long sleepMs = (hse.statusCode == 429 && hse.retryAfterSec > 0 && hse.retryAfterSec <= 20)
                        ? (hse.retryAfterSec + 1L) * 1000L
                        : Math.min(12000L, 2000L * attempt);
                Thread.sleep(sleepMs);
            } catch (IOException ioe) {
                if (attempt >= 6) throw ioe;
                Thread.sleep(Math.min(12000L, 2000L * attempt));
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
        int headerRetryAfter = parseRetryAfterHeader(conn);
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
            String errCode = "";
            int retryAfterSec = headerRetryAfter;
            try {
                JSONObject errJson = new JSONObject(sb.toString());
                errMsg = errJson.optString("error", errMsg);
                errCode = errJson.optString("code", "");
                int jsonRetry = errJson.optInt("retryAfter", 0);
                if (jsonRetry > 0) retryAfterSec = jsonRetry;
            } catch (Exception ignored) {
            }
            throw new HttpStatusException(code, errMsg, errCode, retryAfterSec);
        }
        return new JSONObject(sb.toString());
    }

    private void deleteWithRetry(String urlStr, String cookies) throws Exception {
        int attempt = 0;
        while (true) {
            attempt++;
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("DELETE");
                conn.setConnectTimeout(30000);
                conn.setReadTimeout(60000);
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }
                int code = conn.getResponseCode();
                conn.disconnect();
                if ((code >= 200 && code < 300) || code == 404) {
                    return;
                }
                throw new HttpStatusException(code, "Delete HTTP " + code);
            } catch (HttpStatusException hse) {
                boolean retryable = hse.statusCode == 408 || hse.statusCode == 429 || hse.statusCode >= 500;
                if (!retryable || attempt >= 4) throw hse;
                Thread.sleep(Math.min(8000L, 1500L * attempt));
            } catch (IOException ioe) {
                if (attempt >= 4) throw ioe;
                Thread.sleep(Math.min(8000L, 1500L * attempt));
            }
        }
    }

    @Override
    public void onDestroy() {
        activeInstance = null;
        synchronized (schedulerLock) {
            schedulerLock.notifyAll();
        }
        releaseWakeLock();
        if (executor != null) executor.shutdownNow();
        if (scanExecutor != null) scanExecutor.shutdownNow();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
