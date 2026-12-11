package com.teledrive.cloud;

import android.content.Context;
import android.content.SharedPreferences;

public final class TransferPrefs {
    public static final String PREFS_NAME = "teledrive_transfer_prefs";
    public static final String KEY_MAX_UPLOADS = "max_concurrent_uploads";
    public static final String KEY_MAX_DOWNLOADS = "max_concurrent_downloads";

    public static final int MIN_CONCURRENCY = 1;
    public static final int MAX_CONCURRENCY = 10;
    public static final int DEFAULT_CONCURRENCY = 3;

    private TransferPrefs() {
    }

    public static int clamp(int value) {
        if (value < MIN_CONCURRENCY) return MIN_CONCURRENCY;
        if (value > MAX_CONCURRENCY) return MAX_CONCURRENCY;
        return value;
    }

    public static int getMaxUploads(Context ctx) {
        if (ctx == null) return DEFAULT_CONCURRENCY;
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return clamp(prefs.getInt(KEY_MAX_UPLOADS, DEFAULT_CONCURRENCY));
    }

    public static void setMaxUploads(Context ctx, int value) {
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putInt(KEY_MAX_UPLOADS, clamp(value)).apply();
    }

    public static int getMaxDownloads(Context ctx) {
        if (ctx == null) return DEFAULT_CONCURRENCY;
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return clamp(prefs.getInt(KEY_MAX_DOWNLOADS, DEFAULT_CONCURRENCY));
    }

    public static void setMaxDownloads(Context ctx, int value) {
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putInt(KEY_MAX_DOWNLOADS, clamp(value)).apply();
    }
}
