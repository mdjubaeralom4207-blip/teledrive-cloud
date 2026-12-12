package com.teledrive.cloud;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
    private static final String BASE_URL = "https://teledrive-cloud-ci5y.vercel.app";
    private static final String EXTRA_SHARE_HANDLED = "td_share_handled";
    private static volatile String lastShareSignature = "";
    private static volatile long lastShareTimeMs = 0L;
    private long lastBackPressMs = 0L;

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

    private final BroadcastReceiver uploadProgressReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (bridge == null || bridge.getWebView() == null || intent == null) return;
            try {
                JSONObject payload = new JSONObject();
                String jobStr = intent.getStringExtra("job");
                String jobsStr = intent.getStringExtra("jobs");
                if (jobStr != null && !jobStr.isEmpty()) {
                    payload.put("job", new JSONObject(jobStr));
                }
                if (jobsStr != null && !jobsStr.isEmpty()) {
                    payload.put("jobs", new JSONArray(jobsStr));
                }
                final String js = "window.dispatchEvent(new CustomEvent('teledrive-native-progress', { detail: " + payload.toString() + " }))";
                bridge.getWebView().post(() -> bridge.getWebView().evaluateJavascript(js, null));
            } catch (Exception ignored) {
            }
        }
    };

    private final BroadcastReceiver uploadControlReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (bridge == null || bridge.getWebView() == null || intent == null) return;
            try {
                String command = intent.getStringExtra("command");
                if (command == null || command.isEmpty()) return;
                String jobId = intent.getStringExtra("jobId");
                JSONObject payload = new JSONObject();
                payload.put("command", command);
                if (jobId != null && !jobId.isEmpty()) {
                    payload.put("jobId", jobId);
                }
                final String js = "window.dispatchEvent(new CustomEvent('teledrive-native-upload-control', { detail: " + payload.toString() + " }))";
                bridge.getWebView().post(() -> bridge.getWebView().evaluateJavascript(js, null));
            } catch (Exception ignored) {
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

        registerReceiverCompat(uploadDoneReceiver, new IntentFilter(UploadForegroundService.ACTION_BROADCAST_DONE));
        registerReceiverCompat(uploadProgressReceiver, new IntentFilter(UploadForegroundService.ACTION_BROADCAST_PROGRESS));
        registerReceiverCompat(uploadControlReceiver, new IntentFilter(UploadForegroundService.ACTION_BROADCAST_CONTROL));

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (bridge != null && bridge.getWebView() != null) {
                    bridge.getWebView().evaluateJavascript(
                            "(function(){ try { return typeof window.__teledriveBackPress === 'function' ? String(window.__teledriveBackPress()) : 'EXIT'; } catch(e) { return 'EXIT'; } })()",
                            value -> {
                                String cleaned = value != null ? value.replace("\"", "").trim() : "EXIT";
                                if ("HANDLED".equals(cleaned)) {
                                    return;
                                }
                                long now = System.currentTimeMillis();
                                if (now - lastBackPressMs < 2000L) {
                                    finish();
                                } else {
                                    lastBackPressMs = now;
                                    Toast.makeText(MainActivity.this, "Press back again to exit", Toast.LENGTH_SHORT).show();
                                }
                            }
                    );
                } else {
                    finish();
                }
            }
        });

        setupNativeDownloadListener();
        handleShareIntent(getIntent());
    }

    private void registerReceiverCompat(BroadcastReceiver receiver, IntentFilter filter) {
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(receiver, filter);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleShareIntent(intent);
    }

    @Override
    public void onDestroy() {
        for (BroadcastReceiver r : new BroadcastReceiver[]{uploadDoneReceiver, uploadProgressReceiver, uploadControlReceiver}) {
            try {
                unregisterReceiver(r);
            } catch (Exception ignored) {
            }
        }
        super.onDestroy();
    }

    private String extractFileName(String url, String contentDisposition, String mimeType) {
        if (contentDisposition != null && !contentDisposition.isEmpty()) {
            try {
                Matcher utf8Matcher = Pattern.compile("filename\\*=UTF-8''([^;\\r\\n]+)", Pattern.CASE_INSENSITIVE)
                        .matcher(contentDisposition);
                if (utf8Matcher.find()) {
                    String decoded = URLDecoder.decode(utf8Matcher.group(1).trim(), "UTF-8");
                    if (!decoded.isEmpty()) return decoded;
                }
                Matcher plainMatcher = Pattern.compile("filename=\"?([^\";\\r\\n]+)\"?", Pattern.CASE_INSENSITIVE)
                        .matcher(contentDisposition);
                if (plainMatcher.find()) {
                    String candidate = plainMatcher.group(1).trim();
                    if (!candidate.isEmpty()) return candidate;
                }
            } catch (Exception ignored) {
            }
        }
        try {
            Uri parsed = Uri.parse(url);
            String lastSeg = parsed.getLastPathSegment();
            if (lastSeg != null && lastSeg.contains(".")
                    && !lastSeg.matches("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}.*")) {
                String decoded = URLDecoder.decode(lastSeg, "UTF-8");
                if (!decoded.isEmpty()) return decoded;
            }
        } catch (Exception ignored) {
        }
        return URLUtil.guessFileName(url, contentDisposition, mimeType);
    }

    private void setupNativeDownloadListener() {
        if (bridge == null || bridge.getWebView() == null) return;
        bridge.getWebView().setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (url == null || url.startsWith("blob:") || url.startsWith("data:")
                    || url.contains("/tg-download/") || url.contains("/tg-stream/")) {
                return;
            }
            try {
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies == null || cookies.isEmpty()) {
                    cookies = CookieManager.getInstance().getCookie(BASE_URL);
                }
                String fileName = extractFileName(url, contentDisposition, mimeType);

                Intent svc = new Intent(this, DownloadForegroundService.class);
                svc.setAction(DownloadForegroundService.ACTION_START_DOWNLOAD);
                svc.putExtra("url", url);
                svc.putExtra("fileName", fileName);
                svc.putExtra("mimeType", mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
                svc.putExtra("cookies", cookies != null ? cookies : "");
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    startForegroundService(svc);
                } else {
                    startService(svc);
                }
                Toast.makeText(this, "Downloading " + fileName + "...", Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                Toast.makeText(this, "Download failed: " + e.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void handleShareIntent(Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (intent.getBooleanExtra(EXTRA_SHARE_HANDLED, false)) return;

        String action = intent.getAction();
        Set<Uri> uniqueSet = new LinkedHashSet<>();

        if (Intent.ACTION_SEND.equals(action)) {
            Uri uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) uniqueSet.add(uri);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) {
                for (Uri u : list) {
                    if (u != null) uniqueSet.add(u);
                }
            }
        }

        if (uniqueSet.isEmpty()) return;

        ArrayList<String> sigParts = new ArrayList<>();
        for (Uri u : uniqueSet) {
            sigParts.add(u.toString());
        }
        Collections.sort(sigParts);
        String signature = action + "|" + TextUtils.join("|", sigParts);
        long now = System.currentTimeMillis();
        if (signature.equals(lastShareSignature) && (now - lastShareTimeMs) < 10000L) {
            intent.putExtra(EXTRA_SHARE_HANDLED, true);
            return;
        }

        String cookies = CookieManager.getInstance().getCookie(BASE_URL);
        if (cookies == null || cookies.isEmpty()) {
            Toast.makeText(this, "Please sign in to TeleDrive Cloud first, then share again.", Toast.LENGTH_LONG).show();
            return;
        }

        lastShareSignature = signature;
        lastShareTimeMs = now;
        intent.putExtra(EXTRA_SHARE_HANDLED, true);
        setIntent(new Intent(Intent.ACTION_MAIN));

        ArrayList<Uri> uris = new ArrayList<>(uniqueSet);
        for (Uri u : uris) {
            try {
                getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) {
            }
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
