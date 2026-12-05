package org.fishersafety.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import java.util.Locale;

/**
 * Sounds the SOS siren on the ALARM stream (loud even in silent mode) for up to 2 minutes and shows a
 * notification saying how far away and in which direction the person is. Tapping it opens the app on the alert;
 * the Stop action silences it.
 */
public final class SosAlarmService extends Service {
    static final String ACTION_START = "org.fishersafety.app.SOS_START";
    static final String ACTION_STOP = "org.fishersafety.app.SOS_STOP";
    static final String CHANNEL = "sos_alarm";
    private static final int NOTIFICATION_ID = 911;
    private static final long MAX_RING_MS = 2 * 60 * 1000;
    private AlarmPlayer alarm;
    private final Handler handler = new Handler(Looper.getMainLooper());

    static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL, c.getString(R.string.sos_channel), NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription(c.getString(R.string.sos_channel_desc));
        ch.enableVibration(true);
        ch.setVibrationPattern(new long[]{0, 1000, 400, 1000, 400, 1000});
        ch.setBypassDnd(true);
        ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        ch.setSound(null, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()); // the siren plays itself
        nm.createNotificationChannel(ch);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_STOP.equals(intent.getAction())) { stopSelf(); return START_NOT_STICKY; }
        ensureChannel(this);
        String id = intent.getStringExtra("id");
        double km = parse(intent.getStringExtra("distanceKm"));
        double bearing = parse(intent.getStringExtra("bearing"));
        String[] dirs = getResources().getStringArray(R.array.sos_dirs);
        String dir = dirs[(int) Math.round(bearing / 45.0) % 8];
        String body = getString(R.string.sos_body, bangla(String.format(Locale.US, km < 10 ? "%.1f" : "%.0f", km)), dir);

        Intent open = new Intent(this, MainActivity.class).putExtra("sosId", id)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openPi = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stopPi = PendingIntent.getService(this, 2, new Intent(this, SosAlarmService.class).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(R.drawable.ic_stat_sos)
                .setContentTitle(getString(R.string.sos_title))
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setCategory(Notification.CATEGORY_ALARM)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setColor(0xFFD81F26)
                .setContentIntent(openPi)
                .setFullScreenIntent(openPi, true)
                .setDeleteIntent(stopPi)
                .setAutoCancel(true)
                .addAction(new Notification.Action.Builder(null, getString(R.string.sos_stop), stopPi).build());
        Notification n = b.build();
        n.flags |= Notification.FLAG_INSISTENT;
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        else startForeground(NOTIFICATION_ID, n);

        if (alarm == null) alarm = new AlarmPlayer(this);
        alarm.start();
        handler.removeCallbacksAndMessages(null);
        handler.postDelayed(this::stopSelf, MAX_RING_MS);
        return START_NOT_STICKY;
    }

    /** Stops the ringing (called when the app opens on the alert). */
    static void stop(Context c) {
        try { c.startService(new Intent(c, SosAlarmService.class).setAction(ACTION_STOP)); } catch (RuntimeException ignored) { }
    }

    @Override public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (alarm != null) alarm.stop();
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_DETACH); else stopForeground(false);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    private static double parse(String s) { try { return Double.parseDouble(s); } catch (Exception e) { return 0; } }
    private static String bangla(String s) {
        StringBuilder out = new StringBuilder();
        for (char ch : s.toCharArray()) out.append(ch >= '0' && ch <= '9' ? (char) ('০' + (ch - '0')) : ch);
        return out.toString();
    }
}
