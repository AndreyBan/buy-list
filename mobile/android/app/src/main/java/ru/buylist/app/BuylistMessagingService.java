package ru.buylist.app;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.net.Uri;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;

public class BuylistMessagingService extends FirebaseMessagingService {
    @Override
    public void onNewToken(@NonNull String token) {
        synchronized (PushState.class) {
            PushState state = new PushState(this);
            if (state.user().isEmpty()) return;
            state.rememberToken(token);
        }
        PushTokenSync.schedule(this);
        sendBroadcast(new Intent(PushState.TOKEN_CHANGED).setPackage(getPackageName()));
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage message) {
        Map<String, String> data = message.getData();
        String id = data.get("deliveryId");
        String user = data.get("recipientId");
        String binding = data.get("bindingId");
        String group = data.get("groupId");
        String list = data.get("list");
        String title = data.get("title");
        String body = data.get("body");
        if (id == null || group == null || title == null || body == null || !("shopping".equals(list) || "todo".equals(list))) return;

        // Serialize with the plugin's local disable or account switch.
        synchronized (PushState.class) {
            PushState state = new PushState(this);
            if (!state.matches(user, binding) || !state.permitted() || state.wasDelivered(id)) return;
            state.ensureChannel();
            Intent intent = new Intent(this, MainActivity.class).setAction(PushState.OPEN_LIST)
                .setData(Uri.fromParts("buylist-notification", id, null))
                .putExtra("deliveryId", id).putExtra("userId", user).putExtra("bindingId", binding)
                .putExtra("groupId", group).putExtra("list", list);
            PendingIntent open = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE);
            NotificationCompat.Builder notification = new NotificationCompat.Builder(this, PushState.CHANNEL)
                .setSmallIcon(R.drawable.ic_list_notification)
                .setContentTitle(title).setContentText(body).setContentIntent(open)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setAutoCancel(true);
            getSystemService(NotificationManager.class).notify(PushState.TAG_PREFIX + id, 0, notification.build());
            state.rememberDelivery(id);
        }
    }
}
