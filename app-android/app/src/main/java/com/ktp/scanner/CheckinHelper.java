package com.ktp.scanner;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 定位签到（type=2）的提交逻辑，App 内的按钮和通知上的按钮共用。
 *
 * 关键事实（实验在 tools/exp-gps-now.ts / exp-gps-real.ts）：
 *   **定位签到的坐标就是请求体里的普通参数，服务端直接接受** ——
 *   不需要手机 GPS、不需要影梭改定位、也不需要把微信塞进虚拟机。
 *   那些手段是为了骗**官方客户端**（它读系统定位，微信还额外做了防模拟位置检测），
 *   而我们是自己发请求，坐标想填什么就填什么。
 *
 * ⚠️ 但有一点**我在电脑上无法确认**，必须真机实测：
 *   真实场景里老师建定位签到时，目标位置是老师端 GPS 自动带上的
 *   （接口层设不上 —— 试了 6 种建参写法 getLocation 都返回 centerPoint=null）。
 *   所以我造不出「有目标位置」的签到，也就无法证明服务器到底按不按距离校验。
 *   我的 8 次提交（含 0,0 和北京坐标）全部成功，但那可能是因为签到里没有目标位置。
 *   结论：**先拿去真实课堂试一次**（真失败的话，说明它确实校验距离，
 *   那就必须填教室的真实坐标；实在不行还可以让在教室的同学帮扫）。
 */
final class CheckinHelper {

  static final String PREF_LAT = "roomLat";
  static final String PREF_LNG = "roomLng";

  private CheckinHelper() {}

  /** 用已保存的位置，替**主成员**给指定的定位签到提交一次。 */
  static JSONObject signLocation(Context ctx, String attenceId) {
    try {
      SharedPreferences prefs = ctx.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
      double[] coords = LocationStore.activeCoords(prefs);
      if (coords == null) {
        return err("还没有可用的位置 —— 在「签到位置」里存一个，或点「读当前位置」");
      }
      JSONObject acc = KtpApi.primaryAccount(prefs);
      if (acc == null) return err("还没选主成员");

      String lat = fmt(coords[0]);
      String lng = fmt(coords[1]);
      JSONObject out = signOne(prefs, attenceId, acc, lat, lng);
      out.put("lat", lat);
      out.put("lng", lng);
      JSONObject a = LocationStore.active(prefs);
      out.put("place", a == null ? "" : a.optString("name", ""));
      return out;
    } catch (Exception e) {
      return err(String.valueOf(e.getMessage()));
    }
  }

  /**
   * 用「GPS 签到」那一页**勾选的人**一起签（像扫码多签那样）。
   *
   * 为什么这样安全（用户问过"有人没这门课会怎样"）：
   *   每个账号都是**一次独立的 HTTP 请求**，带自己的 token 和自己的假 IP。
   *   所以某人不在该课程 / 已经签过 / token 失效，只会让**他自己那一行**失败，
   *   服务端把结果回给我们显示出来，其他人的签到不受任何影响。
   *   （扫码多签本来就是这套逻辑，只是结果码从 state==8 换成 state==1。）
   *
   * @param accounts 要签的账号（已按界面勾选过滤好）
   */
  static JSONObject signMany(Context ctx, String attenceId, List<JSONObject> accounts) {
    try {
      SharedPreferences prefs = ctx.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
      double[] coords = LocationStore.activeCoords(prefs);
      if (coords == null) {
        return err("还没有可用的位置 —— 先在「签到位置」里选一个");
      }
      if (accounts == null || accounts.isEmpty()) return err("没有勾选任何人");

      String lat = fmt(coords[0]);
      String lng = fmt(coords[1]);
      JSONArray results = new JSONArray();
      JSONArray failedKeys = new JSONArray();
      int okCount = 0;
      for (JSONObject acc : accounts) {
        JSONObject r = signOne(prefs, attenceId, acc, lat, lng);
        JSONObject row = new JSONObject();
        row.put("key", acc.optString("key"));
        row.put("label", acc.optString("name", acc.optString("key")));
        row.put("ok", r.optBoolean("ok"));
        row.put("message", r.optString("message"));
        if (r.optBoolean("ok")) {
          okCount++;
        } else {
          // 没签上的人单独给一份 key 列表，界面据此决定"还能不能再点一次补签"
          failedKeys.put(acc.optString("key"));
        }
        results.put(row);
      }

      JSONObject out = new JSONObject();
      out.put("ok", okCount > 0);
      out.put("okCount", okCount);
      out.put("total", accounts.size());
      out.put("results", results);
      out.put("failedKeys", failedKeys);
      out.put("lat", lat);
      out.put("lng", lng);
      JSONObject a = LocationStore.active(prefs);
      out.put("place", a == null ? "" : a.optString("name", ""));
      return out;
    } catch (Exception e) {
      return err(String.valueOf(e.getMessage()));
    }
  }

