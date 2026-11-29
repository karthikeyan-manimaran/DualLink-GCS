package com.duallink.gcs;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.PowerManager;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;

/**
 * DualLink GCS app.
 *  Skydroid H12 (radio + Wi-Fi): starts the radio bridge in Termux when it is
 *    not running and shows the GCS from it, with the drone's Wi-Fi bridge added.
 *  Phone / tablet (Wi-Fi): no local bridge; shows the GCS straight from the
 *    first reachable Wi-Fi bridge (companion computer) in the list.
 *  Both: holds a low-latency Wi-Fi lock while open (Android's Wi-Fi power
 *  saving otherwise adds 100-600 ms per packet), full screen, screen on.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "duallink";
    private static final String KEY_WIFI_BRIDGES = "wifiBridges";
    private static final String DEFAULT_WIFI_BRIDGES = "";            // empty: find bridges automatically
    private static final String HOTSPOT_BRIDGE = "10.42.0.1:8765";     // companion running its own hotspot (NetworkManager)
    private static final int REQ_PERMS = 1, REQ_FILE = 2;

    private WebView web;
    private LinearLayout overlay;
    private TextView status;
    private final Handler ui = new Handler();
    private WifiManager.WifiLock wifiLock;
    private PowerManager.WakeLock wakeLock;
    private ValueCallback<Uri[]> fileCallback;
    private volatile boolean loading = false, pageLoaded = false;
    private String pageHost = Bridge.LOCAL;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(11, 15, 20));
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        overlay = buildOverlay();
        root.addView(overlay, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        setupWebView();

        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            // Android 10+: WIFI_MODE_FULL_LOW_LATENCY (4); older: FULL_HIGH_PERF
            int mode = Build.VERSION.SDK_INT >= 29 ? 4 : WifiManager.WIFI_MODE_FULL_HIGH_PERF;
            wifiLock = wm.createWifiLock(mode, "duallink:lowlatency");
            wifiLock.setReferenceCounted(false);
        }
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "duallink:link");
            wakeLock.setReferenceCounted(false);
        }
        askPermissions();
    }

    /* ------------------------------------------------------------ startup */
    private void askPermissions() {
        if (Build.VERSION.SDK_INT >= 23) {
            String[] want = Bridge.termuxInstalled(this)
                ? new String[] { "com.termux.permission.RUN_COMMAND", Manifest.permission.WRITE_EXTERNAL_STORAGE }
                : new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE };
            boolean missing = false;
            for (String p : want) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing = true;
            if (missing) { requestPermissions(want, REQ_PERMS); return; }
        }
        connect();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == REQ_PERMS) connect();
    }

    /** H12: make sure the local radio bridge runs and load the GCS from it.
     *  Phone: load the GCS from the first reachable Wi-Fi bridge. */
    private void connect() {
        if (loading) return;
        loading = true;
        final boolean handset = Bridge.termuxInstalled(this);
        showOverlay(handset ? "Starting radio bridge…" : "Looking for the drone's Wi-Fi bridge…");
        new Thread(new Runnable() {
            @Override public void run() {
                String err = null, host = null;
                if (handset) {
                    boolean up = Bridge.localRunning();
                    if (!up) {
                        err = Bridge.startLocal(MainActivity.this);
                        for (int i = 0; i < 40 && !up; i++) {       // Python start-up takes a few seconds
                            sleep(500);
                            up = Bridge.localRunning();
                            if (i % 4 == 0) setStatus("Starting radio bridge… " + (i / 2) + " s");
                        }
                    }
                    if (up) host = Bridge.LOCAL;
                }
                if (host == null) {                                  // phone, or the radio bridge failed
                    for (int round = 0; round < 3 && host == null; round++) {
                        setStatus("Looking for DualLink bridges on this network…");
                        java.util.List<String> cand = Bridge.discover(MainActivity.this, 1500);
                        for (String b : wifiBridges()) if (!cand.contains(b)) cand.add(b);
                        if (!cand.contains(HOTSPOT_BRIDGE)) cand.add(HOTSPOT_BRIDGE);
                        for (String b : cand) {
                            setStatus("Trying " + b + " …");
                            if (Bridge.reachable(b, 2500)) { host = b; break; }
                        }
                    }
                }
                final String use = host, msg = err;
                ui.post(new Runnable() {
                    @Override public void run() {
                        loading = false;
                        if (use != null) load(use);
                        else showOverlay((handset ? "Radio bridge not running" + (msg != null ? ": " + msg : "") + "\nand no Wi-Fi bridge reachable.\n"
                                                  : "No drone Wi-Fi bridge reachable.\n")
                                + "Connect this device to the drone's Wi-Fi network (the companion computer must be on),\n"
                                + "check the address with \"Wi-Fi bridge address\", then tap Retry.");
                    }
                });
            }
        }).start();
    }

    private String[] wifiBridges() {
        String[] a = prefs().getString(KEY_WIFI_BRIDGES, DEFAULT_WIFI_BRIDGES).split("[,\\s]+");
        java.util.ArrayList<String> out = new java.util.ArrayList<String>();
        for (String b : a) if (b.trim().length() > 0) out.add(b.trim());
        return out.toArray(new String[0]);
    }

    /** load the GCS served by host; every other bridge in the list is added as an extra link source */
    private void load(String host) {
        StringBuilder url = new StringBuilder("http://").append(host).append("/");
        String sep = "?";
        for (String b : wifiBridges()) {
            if (b.equals(host)) continue;
            url.append(sep).append("bridge=").append(Uri.encode(b));
            sep = "&";
        }
        url.append("#fly");
        pageHost = host;
        pageLoaded = false;
        web.loadUrl(url.toString());
    }

    /* ------------------------------------------------------------ WebView */
    private void setupWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);           // GCS settings live in localStorage
        s.setDatabaseEnabled(true);
        s.setTextZoom(100);                     // ignore the system font scale: the layout is sized for this screen
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= 21) s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        web.setBackgroundColor(Color.rgb(11, 15, 20));
        web.addJavascriptInterface(new Js(), "DualLinkAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) { return false; }
            @Override public void onPageFinished(WebView v, String url) {
                if (url.startsWith("http://" + pageHost)) { pageLoaded = true; overlay.setVisibility(View.GONE); }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (Build.VERSION.SDK_INT >= 21 && req.isForMainFrame()) {
                    showOverlay("Lost the bridge (" + err.getDescription() + "). Reconnecting…");
                    ui.postDelayed(new Runnable() { @Override public void run() { connect(); } }, 1500);
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try { startActivityForResult(Intent.createChooser(i, "Open file"), REQ_FILE); }
                catch (Exception e) { fileCallback = null; return false; }
                return true;
            }
        });
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == REQ_FILE && fileCallback != null) {
            Uri u = (res == RESULT_OK && data != null) ? data.getData() : null;
            fileCallback.onReceiveValue(u != null ? new Uri[] { u } : null);
            fileCallback = null;
        }
    }

    /** window.DualLinkAndroid: lets the GCS save files (missions, params, logs) */
    final class Js {
        @JavascriptInterface
        public String saveFile(String name, String base64) {
            byte[] data = Base64.decode(base64, Base64.DEFAULT);
            String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
            // public Download/DualLink; newer Android may refuse it: then the app's own folder
            File[] dirs = { new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "DualLink"),
                            getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) };
            for (File dir : dirs) {
                try {
                    if (dir == null || (!dir.isDirectory() && !dir.mkdirs())) continue;
                    File f = new File(dir, safe);
                    FileOutputStream out = new FileOutputStream(f);
                    out.write(data);
                    out.close();
                    return f.getAbsolutePath();
                } catch (Exception ignored) { }
            }
            return "";
        }

        @JavascriptInterface
        public String version() { return "1.2"; }
    }

    /* ------------------------------------------------------------ overlay */
    private LinearLayout buildOverlay() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setGravity(Gravity.CENTER);
        l.setBackgroundColor(Color.rgb(11, 15, 20));
        l.setPadding(40, 40, 40, 40);
        TextView title = new TextView(this);
        title.setText("DualLink GCS");
        title.setTextColor(Color.rgb(46, 166, 255));
        title.setTextSize(24);
        title.setGravity(Gravity.CENTER);
        l.addView(title);
        status = new TextView(this);
        status.setTextColor(Color.rgb(232, 238, 245));
        status.setTextSize(15);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, 24, 0, 24);
        l.addView(status);
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER);
        Button retry = new Button(this);
        retry.setText("Retry");
        retry.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { connect(); } });
        Button set = new Button(this);
        set.setText("Wi-Fi bridge address");
        set.setOnClickListener(new View.OnClickListener() { @Override public void onClick(View v) { editBridges(); } });
        row.addView(retry);
        row.addView(set);
        l.addView(row);
        return l;
    }

    private void showOverlay(String text) {
        status.setText(text);
        overlay.setVisibility(View.VISIBLE);
    }

    private void setStatus(final String text) {
        ui.post(new Runnable() { @Override public void run() { status.setText(text); } });
    }

    private void editBridges() {
        final EditText e = new EditText(this);
        e.setText(prefs().getString(KEY_WIFI_BRIDGES, DEFAULT_WIFI_BRIDGES));
        new AlertDialog.Builder(this)
            .setTitle("Drone Wi-Fi bridge(s)")
            .setMessage("Leave empty: bridges on this network are found automatically. Otherwise host:port of the drone's "
                + "Wi-Fi bridge (companion computer), comma separated, e.g. 192.168.1.50:8765. 10.42.0.1:8765 (companion hotspot) is always tried.")
            .setView(e)
            .setPositiveButton("Save", new DialogInterface.OnClickListener() {
                @Override public void onClick(DialogInterface d, int w) {
                    prefs().edit().putString(KEY_WIFI_BRIDGES, e.getText().toString().trim()).apply();
                    connect();
                }
            })
            .setNegativeButton("Cancel", null)
            .show();
    }

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }

    /* ------------------------------------------------------------ lifecycle */
    @Override
    protected void onResume() {
        super.onResume();
        if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire();
        web.onResume();
        immersive();
    }

    @Override
    protected void onPause() {
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        web.onPause();
        super.onPause();
    }

    @Override
    public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) immersive();
    }

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onBackPressed() {
        if (overlay.getVisibility() != View.VISIBLE && web.canGoBack()) web.goBack();
        else moveTaskToBack(true);                     // keep the GCS (and its links) alive
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) { }
    }
}
