package ru.buylist.app;

import android.content.ContentProviderOperation;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.CalendarContract;
import android.provider.CalendarContract.Calendars;
import android.provider.CalendarContract.Events;
import android.provider.CalendarContract.Reminders;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class DeviceCalendarStore {
    private static final long DURATION = 15 * 60_000L;
    private static final String ZONE = "Europe/Moscow";

    static JSONArray calendars(Context context) {
        JSONArray calendars = new JSONArray();
        String[] columns = { Calendars._ID, Calendars.CALENDAR_DISPLAY_NAME, Calendars.ACCOUNT_NAME };
        try (Cursor rows = context.getContentResolver().query(Calendars.CONTENT_URI, columns,
            Calendars.CALENDAR_ACCESS_LEVEL + " >= ?", new String[] { String.valueOf(Calendars.CAL_ACCESS_CONTRIBUTOR) },
            Calendars.CALENDAR_DISPLAY_NAME)) {
            if (rows == null) return calendars;
            while (rows.moveToNext()) {
                JSONObject calendar = new JSONObject();
                calendar.put("id", rows.getString(0));
                calendar.put("name", rows.getString(1));
                calendar.put("account", rows.getString(2));
                calendars.put(calendar);
            }
        } catch (JSONException error) {
            throw new IllegalStateException(error);
        }
        return calendars;
    }

    static boolean writable(Context context, String calendarId) {
        try (Cursor row = context.getContentResolver().query(Calendars.CONTENT_URI, new String[] { Calendars._ID },
            Calendars._ID + " = ? AND " + Calendars.CALENDAR_ACCESS_LEVEL + " >= ?",
            new String[] { calendarId, String.valueOf(Calendars.CAL_ACCESS_CONTRIBUTOR) }, null)) {
            return row != null && row.moveToFirst();
        }
    }

    static void reconcile(Context context, String user, String device, JSONArray snapshot, long now) throws Exception {
        ContentResolver resolver = context.getContentResolver();
        String prefix = "buylist-reminder://" + user + "/" + device + "/";
        Map<String, Reminder> desired = new LinkedHashMap<>();
        for (int i = 0; i < snapshot.length(); i++) {
            JSONObject entry = snapshot.getJSONObject(i);
            String id = entry.getString("id");
            String title = entry.getString("title");
            long start = entry.getLong("startsAt");
            String calendar = entry.getString("calendarId");
            if (!id.matches("[a-zA-Z0-9]+") || !calendar.matches("[0-9]{1,19}") || title.trim().isEmpty() || start <= 0) {
                throw new JSONException("Invalid calendar reminder");
            }
            if (start > now) desired.put(prefix + id, new Reminder(title, start, calendar));
        }

        Map<String, LocalEvent> found = new HashMap<>();
        ArrayList<Long> remove = new ArrayList<>();
        String[] columns = { Events._ID, Events.CUSTOM_APP_URI, Events.TITLE, Events.DTSTART };
        try (Cursor rows = resolver.query(Events.CONTENT_URI, columns,
            Events.CUSTOM_APP_PACKAGE + " = ? AND " + Events.CUSTOM_APP_URI + " LIKE ? AND " + Events.DTSTART + " > ? AND " + Events.DELETED + " = 0",
            new String[] { context.getPackageName(), prefix + "%", Long.toString(now) }, Events._ID)) {
            if (rows == null) throw new IllegalStateException("Android events are unavailable");
            while (rows.moveToNext()) {
                long id = rows.getLong(0);
                String key = rows.getString(1);
                if (!key.startsWith(prefix)) continue;
                if (!desired.containsKey(key) || found.containsKey(key)) {
                    remove.add(id);
                } else {
                    found.put(key, new LocalEvent(id, rows.getString(2), rows.getLong(3)));
                }
            }
        }

        for (Map.Entry<String, Reminder> entry : desired.entrySet()) {
            String key = entry.getKey();
            Reminder reminder = entry.getValue();
            LocalEvent existing = found.get(key);
            if (existing == null) {
                if (writable(context, reminder.calendar)) create(resolver, context.getPackageName(), key, reminder);
            } else if (existing.start != reminder.start || !reminder.title.equals(existing.title)) {
                ContentValues values = values(reminder);
                resolver.update(eventUri(existing.id), values, null, null);
            }
        }
        for (long id : remove) resolver.delete(eventUri(id), null, null);
    }

    private static ContentValues values(Reminder reminder) {
        ContentValues values = new ContentValues();
        values.put(Events.TITLE, reminder.title);
        values.put(Events.DTSTART, reminder.start);
        values.put(Events.DTEND, reminder.start + DURATION);
        values.put(Events.EVENT_TIMEZONE, ZONE);
        return values;
    }

    private static void create(ContentResolver resolver, String app, String key, Reminder reminder) throws Exception {
        ContentValues values = values(reminder);
        values.put(Events.CALENDAR_ID, reminder.calendar);
        values.put(Events.CUSTOM_APP_PACKAGE, app);
        values.put(Events.CUSTOM_APP_URI, key);
        ArrayList<ContentProviderOperation> batch = new ArrayList<>();
        batch.add(ContentProviderOperation.newInsert(Events.CONTENT_URI).withValues(values).build());
        batch.add(ContentProviderOperation.newInsert(Reminders.CONTENT_URI)
            .withValueBackReference(Reminders.EVENT_ID, 0)
            .withValue(Reminders.METHOD, Reminders.METHOD_ALERT)
            .withValue(Reminders.MINUTES, 0).build());
        resolver.applyBatch(CalendarContract.AUTHORITY, batch);
    }

    private static Uri eventUri(long id) {
        return ContentUris.withAppendedId(Events.CONTENT_URI, id);
    }

    private static final class Reminder {
        final String title;
        final long start;
        final String calendar;

        Reminder(String title, long start, String calendar) {
            this.title = title;
            this.start = start;
            this.calendar = calendar;
        }
    }

    private static final class LocalEvent {
        final long id;
        final String title;
        final long start;

        LocalEvent(long id, String title, long start) {
            this.id = id;
            this.title = title;
            this.start = start;
        }
    }
}
