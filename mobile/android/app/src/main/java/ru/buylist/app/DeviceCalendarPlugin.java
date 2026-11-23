package ru.buylist.app;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.UUID;

@CapacitorPlugin(name = "BuylistDeviceCalendar", permissions = {
    @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR })
})
public class DeviceCalendarPlugin extends Plugin {
    static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("buylist_device_calendar", Context.MODE_PRIVATE);
    }

    static boolean permitted(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_CALENDAR) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void status(PluginCall call) {
        SharedPreferences prefs = settings(getContext());
        boolean own = call.getString("userId", "").equals(prefs.getString("user", ""));
        JSObject result = new JSObject();
        result.put("permitted", permitted(getContext()));
        result.put("configured", own && !prefs.getString("user", "").isEmpty());
        synchronized (DeviceCalendarPlugin.class) {
            String device = prefs.getString("device", "");
            if (device.isEmpty()) {
                device = UUID.randomUUID().toString();
                prefs.edit().putString("device", device).apply();
            }
            result.put("deviceId", device);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void list(PluginCall call) {
        if (permitted(getContext())) readCalendars(call);
        else requestPermissionForAlias("calendar", call, "readCalendars");
    }

    @PermissionCallback
    private void readCalendars(PluginCall call) {
        JSObject result = new JSObject();
        boolean granted = getPermissionState("calendar") == PermissionState.GRANTED;
        result.put("permitted", granted);
        if (granted) {
            try {
                result.put("calendars", DeviceCalendarStore.calendars(getContext()));
            } catch (RuntimeException error) {
                call.reject("Could not read Android calendars");
                return;
            }
        }
        call.resolve(result);
    }

    @PluginMethod
    public void select(PluginCall call) {
        Context context = getContext();
        String id = call.getString("calendarId", "");
        String user = call.getString("userId", "");
        String base = call.getString("baseUrl", "");
        Uri url = Uri.parse(base);
        boolean debug = (context.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!user.matches("[a-zA-Z0-9]+") || !id.matches("[0-9]{1,19}") || url.getHost() == null
            || !("https".equals(url.getScheme()) || (debug && "http".equals(url.getScheme()))) || !permitted(context)) {
            call.reject("Calendar unavailable");
            return;
        }
        synchronized (DeviceCalendarPlugin.class) {
            try {
                if (!DeviceCalendarStore.writable(context, id)) {
                    call.reject("Calendar is no longer writable");
                    return;
                }
                SharedPreferences prefs = settings(context);
                // Only attach the device. PocketBase assigns each event its calendar at ingestion.
                prefs.edit().putString("user", user).putString("base", base)
                    .putBoolean("paused", false).putLong("revision", prefs.getLong("revision", 0) + 1).apply();
            } catch (RuntimeException error) {
                call.reject("Could not choose Android calendar");
                return;
            }
        }
        DeviceCalendarSync.schedule(context);
        call.resolve();
    }

    @PluginMethod
    public void sync(PluginCall call) {
        Context context = getContext();
        String user = call.getString("userId", "");
        synchronized (DeviceCalendarPlugin.class) {
            SharedPreferences prefs = settings(context);
            if (!user.isEmpty() && user.equals(prefs.getString("user", "")) && permitted(context)) {
                prefs.edit().putBoolean("paused", false).apply();
                DeviceCalendarSync.schedule(context);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void pause(PluginCall call) {
        synchronized (DeviceCalendarPlugin.class) {
            SharedPreferences prefs = settings(getContext());
            prefs.edit().putBoolean("paused", true).putLong("revision", prefs.getLong("revision", 0) + 1).apply();
            DeviceCalendarSync.cancel(getContext());
        }
        call.resolve();
    }
}
