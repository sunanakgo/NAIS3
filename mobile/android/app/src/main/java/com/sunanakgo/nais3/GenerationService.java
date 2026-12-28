package com.sunanakgo.nais3;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;

/**
 * Keeps the app running while the queue generates, so generation goes on in the background
 * and with the screen off. The page starts it when a queue starts and stops it once the queue
 * is empty (src/renderer/src/browser/android/background.ts). Its notification shows how far the
 * queue is and can stop it; Android shows it only once the queue has run for a few seconds.
 */
public class GenerationService extends Service {

    private static final String PROGRESS_CHANNEL = "generation";
    private static final String DONE_CHANNEL = "generation_done";
    private static final int PROGRESS_ID = 1;
    private static final int DONE_ID = 2;
    private static final String ACTION_STOP = "com.sunanakgo.nais3.STOP_GENERATION";
    /** Renewed with every update, so a queue that stops moving cannot keep the phone awake */
    private static final long WAKE_LOCK_MS = 15 * 60 * 1000L;

    /** What the progress notification says, in the app's language */
    static final class Progress {

        final String title;
        final String text;
        final String stop;
        final String channel;
        final int done;
        final int total;

        Progress(String title, String text, String stop, String channel, int done, int total) {
            this.title = title;
            this.text = text;
            this.stop = stop;
            this.channel = channel;
            this.done = done;
            this.total = total;
        }
    }

    private static final Object lock = new Object();
    /** The running service; cleared as soon as it starts to stop */
    private static GenerationService instance;
    /** Whether the page wants the service: a start that arrives after a stop ends at once */
    private static boolean wanted;
    /** Android 15+ ended the service's daily time; it can start again once the app is opened */
    private static boolean timedOut;
    private static Progress progress;
    /** The plugin, told when the notification's Stop is tapped */
    private static Runnable stopListener;

    private final Handler main = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock wakeLock;
    private boolean foreground;

    /**
     * Starts the service, or updates its notification while it runs. False when it cannot run:
     * Android starts it only while the app is in front, and limits how long it runs a day.
     */
    static boolean show(Context context, Progress next) {
        synchronized (lock) {
            progress = next;
            if (timedOut) return false;
            wanted = true;
            if (instance != null) {
                GenerationService running = instance;
                running.main.post(running::refresh);
                return true;
            }
        }
        try {
            ContextCompat.startForegroundService(context, new Intent(context, GenerationService.class));
            return true;
        } catch (IllegalStateException | SecurityException e) {
            // ForegroundServiceStartNotAllowedException: the app is in the background (Android 12+)
            return false;
        }
    }

    /** Stops the service, now or as soon as a pending start arrives */
    static void hide() {
        synchronized (lock) {
            wanted = false;
            if (instance != null) {
                GenerationService running = instance;
                running.main.post(running::stopIfUnwanted);
            }
        }
    }

    /** The app is in front again, which gives the service its time back (Android 15+) */
    static void resetTimeout() {
        synchronized (lock) {
            timedOut = false;
        }
    }

    static void setStopListener(Runnable listener) {
        synchronized (lock) {
            stopListener = listener;
        }
    }

    static void clearStopListener(Runnable listener) {
        synchronized (lock) {
            if (stopListener == listener) stopListener = null;
        }
    }

    /**
     * Says that the queue finished, unless notifications are off. silent leaves out the sound,
     * which otherwise follows the channel's setting. False when nothing was shown.
     */
    @SuppressLint("MissingPermission")
    static boolean notifyDone(Context context, String title, String text, boolean silent, String channel) {
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        if (!manager.areNotificationsEnabled()) return false;
        ensureChannel(context, DONE_CHANNEL, channel, NotificationManager.IMPORTANCE_DEFAULT);
        Notification notification = new NotificationCompat.Builder(context, DONE_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_nais)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(openApp(context))
            .setAutoCancel(true)
            .setSilent(silent)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .build();
        try {
            manager.notify(DONE_ID, notification);
            return true;
        } catch (SecurityException e) {
            return false;
        }
    }