  /** 替**某一个**账号提交一次定位签到（坐标由调用方算好）。 */
  private static JSONObject signOne(
      SharedPreferences prefs, String attenceId, JSONObject acc, String lat, String lng) {
    JSONObject out = new JSONObject();
    try {
      String ip = KtpApi.ipForAccount(prefs, acc);
      String token = KtpApi.ensureToken(prefs, acc, ip);

      JSONObject body = new JSONObject();
      body.put("id", attenceId);
      body.put("code", "");
      body.put("unusual", "");
      body.put("latitude", lat);
      body.put("longitude", lng);
      body.put("accuracy", "30");
      body.put("clienttype", 1);

      JSONObject res = KtpApi.call("/AttenceApi/checkin", body, token, ip);
      JSONObject data = res.optJSONObject("data");
      int state = data == null ? -1 : data.optInt("state", -1);
      boolean ok = state == 1;

      out.put("ok", ok);
      out.put("state", state);
      out.put("message", res.optString("message", ok ? "签到成功" : "签到失败"));
    } catch (Exception e) {
      // 注意：catch 块里的 put 本身也会抛 JSONException，得就地吞掉
      try {
        out.put("ok", false);
        out.put("message", String.valueOf(e.getMessage()));
      } catch (Exception ignored) {
      }
    }
    return out;
  }

  private static String fmt(double v) {
    return String.format(java.util.Locale.US, "%.6f", v);
  }

  // ================================================================ 签到签出（type=4）

  /**
   * 签到签出：签入和签出用的是**同一个接口** /AttenceApi/checkin {id}，
   * 由服务端按当前时间决定这次算签入还是签出。
   *
   * 实测（tools/exp-inout.ts，只在测试课程里建删）：
   *   - 建完考勤后立刻提交 → data.state=1, info="签到成功"（签入）
   *   - 签入后这条会从学生的"未完成"列表里消失
   *   - 到 checkouttime 之后再提交 → 仍返回 state=1（这次是签出）
   *   - 再提交一次 → 30315「考勤已经结束，无法再签到」
   *   - checkouttime 早于 createtime+duration 会被拒：
   *     30304「考勤签出时间不能小于签入结束时间」
   *
   * 注意：服务端对签出也回 "签到成功"（同一个 info），判断成功就看 state==1。
   */
  static JSONObject signInOut(Context ctx, String attenceId) {
    JSONObject out = new JSONObject();
    try {
      SharedPreferences prefs = ctx.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
      JSONObject acc = KtpApi.primaryAccount(prefs);
      if (acc == null) return err("还没选主成员");
      String ip = KtpApi.ipForAccount(prefs, acc);
      String token = KtpApi.ensureToken(prefs, acc, ip);
      JSONObject res = KtpApi.digitCheckin(attenceId, "", token, ip);
      JSONObject data = res.optJSONObject("data");
      int state = data == null ? -1 : data.optInt("state", -1);
      boolean ok = state == 1;
      out.put("ok", ok);
      out.put("state", state);
      out.put("message", res.optString("message", ok ? "签到成功" : "签到失败"));
    } catch (Exception e) {
      try {
        out.put("ok", false);
        out.put("message", String.valueOf(e.getMessage()));
      } catch (Exception ignored) {
      }
    }
    return out;
  }

  // ================================================================ 数字码签到

