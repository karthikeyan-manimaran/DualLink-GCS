package com.duallink.gcs;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Finds / starts DualLink bridges. On the Skydroid H12 the radio bridge runs
 *  locally in Termux (Python); on a phone the app talks to the drone's Wi-Fi
 *  bridge (companion computer) directly. */
final class Bridge {
    static final String LOCAL = "127.0.0.1:8765";
    static final String SCRIPT = "/data/data/com.termux/files/home/DualLink-GCS/bridge/android/boot_radio_bridge.sh";

    private Bridge() {}

    /** true when http://host/api/bridge answers */
    static boolean reachable(String host, int timeoutMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://" + host + "/api/bridge").openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs + 1000);
            c.setUseCaches(false);
            if (c.getResponseCode() != 200) return false;
            InputStream in = c.getInputStream();
            byte[] b = new byte[512];
            while (in.read(b) > 0) { /* drain */ }
            return true;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    static boolean localRunning() { return reachable(LOCAL, 800); }

    static boolean termuxInstalled(Context ctx) {
        try {
            ctx.getPackageManager().getPackageInfo("com.termux", 0);
            return true;
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /** Ask Termux to run the radio-bridge script in the background (RUN_COMMAND API).
     *  Needs allow-external-apps = true in ~/.termux/termux.properties and the
     *  com.termux.permission.RUN_COMMAND permission. Returns an error text or null. */
    static String startLocal(Context ctx) {
        Intent i = new Intent();
        i.setClassName("com.termux", "com.termux.app.RunCommandService");
        i.setAction("com.termux.RUN_COMMAND");
        i.putExtra("com.termux.RUN_COMMAND_PATH", "/data/data/com.termux/files/usr/bin/bash");
        i.putExtra("com.termux.RUN_COMMAND_ARGUMENTS", new String[] { SCRIPT });
        i.putExtra("com.termux.RUN_COMMAND_WORKDIR", "/data/data/com.termux/files/home");
        i.putExtra("com.termux.RUN_COMMAND_BACKGROUND", true);
        try {
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
            return null;
        } catch (SecurityException e) {
            return "Termux refused: allow the permission, and set allow-external-apps = true in Termux";
        } catch (Exception e) {
            return "Termux not available: " + e.getMessage();
        }
    }
}
