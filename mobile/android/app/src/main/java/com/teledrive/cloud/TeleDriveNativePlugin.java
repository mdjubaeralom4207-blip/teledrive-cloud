package com.teledrive.cloud;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.webkit.CookieManager;

import androidx.activity.result.ActivityResult;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;

@CapacitorPlugin(name = "TeleDriveNative")
public class TeleDriveNativePlugin extends Plugin {
    private static final String BASE_URL = "https://teledrive-cloud.onrender.com";

    private void startServiceCompat(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
        } else {
            getContext().startService(intent);
        }
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        getActivity(),
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        9001
                );
            }
        }
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void getAppVersion(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("versionCode", 5);
        ret.put("versionName", "2.3");
        call.resolve(ret);
    }

    @PluginMethod
    public void getTransferSettings(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("maxUploads", TransferPrefs.getMaxUploads(getContext()));
        ret.put("maxDownloads", TransferPrefs.getMaxDownloads(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void setTransferSettings(PluginCall call) {
        Integer maxUploads = call.getInt("maxUploads");
        Integer maxDownloads = call.getInt("maxDownloads");
        if (maxUploads != null) {
            TransferPrefs.setMaxUploads(getContext(), maxUploads);
        }
        if (maxDownloads != null) {
            TransferPrefs.setMaxDownloads(getContext(), maxDownloads);
        }
        UploadForegroundService.onConcurrencyLimitChanged();
        DownloadForegroundService.onConcurrencyLimitChanged();

        JSObject ret = new JSObject();
        ret.put("ok", true);
        ret.put("maxUploads", TransferPrefs.getMaxUploads(getContext()));
        ret.put("maxDownloads", TransferPrefs.getMaxDownloads(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void resolveNativeConflict(PluginCall call) {
        String jobId = call.getString("jobId", "");
        String action = call.getString("action", "cancel");
        String newName = call.getString("newName", "");

        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_RESOLVE_CONFLICT);
        i.putExtra("jobId", jobId != null ? jobId : "");
        i.putExtra("action", action != null ? action : "cancel");
        i.putExtra("newName", newName != null ? newName : "");
        getContext().startService(i);

        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startDownload(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String fileName = call.getString("fileName", "download.bin");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (rawUrl == null || rawUrl.isEmpty()) {
            call.reject("Download URL is required");
            return;
        }
        String resolvedUrl = rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
                ? rawUrl
                : BASE_URL + (rawUrl.startsWith("/") ? rawUrl : "/" + rawUrl);
        String cookies = CookieManager.getInstance().getCookie(BASE_URL);

        Intent svc = new Intent(getContext(), DownloadForegroundService.class);
        svc.setAction(DownloadForegroundService.ACTION_START_DOWNLOAD);
        svc.putExtra("url", resolvedUrl);
        svc.putExtra("fileName", fileName);
        svc.putExtra("mimeType", mimeType);
        svc.putExtra("cookies", cookies != null ? cookies : "");
        startServiceCompat(svc);

        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void startForegroundNotice(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_WEB_START);
        i.putExtra("jobId", call.getString("jobId", "web_default"));
        i.putExtra("title", call.getString("title", "Uploading to TeleDrive Cloud"));
        i.putExtra("text", call.getString("text", "Preparing upload..."));
        i.putExtra("progress", call.getInt("progress", 0));
        startServiceCompat(i);
        call.resolve();
    }

    @PluginMethod
    public void updateForegroundNotice(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_WEB_UPDATE);
        i.putExtra("jobId", call.getString("jobId", "web_default"));
        i.putExtra("title", call.getString("title", "Uploading to TeleDrive Cloud"));
        i.putExtra("text", call.getString("text", ""));
        i.putExtra("progress", call.getInt("progress", 0));
        i.putExtra("indeterminate", Boolean.TRUE.equals(call.getBoolean("indeterminate", false)));
        i.putExtra("isPaused", Boolean.TRUE.equals(call.getBoolean("isPaused", false)));
        getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void getNativeUploads(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("jobsJson", UploadForegroundService.getActiveJobsJson().toString());
        ret.put("paused", UploadForegroundService.isCurrentlyPaused());
        call.resolve(ret);
    }

    @PluginMethod
    public void pauseNativeUpload(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_PAUSE_UPLOAD);
        String jobId = call.getString("jobId", "");
        if (jobId != null && !jobId.isEmpty()) {
            i.putExtra("jobId", jobId);
        }
        getContext().startService(i);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void resumeNativeUpload(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_RESUME_UPLOAD);
        String jobId = call.getString("jobId", "");
        if (jobId != null && !jobId.isEmpty()) {
            i.putExtra("jobId", jobId);
        }
        getContext().startService(i);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelNativeUpload(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_CANCEL_UPLOAD);
        String jobId = call.getString("jobId", "");
        if (jobId != null && !jobId.isEmpty()) {
            i.putExtra("jobId", jobId);
        }
        getContext().startService(i);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void retryNativeUpload(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_RETRY_UPLOAD);
        String jobId = call.getString("jobId", "");
        if (jobId != null && !jobId.isEmpty()) {
            i.putExtra("jobId", jobId);
        }
        startServiceCompat(i);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void finishForegroundNotice(PluginCall call) {
        Intent i = new Intent(getContext(), UploadForegroundService.class);
        i.setAction(UploadForegroundService.ACTION_WEB_FINISH);
        i.putExtra("jobId", call.getString("jobId", ""));
        i.putExtra("title", call.getString("title", ""));
        i.putExtra("text", call.getString("text", ""));
        getContext().startService(i);
        call.resolve();
    }

    @PluginMethod
    public void pickAndUploadInBackground(PluginCall call) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("*/*");
        picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, picker, "onFilesPicked");
    }

    @PluginMethod
    public void pickAndUploadFolder(PluginCall call) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        picker.addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                        | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );
        startActivityForResult(call, picker, "onFolderPicked");
    }

    @ActivityCallback
    private void onFolderPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK
                || result.getData() == null
                || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("folderName", "");
            call.resolve(ret);
            return;
        }

        Uri treeUri = result.getData().getData();
        try {
            getContext().getContentResolver().takePersistableUriPermission(
                    treeUri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
            );
        } catch (Exception ignored) {
        }

        String rootFolderName = "";
        try {
            String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
            Uri rootDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
            try (Cursor c = getContext().getContentResolver().query(
                    rootDocUri,
                    new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME},
                    null,
                    null,
                    null
            )) {
                if (c != null && c.moveToFirst()) {
                    String dn = c.getString(0);
                    if (dn != null && !dn.trim().isEmpty()) {
                        rootFolderName = dn.trim();
                    }
                }
            }
            if (rootFolderName.isEmpty() && treeDocId != null) {
                int colonIdx = treeDocId.lastIndexOf(':');
                String tail = colonIdx >= 0 ? treeDocId.substring(colonIdx + 1) : treeDocId;
                int slashIdx = tail.lastIndexOf('/');
                String seg = slashIdx >= 0 ? tail.substring(slashIdx + 1) : tail;
                if (!seg.trim().isEmpty()) {
                    rootFolderName = seg.trim();
                }
            }
        } catch (Exception ignored) {
        }
        if (rootFolderName.isEmpty()) {
            rootFolderName = "Uploaded Folder";
        }

        String cookies = CookieManager.getInstance().getCookie(BASE_URL);
        String folderId = call.getString("folderId", "");

        Intent svc = new Intent(getContext(), UploadForegroundService.class);
        svc.setAction(UploadForegroundService.ACTION_NATIVE_FOLDER_UPLOAD);
        svc.setClipData(ClipData.newRawUri("folder", treeUri));
        svc.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        svc.putExtra("treeUri", treeUri);
        svc.putExtra("folderId", folderId);
        svc.putExtra("rootFolderName", rootFolderName);
        svc.putExtra("cookies", cookies != null ? cookies : "");
        svc.putExtra("baseUrl", BASE_URL);
        startServiceCompat(svc);

        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("folderName", rootFolderName);
        call.resolve(ret);
    }

    @ActivityCallback
    private void onFilesPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("count", 0);
            call.resolve(ret);
            return;
        }

        Intent data = result.getData();
        ArrayList<Uri> uris = new ArrayList<>();
        if (data.getClipData() != null) {
            ClipData cd = data.getClipData();
            for (int i = 0; i < cd.getItemCount(); i++) {
                Uri u = cd.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }

        if (uris.isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            ret.put("count", 0);
            call.resolve(ret);
            return;
        }

        for (Uri u : uris) {
            try {
                getContext().getContentResolver().takePersistableUriPermission(
                        u,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                );
            } catch (Exception ignored) {
            }
        }

        String cookies = CookieManager.getInstance().getCookie(BASE_URL);
        String folderId = call.getString("folderId", "");

        Intent svc = new Intent(getContext(), UploadForegroundService.class);
        svc.setAction(UploadForegroundService.ACTION_NATIVE_UPLOAD);
        svc.putParcelableArrayListExtra("uris", uris);
        svc.putExtra("folderId", folderId);
        svc.putExtra("cookies", cookies != null ? cookies : "");
        svc.putExtra("baseUrl", BASE_URL);
        startServiceCompat(svc);

        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("count", uris.size());
        call.resolve(ret);
    }
}
