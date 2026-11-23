package ru.buylist.app;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

public class PushTokenSync extends Worker {
    public PushTokenSync(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    static void schedule(Context context) {
        Constraints constraints = new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
        OneTimeWorkRequest sync = new OneTimeWorkRequest.Builder(PushTokenSync.class).setConstraints(constraints).build();
        WorkManager.getInstance(context).enqueueUniqueWork("buylist-push-token", ExistingWorkPolicy.REPLACE, sync);
    }

    @NonNull
    @Override
    public Result doWork() {
        JSObject registration;
        String baseUrl;
        synchronized (PushState.class) {
            PushState state = new PushState(getApplicationContext());
            if (state.user().isEmpty()) return Result.success();
            registration = state.registration();
            baseUrl = state.baseUrl();
        }
        if (baseUrl.isEmpty() || registration.getString("token", "").isEmpty()) return Result.success();
        registration.remove("userId");

        HttpURLConnection connection = null;
        try {
            URL endpoint = new URL(baseUrl.replaceAll("/+$", "") + "/api/buylist/push/device/rotate");
            if (!"https".equals(endpoint.getProtocol()) && !"http".equals(endpoint.getProtocol())) return Result.failure();
            connection = (HttpURLConnection) endpoint.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5_000);
            connection.setReadTimeout(5_000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setDoOutput(true);
            byte[] body = registration.toString().getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream stream = connection.getOutputStream()) {
                stream.write(body);
            }
            int status = connection.getResponseCode();
            if (status == 204) return Result.success();
            // 404 can mean the initial signed-in registration has not reached PocketBase yet.
            if (status == 404 || status == 408 || status == 429 || status >= 500) return retry();
            return Result.failure();
        } catch (IOException e) {
            return retry();
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private Result retry() {
        return getRunAttemptCount() < 8 ? Result.retry() : Result.failure();
    }
}
