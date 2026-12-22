package com.ktp.scanner;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 签到监控：盯着「主成员」的课程，一旦有课正在签到就弹通知。
 *
 * 判断依据（已用真机 API 实验验证，见 tools/exp-ongoing2.ts）：
 *   <code>/AttenceApi/getNotFinishAttenceStudent {courseid}</code> **只返回正在进行的签到** ——
 *   现场建一个考勤它立刻出现，调 overAttence 结束后它立刻消失。
 *   所以「列表非空」就等于「这门课正在签到」，不需要自己算时间窗
 *   （而且这个接口也不返回结束时间，本来就算不出来）。
 *
 * 注意**不能**用 `getNotFinishAttence`（少个 Student）：实测它连 12 小时前的旧签到都还留着。
 *
 * 之所以做成前台服务：Android 8 以后后台应用不能长期存活，
 * 要持续轮询就必须挂一个常驻通知。下课后请手动关掉（省电省流量）。
 */
public class MonitorService extends Service {

  static final String ACTION_START = "com.ktp.scanner.MONITOR_START";
  static final String ACTION_STOP = "com.ktp.scanner.MONITOR_STOP";
  /** 通知上的「立即定位签到」按钮 */
  static final String ACTION_SIGN = "com.ktp.scanner.MONITOR_SIGN";
  static final String EXTRA_ATTENCE = "attenceid";
  static final String PREFS = "ktp";
  static final String CHANNEL_ALERT = "ktp_alert";
  static final String CHANNEL_MONITOR = "ktp_monitor";
  static final int ID_MONITOR = 1001;
  static final int ID_ALERT = 2001;
  /** 到点自动签出的通知（和签到提醒分开一个 id，别互相覆盖） */
  static final int ID_OUT = 2002;

  /**
   * 默认轮询间隔。
   *
   * 从 30 秒缩到 10 秒是因为真机反馈「不够及时」——签到窗口短，晚半分钟可能就错过了。
   * 代价：一次要给 28 门课发请求，10 秒一轮 ≈ 每分钟 168 个请求（每个几百字节），
   * 一节课两小时约 2~4MB 流量。可以在界面上调（5~120 秒）。
   */
  private static final long DEFAULT_POLL_MS = 10_000L;
  private static final long MIN_POLL_MS = 5_000L;
  private static final int MAX_PARALLEL = 8;

  /** 上一次轮询的结论，给界面显示用（静态，方便 Activity 直接读）。 */
  static volatile String lastStatus = "未启动";
  static volatile long lastCheckAt = 0;
  /** 服务是否在跑（界面据此显示按钮状态） */
  static volatile boolean running = false;
  /** 当前正在进行中的签到列表（JSON 数组字符串），界面据此显示「立即签到」按钮 */
  static volatile String pendingJson = "[]";

  private HandlerThread thread;
  private Handler handler;
  private SharedPreferences prefs;
  private final Set<String> notified = new HashSet<>();
  /** 已自动签过的「主成员|attenceid」（见 loadAutoSigned 的说明） */
  private final Set<String> autoSigned = new HashSet<>();
  /** 让息屏也能继续检查的那把锁（见 acquireWakeLock） */
  private PowerManager.WakeLock wakeLock;
  /** 唤醒锁是否真的持有中（界面据此告诉用户"息屏也会继续"） */
  static volatile boolean wakeLocked = false;
  /** 上一次发出去的常驻通知正文（内容没变就不重发） */
  private String lastMonitorText = "";

  @Override
  public void onCreate() {
    super.onCreate();
    prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
    createChannels();
    thread = new HandlerThread("ktp-monitor");
    thread.start();
    handler = new Handler(thread.getLooper());
    loadNotified();
    loadAutoSigned();
  }

  @Override
  public int onStartCommand(Intent intent, int flags, int startId) {
    String action = intent == null ? ACTION_START : intent.getAction();
    if (ACTION_STOP.equals(action)) {
      releaseWakeLock(); // 先放锁再停，别等 onDestroy
      stopSelf();
      return START_NOT_STICKY;
    }
    if (ACTION_SIGN.equals(action)) {
      // 通知上的「立即定位签到」按钮。服务此刻一定在跑（通知就是它发的），
      // 所以不需要再 startForeground。
      final String attenceId = intent.getStringExtra(EXTRA_ATTENCE);
      if (attenceId != null && !attenceId.isEmpty()) {
        new Thread(
                new Runnable() {
                  @Override
                  public void run() {
                    JSONObject r = CheckinHelper.signLocation(MonitorService.this, attenceId);
                    boolean ok = r.optBoolean("ok", false);
                    lastStatus =
                        (ok ? "定位签到成功（" : "定位签到失败：")
                            + r.optString("message", "")
                            + (ok ? "）" : "");
                    updateMonitorNotification(lastStatus);
                  }
                })
            .start();
      }
      return START_STICKY;
    }

    startForeground(ID_MONITOR, buildMonitorNotification(null));
    acquireWakeLock(); // ← 息屏也继续跑的关键，见 acquireWakeLock 的说明
    running = true;
    lastStatus = "已启动，正在检查…";
    handler.removeCallbacksAndMessages(null);
    handler.post(
        new Runnable() {
          @Override
          public void run() {
            pollOnce();
            handler.postDelayed(this, pollIntervalMs());
          }
        });
    return START_STICKY;
  }

