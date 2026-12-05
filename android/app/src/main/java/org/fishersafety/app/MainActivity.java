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
        checkForUpdate();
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

    @Override protected void onResume() { super.onResume(); resumed = true; }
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

    // ---------- Update check: offer the newer APK from the website ----------
    private void checkForUpdate() {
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
                Uri apk = Uri.parse(origin).buildUpon().encodedPath(v.optString("url", "/get")).build();
                if (code > BuildConfig.VERSION_CODE && sameHost(apk)) runOnUiThread(() -> {
                    if (isFinishing()) return;
                    new AlertDialog.Builder(this)
                            .setTitle(R.string.update_title)
                            .setMessage(getString(R.string.update_body, name))
                            .setPositiveButton(R.string.update_now, (d, w) -> startActivity(new Intent(Intent.ACTION_VIEW, apk)))
                            .setNegativeButton(R.string.update_later, null)
                            .show();
                });
            } catch (Exception ignored) {
                // No internet: check again next launch.
            } finally { if (c != null) c.disconnect(); }
        }).start();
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
        if (alarm != null) alarm.stop();
        if (webView != null) {
            webView.stopLoading();
            webView.destroy();
        }
        super.onDestroy();
    }
}
