package org.fishersafety.app;

import android.content.Intent;
import android.os.Build;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import org.json.JSONObject;

/**
 * Receives nearby SOS alerts from the server (Firebase Cloud Messaging, high priority data messages).
 * The server already picked only phones within 10 km. If the app is on screen the page shows the alert;
 * otherwise a short foreground service sounds the alarm and shows a notification.
 */
public final class SosMessagingService extends FirebaseMessagingService {
    static final String PREFS = "jele_barta";

    @Override public void onNewToken(String token) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString("fcm_token", token).apply();
        MainActivity.onPushToken(token);
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String, String> data = message.getData();
        if (!"sos".equals(data.get("type")) || data.get("id") == null) return;
        if (MainActivity.deliverAlert(new JSONObject(data).toString())) return;   // app open: the page sounds the siren
        Intent alarm = new Intent(this, SosAlarmService.class);
        alarm.setAction(SosAlarmService.ACTION_START);
        for (Map.Entry<String, String> e : data.entrySet()) alarm.putExtra(e.getKey(), e.getValue());
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(alarm); else startService(alarm);
    }
}
