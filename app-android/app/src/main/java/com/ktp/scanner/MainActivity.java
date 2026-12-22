package com.ktp.scanner;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.Locale;

/**
 * 课堂派签到 —— 独立客户端。
 *
 * 网络为什么必须走原生（而不是网页里的 fetch）：
 *   1) WebView 里 fetch 受 CORS 限制（openapiv5 不会给我们发 CORS 头）
 *   2) Fetch 规范把 Origin / Referer / Sec-* 列为禁止头，JS 设置了也会被静默丢弃，
 *      而课堂派恰好校验它们
 * 所以请求全部由 Java 侧 HttpURLConnection 发出，JS 只通过 bridge 调用。
 *
 * 扫码只有「实时扫」这一条路：点按钮进全屏原生扫码界面（ScanActivity）。
 *
 * ── 关于 IP 伪造（实测结论）────────────────────────────────────────────
 * 课堂派把 X-Forwarded-For 逐字记录，但**格式非法就记成 0.0.0.0**：
 *     203.0.113.77       -> 203.0.113.77
 *     223.104.137         -> 0.0.0.0   （只有 3 段，非法）
 *     203.0.113.77:1234  -> 0.0.0.0   （带端口，非法）
 *     192.168.1.5         -> 192.168.1.5（它不校验是否公网）
 *     X-Real-IP           -> 被忽略
 * 所以：必须补齐 4 段；并且给每个账号分配一个**固定**的假 IP，
 * 而不是每次签到都换（同一学生每次从不同省份签到，反而更可疑）。
 */
public class MainActivity extends Activity {

