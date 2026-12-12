package io.github.branamos88cloud.mukkestudio;

import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.graphics.Insets;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Locale;

public final class StudioActivity extends Activity {
    private static final int FILE_PICKER = 6527;
    private WebView webView;
    private ValueCallback<Uri[]> pendingFiles;
    private ExportBridge bridge;

    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.rgb(16, 16, 18));
        getWindow().setNavigationBarColor(Color.rgb(16, 16, 18));
        if (Build.VERSION.SDK_INT >= 29) {
            getWindow().setStatusBarContrastEnforced(false);
            getWindow().setNavigationBarContrastEnforced(false);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.rgb(10, 10, 12));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(true);
        webView.setHorizontalScrollBarEnabled(false);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        WebView.setWebContentsDebuggingEnabled(false);

        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setDomStorageEnabled(true);
        webView.getSettings().setAllowFileAccess(false);
        webView.getSettings().setAllowContentAccess(true);
        webView.getSettings().setAllowFileAccessFromFileURLs(false);
        webView.getSettings().setAllowUniversalAccessFromFileURLs(false);
        webView.getSettings().setJavaScriptCanOpenWindowsAutomatically(false);
        android.webkit.CookieManager.getInstance().setAcceptCookie(false);
        android.webkit.CookieManager.getInstance().setAcceptThirdPartyCookies(webView, false);
        webView.getSettings().setSupportMultipleWindows(false);
        webView.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        webView.getSettings().setMediaPlaybackRequiresUserGesture(true);
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, size) ->
                Toast.makeText(this, "Export über die Schaltfläche in Mukke Studio starten.", Toast.LENGTH_SHORT).show());

        bridge = new ExportBridge();
        webView.addJavascriptInterface(bridge, "MukkeFiles");
        webView.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // The studio's only navigation is its one bundled document.
                // Deny every browser, external origin, and file/content URL.
                return true;
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                    FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                String[] types = acceptedMimeTypes(params.getAcceptTypes());
                String selected = types.length == 1 ? types[0] : "*/*";
                intent.setType(selected);
                if (types.length > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types);
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(intent, FILE_PICKER); }
                catch (RuntimeException error) { pendingFiles = null; callback.onReceiveValue(null); return false; }
                return true;
            }
        });
        setContentView(webView);
        webView.setOnApplyWindowInsetsListener((view, insets) -> {
            int left, top, right, bottom;
            if (Build.VERSION.SDK_INT >= 30) {
                Insets safe = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                left = safe.left; top = safe.top; right = safe.right; bottom = safe.bottom;
            } else {
                left = insets.getSystemWindowInsetLeft(); top = insets.getSystemWindowInsetTop();
                right = insets.getSystemWindowInsetRight(); bottom = insets.getSystemWindowInsetBottom();
            }
            view.setPadding(left, top, right, bottom);
            return insets;
        });

        String document;
        try (java.io.InputStream input = getAssets().open("studio.html")) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[16 * 1024];
            int count;
            while ((count = input.read(chunk)) != -1) buffer.write(chunk, 0, count);
            document = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
        } catch (Exception error) {
            document = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><body style='background:#101012;color:#fff;font:16px sans-serif;padding:2em'>Mukke Studio konnte nicht geladen werden.</body>";
        }
        // A secure synthetic origin gives the offline app durable IndexedDB and
        // Web Crypto without file:// access, a loopback server, or INTERNET.
        webView.loadDataWithBaseURL("https://appassets.androidplatform.net/", document,
                "text/html", "UTF-8", "https://appassets.androidplatform.net/");
    }

    private String[] acceptedMimeTypes(String[] acceptTypes) {
        ArrayList<String> types = new ArrayList<>();
        if (acceptTypes != null) for (String group : acceptTypes) {
            if (group == null) continue;
            for (String item : group.split(",")) {
                String value = item.trim().toLowerCase(Locale.ROOT);
                if (value.startsWith("audio/") || value.startsWith("video/") || value.equals("image/*") ||
                        value.equals("text/plain")) { if (!types.contains(value)) types.add(value); }
                else if (value.endsWith(".lrc") || value.endsWith(".txt")) {
                    if (!types.contains("text/plain")) types.add("text/plain");
                } else if (value.endsWith(".glb")) {
                    if (!types.contains("model/gltf-binary")) types.add("model/gltf-binary");
                    if (!types.contains("application/octet-stream")) types.add("application/octet-stream");
                }
            }
        }
        return types.toArray(new String[0]);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != FILE_PICKER) return;
        ValueCallback<Uri[]> result = pendingFiles;
        pendingFiles = null;
        if (result == null) return;
        Uri[] uris = null;
        if (resultCode == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                int count = Math.min(7, data.getClipData().getItemCount());
                uris = new Uri[count];
                for (int i = 0; i < count; i++) uris[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) uris = new Uri[] { data.getData() };
        }
        result.onReceiveValue(uris);
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (webView == null) { super.onBackPressed(); return; }
        webView.evaluateJavascript("(() => { const dialog = document.querySelector('dialog[open]'); " +
                "if (dialog) { dialog.close(); return 'dialog'; } return 'exit'; })()",
                result -> { if ("\"exit\"".equals(result)) StudioActivity.super.onBackPressed(); });
    }

    @Override protected void onDestroy() {
        if (pendingFiles != null) pendingFiles.onReceiveValue(null);
        if (bridge != null) bridge.cancel();
        if (webView != null) { webView.removeJavascriptInterface("MukkeFiles"); webView.destroy(); }
        super.onDestroy();
    }

    private final class ExportBridge {
        private static final long MAX_EXPORT = 512L * 1024 * 1024;
        private Uri uri;
        private OutputStream output;
        private long expected;
        private long written;

        @JavascriptInterface public synchronized String lameModule() {
            try (java.io.InputStream input = getAssets().open("lamejs-1.2.7.js")) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] chunk = new byte[16 * 1024];
                int count;
                while ((count = input.read(chunk)) != -1) bytes.write(chunk, 0, count);
                return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
            } catch (Exception error) { return "throw new Error('MP3-Encoder fehlt.');"; }
        }

        @JavascriptInterface public synchronized boolean begin(String name, long size) {
            cancel();
            if (size < 1 || size > MAX_EXPORT || name == null || name.length() > 140 ||
                    name.contains("..") || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) return false;
            String safe = name.replaceAll("[^a-zA-Z0-9._() -]", "_");
            if (!safe.contains(".")) return false;
            String mime = safe.toLowerCase(Locale.ROOT).endsWith(".wav") ? "audio/wav" :
                    safe.endsWith(".mp3") ? "audio/mpeg" : safe.endsWith(".json") ? "application/json" :
                    safe.endsWith(".zip") ? "application/zip" : safe.endsWith(".pdf") ? "application/pdf" :
                    "application/octet-stream";
            ContentValues metadata = new ContentValues();
            metadata.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
            metadata.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            metadata.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Mukke Studio");
            if (Build.VERSION.SDK_INT >= 29) metadata.put(MediaStore.MediaColumns.IS_PENDING, 1);
            try {
                uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, metadata);
                if (uri == null) return false;
                output = getContentResolver().openOutputStream(uri, "w");
                if (output == null) { cancel(); return false; }
                expected = size; written = 0;
                return true;
            } catch (Exception error) { cancel(); return false; }
        }

        @JavascriptInterface public synchronized boolean append(String base64) {
            if (output == null || base64 == null || base64.length() > 360_000) return false;
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                if (written + data.length > expected) { cancel(); return false; }
                output.write(data); written += data.length;
                return true;
            } catch (Exception error) { cancel(); return false; }
        }

        @JavascriptInterface public synchronized boolean save() {
            if (output == null || uri == null || written != expected) { cancel(); return false; }
            try {
                output.flush(); output.close(); output = null;
                ContentValues ready = new ContentValues(); ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
                if (getContentResolver().update(uri, ready, null, null) < 1) { cancel(); return false; }
                uri = null; expected = written = 0;
                runOnUiThread(() -> Toast.makeText(StudioActivity.this,
                        "Datei im Ordner Downloads/Mukke Studio gespeichert.", Toast.LENGTH_LONG).show());
                return true;
            } catch (Exception error) { cancel(); return false; }
        }

        @JavascriptInterface public synchronized void cancel() {
            if (output != null) { try { output.close(); } catch (Exception ignored) {} output = null; }
            if (uri != null) { try { getContentResolver().delete(uri, null, null); } catch (Exception ignored) {} uri = null; }
            expected = written = 0;
        }
    }
}
