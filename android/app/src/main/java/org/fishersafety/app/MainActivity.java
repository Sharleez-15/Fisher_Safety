package org.fishersafety.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;
import android.net.Uri;
import android.content.Intent;
import android.widget.TextView;
import android.widget.LinearLayout;
import android.widget.Button;
import android.view.View;
import android.location.LocationManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.app.AlertDialog;
import android.os.Build;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.os.Environment;
import android.provider.Settings;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import java.io.File;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

/**
 * Secure HTTPS shell for the hosted Jele Barta application.
 * Weather credentials stay on the Node backend, never in this Android app.
 */
public final class MainActivity extends Activity {
    private static final int LOCATION_REQUEST = 44;
    private static final int NOTIFY_REQUEST = 45;
    private static final int CAMERA_REQUEST = 46;
    private static final int FILE_CHOOSER = 47;
    private static WeakReference<MainActivity> current = new WeakReference<>(null);
    private static volatile boolean resumed;
    private WebView webView;
    private String pendingOrigin;
    private GeolocationPermissions.Callback pendingGeoCallback;
    private PermissionRequest pendingCamera;
    private ValueCallback<Uri[]> pendingFiles;
    // In-app update: the APK is downloaded by Android's DownloadManager, then handed to the system installer.
    private static final String UPDATE_FILE = "jele-barta-update.apk";
    private long updateDownload = -1;
    private boolean waitingForInstallPermission;
    private BroadcastReceiver updateReceiver;
    private final String origin = BuildConfig.FISHER_BASE_URL;
    private AlarmPlayer alarm;
    /** True only while the main frame shows our own HTTPS origin; the JS bridge ignores calls otherwise. */
    private volatile boolean trustedPage;

    private boolean validUrl(String url) {
        try {
            Uri uri = Uri.parse(url);
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                    && !uri.getHost().isEmpty() && uri.getUserInfo() == null;
        } catch (Exception e) { return false; }
    }

