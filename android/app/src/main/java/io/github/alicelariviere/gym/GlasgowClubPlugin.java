package io.github.alicelariviere.gym;

import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputType;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Works with Glasgow Club's own website inside a second web view on Alice's
 * phone, so the app can check in and book without showing their site.
 *
 * The web app passes a script (served with the web app, so it can be fixed
 * without a new install). The script runs on Glasgow Club's page and taps
 * through the same steps a person would, reporting back via GymBridge.
 *
 * Glasgow Club signs people out after a while. If a job finds it's signed
 * out, this signs back in with the login Alice saved in the app, then carries
 * on. The login is encrypted with a key in the Android Keystore and kept only
 * on this phone. It's only ever typed into Glasgow Club's own login page.
 */
@CapacitorPlugin(name = "GlasgowClub")
public class GlasgowClubPlugin extends Plugin {

    private static final String HOST = "glasgowclub.gladstonego.cloud";
    private static final String LOGIN_PATH = "/auth/login";
    private static final long TIMEOUT_MS = 60_000;
    private static final String KEY_ALIAS = "glasgow-club-login";
    private static final String PREFS = "glasgow-club-login";

    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout layer;
    private WebView site;
    private TextView banner;
    private PluginCall bookCall;
    private PluginCall siteCall;
    private String script;
    private String params;
    private String jobUrl;
    private boolean watching;
    private boolean interactive;
    private Runnable timeout;

    // Signing in for a job
    private boolean loggingIn;
    private boolean loginSubmitted;
    private int loginTries;
    private Runnable loginPoll;

    // ---- Methods the web app calls ----

    /**
     * Run a script on a Glasgow Club page. Options: url, script (JS source), params (JSON string),
     * watch (show the page), title (banner text), interactive (may ask for the login; default true).
     */
    @PluginMethod
    public void book(PluginCall call) {
        String url = call.getString("url");
        String js = call.getString("script");
        if (url == null || js == null || !HOST.equals(Uri.parse(url).getHost())) {
            call.reject("Missing or wrong url/script");
            return;
        }
        if (bookCall != null) {
            call.reject("Already busy");
            return;
        }
        bookCall = call;
        script = js;
        jobUrl = url;
        params = call.getString("params", "{}");
        watching = Boolean.TRUE.equals(call.getBoolean("watch", false));
        interactive = !Boolean.FALSE.equals(call.getBoolean("interactive", true));
        loggingIn = false;
        loginTries = 0;
        String title = call.getString("title", "Working on it…");
        main.post(() -> {
            ensureSite();
            setBanner(title, false);
            if (watching) show(); else hide();
            site.loadUrl(url);
            startTimeout();
        });
    }

    /** Show Glasgow Club's site (to cancel, or see where a job stopped). Resolves when Alice taps Done. */
    @PluginMethod
    public void showSite(PluginCall call) {
        siteCall = call;
        String url = call.getString("url");
        String title = call.getString("title", "Glasgow Club");
        main.post(() -> {
            boolean fresh = site == null;
            ensureSite();
            setBanner(title, true);
            show();
            if (url != null) site.loadUrl(url);
            else if (fresh) site.loadUrl("https://" + HOST + "/");
        });
    }

    /** Whether a login is saved, and its email. Never returns the password. */
    @PluginMethod
    public void loginStatus(PluginCall call) {
        call.resolve(status());
    }

    /** Ask for the Glasgow Club login and save it on this phone. */
    @PluginMethod
    public void setupLogin(PluginCall call) {
        main.post(() -> askForLogin(null, saved -> call.resolve(status())));
    }

    /** Remove the saved login and Glasgow Club's cookies from this phone. */
    @PluginMethod
    public void forgetLogin(PluginCall call) {
        prefs().edit().clear().apply();
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
        call.resolve(status());
    }

