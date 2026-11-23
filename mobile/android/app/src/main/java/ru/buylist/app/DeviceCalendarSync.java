package ru.buylist.app;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public class DeviceCalendarSync extends Worker {
    private static final Object SYNC_LOCK = new Object();
    private static final String PERIODIC = "buylist-device-calendar-periodic";
    private static final String NOW = "buylist-device-calendar-now";

    public DeviceCalendarSync(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void schedule(Context context) {
        Context app = context.getApplicationContext();
        Constraints network = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        WorkManager work = WorkManager.getInstance(app);
        work.enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP,
            new PeriodicWorkRequest.Builder(DeviceCalendarSync.class, 15, TimeUnit.MINUTES).setConstraints(network).build());
        // A pull after an upload must supersede a pull that started before the upload committed.
        work.enqueueUniqueWork(NOW, ExistingWorkPolicy.REPLACE,
            new OneTimeWorkRequest.Builder(DeviceCalendarSync.class).setConstraints(network).build());
    }

    static void cancel(Context context) {
        WorkManager work = WorkManager.getInstance(context.getApplicationContext());
        work.cancelUniqueWork(NOW);
        work.cancelUniqueWork(PERIODIC);
    }

    /** The existing Capacitor PocketBase session. It is cleared by the same sign-out as the UI. */
    private String tokenFor(Context context, String user) {
        String auth = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).getString("pb_auth", "");
        try {
            JSONObject authData = new JSONObject(auth);
            JSONObject record = authData.getJSONObject("record");
            return user.equals(record.optString("id")) ? authData.optString("token") : "";
        } catch (JSONException error) {
            return "";
        }
    }

    @NonNull
    @Override
    public Result doWork() {
        synchronized (SYNC_LOCK) {
            return synchronize();
        }
    }

    private Result synchronize() {
        Context context = getApplicationContext();
        SharedPreferences settings = DeviceCalendarPlugin.settings(context);
        String user;
        String device;
        String base;
        long revision;
        synchronized (DeviceCalendarPlugin.class) {
            if (isStopped() || settings.getBoolean("paused", true) || !DeviceCalendarPlugin.permitted(context)) return Result.success();
            user = settings.getString("user", "");
            device = settings.getString("device", "");
            base = settings.getString("base", "");
            revision = settings.getLong("revision", 0);
        }
        String token = tokenFor(context, user);
        if (user.isEmpty() || device.isEmpty() || base.isEmpty() || token.isEmpty()) return Result.success();

        HttpURLConnection connection = null;
        try {
            URL endpoint = new URL(base.replaceAll("/+$", "") + "/api/buylist/device-calendar?deviceId=" + device);
            connection = (HttpURLConnection) endpoint.openConnection();
            connection.setConnectTimeout(5_000);
            connection.setReadTimeout(10_000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestProperty("Authorization", token);
            int status = connection.getResponseCode();
            if (status == 408 || status == 429 || status >= 500) return retry();
            if (status != 200) return Result.success();
            JSONArray reminders;
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[8192];
                for (int read; (read = input.read(buffer)) >= 0;) output.write(buffer, 0, read);
                reminders = new JSONObject(output.toString(StandardCharsets.UTF_8.name())).getJSONArray("reminders");
            }
            synchronized (DeviceCalendarPlugin.class) {
                if (isStopped() || revision != settings.getLong("revision", 0) || tokenFor(context, user).isEmpty()
                    || !DeviceCalendarPlugin.permitted(context)) return Result.success();
                DeviceCalendarStore.reconcile(context, user, device, reminders, System.currentTimeMillis());
            }
            return Result.success();
        } catch (IOException error) {
            return retry();
        } catch (Exception error) {
            return Result.failure();
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private Result retry() {
        return getRunAttemptCount() < 5 ? Result.retry() : Result.failure();
    }
}