  /**
   * 读这条数字码考勤的码（用主成员的 token）。
   *
   * 实测学生账号也能读到（KtpApi.digitCode 上有说明），所以界面上可以**自动填码**，
   * 不必非要有个人在教室念。读不到就返回空，让用户自己输。
   */
  static JSONObject fetchDigitCode(Context ctx, String attenceId) {
    JSONObject out = new JSONObject();
    try {
      SharedPreferences prefs = ctx.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
      JSONObject acc = KtpApi.primaryAccount(prefs);
      if (acc == null) return err("还没选主成员");
      String ip = KtpApi.ipForAccount(prefs, acc);
      String token = KtpApi.ensureToken(prefs, acc, ip);
      String code = KtpApi.digitCode(attenceId, token, ip);
      out.put("ok", code != null && !code.isEmpty());
      out.put("code", code == null ? "" : code);
      if (code == null || code.isEmpty()) out.put("message", "没读到码，手动输一下");
    } catch (Exception e) {
      return err(String.valueOf(e.getMessage()));
    }
    return out;
  }

  /** 数字码签到：替**主成员**签一次（通知上的按钮用）。 */
  static JSONObject signDigit(Context ctx, String attenceId, String code) {
    try {
      SharedPreferences prefs = ctx.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
      String c = code == null ? "" : code.trim();
      if (c.isEmpty()) return err("还没填数字码");
      JSONObject acc = KtpApi.primaryAccount(prefs);
      if (acc == null) return err("还没选主成员");
      return digitOne(prefs, attenceId, c, acc);
    } catch (Exception e) {
      return err(String.valueOf(e.getMessage()));
    }
  }

  /**
   * 数字码签到：**勾选的人一起签**（老师念的那个码，输一次全体提交）。
   *
   * 和定位签到多人签一样：每人一次独立请求、各自的 token 和假 IP。
   * 所以"某人没这门课 / 已经签过 / 码输错了"只影响他自己那一行。
   */
  static JSONObject signDigitMany(
      Context ctx, String attenceId, String code, List<JSONObject> accounts) {
    try {
      SharedPreferences prefs = ctx.getSharedPreferences(MonitorService.PREFS, Context.MODE_PRIVATE);
      String c = code == null ? "" : code.trim();
      if (c.isEmpty()) return err("还没填数字码");
      if (accounts == null || accounts.isEmpty()) return err("没有勾选任何人");

      JSONArray results = new JSONArray();
      JSONArray failedKeys = new JSONArray();
      int okCount = 0;
      for (JSONObject acc : accounts) {
        JSONObject r = digitOne(prefs, attenceId, c, acc);
        JSONObject row = new JSONObject();
        row.put("key", acc.optString("key"));
        row.put("label", acc.optString("name", acc.optString("key")));
        row.put("ok", r.optBoolean("ok"));
        row.put("message", r.optString("message"));
        if (r.optBoolean("ok")) {
          okCount++;
        } else {
          failedKeys.put(acc.optString("key"));
        }
        results.put(row);
      }

      JSONObject out = new JSONObject();
      out.put("ok", okCount > 0);
      out.put("okCount", okCount);
      out.put("total", accounts.size());
      out.put("results", results);
      out.put("failedKeys", failedKeys);
      out.put("code", c);
      return out;
    } catch (Exception e) {
      return err(String.valueOf(e.getMessage()));
    }
  }

  /** 替某个账号提交一次数字码。 */
  private static JSONObject digitOne(
      SharedPreferences prefs, String attenceId, String code, JSONObject acc) {
    JSONObject out = new JSONObject();
    try {
      String ip = KtpApi.ipForAccount(prefs, acc);
      String token = KtpApi.ensureToken(prefs, acc, ip);
      JSONObject res = KtpApi.digitCheckin(attenceId, code, token, ip);
      JSONObject data = res.optJSONObject("data");
      int state = data == null ? -1 : data.optInt("state", -1);
      boolean ok = state == 1;
      out.put("ok", ok);
      out.put("state", state);
      out.put("message", res.optString("message", ok ? "签到成功" : "签到失败"));
    } catch (Exception e) {
      try {
        out.put("ok", false);
        out.put("message", String.valueOf(e.getMessage()));
      } catch (Exception ignored) {
      }
    }
    return out;
  }

  private static JSONObject err(String message) {
    JSONObject o = new JSONObject();
    try {
      o.put("ok", false);
      o.put("message", message);
    } catch (Exception ignored) {
    }
    return o;
  }
}
