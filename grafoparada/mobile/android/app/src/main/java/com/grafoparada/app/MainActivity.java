package com.grafoparada.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public class MainActivity extends BridgeActivity {

    private static final int PERMISSION_REQUEST_CODE = 1001;
    private static final String TAG = "GaloNativeTts";
    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private boolean bridgeAttached = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        initNativeTts();
        requestAppPermissions();
    }

    private void initNativeTts() {
        tts = new TextToSpeech(getApplicationContext(), status -> {
            if (status == TextToSpeech.SUCCESS) {
                Locale ptBr = Locale.forLanguageTag("pt-BR");
                int langRes = tts.setLanguage(ptBr);
                if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
                    tts.setLanguage(new Locale("pt", "BR"));
                }
                tts.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build());
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override
                    public void onStart(String utteranceId) {
                        notifyJsTts("_onNativeTtsStart", utteranceId);
                    }

                    @Override
                    public void onDone(String utteranceId) {
                        notifyJsTts("_onNativeTtsDone", utteranceId);
                    }

                    @Override
                    public void onError(String utteranceId) {
                        notifyJsTts("_onNativeTtsDone", utteranceId);
                    }
                });
                ttsReady = true;
                Log.i(TAG, "Android TextToSpeech pt-BR pronto!");
            } else {
                Log.e(TAG, "Falha ao inicializar TextToSpeech: " + status);
            }
        });
    }

    private void notifyJsTts(String method, String utteranceId) {
        int seq = -1;
        if (utteranceId != null && utteranceId.startsWith("galo_")) {
            try { seq = Integer.parseInt(utteranceId.substring(5)); } catch (NumberFormatException ignored) {}
        }
        final int finalSeq = seq;
        runOnUiThread(() -> {
            if (bridge != null && bridge.getWebView() != null) {
                bridge.getWebView().evaluateJavascript(
                    "if(window.RmrApp && typeof window.RmrApp." + method + "==='function'){window.RmrApp." + method + "(" + finalSeq + ");}",
                    null
                );
            }
        });
    }

    @Override
    public void onStart() {
        super.onStart();
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setGeolocationEnabled(true);
            if (!bridgeAttached) {
                webView.addJavascriptInterface(new GaloTtsBridge(), "GaloNativeTts");
                bridgeAttached = true;
                Log.i(TAG, "GaloNativeTts JavascriptInterface anexada ao WebView");
            }
        }
    }

    @Override
    public void onDestroy() {
        if (tts != null) {
            try {
                tts.stop();
                tts.shutdown();
            } catch (Exception ignored) {}
        }
        super.onDestroy();
    }

    private class GaloTtsBridge {
        @JavascriptInterface
        public boolean isReady() {
            return ttsReady;
        }

        @JavascriptInterface
        public void speak(String text, float rate, float pitch, int seq) {
            if (text == null || text.trim().isEmpty()) {
                notifyJsTts("_onNativeTtsDone", "galo_" + seq);
                return;
            }
            if (!ttsReady || tts == null) {
                Log.w(TAG, "TTS ainda não pronto para seq=" + seq);
                notifyJsTts("_onNativeTtsDone", "galo_" + seq);
                return;
            }
            float safeRate = Math.max(0.75f, Math.min(1.35f, rate));
            float safePitch = Math.max(0.75f, Math.min(1.25f, pitch));
            tts.setSpeechRate(safeRate);
            tts.setPitch(safePitch);
            Log.i(TAG, "speak seq=" + seq + " len=" + text.length());
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "galo_" + seq);
        }

        @JavascriptInterface
        public void stop() {
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) {}
            }
        }
    }

    private void requestAppPermissions() {
        String[] required = new String[] {
            Manifest.permission.RECORD_AUDIO,
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        };
        List<String> missing = new ArrayList<>();
        for (String perm : required) {
            if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {
                missing.add(perm);
            }
        }
        if (!missing.isEmpty()) {
            ActivityCompat.requestPermissions(this, missing.toArray(new String[0]), PERMISSION_REQUEST_CODE);
        }
    }
}
