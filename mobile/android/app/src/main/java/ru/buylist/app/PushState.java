package ru.buylist.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.service.notification.StatusBarNotification;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import java.util.UUID;

final class PushState {
    static final String CHANNEL = "group_items";
    static final String TAG_PREFIX = "group_item:";
    static final String OPEN_LIST = "ru.buylist.app.OPEN_PUSH_LIST";
    static final String TOKEN_CHANGED = "ru.buylist.app.PUSH_TOKEN_CHANGED";
    private static final String DELIVERED = "delivered:";
    private static final long DEDUP_MILLIS = 2 * 60 * 60 * 1000L;

    private final Context context;
    private final SharedPreferences prefs;

    PushState(Context context) {
        this.context = context;
        prefs = context.getSharedPreferences("buylist_push", Context.MODE_PRIVATE);
    }

    String user() {
        return prefs.getString("user", "");
    }

    boolean matches(String userId, String bindingId) {
        return userId != null && !userId.isEmpty() && userId.equals(user()) && bindingId != null
            && bindingId.equals(prefs.getString("binding", null));
    }

    void enable(String userId) {
        if (userId.equals(user())) return;
        clear();
        String installationId = prefs.getString("installation", UUID.randomUUID().toString());
        prefs.edit().putString("installation", installationId)
            .putString("user", userId).putString("binding", UUID.randomUUID().toString())
            .putLong("revision", revision() + 1).commit();
    }

    long revision() {
        return prefs.getLong("revision", 0);
    }

    void rememberToken(String token) {
        if (!token.equals(prefs.getString("token", ""))) {
            prefs.edit().putString("token", token).putLong("revision", revision() + 1).commit();
        }
    }

    void setBaseUrl(String baseUrl) {
        if (!baseUrl.equals(prefs.getString("baseUrl", ""))) prefs.edit().putString("baseUrl", baseUrl).commit();
    }

    String baseUrl() {
        return prefs.getString("baseUrl", "");
    }

    JSObject registration() {
        JSObject data = binding();
        data.put("token", prefs.getString("token", ""));
        return data;
    }

    JSObject binding() {
        JSObject data = new JSObject();
        data.put("installationId", prefs.getString("installation", ""));
        data.put("bindingId", prefs.getString("binding", ""));
        data.put("userId", user());
        data.put("revision", revision());
        return data;
    }

    void clear() {
        if (!user().isEmpty()) {
            prefs.edit().remove("binding").remove("user").remove("baseUrl").remove("token")
                .putLong("revision", revision() + 1).commit();
        }
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        for (StatusBarNotification posted : manager.getActiveNotifications()) {
            if (posted.getTag() != null && posted.getTag().startsWith(TAG_PREFIX)) {
                manager.cancel(posted.getTag(), posted.getId());
            }
        }
    }

    boolean permitted() {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return false;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = context.getSystemService(NotificationManager.class).getNotificationChannel(CHANNEL);
            return channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
        }
        return true;
    }

    void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL, context.getString(R.string.group_items_notification_channel), NotificationManager.IMPORTANCE_DEFAULT);
            context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
    }

    boolean wasDelivered(String id) {
        return id != null && prefs.getLong(DELIVERED + id, 0) > System.currentTimeMillis() - DEDUP_MILLIS;
    }

    void rememberDelivery(String id) {
        long now = System.currentTimeMillis();
        SharedPreferences.Editor editor = prefs.edit().putLong(DELIVERED + id, now);
        prefs.getAll().forEach((key, value) -> {
            if (key.startsWith(DELIVERED) && value instanceof Long && (Long) value < now - DEDUP_MILLIS) editor.remove(key);
        });
        editor.commit();
    }
}