    // ---- The Glasgow Club web view ----

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void ensureSite() {
        ViewGroup root = getActivity().findViewById(android.R.id.content);
        if (site != null) {
            // After Android recreates the screen, put the Glasgow Club view back, hidden.
            if (layer.getParent() != root) {
                if (layer.getParent() != null) ((ViewGroup) layer.getParent()).removeView(layer);
                root.addView(layer, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                hide();
            }
            return;
        }

        layer = new FrameLayout(getContext());
        layer.setBackgroundColor(Color.WHITE);

        site = new WebView(getContext());
        WebSettings s = site.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(site, true);
        site.setWebChromeClient(new WebChromeClient());
        site.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false; // Keep everything in here.
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                if (bookCall == null || url == null || !HOST.equals(Uri.parse(url).getHost())) return;
                String path = Uri.parse(url).getPath();
                if (loggingIn) {
                    if (path != null && path.startsWith(LOGIN_PATH) && !loginSubmitted) fillLogin();
                    return;
                }
                view.evaluateJavascript("(" + script + ")(" + params + ");", null);
            }
        });
        site.addJavascriptInterface(new Bridge(), "GymBridge");

        LinearLayout column = new LinearLayout(getContext());
        column.setOrientation(LinearLayout.VERTICAL);

        LinearLayout bar = new LinearLayout(getContext());
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(Color.parseColor("#111111"));
        bar.setPadding(dp(14), dp(36), dp(8), dp(10));

        banner = new TextView(getContext());
        banner.setTextColor(Color.WHITE);
        banner.setTextSize(15);
        bar.addView(banner, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));

        Button done = new Button(getContext());
        done.setText("Done");
        done.setAllCaps(false);
        done.setOnClickListener(v -> onDone());
        bar.addView(done);

        column.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        column.addView(site, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        layer.addView(column, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Sits under the app and off the screen until it's needed, so the page still runs normally
        // but can never show over the app.
        root.addView(layer, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        hide();
    }

    private void show() {
        layer.setTranslationX(0);
        layer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        layer.bringToFront();
        layer.setVisibility(View.VISIBLE);
    }

    private void hide() {
        layer.setTranslationX(-100_000f);
        layer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        ViewGroup root = (ViewGroup) layer.getParent();
        if (root != null && root.indexOfChild(layer) != 0) {
            root.removeView(layer);
            root.addView(layer, 0);
        }
    }

    /** Coming back to the app never leaves Glasgow Club's page on screen. */
    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        main.post(() -> {
            if (layer != null && siteCall == null) hide();
        });
    }

    private void setBanner(String text, boolean showDone) {
        banner.setText(text);
        View done = ((ViewGroup) banner.getParent()).getChildAt(1);
        done.setVisibility(showDone ? View.VISIBLE : View.GONE);
    }

    private void onDone() {
        hide();
        if (siteCall != null) {
            siteCall.resolve(new JSObject());
            siteCall = null;
        }
        if (bookCall != null) finish(error("cancelled", "Stopped."));
    }

    // ---- Messages from the scripts ----

    private class Bridge {
        @JavascriptInterface
        public void post(String json) {
            main.post(() -> {
                if (site == null || site.getUrl() == null || !HOST.equals(Uri.parse(site.getUrl()).getHost())) return;
                try {
                    JSObject data = JSObject.fromJSONObject(new JSONObject(json));
                    if (data.has("login")) {
                        onLoginMessage(data.getString("login"));
                        return;
                    }
                    if (loggingIn) return;
                    notifyListeners("progress", data);
                    if (data.optBoolean("done", false)) {
                        if (data.optBoolean("needsSignIn", false)) onSignedOut(null);
                        else finish(data);
                    }
                } catch (Exception e) {
                    finish(error("bad-message", e.getMessage()));
                }
            });
        }
    }

    private void finish(JSObject result) {
        stopTimeout();
        stopLoginPoll();
        loggingIn = false;
        if (bookCall == null) return;
        PluginCall call = bookCall;
        bookCall = null;
        hide();
        call.resolve(result);
    }

    private JSObject error(String reason, String message) {
        JSObject o = new JSObject();
        o.put("done", true);
        o.put("ok", false);
        o.put("reason", reason);
        o.put("message", message);
        return o;
    }

    private void startTimeout() {
        stopTimeout();
        timeout = () -> finish(error("timeout", "Glasgow Club took too long to respond."));
        main.postDelayed(timeout, TIMEOUT_MS);
    }

    private void stopTimeout() {
        if (timeout != null) main.removeCallbacks(timeout);
        timeout = null;
    }

    // ---- Signing in for a job ----

    /** The job found Glasgow Club signed out. Sign in with the saved login, asking for it if needed. */
    private void onSignedOut(String problem) {
        if (bookCall == null) return;
        boolean saved = readPassword() != null;
        if (saved && problem == null && loginTries < 1) {
            startLogin();
            return;
        }
        if (!interactive) {
            JSObject r = error("signed-out", problem != null ? problem : "Signed out of Glasgow Club.");
            r.put("needsSignIn", true);
            finish(r);
            return;
        }
        stopTimeout(); // Don't time out while the login box is open.
        askForLogin(problem, ok -> {
            if (bookCall == null) return;
            if (ok) {
                loginTries = 0;
                startLogin();
            } else {
                JSObject r = error("login", "Add your Glasgow Club login to check in and book.");
                r.put("needsSignIn", true);
                finish(r);
            }
        });
    }

    private void startLogin() {
        loggingIn = true;
        loginSubmitted = false;
        loginTries++;
        startTimeout();
        site.loadUrl("https://" + HOST + LOGIN_PATH);
    }

    /** Types the saved login into Glasgow Club's own login form and submits it. */
    private void fillLogin() {
        String email = prefs().getString("email", null);
        String password = readPassword();
        if (email == null || password == null) {
            loggingIn = false;
            onSignedOut("Your saved login couldn't be read. Please enter it again.");
            return;
        }
        String js = "(function(e,p){"
                + "function set(el,v){var d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');"
                + "d.set.call(el,v);['input','change','blur'].forEach(function(t){el.dispatchEvent(new Event(t,{bubbles:true}));});}"
                + "var tries=0;(function go(){"
                + "var em=document.querySelector('input[type=email]');"
                + "var pw=document.querySelector('input[type=password]');"
                + "var btn=Array.prototype.slice.call(document.querySelectorAll('button')).find(function(b){return /^\\s*log ?in\\s*$/i.test(b.innerText||'');});"
                + "if(!em||!pw||!btn){if(++tries<40)return setTimeout(go,250);GymBridge.post(JSON.stringify({login:'noform'}));return;}"
                + "set(em,e);set(pw,p);"
                + "setTimeout(function(){btn.click();GymBridge.post(JSON.stringify({login:'submitted'}));},300);"
                + "})();})(" + JSONObject.quote(email) + "," + JSONObject.quote(password) + ");";
        site.evaluateJavascript(js, null);
    }

    private void onLoginMessage(String what) {
        if (!loggingIn) return;
        if ("noform".equals(what)) {
            loggingIn = false;
            finish(error("login", "Couldn't find Glasgow Club's login form."));
            return;
        }
        if ("submitted".equals(what)) {
            loginSubmitted = true;
            pollLogin(0);
        }
    }

    /** Watches for the login page to move on (signed in) or show an error. */
    private void pollLogin(int n) {
        stopLoginPoll();
        loginPoll = () -> site.evaluateJavascript(
                "(function(){return location.pathname+'|'+((document.body&&document.body.innerText)||'').slice(0,3000);})()",
                value -> {
                    if (!loggingIn) return;
                    String v = value == null ? "" : value;
                    try {
                        v = new JSONObject("{\"v\":" + value + "}").getString("v");
                    } catch (Exception ignored) {
                        // Keep the raw value.
                    }
                    int bar = v.indexOf('|');
                    String path = bar >= 0 ? v.substring(0, bar) : v;
                    String text = bar >= 0 ? v.substring(bar + 1).toLowerCase() : "";
                    if (!path.startsWith(LOGIN_PATH)) {
                        // Signed in. Carry on with the job.
                        loggingIn = false;
                        CookieManager.getInstance().flush();
                        site.loadUrl(jobUrl);
                    } else if (text.contains("incorrect") || text.contains("invalid") || text.contains("not recognised")
                            || text.contains("locked") || text.contains("try again")) {
                        loggingIn = false;
                        onSignedOut("Glasgow Club didn't accept that login. Check it and try again.");
                    } else if (n >= 30) {
                        loggingIn = false;
                        onSignedOut("Couldn't sign in to Glasgow Club. Check your login and try again.");
                    } else {
                        pollLogin(n + 1);
                    }
                });
        main.postDelayed(loginPoll, 500);
    }

    private void stopLoginPoll() {
        if (loginPoll != null) main.removeCallbacks(loginPoll);
        loginPoll = null;
    }

    // ---- The saved login ----

    private interface Done {
        void run(boolean saved);
    }

    private void askForLogin(String problem, Done done) {
        Context ctx = getActivity();
        LinearLayout box = new LinearLayout(ctx);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(22), dp(8), dp(22), 0);

        TextView note = new TextView(ctx);
        note.setText((problem != null ? problem + "\n\n" : "")
                + "So the app can check in and book for you. It's encrypted and kept only on this phone.");
        note.setTextSize(14);
        if (problem != null) note.setTextColor(Color.parseColor("#B0336A"));
        box.addView(note);

        EditText email = new EditText(ctx);
        email.setHint("Email");
        email.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        email.setText(prefs().getString("email", ""));
        box.addView(email);

        EditText password = new EditText(ctx);
        password.setHint("Password");
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        box.addView(password);

        new AlertDialog.Builder(ctx)
                .setTitle("Glasgow Club login")
                .setView(box)
                .setCancelable(false)
                .setPositiveButton("Save", (d, w) -> {
                    String e = email.getText().toString().trim();
                    String p = password.getText().toString();
                    done.run(!e.isEmpty() && !p.isEmpty() && savePassword(e, p));
                })
                .setNegativeButton("Not now", (d, w) -> done.run(false))
                .show();
    }

    private JSObject status() {
        JSObject o = new JSObject();
        String email = prefs().getString("email", null);
        boolean saved = email != null && prefs().getString("password", null) != null;
        o.put("saved", saved);
        if (saved) o.put("email", email);
        return o;
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(KEY_ALIAS)) {
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build());
            kg.generateKey();
        }
        return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
    }

    private boolean savePassword(String email, String password) {
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key());
            byte[] sealed = c.doFinal(password.getBytes(StandardCharsets.UTF_8));
            String stored = Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP);
            prefs().edit().putString("email", email).putString("password", stored).apply();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private String readPassword() {
        String stored = prefs().getString("password", null);
        if (stored == null || !stored.contains(":")) return null;
        try {
            byte[] iv = Base64.decode(stored.substring(0, stored.indexOf(':')), Base64.NO_WRAP);
            byte[] sealed = Base64.decode(stored.substring(stored.indexOf(':') + 1), Base64.NO_WRAP);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            return new String(c.doFinal(sealed), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private int dp(int v) {
        return Math.round(v * getContext().getResources().getDisplayMetrics().density);
    }
}
