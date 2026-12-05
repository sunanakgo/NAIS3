package com.sunanakgo.nais3;

import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** Defined by src/renderer/src/browser/android/native.ts */
    private static final String BACK_SCRIPT = "window.naisAndroidBack ? window.naisAndroidBack() : false";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Plugins must be registered before the bridge is created in super.onCreate
        registerPlugin(NaisNativePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        Bridge bridge = getBridge();
        // No bridge when the device has no usable WebView; Capacitor shows its own message
        if (bridge == null) return;
        WebView webView = bridge.getWebView();

        // Lay out at the page's viewport width (the desktop layout) and fit it to the screen
        WebSettings settings = webView.getSettings();
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);

        // Back closes what is open in the page; when nothing is, the page sends the app back
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    webView.evaluateJavascript(BACK_SCRIPT, (result) -> {
                        if (!"true".equals(result)) moveTaskToBack(true);
                    });
                }
            }
        );
    }
}
