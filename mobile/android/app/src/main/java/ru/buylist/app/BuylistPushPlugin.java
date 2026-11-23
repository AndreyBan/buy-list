package ru.buylist.app;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailabilityLight;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(name = "BuylistPush", permissions = {
    @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public class BuylistPushPlugin extends Plugin {
    private PluginCall pendingEnable;
    private final BroadcastReceiver tokenChanged = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            notifyListeners("tokenChanged", new JSObject());
        }
    };

    @Override
    public void load() {
        ContextCompat.registerReceiver(getContext(), tokenChanged, new IntentFilter(PushState.TOKEN_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(tokenChanged);
    }

    private boolean available() {
        return !FirebaseApp.getApps(getContext()).isEmpty()
            && GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(getContext()) == ConnectionResult.SUCCESS;
    }

    private JSObject status(String user) {
        synchronized (PushState.class) {
            PushState state = new PushState(getContext());
            JSObject result = new JSObject();
            result.put("available", available());
            result.put("permitted", state.permitted());
            result.put("enabled", !user.isEmpty() && user.equals(state.user()));
            return result;
        }
    }

    @PluginMethod
    public void state(PluginCall call) {
        call.resolve(status(call.getString("userId", "")));
    }

    @PluginMethod
    public void enable(PluginCall call) {
        if (available() && Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            synchronized (PushState.class) {
                pendingEnable = call;
            }
            requestPermissionForAlias("notifications", call, "onNotificationPermission");
        } else {
            activate(call, false);
        }
    }

    @PermissionCallback
    private void onNotificationPermission(PluginCall call) {
        activate(call, true);
    }

    private void activate(PluginCall call, boolean fromPermission) {
        String user = call.getString("userId", "");
        synchronized (PushState.class) {
            PushState state = new PushState(getContext());
            if ((!fromPermission || pendingEnable == call) && !user.isEmpty() && available() && state.permitted()) {
                state.ensureChannel();
                state.enable(user);
                FirebaseMessaging.getInstance().setAutoInitEnabled(true);
            }
            if (pendingEnable == call) pendingEnable = null;
        }
        call.resolve(status(user));
    }

    @PluginMethod
    public void registration(PluginCall call) {
        String user = call.getString("userId", "");
        JSObject binding;
        long revision;
        synchronized (PushState.class) {
            PushState state = new PushState(getContext());
            if (user.isEmpty() || !user.equals(state.user()) || !available() || !state.permitted()) {
                call.resolve(new JSObject());
                return;
            }
            state.setBaseUrl(call.getString("baseUrl", ""));
            binding = state.binding();
            revision = state.revision();
        }
        FirebaseMessaging.getInstance().getToken().addOnCompleteListener((task) -> {
            synchronized (PushState.class) {
                PushState state = new PushState(getContext());
                if (!state.matches(user, binding.getString("bindingId")) || !state.permitted()) {
                    call.resolve(new JSObject());
                } else if (task.isSuccessful()) {
                    // onNewToken may already have supplied a more recent result.
                    if (state.revision() == revision) state.rememberToken(task.getResult());
                    call.resolve(state.registration());
                } else {
                    call.reject("Could not get a push token");
                }
            }
        });
    }

    @PluginMethod
    public void disable(PluginCall call) {
        String user = call.getString("userId", "");
        synchronized (PushState.class) {
            pendingEnable = null;
            PushState state = new PushState(getContext());
            if (user.equals(state.user())) {
                JSObject binding = state.binding();
                clear(state);
                binding.put("revision", state.revision());
                call.resolve(binding);
            } else {
                call.resolve(new JSObject());
            }
        }
    }

    @PluginMethod
    public void reconcile(PluginCall call) {
        synchronized (PushState.class) {
            String user = call.getString("userId", "");
            PushState state = new PushState(getContext());
            if (pendingEnable != null && !user.equals(pendingEnable.getString("userId"))) pendingEnable = null;
            if (user.isEmpty() || !user.equals(state.user())) clear(state);
        }
        call.resolve();
    }

    private void clear(PushState state) {
        state.clear();
        if (!FirebaseApp.getApps(getContext()).isEmpty()) FirebaseMessaging.getInstance().setAutoInitEnabled(false);
    }

    @PluginMethod
    public void takeTarget(PluginCall call) {
        JSObject target = take(getActivity().getIntent());
        call.resolve(target == null ? new JSObject() : target);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        JSObject target = take(intent);
        if (target != null) notifyListeners("target", target, true);
    }

    private JSObject take(Intent intent) {
        if (intent == null || !PushState.OPEN_LIST.equals(intent.getAction())) return null;
        synchronized (PushState.class) {
            String id = intent.getStringExtra("deliveryId");
            String user = intent.getStringExtra("userId");
            String group = intent.getStringExtra("groupId");
            String list = intent.getStringExtra("list");
            String binding = intent.getStringExtra("bindingId");
            intent.removeExtra("deliveryId");
            intent.removeExtra("bindingId");
            PushState state = new PushState(getContext());
            if (id == null || !state.matches(user, binding)) return null;
            JSObject target = new JSObject();
            target.put("userId", user);
            target.put("groupId", group);
            target.put("list", list);
            return target;
        }
    }
}