  private static final String API = "https://openapiv5.ketangpai.com";
  private static final String UA =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_3_1 like Mac OS X) AppleWebKit/605.1.15 "
          + "(KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.56(0x18003835) NetType/WIFI Language/zh_CN";
  private static final int REQ_SCAN = 1001;
  private static final int REQ_NOTIF = 1002;
  private static final int REQ_LOCATION = 1003;
  private static final String NOTIFICATION_PERMISSION = "android.permission.POST_NOTIFICATIONS";
  /** 与 style.css 里的 --bg 保持一致，用于状态栏/导航栏区域 */
  private static final int PAGE_BG = 0xFF0F1116;

  /** IP 策略 */
  private static final String MODE_PER_ACCOUNT = "perAccount"; // 每账号固定一个假 IP（默认）
  private static final String MODE_SAME = "same"; // 所有账号共用一个假 IP
  private static final String MODE_REAL = "real"; // 不伪造，用真实出口 IP

  private WebView web;
  private SharedPreferences prefs;
  /** 定位：目前拿到的最好结果（按精度挑，不是按时间） */
  private Location bestFix = null;
  private long locateStartedAt = 0;
  private LocationListener locListener = null;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    prefs = getSharedPreferences("ktp", MODE_PRIVATE);

    // Android 13+ 通知权限必须先要到：不给的话前台服务照常跑、签到也照常成功，
    // 但**一条通知都不显示**（状态栏没图标、自动签完也没弹窗），用户会以为没在工作。
    // 这里先问一次；被拒之后设置里还有「开启通知权限」的按钮可以补救。
    if (Build.VERSION.SDK_INT >= 33 && !notificationsAllowed()) {
      requestPermissions(new String[] {NOTIFICATION_PERMISSION}, REQ_NOTIF);
      prefs.edit().putBoolean("notifAsked", true).apply();
    }

    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setAllowFileAccess(true);
    s.setLoadWithOverviewMode(true);
    s.setUseWideViewPort(true);
    web.setBackgroundColor(PAGE_BG);
    web.setWebViewClient(new WebViewClient());

    // WebChromeClient 必须设，否则页面里的 alert/confirm **既不弹框也不生效**：
    // 没实现 onJsConfirm 时 confirm() 直接返回 false ——
    // （踩过：位置/成员的 × 删除按钮「点了没反应」，就是卡在这一句 confirm 上。）
    web.setWebChromeClient(
        new WebChromeClient() {
          @Override
          public boolean onJsAlert(
              WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                .setMessage(message)
                .setPositiveButton("知道了", (d, w) -> result.confirm())
                .setOnCancelListener(d -> result.cancel())
                .show();
            return true;
          }

          @Override
          public boolean onJsConfirm(
              WebView view, String url, String message, final JsResult result) {
            new AlertDialog.Builder(MainActivity.this)
                .setTitle("确认")
                .setMessage(message)
                .setPositiveButton("确定", (d, w) -> result.confirm())
                .setNegativeButton("取消", (d, w) -> result.cancel())
                .setOnCancelListener(d -> result.cancel())
                .show();
            return true;
          }
        });

    web.addJavascriptInterface(new Bridge(), "Android");
    web.loadUrl("file:///android_asset/www/index.html");

    // 必须套一层容器再把系统栏内边距加在容器上：
    // WebView 的内容由原生 AwContents 按 view 边界渲染，直接 setPadding 到 WebView 上是**无效**的
    // （这就是上一次改了却还遮挡的原因）。
    FrameLayout root = new FrameLayout(this);
    root.setBackgroundColor(PAGE_BG);
    root.addView(
        web,
        new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    setContentView(root);

    applyEdgeToEdge(root);
  }

  /**
   * 处理系统栏遮挡。
   *
   * targetSdk 35 (Android 15) 起边到边显示是强制的，内容会画到状态栏底下，
   * 所以必须自己把系统栏高度作为内边距让出来。
   */
  private void applyEdgeToEdge(final View root) {
    Window window = getWindow();

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.setDecorFitsSystemWindows(false);
      window.setStatusBarColor(Color.TRANSPARENT);
      window.setNavigationBarColor(Color.TRANSPARENT);
      WindowInsetsController c = window.getInsetsController();
      if (c != null) {
        // 深色背景 → 要浅色图标，所以把 LIGHT_*（深色图标）标志位清掉
        c.setSystemBarsAppearance(
            0,
            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
      }
    } else {
      window.setStatusBarColor(Color.TRANSPARENT);
      window.setNavigationBarColor(Color.TRANSPARENT);
      window
          .getDecorView()
          .setSystemUiVisibility(
              View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                  | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                  | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    root.setOnApplyWindowInsetsListener(
        new View.OnApplyWindowInsetsListener() {
          @Override
          public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
            int left;
            int top;
            int right;
            int bottom;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
              android.graphics.Insets bars =
                  insets.getInsets(
                      WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
              left = bars.left;
              top = bars.top;
              right = bars.right;
              bottom = bars.bottom;
            } else {
              left = insets.getSystemWindowInsetLeft();
              top = insets.getSystemWindowInsetTop();
              right = insets.getSystemWindowInsetRight();
              bottom = insets.getSystemWindowInsetBottom();
            }

            // 兜底：我们上面已经显式要求边到边了，若某些 ROM 仍上报 0，
            // 就直接取系统资源里的状态栏高度，避免又被压住。
            if (top <= 0 && isStatusBarShown()) {
              int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
              if (resId > 0) top = getResources().getDimensionPixelSize(resId);
            }
            if (bottom <= 0) {
              int resId =
                  getResources().getIdentifier("navigation_bar_height", "dimen", "android");
              if (resId > 0 && hasNavBar()) bottom = getResources().getDimensionPixelSize(resId);
            }

            v.setPadding(left, top, right, bottom);
            return insets;
          }
        });
    root.requestApplyInsets();
  }

  private boolean isStatusBarShown() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      WindowInsets insets = getWindow().getDecorView().getRootWindowInsets();
      if (insets != null) {
        return insets.isVisible(WindowInsets.Type.statusBars());
      }
    }
    return true;
  }

  private boolean hasNavBar() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      WindowInsets insets = getWindow().getDecorView().getRootWindowInsets();
      if (insets != null) {
        return insets.isVisible(WindowInsets.Type.navigationBars());
      }
    }
    return false;
  }

  @Override
  protected void onActivityResult(int requestCode, int resultCode, Intent data) {
    if (requestCode == REQ_SCAN) {
      if (resultCode == RESULT_OK && data != null) {
        String text = data.getStringExtra(ScanActivity.EXTRA_TEXT);
        if (text != null && !text.isEmpty()) {
          // 把"是谁认出来的"一起交给页面，方便排查"小二维码扫不上"卡在哪一环
          String source = data.getStringExtra(ScanActivity.EXTRA_SOURCE);
          if (source == null) source = "未知";
          callJs(
              "window.onScanResult("
                  + JSONObject.quote(text)
                  + ", "
                  + JSONObject.quote(source)
                  + ")");
          return;
        }
      }
      String error = data == null ? null : data.getStringExtra(ScanActivity.EXTRA_ERROR);
      if (error != null) callJs("window.onScanError(" + JSONObject.quote(error) + ")");
      else callJs("window.onScanCancelled()");
      return;
    }
    super.onActivityResult(requestCode, resultCode, data);
  }

  private void callJs(final String script) {
    new Handler(Looper.getMainLooper())
        .post(
            new Runnable() {
              @Override
              public void run() {
                web.evaluateJavascript(script, null);
              }
            });
  }

  @Override
  public void onBackPressed() {
    if (web.canGoBack()) web.goBack();
    else super.onBackPressed();
  }

  // ================================================================= IP 伪造
  // 生成/校验都在 IpUtil 里（纯 Java，可用 javac 单测：tools/ip-test/）

  private String ipMode() {
    return prefs.getString("ipMode", MODE_PER_ACCOUNT);
  }

  /** 通知权限是否已给（Android 13 以下默认给）。 */
  private boolean notificationsAllowed() {
    if (Build.VERSION.SDK_INT < 33) return true;
    return checkSelfPermission(NOTIFICATION_PERMISSION) == PackageManager.PERMISSION_GRANTED;
  }

  /** 定位权限是否已给（只用来「读当前位置填教室坐标」，签到本身不需要）。 */
  private boolean locationAllowed() {
    return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED
        || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
  }

  /**
   * 是否已在系统的「电池优化」白名单里。
   *
   * 唤醒锁只能让 CPU 不睡；但如果 ROM 直接**杀进程**（国产系统常见），
   * 那锁也没用。白名单是防杀的另一半。
   */
  private boolean isIgnoringBatteryOptimizations() {
    try {
      if (Build.VERSION.SDK_INT < 23) return true; // 6.0 以下没有 Doze
      PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
      return pm != null && pm.isIgnoringBatteryOptimizations(getPackageName());
    } catch (Throwable t) {
      return false;
    }
  }

  /** 给这次请求挑一个 IP；返回 null 表示不发送 X-Forwarded-For。 */
  private String ipForAccount(JSONObject acc) {
    String mode = ipMode();
    if (MODE_REAL.equals(mode)) return null;

    if (MODE_SAME.equals(mode)) {
      String shared = prefs.getString("sharedIp", "");
      if (shared == null || shared.isEmpty() || !IpUtil.isValidIpv4(shared)) {
        shared = IpUtil.randomIp();
        prefs.edit().putString("sharedIp", shared).apply();
      }
      return shared;
    }

    String ip = acc == null ? null : acc.optString("ip", "");
    if (ip == null || !IpUtil.isValidIpv4(ip)) {
      ip = IpUtil.randomIp();
      if (acc != null) {
        try {
          acc.put("ip", ip);
        } catch (Exception ignored) {
        }
      }
    }
    return ip;
  }

  // ================================================================= 桥

  public class Bridge {

    @JavascriptInterface
    public String listAccounts() {
      // 顺手修复历史数据：早期版本存下来的 IP 只有三段（非法），
      // 那会导致提交时这个头根本不发出去、服务端记下手机真实 IP。
      try {
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        boolean changed = false;
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          if (!IpUtil.isValidIpv4(a.optString("ip", ""))) {
            a.put("ip", IpUtil.randomIp());
            changed = true;
          }
        }
        if (changed) prefs.edit().putString("accounts", arr.toString()).apply();
        return arr.toString();
      } catch (Exception e) {
        return "[]";
      }
    }

    /** 打开全屏实时扫码界面。 */
    @JavascriptInterface
    public void startScan() {
      new Handler(Looper.getMainLooper())
          .post(
              new Runnable() {
                @Override
                public void run() {
                  startActivityForResult(
                      new Intent(MainActivity.this, ScanActivity.class), REQ_SCAN);
                }
              });
    }

    /** 添加账号：先真的登录一次验证，成功才存；同时分配一个固定的假 IP。 */
    @JavascriptInterface
    public String addAccount(String key, String email, String password) {
      JSONObject out = new JSONObject();
      try {
        JSONObject body = new JSONObject();
        body.put("email", email);
        body.put("password", password);
        body.put("remember", "1");
        body.put("source_type", 1);
        body.put("reqtimestamp", System.currentTimeMillis());

        JSONObject res = post("/UserApi/login", body, null, null);
        JSONObject data = res.optJSONObject("data");
        String token = data == null ? null : data.optString("token", null);
        if (token == null || token.isEmpty()) {
          out.put("ok", false);
          out.put("error", res.optString("message", "登录失败"));
          return out.toString();
        }

        JSONObject info = post("/UserApi/getUserInfo", new JSONObject(), token, null);
        JSONObject d = info.optJSONObject("data");
        String name = d == null ? key : d.optString("username", key);
        String school = d == null ? "" : d.optString("school", "");

        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        JSONArray next = new JSONArray();
        String keptIp = null;
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          if (key.equals(a.optString("key"))) keptIp = a.optString("ip", null);
          else next.put(a);
        }
        JSONObject acc = new JSONObject();
        acc.put("key", key);
        acc.put("email", email);
        acc.put("password", password);
        acc.put("token", token);
        acc.put("name", name);
        acc.put("school", school);
        acc.put("ip", IpUtil.ensureValid(keptIp));
        next.put(acc);
        prefs.edit().putString("accounts", next.toString()).apply();

        out.put("ok", true);
        out.put("name", name);
        out.put("school", school);
        out.put("ip", acc.optString("ip"));
      } catch (Exception e) {
        try {
          out.put("ok", false);
          out.put("error", String.valueOf(e.getMessage()));
        } catch (Exception ignored) {
        }
      }
      return out.toString();
    }

    @JavascriptInterface
    public String removeAccount(String key) {
      try {
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        JSONArray next = new JSONArray();
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          if (!key.equals(a.optString("key"))) next.put(a);
        }
        prefs.edit().putString("accounts", next.toString()).apply();
        return "{\"ok\":true}";
      } catch (Exception e) {
        return "{\"ok\":false}";
      }
    }

    // ---------------------------------------------------------- 成员导入导出

    /**
     * 把**选中的**账号导出为一个可复制的字符串。
     *
     * 编码方式是 JSON -> URL-safe Base64，前面加 "KTP1:" 前缀，
     * 好处：单行、换行和空格都不会破坏它，方便走微信/剪贴板。
     *
     * @param withSecrets 是否包含密码和 token（完整迁移用；不含则导入后要重新填密码）
     * @param keysJson 要导出的账号 key（JSON 数组字符串）。为空 = 全部（兼容旧调用）
     */
    @JavascriptInterface
    public String exportAccounts(boolean withSecrets, String keysJson) {
      JSONObject out = new JSONObject();
      try {
        Set<String> only = null;
        if (keysJson != null && !keysJson.trim().isEmpty()) {
          only = new HashSet<>();
          JSONArray keys = new JSONArray(keysJson);
          for (int i = 0; i < keys.length(); i++) only.add(keys.optString(i));
        }

        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        JSONArray list = new JSONArray();
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          // 只导出点名要的那些人 —— 界面上就是靠这个实现"选谁导谁"
          if (only != null && !only.contains(a.optString("key"))) continue;
          JSONObject row = new JSONObject();
          row.put("key", a.optString("key"));
          row.put("email", a.optString("email"));
          row.put("name", a.optString("name", ""));
          row.put("school", a.optString("school", ""));
          row.put("ip", a.optString("ip", ""));
          if (withSecrets) {
            row.put("password", a.optString("password", ""));
            row.put("token", a.optString("token", ""));
          }
          list.put(row);
        }
        if (list.length() == 0) {
          out.put("ok", false);
          out.put("error", "没有选中任何成员");
          return out.toString();
        }

        JSONObject payload = new JSONObject();
        payload.put("v", 1);
        payload.put("app", "ktp");
        payload.put("ts", System.currentTimeMillis() / 1000);
        payload.put("withSecrets", withSecrets);
        payload.put("accounts", list);

        String code =
            Base64.encodeToString(
                payload.toString().getBytes(StandardCharsets.UTF_8),
                Base64.URL_SAFE | Base64.NO_WRAP);
        out.put("ok", true);
        out.put("count", list.length());
        // 单独回一个 withSecrets 给界面用 —— 之前只写进了编码后的 payload，
        // 界面读 r.withSecrets 永远是 undefined，于是不管勾没勾都提示"不含密码"。
        out.put("withSecrets", withSecrets);
        out.put("payload", "KTP1:" + code);
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    /**
     * 导入账号。accepts 原始 JSON 或 "KTP1:" 开头的那串 Base64。
     *
     * @param replace true=覆盖（清空现有账号），false=合并（同 key 覆盖，其余保留）
     */
    @JavascriptInterface
    public String importAccounts(String payload, boolean replace) {
      JSONObject out = new JSONObject();
      try {
        String raw = payload == null ? "" : payload.trim();
        if (raw.isEmpty()) throw new Exception("内容是空的");

        String json;
        if (raw.startsWith("{")) {
          // 直接是 JSON：**不要**去空白，名字/密码/学校名里可能本来就有空格
          json = raw;
        } else {
          // Base64：可以放心去掉换行和空格（复制过来常带换行）
          String text = raw.replaceAll("\\s+", "");
          if (text.startsWith("KTP1:")) text = text.substring(5);
          else if (text.startsWith("KTP1")) text = text.substring(4);
          byte[] bytes;
          try {
            bytes = Base64.decode(text, Base64.URL_SAFE | Base64.NO_WRAP);
          } catch (Exception e) {
            bytes = Base64.decode(text, Base64.DEFAULT);
          }
          json = new String(bytes, StandardCharsets.UTF_8);
        }

        JSONObject obj = new JSONObject(json);
        if (!"ktp".equals(obj.optString("app"))) {
          throw new Exception("这不是本 App 导出的成员数据");
        }
        JSONArray incoming = obj.optJSONArray("accounts");
        if (incoming == null) throw new Exception("数据里没有账号列表");

        JSONArray cur =
            replace ? new JSONArray() : new JSONArray(prefs.getString("accounts", "[]"));
        int added = 0;
        int updated = 0;
        for (int i = 0; i < incoming.length(); i++) {
          JSONObject in = incoming.getJSONObject(i);
          String key = in.optString("key", "");
          if (key.isEmpty()) continue;
          JSONObject acc = new JSONObject();
          acc.put("key", key);
          acc.put("email", in.optString("email", ""));
          acc.put("password", in.optString("password", ""));
          acc.put("token", in.optString("token", ""));
          acc.put("name", in.optString("name", key));
          acc.put("school", in.optString("school", ""));
          acc.put("ip", IpUtil.ensureValid(in.optString("ip", "")));

          int found = -1;
          for (int j = 0; j < cur.length(); j++) {
            if (key.equals(cur.getJSONObject(j).optString("key"))) {
              found = j;
              break;
            }
          }
          if (found >= 0) {
            cur.put(found, acc);
            updated++;
          } else {
            cur.put(acc);
            added++;
          }
        }
        prefs.edit().putString("accounts", cur.toString()).apply();

        out.put("ok", true);
        out.put("added", added);
        out.put("updated", updated);
        out.put("total", cur.length());
        out.put("withSecrets", obj.optBoolean("withSecrets", false));
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    @JavascriptInterface
    public String copyToClipboard(String text) {
      try {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (cm == null) throw new Exception("剪贴板不可用");
        cm.setPrimaryClip(ClipData.newPlainText("ktp-members", text));
        return "{\"ok\":true}";
      } catch (Exception e) {
        return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
      }
    }

    /**
     * 用系统浏览器打开一个链接（设置页底部那行「获取最新版」）。
     *
     * 为什么不直接在页面里放 &lt;a href&gt;：WebView 里点普通链接会让 **WebView 自己**
     * 跳转走，整套界面就没了（我们没装 shouldOverrideUrlLoading 去拦它）。
     * 所以链接做成普通元素，点了走这个桥接，交给系统浏览器。
     *
     * 只放行 http/https，避免被页面上的脏数据带成 file:// 之类。
     */
    @JavascriptInterface
    public String openUrl(String url) {
      final String u = url == null ? "" : url.trim();
      if (!u.startsWith("https://") && !u.startsWith("http://")) {
        return "{\"ok\":false,\"error\":" + JSONObject.quote("只支持 http/https 链接") + "}";
      }
      // startActivity 必须回主线程；失败了（比如没装浏览器）就退而求其次复制链接
      runOnUiThread(
          () -> {
            try {
              Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
              i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
              startActivity(i);
            } catch (Exception e) {
              try {
                ClipboardManager cm =
                    (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("ktp-url", u));
                Toast.makeText(
                        MainActivity.this, "没打开浏览器，链接已复制到剪贴板", Toast.LENGTH_LONG)
                    .show();
              } catch (Exception ignored) {
              }
            }
          });
      return "{\"ok\":true}";
    }

    /** 读剪贴板。Android 10+ 只在 App 处于前台时允许读，正好符合我们的用法。 */
    @JavascriptInterface
    public String readClipboard() {
      JSONObject out = new JSONObject();
      try {
        ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        String text = "";
        if (cm != null && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
          // 注意用 MainActivity.this：这里在内部类 Bridge 里，直接写 this 是 Bridge 实例，类型不对
          CharSequence cs = cm.getPrimaryClip().getItemAt(0).coerceToText(MainActivity.this);
          if (cs != null) text = cs.toString();
        }
        out.put("ok", true);
        out.put("text", text);
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    /** 调起系统分享（微信/文件等），方便直接发到另一台手机。 */
    @JavascriptInterface
    public String shareText(final String text) {
      try {
        new Handler(Looper.getMainLooper())
            .post(
                new Runnable() {
                  @Override
                  public void run() {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType("text/plain");
                    send.putExtra(Intent.EXTRA_TEXT, text);
                    Intent chooser = Intent.createChooser(send, "分享成员数据");
                    chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(chooser);
                  }
                });
        return "{\"ok\":true}";
      } catch (Exception e) {
        return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
      }
    }

    // ------------------------------------------------------------ 签到提醒

    /**
     * 读监控状态：主成员是谁、服务在不在跑、上次检查说了什么。
     *
     * 判断「有没有课正在签到」的依据见 MonitorService 的注释 ——
     * 用的是 getNotFinishAttenceStudent，实测它只返回进行中的签到。
     */
    @JavascriptInterface
    public String getMonitor() {
      JSONObject out = new JSONObject();
      try {
        out.put("ok", true);
        out.put("primary", prefs.getString("primaryKey", ""));
        out.put("running", MonitorService.running);
        out.put("status", MonitorService.lastStatus);
        out.put("lastCheckAt", MonitorService.lastCheckAt);
        out.put("notifGranted", notificationsAllowed());
        out.put("pollMs", prefs.getLong("pollIntervalMs", 10000L));
        out.put("roomLat", prefs.getString(CheckinHelper.PREF_LAT, ""));
        out.put("roomLng", prefs.getString(CheckinHelper.PREF_LNG, ""));
        out.put("pending", new JSONArray(MonitorService.pendingJson));
        out.put("locationGranted", locationAllowed());
        // 手动「点击检测」的进度：界面靠 oneShotSeq 变化判断跑完没有
        out.put("oneShotSeq", MonitorService.oneShotSeq);
        out.put("oneShotRunning", MonitorService.oneShotRunning);
        // 自动签到会用的地点（「签到提醒」里那行小字要显示它）
        JSONObject autoLoc = LocationStore.active(prefs);
        out.put("autoPlace", autoLoc == null ? "" : autoLoc.optString("name", ""));
        out.put("autoLat", autoLoc == null ? "" : autoLoc.optString("lat", ""));
        out.put("autoLng", autoLoc == null ? "" : autoLoc.optString("lng", ""));
        // 息屏也能继续检查的关键：CPU 唤醒锁是否真的拿到了
        out.put("wakeLocked", MonitorService.wakeLocked);
        out.put("batteryIgnored", isIgnoringBatteryOptimizations());
        // 用户预选的「最早自动签出时间」（HH:mm，空 = 不设）
        out.put("earliestCheckout", prefs.getString("earliestCheckout", ""));
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    @JavascriptInterface
    public String setPrimary(String key) {
      prefs.edit().putString("primaryKey", key == null ? "" : key).apply();
      return "{\"ok\":true}";
    }

    /** 调轮询间隔（秒）。服务里还有下限保护，避免被填成 0 把服务打死。 */
    @JavascriptInterface
    public String setPollSeconds(int seconds) {
      long ms = Math.max(5, Math.min(120, seconds)) * 1000L;
      prefs.edit().putLong("pollIntervalMs", ms).apply();
      return "{\"ok\":true}";
    }

    /**
     * 「最早自动签出时间」（HH:mm，空 = 不设）。
     *
     * 填了之后：签到签出的自动签退不会早于这个时间（同 GPS 预选位置一样是用户给定的）；
     * 但不填也安全 —— 默认卡在签退窗口关闭前（overtime - 8s）才签出。
     */
    @JavascriptInterface
    public String setEarliestCheckout(String hhmm) {
      String v = hhmm == null ? "" : hhmm.trim();
      if (!v.isEmpty() && !v.matches("\\d{1,2}:\\d{2}")) {
        return "{\"ok\":false,\"error\":\"格式应为 HH:mm\"}";
      }
      prefs.edit().putString("earliestCheckout", v).apply();
      return "{\"ok\":true}";
    }

    /**
     * 当前版本号（设置页最底部那行小字用）。
     *
     * 朋友们装的老版本没法自证是哪一个 —— 都显示出来，对着念数字最快。
     * 从 PackageManager 读，不依赖 BuildConfig（后者在 AGP 8 里默认不一定生成）。
     */
    @JavascriptInterface
    public String getVersion() {
      JSONObject out = new JSONObject();
      try {
        PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
        out.put("ok", true);
        out.put("versionName", pi.versionName == null ? "未知" : pi.versionName);
        out.put(
            "versionCode",
            Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : (long) pi.versionCode);
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    /**
     * 申请加入系统的「电池优化」白名单（会弹系统的确认框）。
     *
     * 为什么需要：唤醒锁只解决"CPU 睡觉"，解决不了"ROM 直接杀进程"。
     * 国产系统（小米/华为/OPPO/vivo）杀后台非常激进，白名单是必须的一步。
     */
    @JavascriptInterface
    public String requestIgnoreBattery() {
      try {
        if (Build.VERSION.SDK_INT >= 23) {
          Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
          i.setData(Uri.parse("package:" + getPackageName()));
          startActivity(i);
          return "{\"ok\":true}";
        }
        return errJson("这个 Android 版本没有电池优化白名单");
      } catch (Exception e) {
        // 部分 ROM 没有这个弹窗，退回到电池优化列表页让用户自己找
        try {
          startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
          return "{\"ok\":true,\"fallback\":true}";
        } catch (Exception e2) {
          return errJson("打不开系统设置：" + e2.getMessage());
        }
      }
    }

    // ---------------------------------------------------------- 签到位置库

    /**
     * 列出保存的签到位置。定位签到时报的是「当前生效」那个的原样数值。
     * 存储结构见 LocationStore。
     */
    @JavascriptInterface
    public String listLocations() {
      JSONObject out = new JSONObject();
      try {
        out.put("ok", true);
        out.put("active", prefs.getString(LocationStore.KEY_ACTIVE, ""));
        out.put("locations", LocationStore.list(prefs));
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    /** 新建位置（名字重复会报错，改坐标请用 refillLocation）。 */
    @JavascriptInterface
    public String addLocation(String name, String lat, String lng) {
      try {
        LocationStore.addNew(prefs, name, lat, lng);
        return "{\"ok\":true}";
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    /** 回填：用输入框的坐标替换指定位置的坐标（名字不变）。 */
    @JavascriptInterface
    public String refillLocation(String name, String lat, String lng) {
      try {
        LocationStore.refill(prefs, name, lat, lng);
        return "{\"ok\":true}";
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    @JavascriptInterface
    public String removeLocation(String name) {
      LocationStore.remove(prefs, name);
      return "{\"ok\":true}";
    }

    @JavascriptInterface
    public String useLocation(String name) {
      LocationStore.setActive(prefs, name);
      return "{\"ok\":true}";
    }

    /**
     * 开始定位（异步）。
     *
     * 之前那版直接用 getLastKnownLocation，有两个坑（真机踩到了：读出来的位置偏了几百米）：
     *   1. **缓存位置可能来自模拟定位**：装了影梭之类的改定位 App 时，
     *      系统"最后已知位置"返回的就是那个假位置，而不是你的真实位置。
     *   2. 我原来按「时间最新」挑，而网络定位往往又新又粗，
     *      会把 GPS 更准的结果顶掉。现在改成**按精度挑（accuracy 越小越好）**。
     *
     * 现在改成主动申请一次定位更新（GPS + 网络同时听），并在返回里带上
     * accuracy / provider / 是否模拟定位，让用户自己判断能不能用。
     */
    @JavascriptInterface
    public String startLocating() {
      try {
        if (!locationAllowed()) {
          requestPermissions(
              new String[] {
                Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION
              },
              REQ_LOCATION);
          return "{\"ok\":false,\"error\":\"正在申请定位权限，同意后再点一次\"}";
        }
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return "{\"ok\":false,\"error\":\"定位服务不可用\"}";

        stopLocating();
        bestFix = null;
        locateStartedAt = System.currentTimeMillis();

        locListener =
            new LocationListener() {
              @Override
              public void onLocationChanged(Location l) {
                if (l == null) return;
                float a = l.hasAccuracy() ? l.getAccuracy() : 9999f;
                float ba = bestFix != null && bestFix.hasAccuracy() ? bestFix.getAccuracy() : 9999f;
                if (bestFix == null || a < ba) {
                  bestFix = new Location(l);
                }
              }

              @Override
              public void onStatusChanged(String provider, int status, Bundle extras) {}

              @Override
              public void onProviderEnabled(String provider) {}

              @Override
              public void onProviderDisabled(String provider) {}
            };

        StringBuilder used = new StringBuilder();
        for (String p :
            new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
          try {
            if (lm.isProviderEnabled(p)) {
              lm.requestLocationUpdates(p, 800L, 0f, locListener, Looper.getMainLooper());
              used.append(p).append(' ');
            }
          } catch (Exception ignored) {
          }
        }

        // 20 秒后自动停，免得一直开着耗电
        new Handler(Looper.getMainLooper())
            .postDelayed(
                new Runnable() {
                  @Override
                  public void run() {
                    stopLocating();
                  }
                },
                20000);

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("providers", used.toString().trim());
        out.put("gpsOn", lm.isProviderEnabled(LocationManager.GPS_PROVIDER));
        return out.toString();
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    private void stopLocating() {
      LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
      if (lm != null && locListener != null) {
        try {
          lm.removeUpdates(locListener);
        } catch (Exception ignored) {
        }
      }
      locListener = null;
    }

    private static boolean isMockLocation(Location l) {
      try {
        if (Build.VERSION.SDK_INT >= 31) return l.isMock();
        //noinspection deprecation
        return l.isFromMockProvider();
      } catch (Throwable t) {
        return false;
      }
    }

    /**
     * 读当前拿到的定位结果。界面会反复调它（每 1.2 秒）直到精度够好或超时。
     * 一直没拿到新结果时退回系统缓存，但会把 cached / mock 标出来。
     */
    @JavascriptInterface
    public String readCurrentLocation() {
      JSONObject out = new JSONObject();
      try {
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        Location best = bestFix;
        boolean cached = false;

        if (best == null && lm != null) {
          // 退回系统缓存，但按精度挑（不是按时间）
          for (String p :
              new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try {
              Location l = lm.getLastKnownLocation(p);
              if (l == null) continue;
              float a = l.hasAccuracy() ? l.getAccuracy() : 9999f;
              float ba = best != null && best.hasAccuracy() ? best.getAccuracy() : 9999f;
              if (best == null || a < ba) best = l;
            } catch (Exception ignored) {
            }
          }
          cached = best != null;
        }

        if (best == null) {
          return "{\"ok\":false,\"error\":\"还没拿到定位结果…\"}";
        }

        out.put("ok", true);
        out.put("lat", String.format(Locale.US, "%.6f", best.getLatitude()));
        out.put("lng", String.format(Locale.US, "%.6f", best.getLongitude()));
        out.put("accuracy", best.hasAccuracy() ? Math.round(best.getAccuracy()) : -1);
        out.put("ageSec", (System.currentTimeMillis() - best.getTime()) / 1000);
        out.put("provider", String.valueOf(best.getProvider()));
        out.put("mock", isMockLocation(best));
        out.put("cached", cached);

        // 系统给的是 WGS-84；课堂派是国产 App（高德/腾讯 SDK），很可能用 GCJ-02。
        // 两套都给出去、并算出差多少米，让用户对着高德自己判断该用哪个 ——
        // 这个只能靠用户在地图上核，代码里猜不出来。
        double[] gcj = Coord.wgs2gcj(best.getLatitude(), best.getLongitude());
        out.put("latGcj", String.format(Locale.US, "%.6f", gcj[0]));
        out.put("lngGcj", String.format(Locale.US, "%.6f", gcj[1]));
        out.put(
            "offsetMeters",
            Math.round(
                Coord.meters(best.getLatitude(), best.getLongitude(), gcj[0], gcj[1])));

        // 按设置里的「定位方式」挑好的那组 —— 界面直接用它填输入框
        String[] pick = CoordStore.pick(prefs, best.getLatitude(), best.getLongitude());
        out.put("latPick", pick[0]);
        out.put("lngPick", pick[1]);
        out.put("coordMode", CoordStore.mode(prefs));
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
      return out.toString();
    }

    @JavascriptInterface
    public String stopLocatingNow() {
      stopLocating();
      return "{\"ok\":true}";
    }

    /** 用已保存的教室坐标给某个定位签到提交（界面上的「立即签到」按钮）。 */
    @JavascriptInterface
    public String signLocationNow(String attenceId) {
      // 注意 MainActivity.this：这里在内部类 Bridge 里，直接写 this 是 Bridge 实例
      return CheckinHelper.signLocation(MainActivity.this, attenceId).toString();
    }

    /**
     * 用「GPS 签到」页**勾选的人**一起签这条定位签到（像扫码多签那样）。
     *
     * 每个账号各自独立发一次请求（自己的 token、自己的假 IP），
     * 所以某人不在该课程 / 已经签过，只会让那一行失败，不影响其他人。
     *
     * @param keysJson 要签的账号 key（JSON 数组）；空 = 全部账号
     */
    @JavascriptInterface
    public String signLocationAll(String attenceId, String keysJson) {
      try {
        Set<String> only = null;
        if (keysJson != null && !keysJson.trim().isEmpty()) {
          only = new HashSet<>();
          JSONArray k = new JSONArray(keysJson);
          for (int i = 0; i < k.length(); i++) only.add(k.optString(i));
        }
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        List<JSONObject> targets = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          if (only == null || only.contains(a.optString("key"))) targets.add(a);
        }
        return CheckinHelper.signMany(MainActivity.this, attenceId, targets).toString();
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    /**
     * 数字码签到：用勾选的人一起提交同一个数字码（老师在大屏上念的那个）。
     *
     * 和 GPS 多签同一套思路：每人一次独立请求、各自的 token 和假 IP，
     * 所以某人没这门课 / 已经签过 / 码不对，只影响他自己那一行。
     *
     * @param keysJson 要签的账号 key（JSON 数组）；空 = 全部账号
     */
    @JavascriptInterface
    public String signDigitAll(String attenceId, String code, String keysJson) {
      try {
        if (code == null || code.trim().isEmpty()) {
          return errJson("还没填数字码");
        }
        Set<String> only = null;
        if (keysJson != null && !keysJson.trim().isEmpty()) {
          only = new HashSet<>();
          JSONArray k = new JSONArray(keysJson);
          for (int i = 0; i < k.length(); i++) only.add(k.optString(i));
        }
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        List<JSONObject> targets = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          if (only == null || only.contains(a.optString("key"))) targets.add(a);
        }
        return CheckinHelper.signDigitMany(MainActivity.this, attenceId, code.trim(), targets)
            .toString();
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    /**
     * 读这条数字码考勤的码。
     *
     * 实测学生账号也能读到（见 KtpApi.digitCode 的说明），所以界面可以**自动填码** ——
     * 不必非要有个人在教室把码念出来。读不到就让用户自己输。
     */
    @JavascriptInterface
    public String fetchDigitCode(String attenceId) {
      return CheckinHelper.fetchDigitCode(MainActivity.this, attenceId).toString();
    }


    /**
     * 手动检测一次：立即返回，后台线程去问主成员的每门课。
     * 结果写进 MonitorService.pendingJson，界面轮询 getMonitor() 取。
     * （不在 bridge 里同步等 —— 二十多门课问下来会卡住界面，甚至 ANR）
     */
    @JavascriptInterface
    public String checkGpsNow() {
      try {
        MonitorService.checkOnce(MainActivity.this);
        return "{\"ok\":true}";
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    @JavascriptInterface
    public String startMonitor() {
      try {
        String primary = prefs.getString("primaryKey", "");
        if (primary == null || primary.isEmpty()) {
          return "{\"ok\":false,\"error\":\"请先选择主成员\"}";
        }
        if (!notificationsAllowed()) {
          // Android 13+ 需要运行时授权，否则通知会被静默丢掉
          requestPermissions(new String[] {NOTIFICATION_PERMISSION}, REQ_NOTIF);
        }
        MonitorService.start(MainActivity.this);
        return "{\"ok\":true}";
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    @JavascriptInterface
    public String stopMonitor() {
      try {
        MonitorService.stop(MainActivity.this);
        return "{\"ok\":true}";
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    /**
     * 申请通知权限。
     *
     * Android 13+ 没这个权限时：前台服务照常跑（签到也照常成功），
     * 但**通知一条都不显示** —— 状态栏没有图标、自动签完也没有弹窗，
     * 用户会以为它没工作。所以必须给一个能补救的入口。
     *
     * 如果系统已经"不再询问"（denied 后再次调用不会弹框），就退到应用通知设置页。
     */
    @JavascriptInterface
    public String requestNotificationPermission() {
      try {
        if (notificationsAllowed()) return "{\"ok\":true,\"granted\":true}";
        if (Build.VERSION.SDK_INT >= 33) {
          boolean canAsk =
              shouldShowRequestPermissionRationale(NOTIFICATION_PERMISSION)
                  || !prefs.getBoolean("notifAsked", false);
          prefs.edit().putBoolean("notifAsked", true).apply();
          if (canAsk) {
            requestPermissions(new String[] {NOTIFICATION_PERMISSION}, REQ_NOTIF);
            return "{\"ok\":true}";
          }
          // 系统不会再弹框了，只能引导去设置
          Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
          i.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
          startActivity(i);
          return "{\"ok\":true,\"fallback\":true}";
        }
        return "{\"ok\":true,\"granted\":true}"; // 13 以下默认就有
      } catch (Exception e) {
        return errJson(String.valueOf(e.getMessage()));
      }
    }

    /** 读 IP 策略 + 每个账号的假 IP（界面上展示用）。 */
    @JavascriptInterface
    public String getSettings() {
      JSONObject out = new JSONObject();
      try {
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        JSONArray list = new JSONArray();
        for (int i = 0; i < arr.length(); i++) {
          JSONObject a = arr.getJSONObject(i);
          JSONObject row = new JSONObject();
          row.put("key", a.optString("key"));
          row.put("name", a.optString("name", a.optString("key")));
          row.put("ip", a.optString("ip"));
          list.put(row);
        }
        out.put("mode", ipMode());
        out.put("sharedIp", prefs.getString("sharedIp", ""));
        out.put("accounts", list);
        out.put("coordMode", CoordStore.mode(prefs));
      } catch (Exception ignored) {
      }
      return out.toString();
    }

    /**
     * 定位方式：读当前位置时按哪套坐标填进输入框。
     * gcj = 高德/腾讯的 GCJ-02「火星坐标」（国产 App 常用）
     * wgs = 手机 GPS 原始坐标 WGS-84
     * 两者在国内差 300~600 米，选错签到可能就落出范围了。
     */
    @JavascriptInterface
    public String setCoordMode(String mode) {
      CoordStore.setMode(prefs, mode);
      return "{\"ok\":true}";
    }

    @JavascriptInterface
    public String setIpMode(String mode) {
      if (!MODE_SAME.equals(mode) && !MODE_REAL.equals(mode)) mode = MODE_PER_ACCOUNT;
      SharedPreferences.Editor ed = prefs.edit().putString("ipMode", mode);
      if (MODE_SAME.equals(mode)) {
        String shared = prefs.getString("sharedIp", "");
        if (!IpUtil.isValidIpv4(shared)) ed.putString("sharedIp", IpUtil.randomIp());
      }
      ed.apply();
      return "{\"ok\":true}";
    }

    /** 把所有账号的假 IP 重新随机一遍（换一批"住处"）。 */
    @JavascriptInterface
    public String rerollIps() {
      try {
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        for (int i = 0; i < arr.length(); i++) {
          arr.getJSONObject(i).put("ip", IpUtil.randomIp());
        }
        prefs.edit()
            .putString("accounts", arr.toString())
            .putString("sharedIp", IpUtil.randomIp())
            .apply();
        return "{\"ok\":true}";
      } catch (Exception e) {
        return "{\"ok\":false}";
      }
    }

    /**
     * 用给定账号列表提交二维码票据。keysJson 形如 ["a","b"]，空数组表示全部。
     * 一张票可以签任意多个账号，所以这里是「扫一次，全部一起签」。
     */
    @JavascriptInterface
    public String submitQr(String keysJson, String ticketid, String expire, String sign) {
      JSONArray results = new JSONArray();
      int okCount = 0;
      try {
        JSONArray arr = new JSONArray(prefs.getString("accounts", "[]"));
        List<JSONObject> all = new ArrayList<>();
        for (int i = 0; i < arr.length(); i++) all.add(arr.getJSONObject(i));

        JSONArray wanted = new JSONArray(keysJson);
        List<JSONObject> targets = new ArrayList<>();
        for (JSONObject a : all) {
          if (wanted.length() == 0) {
            targets.add(a);
            continue;
          }
          for (int i = 0; i < wanted.length(); i++) {
            if (wanted.getString(i).equals(a.optString("key"))) {
              targets.add(a);
              break;
            }
          }
        }

        for (JSONObject acc : targets) {
          JSONObject row = new JSONObject();
          row.put("key", acc.optString("key"));
          row.put("label", acc.optString("name", acc.optString("key")));
          String usedIp = ipForAccount(acc);
          row.put("ip", usedIp == null ? "真实 IP" : usedIp);
          try {
            String token = tokenOf(acc);
            JSONObject body = new JSONObject();
            body.put("ticketid", ticketid);
            body.put("expire", expire);
            body.put("sign", sign);
            body.put("reqtimestamp", System.currentTimeMillis());
            JSONObject res = post("/AttenceApi/AttenceResult", body, token, usedIp);
            JSONObject data = res.optJSONObject("data");
            boolean ok = data != null && data.optInt("state", -1) == 8;
            row.put("ok", ok);
            row.put(
                "message",
                ok
                    ? strip(data.optString("info", "签到成功"))
                    : strip(res.optString("message", "签到失败")));
            if (ok) okCount++;
          } catch (Exception e) {
            row.put("ok", false);
            row.put("message", String.valueOf(e.getMessage()));
          }
          results.put(row);
        }

        // 把可能新分配的 IP 落盘
        prefs.edit().putString("accounts", arr.toString()).apply();
      } catch (Exception e) {
        // 整体失败也要把已有结果带回去
      }
      JSONObject out = new JSONObject();
      try {
        out.put("okCount", okCount);
        out.put("results", results);
      } catch (Exception ignored) {
      }
      return out.toString();
    }
  }

  private static String strip(String s) {
    return s == null ? "" : s.replaceAll("<br\\s*/?>", " ");
  }

  /**
   * 拼一个错误返回串。
   *
   * 不用 JSONObject.put —— 它声明抛 JSONException，写在 catch 块里还得再套一层 try，
   * 很容易漏（这里就漏了三个方法，编译才发现）。手写转义更省事。
   */
  private static String errJson(String message) {
    String s = message == null ? "" : message;
    s = s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ").replace("\r", "");
    return "{\"ok\":false,\"error\":\"" + s + "\"}";
  }

  /** token 失效时自动重新登录一次。 */
  private String tokenOf(JSONObject acc) throws Exception {
    String token = acc.optString("token", "");
    if (token != null && !token.isEmpty()) return token;

    JSONObject body = new JSONObject();
    body.put("email", acc.optString("email"));
    body.put("password", acc.optString("password"));
    body.put("remember", "1");
    body.put("source_type", 1);
    body.put("reqtimestamp", System.currentTimeMillis());
    JSONObject res = post("/UserApi/login", body, null, null);
    JSONObject data = res.optJSONObject("data");
    if (data == null) throw new Exception(res.optString("message", "重新登录失败"));
    token = data.optString("token");
    acc.put("token", token);
    return token;
  }

  // ================================================================= HTTP

  private JSONObject post(String path, JSONObject body, String token, String ip) throws Exception {
    return KtpApi.call(path, body, token, ip);
  }

  private JSONObject postLegacy(String path, JSONObject body, String token, String ip) throws Exception {
    HttpURLConnection conn = (HttpURLConnection) new URL(API + path).openConnection();
    try {
      conn.setRequestMethod("POST");
      conn.setConnectTimeout(15000);
      conn.setReadTimeout(25000);
      conn.setDoOutput(true);
      conn.setRequestProperty("Accept", "application/json, text/plain, */*");
      conn.setRequestProperty("Accept-Language", "zh-CN,zh-Hans;q=0.9");
      conn.setRequestProperty("Content-Type", "application/json");
      conn.setRequestProperty("User-Agent", UA);
      conn.setRequestProperty("Origin", "https://w.ketangpai.com");
      conn.setRequestProperty("Referer", "https://w.ketangpai.com/");
      conn.setRequestProperty("Sec-Fetch-Site", "same-site");
      conn.setRequestProperty("Sec-Fetch-Mode", "cors");
      conn.setRequestProperty("Sec-Fetch-Dest", "empty");
      // ip == null 表示「这次故意不伪造」（真实 IP 模式）；
      // 非 null 时宁可重新生成一个合法 IP，也绝不静默地不发这个头 ——
      // 不发的话服务端会记录手机真实 IP，还会让所有账号看起来一模一样。
      if (ip != null) conn.setRequestProperty("X-Forwarded-For", IpUtil.ensureValid(ip));
      if (token != null) conn.setRequestProperty("token", token);

      byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
      conn.setFixedLengthStreamingMode(payload.length);
      try (OutputStream os = conn.getOutputStream()) {
        os.write(payload);
      }

      int code = conn.getResponseCode();
      InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
      String text = readAll(is);
      try {
        return new JSONObject(text);
      } catch (Exception e) {
        JSONObject fallback = new JSONObject();
        fallback.put("status", 0);
        fallback.put("message", "HTTP " + code + " 非 JSON 响应");
        return fallback;
      }
    } finally {
      conn.disconnect();
    }
  }

  private static String readAll(InputStream is) throws Exception {
    if (is == null) return "";
    ByteArrayOutputStream bos = new ByteArrayOutputStream();
    byte[] buf = new byte[8192];
    int n;
    while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
    return new String(bos.toByteArray(), StandardCharsets.UTF_8);
  }
}
