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

    /** Find DualLink bridges on the local network: UDP broadcast "DUALLINK?" to
     *  port 8765, bridges answer "DUALLINK!{json}" with their HTTP port. Returns
     *  host:port strings in the order they answered (none on failure). */
    static java.util.List<String> discover(Context ctx, int waitMs) {
        java.util.List<String> out = new java.util.ArrayList<String>();
        java.net.DatagramSocket s = null;
        try {
            s = new java.net.DatagramSocket();
            s.setBroadcast(true);
            s.setSoTimeout(200);
            byte[] q = "DUALLINK?".getBytes("UTF-8");
            java.util.List<java.net.InetAddress> dst = new java.util.ArrayList<java.net.InetAddress>();
            dst.add(java.net.InetAddress.getByName("255.255.255.255"));
            try {   // directed broadcast of the Wi-Fi network (some routers drop 255.255.255.255)
                android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager) ctx.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                android.net.DhcpInfo d = wm != null ? wm.getDhcpInfo() : null;
                if (d != null && d.ipAddress != 0 && d.netmask != 0) {
                    int b = (d.ipAddress & d.netmask) | ~d.netmask;
                    byte[] a = { (byte) b, (byte) (b >> 8), (byte) (b >> 16), (byte) (b >> 24) };
                    dst.add(java.net.InetAddress.getByAddress(a));
                }
            } catch (Exception ignored) { }
            long end = System.currentTimeMillis() + waitMs;
            for (java.net.InetAddress a : dst) s.send(new java.net.DatagramPacket(q, q.length, a, 8765));
            byte[] buf = new byte[2048];
            while (System.currentTimeMillis() < end) {
                java.net.DatagramPacket p = new java.net.DatagramPacket(buf, buf.length);
                try { s.receive(p); } catch (java.net.SocketTimeoutException e) { continue; }
                String txt = new String(p.getData(), 0, p.getLength(), "UTF-8");
                if (!txt.startsWith("DUALLINK!")) continue;
                org.json.JSONObject j = new org.json.JSONObject(txt.substring(9));
                String host = p.getAddress().getHostAddress() + ":" + j.optInt("port", 8765);
                if (!out.contains(host)) out.add(host);
            }
        } catch (Exception ignored) {
        } finally {
            if (s != null) s.close();
        }
        return out;
    }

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
