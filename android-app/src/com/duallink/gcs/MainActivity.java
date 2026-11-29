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
 * DualLink GCS for the Skydroid H12.
 *  - starts the radio bridge in Termux when it is not running,
 *  - holds a high-performance Wi-Fi lock while open (Android's Wi-Fi power
 *    saving otherwise adds 100-600 ms to every packet),
 *  - shows the GCS full screen, connected to the local radio bridge and to the
 *    drone's Wi-Fi bridge (companion computer).
 */
public class MainActivity extends Activity {
    private static final String PREFS = "duallink";
    private static final String KEY_WIFI_BRIDGES = "wifiBridges";
    private static final String DEFAULT_WIFI_BRIDGES = "192.168.0.112:8765";
    private static final int REQ_PERMS = 1, REQ_FILE = 2;

    private WebView web;
    private LinearLayout overlay;
    private TextView status;
    private final Handler ui = new Handler();
    private WifiManager.WifiLock wifiLock;
    private PowerManager.WakeLock wakeLock;
    private ValueCallback<Uri[]> fileCallback;
    private volatile boolean loading = false, pageLoaded = false;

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
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "duallink:lowlatency");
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
            String[] want = { "com.termux.permission.RUN_COMMAND", Manifest.permission.WRITE_EXTERNAL_STORAGE };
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

    /** make sure the local radio bridge runs, then load the GCS */
    private void connect() {
        if (loading) return;
        loading = true;
        showOverlay("Starting radio bridge…");
        new Thread(new Runnable() {
            @Override public void run() {
                String err = null;
                boolean up = Bridge.running();
                if (!up) {
                    err = Bridge.start(MainActivity.this);
                    for (int i = 0; i < 40 && !up; i++) {          // Python start-up takes a few seconds
                        sleep(500);
                        up = Bridge.running();
                        if (i % 4 == 0) setStatus("Starting radio bridge… " + (i / 2) + " s");
                    }
                }
                final boolean ok = up;
                final String msg = err;
                ui.post(new Runnable() {
                    @Override public void run() {
                        loading = false;
                        if (ok) load();
                        else showOverlay("Radio bridge not running.\n" + (msg != null ? msg + "\n" : "")
                                + "Open Termux once and run:\n  bash ~/DualLink-GCS/bridge/android/boot_radio_bridge.sh\nthen tap Retry.");
                    }
                });
            }
        }).start();
    }

    private void load() {
        String bridges = prefs().getString(KEY_WIFI_BRIDGES, DEFAULT_WIFI_BRIDGES);
        StringBuilder url = new StringBuilder(Bridge.LOCAL).append("/");
        String sep = "?";
        for (String b : bridges.split("[,\\s]+")) {
            if (b.trim().isEmpty()) continue;
            url.append(sep).append("bridge=").append(Uri.encode(b.trim()));
            sep = "&";
        }
        url.append("#fly");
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
                if (url.startsWith(Bridge.LOCAL)) { pageLoaded = true; overlay.setVisibility(View.GONE); }
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest req, WebResourceError err) {
                if (Build.VERSION.SDK_INT >= 21 && req.isForMainFrame()) {
                    showOverlay("Lost the radio bridge (" + err.getDescription() + "). Restarting…");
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
            try {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "DualLink");
                if (!dir.isDirectory() && !dir.mkdirs()) return "";
                File f = new File(dir, name.replaceAll("[^A-Za-z0-9._-]", "_"));
                FileOutputStream out = new FileOutputStream(f);
                out.write(Base64.decode(base64, Base64.DEFAULT));
                out.close();
                return f.getAbsolutePath();
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String version() { return "1.0"; }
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
            .setMessage("host:port of the companion computer's bridge, comma separated (e.g. 192.168.0.112:8765, 10.42.0.1:8765).")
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