    /** Removes the finished notification; the person is looking at the app */
    static void cancelDone(Context context) {
        NotificationManagerCompat.from(context).cancel(DONE_ID);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        synchronized (lock) {
            instance = this;
        }
        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (power != null) {
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NAIS3:generation");
            wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopTapped();
            return START_NOT_STICKY;
        }
        synchronized (lock) {
            // A rapid stopNow() followed by show() can reuse this instance before onDestroy() runs
            instance = this;
        }
        // Started with startForegroundService: it must enter the foreground even to stop at once
        if (!enterForeground()) {
            stopNow();
            return START_NOT_STICKY;
        }
        stopIfUnwanted();
        return START_NOT_STICKY;
    }

    /** Android 15+ allows a data sync service 6 hours a day; generation goes on without it */
    @Override
    public void onTimeout(int startId, int fgsType) {
        synchronized (lock) {
            wanted = false;
            timedOut = true;
        }
        stopNow();
    }

    @Override
    public void onDestroy() {
        main.removeCallbacksAndMessages(null);
        releaseWakeLock();
        synchronized (lock) {
            if (instance == this) instance = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private boolean enterForeground() {
        try {
            ServiceCompat.startForeground(
                this,
                PROGRESS_ID,
                build(currentProgress()),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        } catch (IllegalStateException | SecurityException e) {
            // Not allowed to run now (background start, daily limit): generation goes on without it
            return false;
        }
        foreground = true;
        holdWakeLock();
        return true;
    }

    /** New numbers for the notification; also renews the wake lock */
    private void refresh() {
        if (!foreground) return;
        holdWakeLock();
        try {
            // Updating through startForeground keeps Android's delay before the notification shows
            ServiceCompat.startForeground(
                this,
                PROGRESS_ID,
                build(currentProgress()),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        } catch (IllegalStateException | SecurityException e) {
            // The notification keeps its old numbers; the service still runs
        }
    }

    /** The notification's Stop: the page cancels the queue, which then stops the service */
    private void stopTapped() {
        Runnable listener;
        synchronized (lock) {
            listener = foreground ? stopListener : null;
            if (listener == null) wanted = false;
        }
        if (listener != null) listener.run();
        else stopNow();
    }

    private void stopIfUnwanted() {
        synchronized (lock) {
            if (wanted) return;
        }
        stopNow();
    }

    private void stopNow() {
        synchronized (lock) {
            // A start from now on makes a new service instead of updating this one
            if (instance == this) instance = null;
        }
        if (foreground) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            foreground = false;
        }
        releaseWakeLock();
        stopSelf();
    }

    private static Progress currentProgress() {
        synchronized (lock) {
            return progress != null ? progress : new Progress("", "", "", "", 0, 0);
        }
    }

    private Notification build(Progress shown) {
        ensureChannel(this, PROGRESS_CHANNEL, shown.channel, NotificationManager.IMPORTANCE_LOW);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, PROGRESS_CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_nais)
            .setContentTitle(shown.title)
            .setContentText(shown.text)
            .setContentIntent(openApp(this))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            // A short queue ends before Android would show the notification
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_DEFERRED);
        if (shown.total > 0) builder.setProgress(shown.total, Math.min(shown.done, shown.total), false);
        if (!shown.stop.isEmpty()) {
            Intent stop = new Intent(this, GenerationService.class).setAction(ACTION_STOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            builder.addAction(0, shown.stop, PendingIntent.getService(this, 1, stop, flags));
        }
        return builder.build();
    }

    private void holdWakeLock() {
        // Not reference counted: acquiring again only moves the timeout
        if (wakeLock != null) wakeLock.acquire(WAKE_LOCK_MS);
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }

    /** Creates the channel, or renames it to the app's current language */
    private static void ensureChannel(Context context, String id, String name, int importance) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel channel = new NotificationChannel(id, name.isEmpty() ? "NAIS3" : name, importance);
        // The progress notification is not news; a finished queue is
        if (id.equals(PROGRESS_CHANNEL)) channel.setShowBadge(false);
        // An existing channel keeps its importance and sound; only the name changes
        manager.createNotificationChannel(channel);
    }

    /** Brings the app to the front as the launcher does */
    private static PendingIntent openApp(Context context) {
        Intent intent = new Intent(context, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(context, 0, intent, flags);
    }
}
