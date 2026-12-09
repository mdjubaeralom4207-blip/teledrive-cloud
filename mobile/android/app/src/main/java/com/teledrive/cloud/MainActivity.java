package com.teledrive.cloud;

import android.Manifest;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

import java.util.ArrayList;

public class MainActivity extends BridgeActivity {
    private static final String BASE_URL = "https://teledrive-cloud.onrender.com";

    private final BroadcastReceiver uploadDoneReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().post(() ->
                        bridge.triggerWindowJSEvent("teledrive-native-upload-done")
                );
            }
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TeleDriveNativePlugin.class);
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.parseColor("#060b19"));
        }

        if (Build.VERSION.SDK_INT >= 33) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        9001
                );
            }
        }

        IntentFilter filter = new IntentFilter(UploadForegroundService.ACTION_BROADCAST_DONE);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(uploadDoneReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(uploadDoneReceiver, filter);
        }

        setupNativeDownloadListener();
        handleShareIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleShareIntent(intent);
    }

    @Override
    public void onDestroy() {
        try {
            unregisterReceiver(uploadDoneReceiver);
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    private void setupNativeDownloadListener() {
        if (bridge == null || bridge.getWebView() == null) return;
        bridge.getWebView().setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null && !cookies.isEmpty()) {
                    request.addRequestHeader("Cookie", cookies);
                }
                if (userAgent != null && !userAgent.isEmpty()) {
                    request.addRequestHeader("User-Agent", userAgent);
                }

                String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
                request.setMimeType(mimeType);
                request.setTitle(fileName);
                request.setDescription("Downloading from TeleDrive Cloud...");
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);

                DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm != null) {
                    dm.enqueue(request);
                    Toast.makeText(this, "Downloading " + fileName + "...", Toast.LENGTH_SHORT).show();
                }
            } catch (Exception e) {
                Toast.makeText(this, "Download failed: " + e.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void handleShareIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        ArrayList<Uri> uris = new ArrayList<>();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) uris.add(uri);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        }

        if (uris.isEmpty()) return;

        String cookies = CookieManager.getInstance().getCookie(BASE_URL);
        if (cookies == null || cookies.isEmpty()) {
            Toast.makeText(this, "Please sign in to TeleDrive Cloud first, then share again.", Toast.LENGTH_LONG).show();
            return;
        }

        Intent svc = new Intent(this, UploadForegroundService.class);
        svc.setAction(UploadForegroundService.ACTION_NATIVE_UPLOAD);
        svc.putParcelableArrayListExtra("uris", uris);
        svc.putExtra("folderId", "");
        svc.putExtra("cookies", cookies);
        svc.putExtra("baseUrl", BASE_URL);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc);
        } else {
            startService(svc);
        }
        Toast.makeText(this, "Uploading " + uris.size() + " shared file(s) in background...", Toast.LENGTH_SHORT).show();
    }
}
