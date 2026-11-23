package ru.buylist.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BuylistBrowserPlugin.class);
        registerPlugin(DeviceCalendarPlugin.class);
        registerPlugin(BuylistPushPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
