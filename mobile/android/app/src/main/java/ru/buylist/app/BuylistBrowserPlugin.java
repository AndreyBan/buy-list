package ru.buylist.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BuylistBrowser")
public class BuylistBrowserPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        Uri url = Uri.parse(call.getString("url", ""));
        if (!"https".equals(url.getScheme()) || !"accounts.google.com".equals(url.getEncodedAuthority())
            || !"/o/oauth2/v2/auth".equals(url.getPath())) {
            call.reject("Invalid Google authorization URL");
            return;
        }

        try {
            Intent browser = new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE);
            getActivity().startActivity(browser);
            call.resolve();
        } catch (ActivityNotFoundException error) {
            call.reject("No browser available", error);
        }
    }
}