    private boolean sameHost(Uri uri) {
        Uri allowed = Uri.parse(origin);
        return "https".equalsIgnoreCase(uri.getScheme())
                && allowed.getHost() != null
                && allowed.getHost().equalsIgnoreCase(uri.getHost())
                && allowed.getPort() == uri.getPort();
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (!validUrl(origin) || "example.invalid".equalsIgnoreCase(Uri.parse(origin).getHost())) {
            showMessage(getString(R.string.app_name) + ": server is not configured.\n\nSet fisherBaseUrl to your hosted HTTPS app URL in Android Studio (see android/README.md).");
            return;
        }
        webView = new WebView(this);
        setContentView(webView);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        alarm = new AlarmPlayer(this);
        webView.addJavascriptInterface(new NativeBridge(), "FisherNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
                trustedPage = url != null && validUrl(url) && sameHost(Uri.parse(url));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (sameHost(uri)) return false;
                if ("tel".equalsIgnoreCase(uri.getScheme())) {
                    try { startActivity(new Intent(Intent.ACTION_DIAL, uri)); } catch (RuntimeException ignored) { }
                    return true;
                }
                if ("https".equalsIgnoreCase(uri.getScheme())) {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                }
                return true;
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 500) showOffline();
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String requestOrigin, GeolocationPermissions.Callback callback) {
                if (!validUrl(requestOrigin) || !sameHost(Uri.parse(requestOrigin))) {
                    callback.invoke(requestOrigin, false, false);
                    return;
                }
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.ACCESS_FINE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.ACCESS_COARSE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED) {
                    callback.invoke(requestOrigin, true, false);
                } else {
                    pendingOrigin = requestOrigin;
                    pendingGeoCallback = callback;
                    ActivityCompat.requestPermissions(MainActivity.this,
                      new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION},
                      LOCATION_REQUEST);
                }
            }
            /** Camera only, only for our own page (the fish finder); Android asks the user first. Never the microphone. */
            @Override public void onPermissionRequest(PermissionRequest request) {
                String[] wanted = request.getResources();
                boolean cameraOnly = wanted.length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(wanted[0]);
                if (!cameraOnly || !trustedPage || !sameHost(request.getOrigin())) { request.deny(); return; }
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(wanted);
                } else {
                    if (pendingCamera != null) pendingCamera.deny();
                    pendingCamera = request;
                    ActivityCompat.requestPermissions(MainActivity.this, new String[]{Manifest.permission.CAMERA}, CAMERA_REQUEST);
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingCamera == request) pendingCamera = null;
            }
            /** Photo picker for the fish finder's Gallery button (and the camera fallback). */
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!trustedPage) return false;
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER);
                } catch (RuntimeException e) {
                    pendingFiles = null;
                    return false;
                }
                return true;
            }
        });
        current = new WeakReference<>(this);
        SosAlarmService.ensureChannel(this);
        startPush();
        webView.loadUrl(startUrl(getIntent()));
        updateReceiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) {
                if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -2) == updateDownload) onUpdateDownloaded();
            }
        };
        ContextCompat.registerReceiver(this, updateReceiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), ContextCompat.RECEIVER_EXPORTED);
        checkForUpdate(false);
    }

    /** Opens the page on an alert when started from the SOS notification. */
    private String startUrl(Intent intent) {
        String id = intent == null ? null : intent.getStringExtra("sosId");
        if (id != null && id.matches("[A-Za-z0-9_-]{4,40}")) {
            SosAlarmService.stop(this);
            return origin + "?sos=" + id;
        }
        return origin;
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (webView != null && intent.getStringExtra("sosId") != null) webView.loadUrl(startUrl(intent));
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        // Back from "Allow from this source": install the update that is waiting.
        if (waitingForInstallPermission && getPackageManager().canRequestPackageInstalls()) {
            waitingForInstallPermission = false;
            installUpdate();
        }
    }
    @Override protected void onPause() { resumed = false; super.onPause(); }

    // ---------- Nearby SOS push (Firebase Cloud Messaging) ----------
    private boolean pushReady() { return !FirebaseApp.getApps(this).isEmpty(); }

    private void startPush() {
        if (!pushReady()) return;
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token -> {
            getSharedPreferences(SosMessagingService.PREFS, MODE_PRIVATE).edit().putString("fcm_token", token).apply();
            onPushToken(token);
        });
        // Ask once for permission to show alerts (Android 13+); the SOS page has a button for later.
        if (Build.VERSION.SDK_INT >= 33 && !notificationsAllowed()
                && !getSharedPreferences(SosMessagingService.PREFS, MODE_PRIVATE).getBoolean("asked_notify", false)) {
            getSharedPreferences(SosMessagingService.PREFS, MODE_PRIVATE).edit().putBoolean("asked_notify", true).apply();
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFY_REQUEST);
        }
    }

    private boolean notificationsAllowed() {
        return Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private void runPage(String js) {
        if (webView != null && trustedPage) runOnUiThread(() -> webView.evaluateJavascript(js, null));
    }

    /** A new push token: the page registers it with the server. */
    static void onPushToken(String token) {
        MainActivity a = current.get();
        if (a != null) a.runPage("window.SOSNet&&SOSNet.onNativeToken()");
    }

    /** An alert arrived while the app is on screen: the page shows it and sounds the siren. */
    static boolean deliverAlert(String json) {
        MainActivity a = current.get();
        if (a == null || !resumed || a.webView == null || !a.trustedPage) return false;
        a.runPage("window.SOSNet&&SOSNet.onNativeAlert(" + JSONObject.quote(json) + ")");
        return true;
    }

    // ---------- Update check: download the newer APK and open Android's installer ----------
    /** Our own site, or the GitHub branch that holds the APK on the free Firebase plan. */
    private boolean allowedApk(Uri uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null || uri.getHost() == null) return false;
        String host = uri.getHost();
        return sameHost(uri) || "github.com".equalsIgnoreCase(host) || "raw.githubusercontent.com".equalsIgnoreCase(host);
    }

    /** Reads downloads/latest.json. On start it asks first; when the page asks (userAsked) it downloads at once. */
    private void checkForUpdate(boolean userAsked) {
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(origin + "downloads/latest.json").openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000); c.setUseCaches(false);
                if (c.getResponseCode() != 200) return;
                byte[] buf = new byte[16384]; int n, total = 0;
                InputStream in = c.getInputStream();
                while ((n = in.read(buf, total, buf.length - total)) > 0 && total < buf.length) total += n;
                JSONObject v = new JSONObject(new String(buf, 0, total, StandardCharsets.UTF_8));
                int code = v.optInt("versionCode", 0);
                String name = v.optString("versionName", "");
                Uri page = Uri.parse(origin).buildUpon().encodedPath(v.optString("url", "/get")).build();
                String apkUrl = v.optString("apkUrl", "");
                Uri apk = Uri.parse(apkUrl.isEmpty() ? page.toString() : apkUrl);
                boolean direct = !apkUrl.isEmpty() && allowedApk(apk) || apkUrl.isEmpty() && page.getPath() != null && page.getPath().endsWith(".apk") && sameHost(page);
                runOnUiThread(() -> {
                    if (isFinishing()) return;
                    if (code <= BuildConfig.VERSION_CODE) {
                        if (userAsked) Toast.makeText(this, R.string.update_latest, Toast.LENGTH_LONG).show();
                        return;
                    }
                    Runnable go = () -> {
                        if (direct) downloadUpdate(apk, name);
                        else if (sameHost(page)) startActivity(new Intent(Intent.ACTION_VIEW, page));
                    };
                    if (userAsked) { go.run(); return; }
                    new AlertDialog.Builder(this)
                            .setTitle(R.string.update_title)
                            .setMessage(getString(R.string.update_body, name))
                            .setPositiveButton(R.string.update_now, (d, w) -> go.run())
                            .setNegativeButton(R.string.update_later, null)
                            .show();
                });
            } catch (Exception ignored) {
                // No internet: check again next launch.
            } finally { if (c != null) c.disconnect(); }
        }).start();
    }

    private File updateFile() {
        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        return dir == null ? null : new File(dir, UPDATE_FILE);
    }

    private void downloadUpdate(Uri apk, String version) {
        if (updateDownload != -1) { Toast.makeText(this, R.string.update_downloading, Toast.LENGTH_LONG).show(); return; }
        File file = updateFile();
        if (file == null) { updateFailed(); return; }
        if (file.exists() && !file.delete()) { updateFailed(); return; }
        try {
            DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            DownloadManager.Request r = new DownloadManager.Request(apk)
                    .setTitle(getString(R.string.app_name) + " " + version)
                    .setDescription(getString(R.string.update_downloading))
                    .setMimeType("application/vnd.android.package-archive")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                    .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, UPDATE_FILE);
            updateDownload = dm.enqueue(r);
            Toast.makeText(this, R.string.update_downloading, Toast.LENGTH_LONG).show();
        } catch (RuntimeException e) { updateDownload = -1; updateFailed(); }
    }

    private void onUpdateDownloaded() {
        long id = updateDownload;
        updateDownload = -1;
        DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
        boolean ok = false;
        try (Cursor q = dm.query(new DownloadManager.Query().setFilterById(id))) {
            ok = q != null && q.moveToFirst()
                    && q.getInt(q.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_SUCCESSFUL;
        } catch (RuntimeException ignored) { }
        if (ok) installUpdate(); else updateFailed();
    }

    /** Only a newer build of this same app goes to the installer; Android also checks it carries our signature. */
    private void installUpdate() {
        File file = updateFile();
        PackageInfo info = file != null && file.exists() ? getPackageManager().getPackageArchiveInfo(file.getPath(), 0) : null;
        if (info == null || !getPackageName().equals(info.packageName) || PackageInfoCompat.getLongVersionCode(info) <= BuildConfig.VERSION_CODE) {
            updateFailed();
            return;
        }
        if (!getPackageManager().canRequestPackageInstalls()) {
            new AlertDialog.Builder(this)
                    .setTitle(R.string.update_title)
                    .setMessage(R.string.update_allow)
                    .setPositiveButton(R.string.update_open_settings, (d, w) -> {
                        waitingForInstallPermission = true;
                        try {
                            startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                        } catch (ActivityNotFoundException e) { waitingForInstallPermission = false; updateFailed(); }
                    })
                    .setNegativeButton(R.string.update_later, null)
                    .show();
            return;
        }
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", file);
        Intent install = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(install); } catch (ActivityNotFoundException e) { updateFailed(); }
    }

    /** Could not update inside the app: open the download page instead. */
    private void updateFailed() {
        Toast.makeText(this, R.string.update_failed, Toast.LENGTH_LONG).show();
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(origin + "get"))); } catch (RuntimeException ignored) { }
    }

    /**
     * Exposed to the page as window.FisherNative. The SOS siren in index.html calls startAlarm()
     * when the 3-second hold completes and stopAlarm() when the user presses Stop or Cancel.
     */
    private final class NativeBridge {
        @JavascriptInterface public boolean startAlarm() {
            if (!trustedPage || alarm == null) return false;
            boolean started = alarm.start();
            if (started) runOnUiThread(() -> getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON));
            return started;
        }
        @JavascriptInterface public void stopAlarm() {
            if (alarm != null) alarm.stop();
            SosAlarmService.stop(MainActivity.this);
            runOnUiThread(() -> getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON));
        }
        /** Firebase push token for nearby SOS alerts, or "" when push is not set up. */
        @JavascriptInterface public String pushToken() {
            if (!trustedPage) return "";
            return getSharedPreferences(SosMessagingService.PREFS, MODE_PRIVATE).getString("fcm_token", "");
        }
        @JavascriptInterface public boolean notificationsAllowed() { return MainActivity.this.notificationsAllowed(); }
        @JavascriptInterface public void requestNotifications() {
            if (!trustedPage) return;
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT >= 33 && !MainActivity.this.notificationsAllowed())
                    ActivityCompat.requestPermissions(MainActivity.this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFY_REQUEST);
                else startPush();
            });
        }
        @JavascriptInterface public String appVersion() { return BuildConfig.VERSION_NAME; }
        /** The download page's button: fetch and install the newest version inside the app. */
        @JavascriptInterface public boolean installUpdate() {
            if (!trustedPage) return false;
            runOnUiThread(() -> checkForUpdate(true));
            return true;
        }
    }

    private void showMessage(String message) {
        TextView label = new TextView(this);
        label.setText(message);
        label.setTextSize(18);
        label.setPadding(36, 72, 36, 36);
        setContentView(label);
    }

    private void showOffline() {
        if (isFinishing()) return;
        runOnUiThread(() -> {
            LinearLayout layout = new LinearLayout(this);
            layout.setOrientation(LinearLayout.VERTICAL);
            layout.setPadding(32, 72, 32, 32);
            TextView message = new TextView(this);
            message.setText(R.string.offline_message);
            message.setTextSize(18);
            Button retry = new Button(this);
            retry.setText(R.string.retry);
            retry.setOnClickListener(v -> {
                setContentView(webView);
                webView.loadUrl(origin);
            });
            layout.addView(message);
            layout.addView(retry);
            setContentView(layout);
        });
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == NOTIFY_REQUEST) { startPush(); runPage("window.SOSNet&&SOSNet.renderAlerts()"); }
        if (code == CAMERA_REQUEST && pendingCamera != null) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
                pendingCamera.grant(pendingCamera.getResources());
            else pendingCamera.deny();
            pendingCamera = null;
        }
        if (code == LOCATION_REQUEST && pendingGeoCallback != null) {
            boolean allowed = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED ||
                    ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED;
            pendingGeoCallback.invoke(pendingOrigin, allowed, false);
            pendingGeoCallback = null;
            pendingOrigin = null;
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == FILE_CHOOSER && pendingFiles != null) {
            pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            pendingFiles = null;
        }
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        if (updateReceiver != null) { try { unregisterReceiver(updateReceiver); } catch (RuntimeException ignored) { } }
        if (alarm != null) alarm.stop();
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }
}