  /**
   * 拿一把「CPU 部分唤醒锁」，让息屏后定时器还能按时触发。
   *
   * 为什么必须有它（这是最容易误判的一处）：
   *   前台服务只保证**进程不被杀**，不保证 CPU 不休眠。
   *   而 handler.postDelayed 是按 uptimeMillis 计时的 —— **CPU 深度睡眠时它不走**。
   *   所以没有这把锁时：息屏一会儿 → 手机睡了 → 下一次「检查」要等亮屏才补上，
   *   老师在那段时间开的签到就漏了。
   *
   * 代价是耗电（屏幕关着、CPU 醒着，还要每 10 秒发一轮请求）。
   * 所以：只在监控运行期间持有；停止/销毁立刻释放；另外带 12 小时上限，
   * 万一用户忘了关，也不至于把电耗干。
   */
  private void acquireWakeLock() {
    try {
      if (wakeLock == null) {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm == null) return;
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ktp:monitor");
        wakeLock.setReferenceCounted(false);
      }
      // 非引用计数的锁重复 acquire 只是刷新超时时间，是安全的
      wakeLock.acquire(12 * 60 * 60 * 1000L);
      wakeLocked = true;
    } catch (Exception e) {
      wakeLocked = false;
      lastStatus = "拿不到唤醒锁（息屏后可能停止检查）：" + e.getMessage();
    }
  }

  private void releaseWakeLock() {
    try {
      if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    } catch (Exception ignored) {
    }
    wakeLocked = false;
  }

  /** 轮询间隔：界面可调，存 prefs；有下限保护，避免被填成 0 把服务打死。 */
  private long pollIntervalMs() {
    long v = prefs.getLong("pollIntervalMs", DEFAULT_POLL_MS);
    return Math.max(MIN_POLL_MS, Math.min(120_000L, v));
  }

  @Override
  public void onDestroy() {
    running = false;
    lastStatus = "已停止";
    releaseWakeLock(); // 一定要放，否则停掉监控还在耗电
    if (handler != null) handler.removeCallbacksAndMessages(null);
    if (thread != null) {
      thread.quitSafely();
      thread = null;
    }
    super.onDestroy();
  }

  @Override
  public IBinder onBind(Intent intent) {
    return null;
  }

  // ------------------------------------------------------------------ 一轮检查

  /** 单次检测的序号（每跑完一次 +1）。界面靠它判断"我点的那次跑完了没"。 */
  static volatile long oneShotSeq = 0;
  static volatile boolean oneShotRunning = false;
  /** 上一轮扫了多少门课（只用于状态文案） */
  static volatile int lastCourseCount = 0;

  /**
   * 手动「点击检测」：在后台线程跑一轮，结果写进 pendingJson / lastStatus。
   *
   * 为什么不直接把结果 return 给界面：一轮要挨个问二十多门课，
   * 在 JS bridge 里同步等会卡住界面（甚至 ANR）。所以这里**立刻返回**，
   * 界面轮询 getMonitor() 的 oneShotSeq 就知道跑完没有。
   *
   * 也**不弹通知** —— 用户正看着屏幕，列表直接显示出来就够了。
   */
  static void checkOnce(final Context ctx) {
    if (oneShotRunning) return; // 连点就忽略，别叠着跑
    oneShotRunning = true;
    new Thread(
            new Runnable() {
              @Override
              public void run() {
                try {
                  List<String[]> list = scanOngoing(ctx);
                  JSONArray pend = new JSONArray();
                  StringBuilder sb = new StringBuilder();
                  for (String[] o : list) {
                    JSONObject item = new JSONObject();
                    item.put("course", o[0]);
                    item.put("id", o[1]);
                    item.put("type", o[2]);
                    item.put("title", o[3]);
                    pend.put(item);
                    if (sb.length() > 0) sb.append('；');
                    sb.append(o[0]);
                  }
                  pendingJson = pend.toString();
                  lastCheckAt = System.currentTimeMillis();
                  lastStatus =
                      list.isEmpty()
                          ? "检测完成 · " + lastCourseCount + " 门课都没有在签到"
                          : "发现正在签到（" + list.size() + "）：" + sb;
                } catch (Exception e) {
                  lastStatus = "检测出错：" + e.getMessage();
                } finally {
                  oneShotRunning = false;
                  oneShotSeq++;
                }
              }
            },
            "ktp-check-once")
        .start();
  }

  /**
   * 扫一轮主成员所有课程，返回正在进行的签到，每项 {课程名, attenceid, type, title}。
   *
   * 抽成静态方法，是为了让**手动检测**和**后台轮询**用同一套逻辑 ——
   * 两处各写一遍迟早会走偏（比如只在一处处理 token 过期、只在一处判断课程列表为空）。
   */
  static List<String[]> scanOngoing(Context ctx) throws Exception {
    SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    JSONObject acc = KtpApi.primaryAccount(prefs);
    if (acc == null) throw new Exception("还没选主成员");

    String ip = KtpApi.ipForAccount(prefs, acc);
    String token = KtpApi.ensureToken(prefs, acc, ip); // 没 token 会自动登录并写回

    JSONObject courseRes = KtpApi.call("/courseApi/simpleLists", new JSONObject(), token, ip);
    if (isTokenBad(courseRes)) {
      // token 过期（换了手机/太久没用）→ 重新登录一次
      token = KtpApi.login(acc.optString("email"), acc.optString("password"), ip);
      KtpApi.saveToken(prefs, acc.optString("key"), token);
      courseRes = KtpApi.call("/courseApi/simpleLists", new JSONObject(), token, ip);
    }

    JSONObject data = courseRes.optJSONObject("data");
    List<JSONObject> courses = new ArrayList<>();
    if (data != null) {
      collect(data.optJSONArray("toplists"), courses);
      collect(data.optJSONArray("lists"), courses);
    }
    lastCourseCount = courses.size();
    if (courses.isEmpty()) throw new Exception("没读到课程列表");

    final List<String[]> ongoing = Collections.synchronizedList(new ArrayList<String[]>());
    final String fToken = token;
    final String fIp = ip;
    final int n = courses.size();
    final CountDownLatch latch = new CountDownLatch(n);
    // 并发上限：28 门课同时开 28 个线程没必要，反而更容易被风控
    final java.util.concurrent.Semaphore gate = new java.util.concurrent.Semaphore(MAX_PARALLEL);

    for (int i = 0; i < n; i++) {
      final JSONObject c = courses.get(i);
      new Thread(
              new Runnable() {
                @Override
                public void run() {
                  try {
                    gate.acquire();
                  } catch (InterruptedException ie) {
                    latch.countDown();
                    return;
                  }
                  try {
                    JSONObject body = new JSONObject();
                    body.put("courseid", c.optString("id"));
                    JSONObject res =
                        KtpApi.call("/AttenceApi/getNotFinishAttenceStudent", body, fToken, fIp);
                    JSONArray lists =
                        res.optJSONObject("data") == null
                            ? null
                            : res.optJSONObject("data").optJSONArray("lists");
                    if (lists != null && lists.length() > 0) {
                      for (int k = 0; k < lists.length(); k++) {
                        JSONObject it = lists.getJSONObject(k);
                        ongoing.add(
                            new String[] {
                              c.optString("coursename", "未知课程"),
                              it.optString("id"),
                              it.optString("type", ""),
                              it.optString("title", ""),
                              it.optString("checkouttime", ""),
                              it.optString("createtime", ""),
                              c.optString("id")
                            });
                      }
                    }
                  } catch (Exception ignored) {
                    // 单门课失败不该让整轮失败
                  } finally {
                    gate.release();
                    latch.countDown();
                  }
                }
              })
          .start();
    }
    latch.await(20, TimeUnit.SECONDS);
    return ongoing;
  }

  private void pollOnce() {
    // 每轮重新拿一次：既能把 12 小时的上限往后滚，也能在系统回收过锁之后补回来
    acquireWakeLock();
    try {
      List<String[]> ongoing = scanOngoing(this);
      lastCheckAt = System.currentTimeMillis();
      // 签入签出（type=4）：签入成功后这条就从学生的「未完成」列表里消失了，
      // 但签出还得等到 checkouttime —— 所以到点签出必须在 early return 之前跑。
      String outNote = processPendingCheckouts();
      if (ongoing.isEmpty()) {
        pendingJson = "[]";
        lastStatus =
            "正常 · " + lastCourseCount + " 门课都没有在签到" + (outNote.isEmpty() ? "" : " · " + outNote);
        updateMonitorNotification(lastStatus);
        scheduleCheckoutTick();
        return;
      }

      // ---- 自动签到（GPS + 数字码 + 签到签出）----
      // GPS：用用户提前在「GPS 签到 → 签到位置」里选好的坐标签。
      // 数字码：码能直接从 getDigitAttence 读出来（实测学生账号也读得到），
      //         所以也不需要任何人参与 —— 读码 → 提交，和 GPS 一样全自动。
      // 签到签出（type=4）：列表里带 checkouttime；立刻签入，把 checkouttime 记下来，
      //         到点再提交一次就是签出（服务端按时间判断）。不需要位置、不需要码。
      // 前提不满足时不签（GPS 没位置 / 数字码读不到码），但列表照样显示，让人手动处理。
      JSONObject acc = KtpApi.primaryAccount(prefs);
      String who = acc == null ? "" : acc.optString("key", "");
      double[] coords = LocationStore.activeCoords(prefs);
      JSONObject activeLoc = LocationStore.active(prefs);
      String placeName = activeLoc == null ? "" : activeLoc.optString("name", "");

      // 把列表交给界面（用来渲染「立即签到」按钮）
      JSONArray pend = new JSONArray();
      StringBuilder sb = new StringBuilder();
      StringBuilder autoOk = new StringBuilder();
      StringBuilder autoErr = new StringBuilder();
      for (String[] o : ongoing) {
        JSONObject item = new JSONObject();
        item.put("course", o[0]);
        item.put("id", o[1]);
        item.put("type", o[2]);
        item.put("title", o[3]);
        if (o.length > 4) item.put("checkouttime", o[4]);
        if (o.length > 5) item.put("createtime", o[5]);

        boolean gps = "2".equals(o[2]);
        boolean digit = "1".equals(o[2]);
        boolean inout = "4".equals(o[2]);
        boolean done = false;
        String err = null;
        // 自动签到成功后通知里显示的说明（GPS 是位置，数字码是码）
        String detail = "";

        if (gps || digit || inout) {
          String sk = who + "|" + o[1];
          if (autoSigned.contains(sk)) {
            done = true; // 前几轮已经替这个人签过了
            if (gps) detail = placeName.isEmpty() ? "" : "位置：" + placeName;
            else if (digit) detail = "数字码";
            else detail = "已签入";
          } else {
            JSONObject r = null;
            if (gps) {
              if (coords == null) {
                err = "还没选签到位置";
              } else {
                r = CheckinHelper.signLocation(this, o[1]);
                detail = placeName.isEmpty() ? "" : "位置：" + placeName;
              }
            } else if (digit) {
              // 数字码：先把码读出来，读不到就没法签
              String code = "";
              try {
                String ip = KtpApi.ipForAccount(prefs, acc);
                String token = KtpApi.ensureToken(prefs, acc, ip);
                code = KtpApi.digitCode(o[1], token, ip);
              } catch (Exception e) {
                err = "读码失败：" + e.getMessage();
              }
              if (err == null && (code == null || code.isEmpty())) {
                err = "没读到数字码";
              } else if (err == null) {
                detail = "数字码：" + code;
                r = CheckinHelper.signDigit(this, o[1], code);
              }
            } else {
              // 签到签出：先签入（此刻一定还没签过 —— 签过了这条就不在列表里了）
              r = CheckinHelper.signInOut(this, o[1]);
              detail = "已签入";
            }

            if (r != null) {
              if (r.optBoolean("ok")) {
                autoSigned.add(sk);
                saveAutoSigned();
                done = true;
                if (inout) {
                  // 取「签退窗口关闭时间」overtime —— 卡在关闭前签，才不会被算早退
                  String overtime = "";
                  try {
                    String ip2 = KtpApi.ipForAccount(prefs, acc);
                    String token2 = KtpApi.ensureToken(prefs, acc, ip2);
                    String cid = o.length > 6 ? o[6] : "";
                    if (!cid.isEmpty()) overtime = KtpApi.inoutOvertime(cid, o[1], token2, ip2);
                  } catch (Exception ignored) {
                  }
                  long due = rememberCheckout(sk, o[1], o[0], o[3], o.length > 4 ? o[4] : "", overtime);
                  if (due > 0) {
                    java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.CHINA);
                    detail = "已签入，约 " + f.format(new java.util.Date(due * 1000L)) + " 签出";
                  } else {
                    detail = "已签入";
                  }
                  item.put("overtime", overtime);
                }
              } else {
                err = r.optString("message", "");
              }
            }
          }
        }
        // signed=true 让界面把这一行直接画成「已签到 ✓」，不用再点
        if (done) item.put("signed", true);
        pend.put(item);

        if (gps || digit || inout) {
          if (done) {
            if (autoOk.length() > 0) autoOk.append('、');
            autoOk.append(o[0]);
          } else if (err != null) {
            if (autoErr.length() > 0) autoErr.append('、');
            autoErr.append(o[0]).append('（').append(err).append('）');
          }
        }

        notifyOngoing(o[0], o[1], o[2], o[3], done, detail);
        if (sb.length() > 0) sb.append('；');
        sb.append(o[0]);
      }
      pendingJson = pend.toString();

      StringBuilder status = new StringBuilder("发现正在签到：" + sb);
      if (autoOk.length() > 0) status.append(" · 已自动签到：").append(autoOk);
      if (autoErr.length() > 0) status.append(" · 自动签到失败：").append(autoErr);
      if (!outNote.isEmpty()) status.append(" · ").append(outNote);
      lastStatus = status.toString();
      updateMonitorNotification(lastStatus);
      scheduleCheckoutTick();
    } catch (Exception e) {
      lastStatus = "检查出错：" + e.getMessage();
      updateMonitorNotification(lastStatus);
    }
  }

  // ================================================================ 签到签出（type=4）

  /** 卡点签出：签退窗口关闭前多少秒提交（给网络往返留余量，又尽量贴近关闭时刻）。 */
  private static final long CHECKOUT_LEAD_SEC = 8;

  /**
   * 算出这条待签出的「应签时刻」（unix 秒）。
   *
   * 服务端：签退窗口 = [checkouttime, overtime)，overtime = checkouttime + duration。
   * 早于 checkouttime 签不了；到 overtime 就关窗（实测再提交 30315「考勤已经结束」）。
   * 所以默认卡在 overtime - LEAD 签出（尽量晚，避免被算早退），
   * 用户还能在设置里填「最早签出时间」（HH:mm）→ 不早于它（但仍不超过窗口）。
   */
  private long dueSeconds(JSONObject e) {
    long checkout = e.optLong("checkouttime", 0);
    long overtime = e.optLong("overtime", 0);
    long due = checkout;
    if (overtime > checkout) due = Math.max(checkout, overtime - CHECKOUT_LEAD_SEC);
    long earliest = earliestCheckoutToday();
    if (earliest > 0) {
      long limit = overtime > checkout ? overtime - 1 : Long.MAX_VALUE;
      if (earliest <= limit) due = Math.max(due, earliest);
    }
    return due;
  }

  /** 用户预选的「最早自动签出时间」（设置里的 HH:mm）→ 今天该时刻的 unix 秒；没设返回 0。 */
  private long earliestCheckoutToday() {
    try {
      String s = prefs.getString("earliestCheckout", "");
      if (s == null || s.trim().isEmpty()) return 0;
      String[] p = s.trim().split(":");
      int hh = Integer.parseInt(p[0]);
      int mm = Integer.parseInt(p[1]);
      if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return 0;
      java.util.Calendar c = java.util.Calendar.getInstance();
      c.set(java.util.Calendar.HOUR_OF_DAY, hh);
      c.set(java.util.Calendar.MINUTE, mm);
      c.set(java.util.Calendar.SECOND, 0);
      c.set(java.util.Calendar.MILLISECOND, 0);
      return c.getTimeInMillis() / 1000;
    } catch (Exception e) {
      return 0;
    }
  }

  /** 签入成功后，把这条考勤的签出时间记下来，并排好到点签出。返回应签时刻（失败 0）。 */
  private long rememberCheckout(
      String sk, String id, String course, String title, String checkouttime, String overtime) {
    try {
      long out = Long.parseLong(checkouttime);
      if (out <= 0) return 0;
      JSONObject all = new JSONObject(prefs.getString("pendingCheckout", "{}"));
      JSONObject e = new JSONObject();
      e.put("id", id);
      e.put("course", course);
      e.put("title", title == null ? "" : title);
      e.put("checkouttime", out);
      try {
        long ot = overtime == null ? 0 : Long.parseLong(overtime.trim());
        if (ot > out) e.put("overtime", ot);
      } catch (Exception ignored) {
      }
      all.put(sk, e);
      prefs.edit().putString("pendingCheckout", all.toString()).apply();
      long due = dueSeconds(e);
      scheduleCheckoutTick();
      return due;
    } catch (Exception ignored) {
      return 0;
    }
  }

  /** 卡点签出的细粒度定时器：临近应签时刻时不再等 10 秒一轮的轮询，到点就提交。 */
  private final Runnable checkoutTick =
      new Runnable() {
        @Override
        public void run() {
          try {
            if (!running) return;
            String note = processPendingCheckouts();
            if (!note.isEmpty()) {
              lastStatus = (lastStatus == null ? "" : lastStatus) + " · " + note;
              updateMonitorNotification(lastStatus);
            }
          } catch (Exception ignored) {
          }
          scheduleCheckoutTick();
        }
      };

  /** 下一次卡点签出还要等多少毫秒；没有"未来该签的"返回 -1。 */
  private long nextCheckoutDelayMs() {
    try {
      JSONObject all = new JSONObject(prefs.getString("pendingCheckout", "{}"));
      JSONObject acc = KtpApi.primaryAccount(prefs);
      String who = acc == null ? "" : acc.optString("key", "");
      long now = System.currentTimeMillis() / 1000;
      long minDue = Long.MAX_VALUE;
      Iterator<String> it = all.keys();
      while (it.hasNext()) {
        String sk = it.next();
        if (!sk.startsWith(who + "|")) continue;
        JSONObject e = all.optJSONObject(sk);
        if (e == null) continue;
        long due = dueSeconds(e);
        if (due > now) minDue = Math.min(minDue, due);
      }
      if (minDue == Long.MAX_VALUE) return -1;
      long ms = (minDue - now) * 1000L;
      return Math.min(Math.max(ms, 200), 60_000L);
    } catch (Exception e) {
      return -1;
    }
  }

  private void scheduleCheckoutTick() {
    try {
      handler.removeCallbacks(checkoutTick);
      if (!running) return;
      long d = nextCheckoutDelayMs();
      if (d < 0) return;
      handler.postDelayed(checkoutTick, d);
    } catch (Exception ignored) {
    }
  }

  /**
   * 到点替主成员签出。
   *
   * 签入完成后，这条考勤就从「未完成」列表里消失了 —— 所以不能靠扫描列表发现签出，
   * 只能靠签入时记下的签出时刻定时触发。
   *
   * 返回要拼到状态行里的文字（没有就空串）。
   */
  private String processPendingCheckouts() {
    try {
      JSONObject all = new JSONObject(prefs.getString("pendingCheckout", "{}"));
      if (all.length() == 0) return "";
      JSONObject acc = KtpApi.primaryAccount(prefs);
      String who = acc == null ? "" : acc.optString("key", "");
      long now = System.currentTimeMillis() / 1000;
      StringBuilder ok = new StringBuilder();
      StringBuilder err = new StringBuilder();
      List<String> drop = new ArrayList<>();
      Iterator<String> it = all.keys();
      while (it.hasNext()) {
        String sk = it.next();
        if (!sk.startsWith(who + "|")) continue; // 只管当前主成员
        JSONObject e = all.optJSONObject(sk);
        if (e == null) {
          drop.add(sk);
          continue;
        }
        long due = dueSeconds(e);
        if (due <= 0 || now < due) continue; // 还没到点
        String id = e.optString("id", "");
        String course = e.optString("course", "");
        JSONObject r = CheckinHelper.signInOut(this, id);
        if (r.optBoolean("ok")) {
          drop.add(sk);
          if (ok.length() > 0) ok.append('、');
          ok.append(course);
          notifyAutoOut(course, e.optString("title", ""));
        } else {
          String m = r.optString("message", "");
          if (err.length() > 0) err.append('、');
          err.append(course).append("（").append(m).append("）");
          // 已经结束 / 已经签过 / 拖过半小时 —— 不再重试，免得每轮都发请求
          if (m.contains("已经结束") || m.contains("已参与") || m.contains("已签") || now > due + 1800) {
            drop.add(sk);
          }
        }
      }
      for (String k : drop) all.remove(k);
      if (!drop.isEmpty()) prefs.edit().putString("pendingCheckout", all.toString()).apply();
      StringBuilder note = new StringBuilder();
      if (ok.length() > 0) note.append("已自动签出：").append(ok);
      if (err.length() > 0) {
        if (note.length() > 0) note.append(" · ");
        note.append("签出失败：").append(err);
      }
      return note.toString();
    } catch (Exception e) {
      return "";
    }
  }

  /** 到点自动签出成功：一条绿色的「已自动签出」通知（和自动签到同一档横幅）。 */
  private void notifyAutoOut(String course, String title) {
    try {
      NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
      if (nm == null) return;
      Notification.Builder b =
          Build.VERSION.SDK_INT >= 26
              ? new Notification.Builder(this, CHANNEL_ALERT)
              : new Notification.Builder(this);
      PendingIntent tap =
          PendingIntent.getActivity(
              this,
              0,
              new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
              PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
      b.setSmallIcon(R.drawable.ic_notify)
          .setPriority(Notification.PRIORITY_HIGH)
          .setDefaults(Notification.DEFAULT_ALL)
          .setAutoCancel(true)
          .setContentIntent(tap)
          .setColor(0xFF34C759)
          .setContentTitle("✅ 已自动签出：" + course)
          .setContentText("签到签出" + (title.isEmpty() ? "" : " · " + title))
          .setStyle(
              new Notification.BigTextStyle()
                  .bigText(
                      "已替你完成「"
                          + course
                          + "」的签出"
                          + (title.isEmpty() ? "" : "（" + title + "）")));
      nm.notify(ID_OUT, b.build());
    } catch (Exception ignored) {
    }
  }

  private static void collect(JSONArray arr, List<JSONObject> out) {
    if (arr == null) return;
    for (int i = 0; i < arr.length(); i++) {
      JSONObject o = arr.optJSONObject(i);
      if (o != null && !o.optString("id").isEmpty()) out.add(o);
    }
  }

  /** token 失效的判断：状态码不是 10000 且消息里带"登录"/"token"。 */
  private static boolean isTokenBad(JSONObject res) {
    int code = res.optInt("code", 10000);
    String msg = res.optString("message", "");
    return code != 10000 && (msg.contains("登录") || msg.toLowerCase().contains("token"));
  }

  // ------------------------------------------------------------------ 通知

  private void notifyOngoing(
      String course,
      String attenceId,
      String type,
      String title,
      boolean autoSigned,
      String detail) {
    String dedupKey = course + "|" + attenceId;
    if (notified.contains(dedupKey)) return; // 同一次签到只提醒一次
    notified.add(dedupKey);
    saveNotified();

    String typeName;
    switch (type) {
      case "1":
        typeName = "数字码签到";
        break;
      case "2":
        typeName = "定位签到";
        break;
      case "3":
        typeName = "扫码签到";
        break;
      case "4":
        typeName = "签到签出";
        break;
      default:
        typeName = "签到";
    }

    Notification.Builder b =
        Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL_ALERT)
            : new Notification.Builder(this);

    PendingIntent tap =
        PendingIntent.getActivity(
            this,
            0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

    b.setSmallIcon(R.drawable.ic_notify)
        .setPriority(Notification.PRIORITY_HIGH)
        .setDefaults(Notification.DEFAULT_ALL)
        .setAutoCancel(true)
        .setContentIntent(tap);

    if (autoSigned) {
      // 已经替他签好了：绿底 + 对勾，配合 HIGH 通道就是图二那种横幅
      // detail 已经拼好："位置：二教305" 或 "数字码：4821"
      b.setColor(0xFF34C759)
          .setContentTitle("✅ 已自动签到：" + course)
          .setContentText(typeName + (detail.isEmpty() ? "" : " · " + detail))
          .setStyle(
              new Notification.BigTextStyle()
                  .bigText(
                      "已替你完成「"
                          + course
                          + "」的"
                          + typeName
                          + (title.isEmpty() ? "" : "（" + title + "）")
                          + (detail.isEmpty() ? "" : "\n" + detail)));
    } else {
      b.setContentTitle("您的「" + course + "」课程正在签到，请及时处理")
          .setContentText(typeName + (title.isEmpty() ? "" : " · " + title))
          .setStyle(new Notification.BigTextStyle().bigText(typeName + "（" + title + "）\n点开扫码签到"));
    }

    // 定位签到可以一键完成：坐标只是请求参数，不需要人真的在教室
    // （能不能过要看服务器验不验距离，见 CheckinHelper 的说明）
    if ("2".equals(type) && !autoSigned) {
      Intent sign = new Intent(this, MonitorService.class)
          .setAction(ACTION_SIGN)
          .putExtra(EXTRA_ATTENCE, attenceId);
      PendingIntent pi =
          PendingIntent.getService(
              this,
              attenceId.hashCode(),
              sign,
              PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
      b.addAction(android.R.drawable.ic_menu_mylocation, "立即定位签到", pi);
      b.setStyle(
          new Notification.BigTextStyle()
              .bigText(typeName + "（" + title + "）\n点下面的按钮可一键用「教室坐标」签到"));
    }

    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm != null) nm.notify(ID_ALERT, b.build());
  }

  /**
   * 更新常驻通知。
   *
   * ⚠️ 只在**文字真的变了**的时候才 notify —— 之前每轮都无脑重发一次，
   * 结果没检测到任何签到、状态一直是「正常」，通知还是每 10 秒被顶到最上面、
   * 「刚刚」一直刷新，看着就跟一直在弹通知一样（用户反馈"很烦"）。
   */
  private void updateMonitorNotification(String status) {
    String text = monitorText(status);
    if (text.equals(lastMonitorText)) return; // 没变化就别打扰
    lastMonitorText = text;
    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm != null) nm.notify(ID_MONITOR, buildMonitorNotification(status));
  }

  /** 常驻通知正文：主成员 + 结论。 */
  private String monitorText(String status) {
    JSONObject acc = KtpApi.primaryAccount(prefs);
    String who = acc == null ? "未选主成员" : acc.optString("name", acc.optString("key", ""));
    return (who.isEmpty() ? "" : who + " · ") + (status == null ? "正在检查…" : status);
  }

  private Notification buildMonitorNotification(String status) {
    Notification.Builder b =
        Build.VERSION.SDK_INT >= 26
            ? new Notification.Builder(this, CHANNEL_MONITOR)
            : new Notification.Builder(this);

    PendingIntent tap =
        PendingIntent.getActivity(
            this,
            0,
            new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

    b.setSmallIcon(R.drawable.ic_notify)
        .setContentTitle("课堂派签到监控中")
        .setContentText(monitorText(status))
        .setOngoing(true)
        .setPriority(Notification.PRIORITY_LOW)
        .setOnlyAlertOnce(true) // 即使更新也不要响铃/震动
        .setShowWhen(false) // 不显示"刚刚"，免得更新时间看着像新通知
        .setContentIntent(tap);
    // 静音靠通道：CHANNEL_MONITOR 是 IMPORTANCE_LOW（无声、不弹横幅，只在状态栏留图标）
    return b.build();
  }

  private void createChannels() {
    if (Build.VERSION.SDK_INT < 26) return;
    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm == null) return;

    NotificationChannel alert =
        new NotificationChannel(CHANNEL_ALERT, "签到提醒", NotificationManager.IMPORTANCE_HIGH);
    alert.setDescription("有课程正在签到时弹出");
    nm.createNotificationChannel(alert);

    NotificationChannel monitor =
        new NotificationChannel(CHANNEL_MONITOR, "监控运行中", NotificationManager.IMPORTANCE_LOW);
    monitor.setDescription("常驻通知，表示监控服务在运行");
    monitor.setShowBadge(false);
    nm.createNotificationChannel(monitor);
  }

  // ------------------------------------------------------------------ 存储
  // 取账号 / 挑 IP / 存 token 的逻辑已经统一到 KtpApi 的静态方法里
  // （定位签到和手动检测也要用同一套，放两处迟早走偏）

  /**
   * 已提醒过的签到 id。
   * 存下来是为了重启服务后不重复提醒 —— 一次签到会持续十分钟，每 30 秒都会命中。
   */
  private void loadNotified() {
    try {
      JSONArray arr = new JSONArray(prefs.getString("notifiedAttence", "[]"));
      for (int i = 0; i < arr.length(); i++) notified.add(arr.getString(i));
    } catch (Exception ignored) {
    }
  }

  private void saveNotified() {
    // 只留最近 100 条，避免无限增长
    List<String> list = new ArrayList<>(notified);
    if (list.size() > 100) list = list.subList(list.size() - 100, list.size());
    prefs.edit().putString("notifiedAttence", new JSONArray(list).toString()).apply();
  }

  /**
   * 已经自动签过的「主成员|attenceid」。
   *
   * 为什么要单独记：一次签到会持续十几分钟，每轮检查都会命中同一条 ——
   * 不记的话就会反复提交，服务端虽然会用「已参与过」挡回来，但那纯属浪费请求，
   * 还会把日志刷满。
   */
  private void loadAutoSigned() {
    try {
      JSONArray arr = new JSONArray(prefs.getString("autoSignedAttence", "[]"));
      for (int i = 0; i < arr.length(); i++) autoSigned.add(arr.getString(i));
    } catch (Exception ignored) {
    }
  }

  private void saveAutoSigned() {
    List<String> list = new ArrayList<>(autoSigned);
    if (list.size() > 100) list = list.subList(list.size() - 100, list.size());
    prefs.edit().putString("autoSignedAttence", new JSONArray(list).toString()).apply();
  }

  static void start(Context ctx) {
    Intent i = new Intent(ctx, MonitorService.class).setAction(ACTION_START);
    if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
    else ctx.startService(i);
  }

  static void stop(Context ctx) {
    ctx.startService(new Intent(ctx, MonitorService.class).setAction(ACTION_STOP));
  }
}
