package org.fishersafety.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * Loud SOS siren on the ALARM audio stream.
 *
 * A web page can only play through the media stream, which silent mode, vibrate mode or a
 * low media volume can mute. Alarm-stream audio still sounds in those modes, so the native
 * app plays the siren here, at full alarm volume, and restores the user's volume afterwards.
 *
 * The siren is synthesized (no sound file): a harsh sawtooth + square pair swept
 * 580–1340 Hz, 4 s slow "wail" then 4 s fast "yelp", looped.
 */
final class AlarmPlayer {
    private static final int SAMPLE_RATE = 44100;
    private static final float SEGMENT_SECONDS = 4f;

    private final Context context;
    private final AudioManager audio;
    private AudioTrack track;
    private AudioFocusRequest focus;
    private int savedAlarmVolume = -1;
    private static short[] sirenPcm;

    AlarmPlayer(Context context) {
        this.context = context.getApplicationContext();
        this.audio = (AudioManager) this.context.getSystemService(Context.AUDIO_SERVICE);
    }

    synchronized boolean isPlaying() { return track != null; }

    /** Starts the siren. Returns false if audio could not start (the web fallback then plays). */
    synchronized boolean start() {
        if (track != null) return true;
        AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
        try {
            if (audio != null) {
                savedAlarmVolume = audio.getStreamVolume(AudioManager.STREAM_ALARM);
                try {
                    audio.setStreamVolume(AudioManager.STREAM_ALARM, audio.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0);
                } catch (SecurityException ignored) {
                    // Some Do Not Disturb policies refuse volume changes; play at the current alarm volume.
                }
                focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                        .setAudioAttributes(attrs)
                        .build();
                audio.requestAudioFocus(focus);
            }
            short[] pcm = siren();
            AudioTrack t = new AudioTrack.Builder()
                    .setAudioAttributes(attrs)
                    .setAudioFormat(new AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build())
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(pcm.length * 2)
                    .build();
            t.write(pcm, 0, pcm.length);
            t.setLoopPoints(0, pcm.length, -1);
            t.play();
            track = t;
            vibrate();
            return true;
        } catch (RuntimeException e) {
            stop();
            return false;
        }
    }

    /** Stops the siren and vibration, and gives the user their alarm volume back. */
    synchronized void stop() {
        if (track != null) {
            try { track.stop(); } catch (IllegalStateException ignored) { }
            track.release();
            track = null;
        }
        Vibrator v = vibrator();
        if (v != null) v.cancel();
        if (audio != null) {
            if (focus != null) { audio.abandonAudioFocusRequest(focus); focus = null; }
            if (savedAlarmVolume >= 0) {
                try { audio.setStreamVolume(AudioManager.STREAM_ALARM, savedAlarmVolume, 0); } catch (SecurityException ignored) { }
                savedAlarmVolume = -1;
            }
        }
    }

    private Vibrator vibrator() {
        return (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
    }

    @SuppressWarnings("deprecation")
    private void vibrate() {
        Vibrator v = vibrator();
        if (v == null || !v.hasVibrator()) return;
        VibrationEffect pattern = VibrationEffect.createWaveform(new long[]{0, 700, 300}, 0);
        if (Build.VERSION.SDK_INT >= 33) {
            v.vibrate(pattern, VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM));
        } else {
            v.vibrate(pattern, new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build());
        }
    }

    /** 8 s loop: 4 s wail (one slow sweep) + 4 s yelp (16 fast sweeps). Built once, then reused. */
    private static synchronized short[] siren() {
        if (sirenPcm != null) return sirenPcm;
        int segment = (int) (SAMPLE_RATE * SEGMENT_SECONDS);
        short[] pcm = new short[segment * 2];
        double phaseA = 0, phaseB = 0;
        final double detune = Math.pow(2, 7 / 1200.0);
        for (int i = 0; i < pcm.length; i++) {
            boolean wail = i < segment;
            double sweepHz = wail ? 1 / SEGMENT_SECONDS : 4.0;
            double x = ((i % segment) / (double) SAMPLE_RATE * sweepHz) % 1.0;
            double tri = x < 0.5 ? 4 * x - 1 : 3 - 4 * x;      // -1 → 1 → -1
            double hz = 960 + 380 * tri;                         // 580–1340 Hz
            phaseA = (phaseA + hz / SAMPLE_RATE) % 1.0;
            phaseB = (phaseB + hz * detune / SAMPLE_RATE) % 1.0;
            double saw = 2 * phaseA - 1;
            double square = phaseB < 0.5 ? 1 : -1;
            double s = 0.55 * saw + 0.35 * square;
            pcm[i] = (short) Math.round(Math.max(-1, Math.min(1, s)) * 32000);
        }
        sirenPcm = pcm;
        return pcm;
    }
}
