/**
 * 用假数据把 App 的界面渲染出来，配合无头 Chrome：
 *   --screenshot  肉眼看布局
 *   --dump-dom    读取真实尺寸（写进 <pre id="DIAG">，不靠肉眼估）
 *
 * 关键：App 里对原生 bridge 的调用是同步的，所以 app.js 一执行完界面就已经渲染好了，
 * 诊断脚本可以直接同步跑，不需要等 setTimeout（--dump-dom 等不到定时器）。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const SRC = path.join(ROOT, "app-android", "app", "src", "main", "assets", "www");
const OUT = path.join(ROOT, "tools", "ui-preview", "www");

fs.mkdirSync(OUT, { recursive: true });

// 预览用的就是真实文件，避免"预览和实际不一致"
for (const f of ["style.css", "app.js"]) {
  fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
}

// 故意用长短不一的账号名，专门暴露"名字太长把行撑歪"。
// ⚠️ 这里必须是**编造的**假数据 —— 预览会截图，截图会进 issue/聊天，别把真实账号写进来。
// IP 用 RFC 5737 的文档保留段（203.0.113.x / 198.51.100.x），一看就知道是假的。
//
// 字段形状刻意和真实一致：key = 自己起的备注名（短），name = 课堂派上的真实姓名（带班级前缀）。
// 迁移选人框里要显示的是 key —— 显示 name 会全变成「大数据…」认不出谁是谁。
const ACCOUNTS = [
  { key: "小明", name: "示例班级小明", school: "示例大学", ip: "203.0.113.11" },
  { key: "小红", name: "示例班级小红", school: "示例大学", ip: "203.0.113.12" },
  { key: "张三", name: "示例班级张三", school: "示例大学", ip: "203.0.113.13" },
  { key: "李四", name: "示例班级李四", school: "示例大学", ip: "203.0.113.14" },
  {
    key: "一个很长的备注名字测试",
    name: "示例班级某某某同学",
    school: "某某某大学某某学院",
    ip: "203.0.113.15",
  },
];

const MOCK = `
<script>
  const ACCOUNTS = ${JSON.stringify(ACCOUNTS)};
  // 位置库的假数据（有状态）
  var LOCS = [
    { name: "二教305", lat: "39.904200", lng: "116.407400" },
    { name: "宿舍", lat: "39.910000", lng: "116.420000" },
    { name: "一个特别长的位置名字测试", lat: "39.908700", lng: "116.397500" },
  ];
  var ACTIVE = "二教305";
  var COORD = "gcj";
  var ONESHOT = 0;
  var PRIMARY = "小明";   // 主成员（有状态：切换后 getMonitor 要能反映出来）
  var SIGNED = 0;         // signLocationNow 被调用了几次
  var PEND_SIGNED = false; // 模拟"监控已经自动签掉了"（GPS 那条）
  var PEND_SIGNED_DIGIT = false; // 同上，数字码那条
  var PEND_SIGNED_INOUT = false; // 同上，签到签出那条
  var WAKE = true;         // 唤醒锁是否拿到
  var BATT_OK = false;     // 是否已在电池优化白名单
  var POLL_MS = 10000;     // 检查频率（setPollSeconds 会改它）
  var EARLIEST_OUT = "";   // 最早自动签出时间（setEarliestCheckout 会改它）
  var NOTIF_OK = true;     // 通知权限
  var FAIL_KEYS = [];      // 模拟"这些人不在该课程、签不上"
  window.Android = {
    listAccounts: () => JSON.stringify(ACCOUNTS),
    getSettings: () => JSON.stringify({ mode: "perAccount", sharedIp: "", accounts: ACCOUNTS, coordMode: COORD }),
    setIpMode: () => '{"ok":true}',
    rerollIps: () => '{"ok":true}',
    removeAccount: (k) => {
      const i = ACCOUNTS.findIndex((a) => a.key === k);
      if (i >= 0) ACCOUNTS.splice(i, 1);
      return '{"ok":true}';
    },
    addAccount: () => '{"ok":true,"name":"测试","school":"测试大学"}',
    // 成员迁移：按传进来的 key 列表过滤（和原生实现一致 —— 没选人就报错）
    exportAccounts: (withSecrets, keysJson) => {
      const keys = keysJson ? JSON.parse(keysJson) : null;
      const picked = keys ? ACCOUNTS.filter((a) => keys.includes(a.key)) : ACCOUNTS;
      if (!picked.length) return '{"ok":false,"error":"没有选中任何成员"}';
      return JSON.stringify({
        ok: true,
        count: picked.length,
        withSecrets,
        payload: "KTP1:DEMO-" + picked.map((a) => a.key).join("-"),
      });
    },
    copyToClipboard: () => '{"ok":true}',
    shareText: () => '{"ok":true}',
    readClipboard: () => '{"ok":true,"text":""}',
    importAccounts: () => '{"ok":true,"added":1,"updated":0,"total":6,"withSecrets":true}',
    startScan: () => {},
    getMonitor: () => JSON.stringify({
      ok: true,
      primary: PRIMARY,
      wakeLocked: WAKE,
      batteryIgnored: BATT_OK,
      autoPlace: ACTIVE,
      autoLat: "39.904200",
      autoLng: "116.407400",
      running: true,
      status: "发现正在签到：高等数学；大学英语",
      lastCheckAt: Date.now(),
      notifGranted: NOTIF_OK,
      pollMs: POLL_MS,
    earliestCheckout: EARLIEST_OUT,
      oneShotSeq: ONESHOT,
      oneShotRunning: false,
      roomLat: "39.904200",
      roomLng: "116.407400",
      locationGranted: true,
      pending: [
        { course: "高等数学", id: "att1", type: "2", title: "2026.10.14", signed: PEND_SIGNED },
        { course: "大学英语（名字很长很长很长很长）", id: "att2", type: "3", title: "2026.10.14" },
        { course: "大学物理", id: "att3", type: "1", title: "2026.12.08", signed: PEND_SIGNED_DIGIT },
        { course: "线性代数", id: "att4", type: "4", title: "2026.12.22", checkouttime: "1797953817", signed: PEND_SIGNED_INOUT },
      ],
    }),
    setPrimary: (k) => { PRIMARY = k; return '{"ok":true}'; },
    setPollSeconds: (s) => { POLL_MS = Number(s) * 1000; return '{"ok":true}'; },
    setEarliestCheckout: (v) => { EARLIEST_OUT = v || ''; return '{"ok":true}'; },
    requestIgnoreBattery: () => '{"ok":true}',
    requestNotificationPermission: () => '{"ok":true}',
    openUrl: (u) => JSON.stringify({ ok: true, url: u }),
    getVersion: () => JSON.stringify({ ok: true, versionName: "0.8.9", versionCode: 48 }),
    setRoomLocation: () => '{"ok":true}',
    // 位置库做**有状态**的假实现 —— 这样交互验证（#loctest）才有意义：
    // 选中/新建/回填/删除之后，listLocations 会返回更新后的数据。
    listLocations: () => JSON.stringify({ ok: true, active: ACTIVE, locations: LOCS }),
    addLocation: (n, la, ln) => {
      if (LOCS.some((x) => x.name === n)) return '{"ok":false,"error":"已经有叫「' + n + '」的位置了"}';
      LOCS.push({ name: n, lat: la, lng: ln });
      ACTIVE = n;
      return '{"ok":true}';
    },
    refillLocation: (n, la, ln) => {
      const o = LOCS.find((x) => x.name === n);
      if (!o) return '{"ok":false,"error":"找不到位置"}';
      o.lat = la;
      o.lng = ln;
      ACTIVE = n;
      return '{"ok":true}';
    },
    removeLocation: (n) => {
      LOCS = LOCS.filter((x) => x.name !== n);
      if (ACTIVE === n) ACTIVE = "";
      return '{"ok":true}';
    },
    useLocation: (n) => {
      ACTIVE = n;
      return '{"ok":true}';
    },
    readCurrentLocation: () => JSON.stringify({ ok: true, lat: "39.904200", lng: "116.407400", latGcj: "39.907500", lngGcj: "116.413500", offsetMeters: 465, latPick: COORD === "wgs" ? "39.904200" : "39.907500", lngPick: COORD === "wgs" ? "116.407400" : "116.413500", coordMode: COORD, accuracy: 12, ageSec: 2, provider: "gps", mock: false, cached: false }),
    setCoordMode: (m) => { COORD = m; return '{"ok":true}'; },
    startLocating: () => JSON.stringify({ ok: true, providers: "gps network", gpsOn: true }),
    stopLocatingNow: () => '{"ok":true}',
    checkGpsNow: () => { ONESHOT++; return '{"ok":true}'; },
    fetchDigitCode: (id) => JSON.stringify({ ok: true, code: "4821" }),
    signDigitAll: (attenceId, code, keysJson) => {
      const keys = keysJson ? JSON.parse(keysJson) : [];
      const picked = keys.length ? ACCOUNTS.filter((a) => keys.includes(a.key)) : ACCOUNTS;
      const codeOk = code === "4821"; // 码错就全失败（和真实服务端行为一致）
      const results = picked.map((a) => ({
        key: a.key,
        label: a.name,
        ok: codeOk && !FAIL_KEYS.includes(a.key),
        message: codeOk ? (FAIL_KEYS.includes(a.key) ? "您不是该课程成员" : "签到成功") : "考勤码不正确，请重新输入",
      }));
      const okCount = results.filter((r) => r.ok).length;
      return JSON.stringify({
        ok: okCount > 0,
        okCount,
        total: picked.length,
        results,
        failedKeys: results.filter((r) => !r.ok).map((r) => r.key),
        code,
      });
    },    signLocationAll: (attenceId, keysJson) => {
      const keys = keysJson ? JSON.parse(keysJson) : [];
      const picked = keys.length ? ACCOUNTS.filter((a) => keys.includes(a.key)) : ACCOUNTS;
      const results = picked.map((a) => ({
        key: a.key,
        label: a.name,
        ok: !FAIL_KEYS.includes(a.key),
        message: FAIL_KEYS.includes(a.key) ? "您不是该课程成员" : "签到成功",
      }));
      const okCount = results.filter((r) => r.ok).length;
      return JSON.stringify({
        ok: okCount > 0,
        okCount,
        total: picked.length,
        results,
        lat: "39.904200",
        lng: "116.407400",
        place: "二教305",
      });
    },    signLocationNow: () => { SIGNED++; return JSON.stringify({ ok: true, state: 1, message: "签到成功", lat: "39.904200", lng: "116.407400" }); },
    startMonitor: () => '{"ok":true}',
    stopMonitor: () => '{"ok":true}',
    submitQr: (keys, tid, exp) => JSON.stringify({
      okCount: 4,
      results: [
        { key: "a", label: "小明", ok: true, ip: "203.0.113.11" },
        { key: "b", label: "小红", ok: true, ip: "203.0.113.12" },
        { key: "c", label: "张三", ok: true, ip: "203.0.113.13" },
        { key: "d", label: "李四", ok: true, ip: "203.0.113.14" },
        { key: "e", label: "一个特别长的名字测试换行", ok: false, ip: "203.0.113.15", message: "重复签到" },
      ],
    }),
  };

  // 记录所有 bridge 调用 —— 用来验证"点某个按钮到底有没有调到原生方法"，
  // 这比肉眼看界面可靠（比如 × 删除点了没反应，到底是没调、还是原生那边没删掉）。
  window.__calls = [];
  const raw = window.Android;
  window.Android = {};
  for (const k of Object.keys(raw)) {
    window.Android[k] = function () {
      window.__calls.push(k + "(" + Array.prototype.join.call(arguments, ",") + ")");
      return raw[k].apply(null, arguments);
    };
  }
  // 预览里 confirm 一律返回 true（真机上这是 WebChromeClient 的事，见 MainActivity）
  window.confirm = function (m) {
    window.__calls.push("confirm(" + m + ")");
    return true;
  };
<\/script>
`;

// 同步运行：先触发一次"扫码成功"把结果区渲染出来，再量尺寸
const DIAG = `
<script>
  (function () {
    if (window.onScanResult) {
      window.onScanResult(
        "https://w.ketangpai.com/checkIn/checkinCodeResult?type=2&ticketid=DEMO&expire=" +
          (Math.floor(Date.now() / 1000) + 300) + "&sign=abcdef"
      );
    }
    var de = document.documentElement;
    var rows = Array.prototype.slice.call(document.querySelectorAll("#accounts .acc"));
    var widest = { right: 0, sel: "" };
    document.querySelectorAll("*").forEach(function (el) {
      var b = el.getBoundingClientRect();
      if (b.right > widest.right) {
        widest = { right: Math.round(b.right), sel: el.tagName + "." + (el.className || "") };
      }
    });
    var out = {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
      docScrollWidth: de.scrollWidth,
      overflowPx: de.scrollWidth - window.innerWidth,
      accountsTotalH: Math.round(document.getElementById("accounts").getBoundingClientRect().height),
      docHeight: de.scrollHeight,
      widest: widest,
      rows: rows.map(function (r) {
        var nm = r.querySelector(".nm"), ip = r.querySelector(".ip"), who = r.querySelector(".who");
        var cs = getComputedStyle(nm);
        var rr = r.getBoundingClientRect();
        return {
          name: nm.textContent.slice(0, 8),
          cardH: Math.round(rr.height), cardW: Math.round(rr.width), cardRight: Math.round(rr.right),
          whoW: Math.round(who.getBoundingClientRect().width),
          nmClientW: nm.clientWidth, nmScrollW: nm.scrollWidth,
          css: cs.textOverflow + "/" + cs.overflow,
          ipW: Math.round(ip.getBoundingClientRect().width),
          ipRight: Math.round(ip.getBoundingClientRect().right)
        };
      })
    };
    var pre = document.createElement("pre");
    pre.id = "DIAG";
    pre.textContent = "DIAGSTART" + JSON.stringify(out) + "DIAGEND";
    pre.style.cssText = "position:fixed;left:-9999px;top:0";
    document.body.appendChild(pre);

    // ==== 交互验证：hash 为 #deltest 时模拟点「位置 ×」「切换生效位置」「成员 ×」，
    //      再把这些 bridge 调用一起上报 —— 用来证明按钮确实调到了原生方法。

    // 用图片信标把数据发到本地诊断服务（不依赖 chrome 的 stdout）
    new Image().src = "http://127.0.0.1:8899/diag?d=" + encodeURIComponent(JSON.stringify(out));
  })();
<\/script>
`;

const html = fs.readFileSync(path.join(SRC, "index.html"), "utf8");
const withMock = html
  .replace('<script src="app.js"></script>', `${MOCK}\n    <script src="app.js"></script>`)
  .replace("</body>", `${DIAG}\n  </body>`);

if (withMock.indexOf("window.Android") < 0) {
  console.error('注入失败：没找到 <script src="app.js"></script>');
  process.exit(1);
}
fs.writeFileSync(path.join(OUT, "index.html"), withMock, "utf8");

// 再用一个 iframe 把宽度锁死在 360px（Chrome 的 --window-size 在这台机器上不生效），
// 专门验证"最窄的手机"下会不会溢出 / 换行。
const FRAME = `<!doctype html>
<html><head><meta charset="utf-8"><title>layout check</title>
<style>html,body{margin:0;background:#222}iframe{width:360px;height:820px;border:0;display:block}</style>
</head><body>
<iframe id="f"></iframe>
<script>
  // 把外层的 hash 传给 iframe 的 src —— DIAG 脚本在 iframe 内部跑，
  // 它读的是 iframe 自己的 location.hash，拿不到外层的。
  (function () {
    var f = document.getElementById("f");
    f.src = "index.html" + (window.location.hash || "");
  })();
  document.getElementById("f").addEventListener("load", function () {
    var d = document.getElementById("f").contentDocument;
    var w = document.getElementById("f").contentWindow;
    var rows = Array.prototype.slice.call(d.querySelectorAll("#accounts .acc"));
    var out = {
      frameWidth: 360,
      innerWidth: w.innerWidth,
      docScrollWidth: d.documentElement.scrollWidth,
      overflowPx: d.documentElement.scrollWidth - w.innerWidth,
      accountsTotalH: Math.round(d.getElementById("accounts").getBoundingClientRect().height),
      rows: rows.map(function (r) {
        var nm = r.querySelector(".nm"), ip = r.querySelector(".ip");
        var nmcs = getComputedStyle(nm);
        var rr = r.getBoundingClientRect();
        return {
          h: Math.round(rr.height),
          right: Math.round(rr.right),
          nmClient: nm.clientWidth, nmScroll: nm.scrollWidth,
          clipped: nm.scrollWidth > nm.clientWidth,
          ipRight: Math.round(ip.getBoundingClientRect().right),
          ipLeft: Math.round(ip.getBoundingClientRect().left),
          ipW: Math.round(ip.getBoundingClientRect().width),
          wrap: nm.getClientRects().length
        };
      })
    };

    // ==== 交互验证（#deltest）：真的去点那些按钮，再看 bridge 调用记录。
    //      比肉眼看界面可靠 —— 能区分"按钮没绑上事件"和"绑上了但原生没删掉"。
    if (window.location.hash === "#deltest") {
      var tg = d.querySelector('#tabbar .tab[data-tab="gps"]');
      if (tg) tg.click();
      var lb = d.getElementById("locbox");
      if (lb) lb.open = true;
      var delLoc = d.querySelectorAll("#locations button[data-del]");
      out.delButtons = delLoc.length;
      if (delLoc.length) delLoc[0].click();
      var useLoc = d.querySelectorAll("#locations input[data-use]");
      if (useLoc.length > 1) {
        useLoc[1].checked = true;
        useLoc[1].dispatchEvent(new Event("change"));
      }
      var ts = d.querySelector('#tabbar .tab[data-tab="settings"]');
      if (ts) ts.click();
      var delAcc = d.querySelectorAll("#accounts button[data-x]");
      if (delAcc.length) delAcc[0].click();
      out.calls = w.__calls || [];
    }

    // ==== 交互验证（#loctest）：验证这次改的三条行为
    //   1) 点行内任意位置（不是 radio）也能选中
    //   2) 选中后经纬度输入框被自动填入
    //   3) 「新建」建新位置、「回填」改当前选中位置的坐标
    if (window.location.hash === "#loctest") {
      var tg2 = d.querySelector('#tabbar .tab[data-tab="gps"]');
      if (tg2) tg2.click();
      var lb2 = d.getElementById("locbox");
      if (lb2) lb2.open = true;

      // ① 点第 2 行的文字区域（不是 radio）
      var rows = d.querySelectorAll("#locations .acc");
      out.rows = rows.length;
      var picked = null;
      if (rows.length > 1) {
        var target = rows[1].querySelector(".nm").textContent;
        rows[1].querySelector(".who").click();
        picked = target;
      }
      out.pickedByName = picked;
      out.activeAfterClick = d.querySelector("#locations input[data-use]:checked")
        ? d.querySelector("#locations input[data-use]:checked").dataset.use
        : "";
      out.latInput = d.getElementById("loc-lat").value;
      out.lngInput = d.getElementById("loc-lng").value;

      // ② 新建：填名字 + 坐标，点「新建」
      d.getElementById("loc-name").value = "三教101";
      d.getElementById("loc-lat").value = "39.990000";
      d.getElementById("loc-lng").value = "116.410000";
      d.getElementById("loc-new").click();
      out.afterNew = d.querySelectorAll("#locations .acc").length;
      out.activeAfterNew = d.querySelector("#locations input[data-use]:checked")
        ? d.querySelector("#locations input[data-use]:checked").dataset.use
        : "";

      // ③ 回填：改输入框的坐标，点「回填」，看列表里那条的坐标有没有变
      d.getElementById("loc-lat").value = "39.111111";
      d.getElementById("loc-lng").value = "116.222222";
      d.getElementById("loc-fill").click();
      var back = JSON.parse(w.Android.listLocations());
      var hit = (back.locations || []).filter(function (x) {
        return x.lat === "39.111111" && x.lng === "116.222222";
      });
      out.refilledName = hit.length ? hit[0].name : "";
      out.calls = w.__calls || [];
    }

    // ==== 交互验证（#coordtest）：定位方式这个链路
    //   设置里改成「本机 GPS」-> 读当前位置 -> 输入框应是 WGS 那组
    //   再改回「高德」-> 立刻重填成 GCJ 那组（不用重新定位）
    if (window.location.hash === "#coordtest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var cm = d.getElementById("coordmode");
      cm.value = "wgs";
      cm.dispatchEvent(new Event("change"));
      out.badgeAfterWgs = d.getElementById("coord-badge").textContent;

      d.querySelector('#tabbar .tab[data-tab="gps"]').click();
      var lb3 = d.getElementById("locbox");
      if (lb3) lb3.open = true;
      d.getElementById("loc-here").click(); // 异步，要等它跑完

      window.setTimeout(function () {
        out.latAfterWgs = d.getElementById("loc-lat").value;
        out.lngAfterWgs = d.getElementById("loc-lng").value;

        d.querySelector('#tabbar .tab[data-tab="settings"]').click();
        cm.value = "gcj";
        cm.dispatchEvent(new Event("change"));
        out.latAfterSwitchBack = d.getElementById("loc-lat").value;
        out.lngAfterSwitchBack = d.getElementById("loc-lng").value;
        out.calls = w.__calls || [];
        sendDiag();
      }, 2500);
      return;
    }

    // ==== 交互验证（#gpschecktest）：标题右侧那个「点击检测」按钮
    if (window.location.hash === "#gpschecktest") {
      d.querySelector('#tabbar .tab[data-tab="gps"]').click();
      var gb = d.getElementById("gps-check");
      out.hasButton = !!gb;
      out.btnTextBefore = gb ? gb.textContent : "";
      if (gb) gb.click();
      out.btnTextDuring = gb ? gb.textContent : ""; // 同步阶段就该变成"检测中…"
      // 直接输出布尔值，免得命令行侧被中文编码搞乱
      out.duringIsBusy = out.btnTextDuring === "检测中…";
      window.setTimeout(function () {
        out.btnTextAfter = gb ? gb.textContent : "";
        out.btnDisabledAfter = gb ? gb.disabled : null;
        out.afterIsIdle = out.btnTextAfter === "点击检测" && !out.btnDisabledAfter;
        var tipEl = d.getElementById("gps-tip");
        out.tip = tipEl ? tipEl.textContent : "";
        out.tipHasStatus = /检测完成|发现正在签到|检测出错|超时/.test(out.tip);
        out.pendingRows = d.querySelectorAll("#pending-gps .pend").length;
        out.calls = w.__calls || [];
        sendDiag();
      }, 2600);
      return;
    }

    // ==== 布局验证（#tabdot）：底部三栏 + 红点，三个标签必须严格对齐
    //   红点如果参与 flex 布局，会把那一格撑高、把文字顶下去（真机上就是这样）。
    if (window.location.hash === "#tabdot") {
      var tabs = Array.prototype.slice.call(d.querySelectorAll("#tabbar .tab"));
      out.tabCount = tabs.length;
      out.tabs = tabs.map(function (t) {
        var r = t.getBoundingClientRect();
        var ic = t.querySelector(".ic");
        var ir = ic ? ic.getBoundingClientRect() : null;
        return {
          text: t.textContent.trim(),
          top: Math.round(r.top * 100) / 100,
          h: Math.round(r.height * 100) / 100,
          icTop: ir ? Math.round(ir.top * 100) / 100 : null,
          hasDot: !!t.querySelector(".dot"),
        };
      });
      var tops = out.tabs.map(function (x) { return x.top; });
      var ics = out.tabs.map(function (x) { return x.icTop; });
      var hs = out.tabs.map(function (x) { return x.h; });
      out.maxTopDiff = Math.max.apply(null, tops) - Math.min.apply(null, tops);
      out.maxIcDiff = Math.max.apply(null, ics) - Math.min.apply(null, ics);
      out.maxHDiff = Math.max.apply(null, hs) - Math.min.apply(null, hs);
      out.aligned = out.maxIcDiff < 0.6 && out.maxHDiff < 0.6;

      var gpsTab = d.querySelector('#tabbar .tab[data-tab="gps"]');
      var dot = gpsTab ? gpsTab.querySelector(".dot") : null;
      out.hasDot = !!dot;
      if (dot) {
        var dr = dot.getBoundingClientRect();
        var tr = gpsTab.getBoundingClientRect();
        var ir2 = gpsTab.querySelector(".ic").getBoundingClientRect();
        out.dot = {
          w: Math.round(dr.width * 100) / 100,
          h: Math.round(dr.height * 100) / 100,
          insideTab: dr.top >= tr.top && dr.bottom <= tr.bottom,
          nearIconTopRight:
            dr.left > ir2.left && dr.left < ir2.right + 14 && Math.abs(dr.top - ir2.top) < 10,
        };
      }
      sendDiag();
      return;
    }

    // ==== 交互验证（#exppicktest）：成员迁移里"选谁导谁"
    if (window.location.hash === "#exppicktest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mbox = d.getElementById("migratebox");
      if (mbox) mbox.open = true;

      var chips = d.querySelectorAll("#exp-pick .pick");
      out.chipCount = chips.length;
      out.chipTexts = Array.prototype.map.call(chips, function (c) {
        return c.textContent.trim();
      });
      // 一行几个：按 top 值分组数一数
      var tops = {};
      Array.prototype.forEach.call(chips, function (c) {
        var t = Math.round(c.getBoundingClientRect().top);
        tops[t] = (tops[t] || 0) + 1;
      });
      out.perRow = Object.keys(tops).map(function (k) { return tops[k]; });

      out.checkedAtStart = d.querySelectorAll("#exp-pick input:checked").length;
      out.hintAtStart = (d.getElementById("exp-pick-hint") || {}).textContent || "";

      // 没选人直接导出 → 应该被拦住（不调用原生）
      d.getElementById("exp-copy").click();
      out.exportCallsWhenEmpty = (w.__calls || []).filter(function (c) {
        return c.indexOf("exportAccounts(") === 0;
      }).length;
      out.hintWhenEmpty = (d.getElementById("migrate-hint") || {}).textContent || "";

      // 只选第 1、3 个 → 导出应只带这两个 key
      chips[0].querySelector("input").click();
      chips[2].querySelector("input").click();
      out.checkedAfterTwo = d.querySelectorAll("#exp-pick input:checked").length;
      d.getElementById("exp-copy").click();
      var exCalls = (w.__calls || []).filter(function (c) {
        return c.indexOf("exportAccounts(") === 0;
      });
      out.lastExportCall = exCalls[exCalls.length - 1] || "";
      out.expOut = (d.getElementById("exp-out") || {}).value || "";

      // 全选 / 全不选
      d.getElementById("exp-all").click();
      out.checkedAfterAll = d.querySelectorAll("#exp-pick input:checked").length;
      d.getElementById("exp-none").click();
      out.checkedAfterNone = d.querySelectorAll("#exp-pick input:checked").length;

      out.calls = w.__calls || [];
      sendDiag();
      return;
    }

    // ==== 验证（#pwtest）：密码框必须是可粘贴的 text + 圆点遮罩
    if (window.location.hash === "#pwtest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var ab = d.getElementById("addbox");
      if (ab) ab.open = true;
      var pw = d.getElementById("p");
      out.pwType = pw ? pw.type : "";
      out.pwClass = pw ? pw.className : "";
      out.pwPlaceholder = pw ? pw.placeholder : "";
      var cs = w.getComputedStyle(pw);
      out.textSecurity =
        cs.webkitTextSecurity || cs.getPropertyValue("-webkit-text-security") || "";
      if (pw) pw.value = "MyPass123"; // 模拟粘贴进来的内容
      out.pwValue = pw ? pw.value : "";
      out.isMasked = out.textSecurity === "disc";
      out.notPasswordType = out.pwType === "text";
      sendDiag();
      return;
    }

    // ==== 交互验证（#switchtest）：签一个 → 切主成员 → 应该能接着签下一个
    if (window.location.hash === "#switchtest") {
      d.querySelector('#tabbar .tab[data-tab="gps"]').click();

      function signBtn() {
        return d.querySelector("#pending-gps button[data-sign]");
      }
      out.btnBefore = signBtn() ? signBtn().textContent : "(无按钮)";

      // 第一个人签
      signBtn().click();
      out.btnAfterFirstSign = signBtn().textContent;
      out.disabledAfterFirstSign = signBtn().disabled;

      // 切主成员
      var ps = d.getElementById("primary");
      ps.value = "小红";
      ps.dispatchEvent(new Event("change"));

      // 切完人之后按钮必须恢复可点
      var b2 = signBtn();
      out.btnAfterSwitch = b2 ? b2.textContent : "(无按钮)";
      out.disabledAfterSwitch = b2 ? b2.disabled : null;
      out.primaryInMock = JSON.parse(w.Android.getMonitor()).primary;

      // 第二个人再签
      if (b2) b2.click();
      out.signCalls = (w.__calls || []).filter(function (c) {
        return c.indexOf("signLocationNow(") === 0;
      }).length;
      out.btnAfterSecondSign = signBtn() ? signBtn().textContent : "";
      out.calls = w.__calls || [];
      sendDiag();
      return;
    }

    // ==== 交互验证（#autosign）：自动签到的界面表现
    //   1) 「签到提醒」里要有"当前签到位置：xxx，将自动签到"那行
    //   2) 监控把某条自动签掉（pending 里 signed=true）后，按钮要变「已签到 ✓」
    if (window.location.hash === "#autosign") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mb = d.getElementById("monbox");
      if (mb) mb.open = true;
      var hintEl = d.getElementById("auto-sign-hint");
      out.hint = hintEl ? hintEl.textContent : "";

      // 未自动签时的按钮
      d.querySelector('#tabbar .tab[data-tab="gps"]').click();
      var btn = d.querySelector("#pending-gps button[data-sign]");
      out.btnBeforeAuto = btn ? btn.textContent : "(无按钮)";

      // 让 mock 认为"已经自动签掉了"，再触发一次 loadMonitor
      w.PEND_SIGNED = true;
      var ps = d.getElementById("primary");
      ps.dispatchEvent(new Event("change")); // change 会调 loadMonitor

      var btn2 = d.querySelector("#pending-gps button[data-sign]");
      out.btnAfterAuto = btn2 ? btn2.textContent : "(无按钮)";
      out.disabledAfterAuto = btn2 ? btn2.disabled : null;

      // 没有选位置时必须明确提示"不会自动签"
      w.ACTIVE = "";
      ps.dispatchEvent(new Event("change"));
      out.hintNoPlace = (d.getElementById("auto-sign-hint") || {}).textContent || "";

      out.calls = w.__calls || [];
      sendDiag();
      return;
    }

    // ==== 验证（#waketest）：息屏稳定性的两个信号
    //   1) 唤醒锁拿到了 -> 状态里要有"已保持唤醒"
    //   2) 不在电池优化白名单 -> 显示申请按钮；在白名单 -> 隐藏
    if (window.location.hash === "#waketest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mb2 = d.getElementById("monbox");
      if (mb2) mb2.open = true;

      var st = d.getElementById("mon-status");
      out.statusText = st ? st.textContent : "";
      out.showsWakelock = /已保持唤醒/.test(out.statusText);

      var wb = d.getElementById("mon-whitelist");
      out.whitelistVisibleWhenNotIgnored = wb ? wb.style.display !== "none" : null;

      // 白名单已加入后，按钮应隐藏
      w.BATT_OK = true;
      var ps2 = d.getElementById("primary");
      ps2.dispatchEvent(new Event("change"));
      out.whitelistVisibleWhenIgnored = wb ? wb.style.display !== "none" : null;

      // 唤醒锁拿不到时，状态里要有警告
      w.WAKE = false;
      ps2.dispatchEvent(new Event("change"));
      out.statusWhenNoWakelock = (d.getElementById("mon-status") || {}).textContent || "";
      out.warnsNoWakelock = /没拿到唤醒锁/.test(out.statusWhenNoWakelock);

      // 通知权限按钮：没给权限要显示，给了要隐藏
      var nb = d.getElementById("mon-notif");
      w.NOTIF_OK = false;
      ps2.dispatchEvent(new Event("change"));
      out.notifBtnWhenDenied = nb ? nb.style.display !== "none" : null;
      w.NOTIF_OK = true;
      ps2.dispatchEvent(new Event("change"));
      out.notifBtnWhenGranted = nb ? nb.style.display !== "none" : null;

      out.calls = w.__calls || [];
      sendDiag();
      return;
    }

    // ==== 验证（#secrettest）：勾了「包含密码」就该提示含密码
    if (window.location.hash === "#secrettest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mbox2 = d.getElementById("migratebox");
      if (mbox2) mbox2.open = true;

      d.querySelectorAll("#exp-pick .pick")[0].querySelector("input").click();
      var sec = d.getElementById("exp-secrets");

      sec.checked = true;
      d.getElementById("exp-copy").click();
      out.hintWithSecrets = (d.getElementById("migrate-hint") || {}).textContent || "";
      // 注意「不含密码」里也含「含密码」三个字，所以两个条件一起判断
      out.saysHasPwd =
        /含密码/.test(out.hintWithSecrets) && !/不含密码/.test(out.hintWithSecrets);

      sec.checked = false;
      d.getElementById("exp-copy").click();
      out.hintNoSecrets = (d.getElementById("migrate-hint") || {}).textContent || "";
      out.saysNoPwd = /不含密码/.test(out.hintNoSecrets);

      out.calls = w.__calls || [];
      sendDiag();
      return;
    }

    // ==== 验证（#verlinetest）：设置页最底部那行版本号
    if (window.location.hash === "#verlinetest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var ve = d.getElementById("app-version");
      out.versionText = ve ? ve.textContent : "(没有这个元素)";
      out.versionClass = ve ? ve.className : "";
      out.isDimSmall = ve ? /dim/.test(ve.className) && /small/.test(ve.className) : false;
      var rect = ve ? ve.getBoundingClientRect() : null;
      var cards = d.querySelectorAll("#pane-settings .card");
      var lastCard = cards[cards.length - 1];
      out.belowLastCard =
        rect && lastCard ? rect.top >= lastCard.getBoundingClientRect().bottom - 1 : null;
      var cs2 = ve ? w.getComputedStyle(ve) : null;
      out.color = cs2 ? cs2.color : "";
      out.fontSize = cs2 ? cs2.fontSize : "";
      out.textAlign = cs2 ? cs2.textAlign : "";
      out.calls = [];
      sendDiag();
      return;
    }
    // ==== 交互验证（#gpsalltest）：GPS 多人一起签
    //   1) 按钮上要显示勾了几个人
    //   2) 有人签不上（比如不在该课程）时，只报他失败，其他人照样成功
    if (window.location.hash === "#gpsalltest") {
      d.querySelector('#tabbar .tab[data-tab="gps"]').click();
      var btnA = function () {
        return d.querySelector("#pending-gps button[data-sign]");
      };
      out.labelAll = btnA() ? btnA().textContent : "(无按钮)";

      // ① 先让"小红"签不上，模拟"有人没这门课"
      w.FAIL_KEYS = ["小红"];
      btnA().click();
      out.partialLabel = btnA() ? btnA().textContent : "";
      out.partialEnabled = btnA() ? !btnA().disabled : null;

      // ② 再让全部可签
      w.FAIL_KEYS = [];
      btnA().click();
      out.fullLabel = btnA() ? btnA().textContent : "";
      out.fullDisabled = btnA() ? btnA().disabled : null;

      out.calls = (w.__calls || []).filter(function (c) {
        return c.indexOf("signLocationAll(") === 0;
      });
      out.logLines = d.querySelectorAll("#log .line").length;
      sendDiag();
      return;
    }

    // ==== 验证（#earliesttest）：最早自动签出时间 输入框
    if (window.location.hash === "#earliesttest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mb2 = d.getElementById("monbox");
      if (mb2) mb2.open = true;
      var inp = d.getElementById("checkout-earliest");
      out.earliestExists = !!inp;
      out.earliestType = inp ? inp.type : "";
      out.earliestInitial = inp ? inp.value : "(none)";
      if (inp) {
        inp.value = "17:30";
        inp.dispatchEvent(new Event("change"));
      }
      out.earliestStored = w.EARLIEST_OUT;
      out.calls = (w.__calls || []).filter(function (c) {
        return c.indexOf("setEarliestCheckout(") === 0;
      });
      sendDiag();
      return;
    }
    // ==== 验证（#inouttest）：签到签出（type=4）的提示与签出时间展示
    if (window.location.hash === "#inouttest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mb = d.getElementById("monbox");
      if (mb) mb.open = true;
      out.hintText = (d.getElementById("auto-sign-hint") || {}).textContent || "";
      out.hintMentionsInout = /签到签出/.test(out.hintText);

      // 把主成员切一下让 loadMonitor 重跑（mock 会返回 pending）
      d.getElementById("primary").dispatchEvent(new Event("change"));
      var pendBox = d.getElementById("pending");
      out.pendingHasInout = pendBox ? /签到签出/.test(pendBox.textContent) : false;
      out.pendingShowsCheckout = pendBox ? /签出 [0-9][0-9]:[0-9][0-9]/.test(pendBox.textContent) : false;
      out.pendingText = pendBox ? pendBox.textContent.replace(/\s+/g, " ").slice(0, 300) : "";

      // 自动签入后应显示「已签入 ✓」
      w.PEND_SIGNED_INOUT = true;
      d.getElementById("primary").dispatchEvent(new Event("change"));
      out.pendingShowsSignedIn = pendBox ? /已签入 ✓/.test(pendBox.textContent) : false;
      sendDiag();
      return;
    }
    // ==== 验证（#undotest）：删除成员 -> 原地撤销条 -> 5 秒后才真删
    if (window.location.hash === "#undotest") {
      d.querySelector('#tabbar .tab[data-tab="scan"]').click();
      var rows = function () {
        return d.querySelectorAll("#accounts .acc");
      };
      var xs = function () {
        return d.querySelectorAll("#accounts button.x");
      };
      var rmCalls = function () {
        return (w.__calls || []).filter(function (c) {
          return c.indexOf("removeAccount(") === 0;
        });
      };
      out.rowsBefore = rows().length;

      // ① 点第 2 行的 ×
      var x2 = xs()[1];
      var row2 = x2.closest(".acc");
      out.name2 = row2.querySelector(".nm").textContent;
      x2.click();
      var bar = d.querySelector("#accounts .undo-bar");
      out.barExists = !!bar;
      out.barOpen = bar ? bar.classList.contains("open") : null;
      out.barText = bar ? bar.querySelector(".undo-txt").textContent : "";
      out.rowUndoing = row2.classList.contains("undoing");
      out.focusOnUndo = !!(d.activeElement && d.activeElement.className === "undo-btn");
      out.liveAfterClick = (d.getElementById("live") || {}).textContent || "";
      out.rowsDuringWindow = rows().length; // 还没真删，仍是 5
      out.callsDuringWindow = rmCalls().length; // 应为 0

      // ② 点「撤销」
      d.querySelector("#accounts .undo-btn").click();
      out.liveAfterUndo = (d.getElementById("live") || {}).textContent || "";
      setTimeout(function () {
        out.rowsAfterUndo = rows().length;
        out.stillUndoing = !!d.querySelector("#accounts .acc.undoing");
        out.focusBackOnX = !!(d.activeElement && d.activeElement.className === "x");
        out.callsAfterUndo = rmCalls().length; // 仍应为 0

        // ③ 再删一次，让它超时
        xs()[1].click();
        setTimeout(function () {
          out.rowsAfterTimeout = rows().length; // 4
          out.barsLeft = d.querySelectorAll("#accounts .undo-bar").length; // 0
          out.liveAfterTimeout = (d.getElementById("live") || {}).textContent || "";
          out.callsAfterTimeout = rmCalls();
          out.focusAfterTimeout = d.activeElement ? d.activeElement.className : "";
          out.countText = (d.getElementById("count") || {}).textContent || "";
          sendDiag();
        }, 6800);
      }, 600);
      return;
    }

    // 只为了截图：点完 × 立刻停住，别让 5 秒计时走完。
    // 无头浏览器里 CSS 过渡不好抓，直接把撤销条定格成"已展开"的样子。
    if (window.location.hash === "#undoshow") {
      d.querySelector('#tabbar .tab[data-tab="scan"]').click();
      d.querySelectorAll("#accounts button.x")[1].click();
      var barShow = d.querySelector("#accounts .undo-bar");
      if (barShow) {
        barShow.style.transition = "none";
        barShow.classList.add("open");
      }
      sendDiag();
      return;
    }
    // ==== 验证（#scrolllocktest）：弹窗开着时背景不许滚，关掉要回到原来的位置
    if (window.location.hash === "#scrolllocktest") {
      var de = d.documentElement;
      var bd = d.body;
      var ov = function (el) {
        var cs = w.getComputedStyle(el);
        return cs.overflowY + "/" + cs.overflowX;
      };

      out.beforeClass = de.classList.contains("modal-open");
      // 先切到设置栏再滚（switchTab 里会 scrollTo(0,0)，顺序反了量不到真实值）
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      w.scrollTo(0, 120);
      out.scrolledTo = Math.round(w.scrollY);

      d.querySelector('.pick-field[data-for="poll"]').click();
      out.open_htmlClass = de.classList.contains("modal-open");
      out.open_bodyClass = bd.classList.contains("modal-open");
      out.open_htmlOverflow = ov(de);
      out.open_bodyOverflow = ov(bd);
      out.open_bodyPosition = w.getComputedStyle(bd).position;
      out.open_bodyTop = bd.style.top || "";
      var listEl = d.querySelector("#modal-list");
      out.listOverflow = listEl ? w.getComputedStyle(listEl).overflowY : "";

      d.getElementById("modal-cancel").click();
      out.closed_htmlClass = de.classList.contains("modal-open");
      out.closed_bodyPosition = w.getComputedStyle(bd).position;
      out.closed_bodyTop = bd.style.top || "";
      out.scrollAfterClose = Math.round(w.scrollY);

      // 确认框也锁
      d.querySelector('#tabbar .tab[data-tab="scan"]').click();
      d.querySelector("#accounts button[data-x]").click();
      out.confirm_htmlClass = de.classList.contains("modal-open");
      out.confirm_bodyPosition = w.getComputedStyle(bd).position;
      d.getElementById("confirm-cancel").click();
      out.confirmClosed_htmlClass = de.classList.contains("modal-open");

      sendDiag();
      return;
    }
    // ==== 验证（#confirmtest）：删除确认走自绘毛玻璃弹窗，不再弹原生 AlertDialog
    if (window.location.hash === "#confirmtest") {
      d.querySelector('#tabbar .tab[data-tab="scan"]').click();
      var mask = d.getElementById("confirm-mask");
      out.beforeHidden = mask ? mask.hidden : null;

      // 点第一个成员右边的 ×
      var xBtn = d.querySelector("#accounts button[data-x]");
      out.xBtnFound = !!xBtn;
      var who = xBtn ? xBtn.dataset.x : "";
      xBtn.click();

      out.afterHidden = mask ? mask.hidden : null;
      out.msg = (d.getElementById("confirm-msg") || {}).textContent || "";
      out.title = (d.getElementById("confirm-title") || {}).textContent || "";
      var okBtn = d.getElementById("confirm-ok");
      var cancelBtn = d.getElementById("confirm-cancel");
      var panel = mask ? mask.querySelector(".modal-panel") : null;
      var pcs = panel ? w.getComputedStyle(panel) : null;
      out.panelBg = pcs ? pcs.backgroundColor : "";
      out.panelFilter = pcs ? (pcs.backdropFilter || pcs.webkitBackdropFilter || "") : "";
      out.maskFilter = mask ? (w.getComputedStyle(mask).backdropFilter || "") : "";
      out.okClass = okBtn ? okBtn.className : "";
      out.okColor = okBtn ? w.getComputedStyle(okBtn).backgroundColor : "";
      out.okText = okBtn ? okBtn.textContent : "";
      out.cancelClass = cancelBtn ? cancelBtn.className : "";
      out.cancelBg = cancelBtn ? w.getComputedStyle(cancelBtn).backgroundColor : "";

      // 点「取消」-> 不该删。注意 askConfirm 是 Promise，删除要等微任务，弹窗 220ms 后才隐藏，
      // 所以这里必须延时再检查（同步读会永远是"还没删"）。
      var before = d.querySelectorAll("#accounts button[data-x]").length;
      cancelBtn.click();
      setTimeout(function () {
        out.afterCancelHidden = mask.hidden;
        out.countAfterCancel = d.querySelectorAll("#accounts button[data-x]").length;
        out.notDeletedOnCancel = out.countAfterCancel === before;

        // 再点 ×，这次点「确定」-> 应该删掉
        d.querySelector("#accounts button[data-x]").click();
        out.secondMsg = (d.getElementById("confirm-msg") || {}).textContent || "";
        d.getElementById("confirm-ok").click();
        setTimeout(function () {
          out.countAfterOk = d.querySelectorAll("#accounts button[data-x]").length;
          out.deletedOnOk = out.countAfterOk === before - 1;
          out.deletedWho = who;
          out.calls = (w.__calls || []).filter(function (c) {
            return c.indexOf("removeAccount(") === 0;
          });
          // 最后再打开一次留着，让截图能拍到毛玻璃的样子
          d.querySelector("#accounts button[data-x]").click();
          sendDiag();
        }, 400);
      }, 400);
      return;
    }
    // ==== 验证（#hittest）：没弹窗的时候，界面上能不能点到东西
    //   重点：modal-mask 平时必须 display:none，否则它是全屏透明层，会把所有点击吃掉
    if (window.location.hash === "#hittest") {
      var mask = d.getElementById("modal-mask");
      var mcs = mask ? w.getComputedStyle(mask) : null;
      out.maskHiddenAttr = mask ? mask.hidden : null;
      out.maskDisplay = mcs ? mcs.display : "";
      out.maskPointer = mcs ? mcs.pointerEvents : "";
      out.maskOpacity = mcs ? mcs.opacity : "";

      // 底部「GPS 签到」标签中心点，命中的元素应该是那个 tab 本身
      var tg = d.querySelector('#tabbar .tab[data-tab="gps"]');
      var r = tg.getBoundingClientRect();
      var hit = d.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
      out.hitAtTab = hit ? (hit.tagName + "." + (hit.className || "") + "|" + (hit.dataset ? hit.dataset.tab || "" : "")) : "(null)";
      out.hitTabIsTab = !!(hit && hit.closest && hit.closest(".tab"));

      // 扫码按钮中心
      var btn = d.getElementById("scan");
      var br = btn.getBoundingClientRect();
      var hit2 = d.elementFromPoint(Math.round(br.left + br.width / 2), Math.round(br.top + br.height / 2));
      out.hitAtScan = hit2 ? (hit2.id || hit2.tagName + "." + (hit2.className || "")) : "(null)";
      out.hitScanIsButton = !!(hit2 && (hit2 === btn || (hit2.closest && hit2.closest("#scan"))));

      sendDiag();
      return;
    }
    // ==== 验证（#pickertest）：自绘的居中弹窗（替代原生 select 弹窗）
    if (window.location.hash === "#pickertest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mb0 = d.getElementById("monbox");
      if (mb0) mb0.open = true;

      var fields = d.querySelectorAll(".pick-field");
      out.fieldCount = fields.length;
      out.fieldTexts = [].map.call(fields, function (f) {
        var v = f.querySelector(".pf-val");
        return v ? v.textContent : "";
      });

      var pollField = d.querySelector('.pick-field[data-for="poll"]');
      var mask = d.getElementById("modal-mask");
      var panel = d.getElementById("modal-panel");

      pollField.click();
      out.maskHidden = mask ? mask.hidden : null;
      out.maskHasOn = mask ? mask.classList.contains("on") : null;
      out.maskOpacity = mask ? w.getComputedStyle(mask).opacity : "";
      out.panelTransform = panel ? w.getComputedStyle(panel).transform : "";
      out.panelTransition = panel ? w.getComputedStyle(panel).transition : "";
      out.title = (d.getElementById("modal-title") || {}).textContent || "";
      out.rowCount = d.querySelectorAll("#modal-list .modal-row").length;
      out.selRows = d.querySelectorAll("#modal-list .modal-row.sel").length;

      // 选第 3 项（20 秒）
      d.querySelectorAll("#modal-list .modal-row")[2].click();
      out.pollAfter = d.getElementById("poll").value;
      out.pollFieldAfter = pollField.querySelector(".pf-val").textContent;
      out.maskOnAfterPick = mask.classList.contains("on");

      // 再打开一次，然后点遮罩空白处关闭
      pollField.click();
      mask.click();
      out.maskOnAfterBackdrop = mask.classList.contains("on");

      // 主成员字段：选项来自 mock 的 5 个人
      var primField = d.querySelector('.pick-field[data-for="primary"]');
      out.primaryFieldText = primField.querySelector(".pf-val").textContent;
      primField.click();
      out.primaryRows = d.querySelectorAll("#modal-list .modal-row").length;
      out.primaryTitle = (d.getElementById("modal-title") || {}).textContent || "";
      // 这里**不**关：让截图能拍到弹窗最终样子
      sendDiag();
      return;
    }
    // ==== 验证（#repolinktest）：设置页底部那行「获取最新版」
    //   要求：字体/颜色和版本号那行一致；网址部分蓝色（=导航选中态那个蓝）+ 下划线；
    //        点了要真的调 openUrl，而不是让 WebView 自己跳走。
    if (window.location.hash === "#repolinktest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var line = d.getElementById("app-repo");
      var el = d.getElementById("app-repo-url");
      var activeTab = d.querySelector("#tabbar .tab.active");

      out.versionText = (d.getElementById("app-version") || {}).textContent || "";
      out.repoLineText = line ? line.textContent.trim() : "";
      out.linkText = el ? el.textContent.trim() : "";

      var cs = el ? w.getComputedStyle(el) : null;
      var pcs = line ? w.getComputedStyle(line) : null;
      out.linkColor = cs ? cs.color : "";
      out.linkDeco = cs ? cs.textDecorationLine || cs.textDecoration : "";
      out.isUnderlined = /underline/.test(out.linkDeco);
      out.lineColor = pcs ? pcs.color : "";
      out.lineFontSize = pcs ? pcs.fontSize : "";
      out.lineAlign = pcs ? pcs.textAlign : "";
      out.activeTabColor = activeTab ? w.getComputedStyle(activeTab).color : "";
      out.sameBlueAsTab = out.linkColor === out.activeTabColor;
      out.sameGrayAsVersion =
        out.lineColor === (w.getComputedStyle(d.getElementById("app-version")).color || "");

      el.click();
      out.calls = (w.__calls || []).filter(function (c) {
        return c.indexOf("openUrl(") === 0;
      });
      sendDiag();
      return;
    }
    // ==== 验证（#ictest）：底部四个 SVG 图标
    if (window.location.hash === "#ictest") {
      var bar = d.getElementById("tabbar");
      out.innerWidth = w.innerWidth;
      out.scrollWidth = d.documentElement.scrollWidth;
      out.overflowPx = d.documentElement.scrollWidth - w.innerWidth;
      out.barW = bar ? Math.round(bar.getBoundingClientRect().width) : null;
      out.tabsInfo = [];
      d.querySelectorAll("#tabbar .tab").forEach(function (b) {
        var r = b.getBoundingClientRect();
        var svg = b.querySelector("svg");
        var sr = svg ? svg.getBoundingClientRect() : null;
        out.tabsInfo.push({
          tab: b.dataset.tab,
          left: Math.round(r.left),
          w: Math.round(r.width),
          svgW: sr ? Math.round(sr.width) : null,
          svgH: sr ? Math.round(sr.height) : null,
          color: w.getComputedStyle(b).color,
        });
      });
      sendDiag();
      return;
    }
    // ==== 验证（#digitautotest）：自动签到现在也管数字码
    //   1) 「签到提醒」里那行小字两种情况都要提到数字码
    //   2) 数字码栏里，主成员已被自动签掉的要显示出来
    if (window.location.hash === "#digitautotest") {
      d.querySelector('#tabbar .tab[data-tab="settings"]').click();
      var mb = d.getElementById("monbox");
      if (mb) mb.open = true;
      var ps3 = d.getElementById("primary");

      out.hintWithPlace = (d.getElementById("auto-sign-hint") || {}).textContent || "";
      out.hintMentionsDigit = /数字码/.test(out.hintWithPlace);

      w.ACTIVE = null; // 没有生效位置
      ps3.dispatchEvent(new Event("change"));
      out.hintNoPlace = (d.getElementById("auto-sign-hint") || {}).textContent || "";
      // 没位置时必须说清楚"GPS 不自动签，但数字码照签"
      out.noPlaceMentionsGps = /GPS/.test(out.hintNoPlace) && /不/.test(out.hintNoPlace);
      out.noPlaceMentionsDigit = /数字码/.test(out.hintNoPlace);
      out.noPlaceColor = (d.getElementById("auto-sign-hint") || {}).style
        ? d.getElementById("auto-sign-hint").style.color
        : "";

      // 数字码栏：让 att3 变成"已自动签到"
      w.PEND_SIGNED_DIGIT = true;
      ps3.dispatchEvent(new Event("change"));
      d.querySelector('#tabbar .tab[data-tab="digit"]').click();
      out.digitNow = (d.getElementById("digit-now") || {}).textContent || "";
      out.digitShowsAutoSigned = /已自动签到/.test(out.digitNow);
      out.digitBadge = (d.getElementById("digit-badge") || {}).textContent || "";

      sendDiag();
      return;
    }
    // ==== 交互验证（#digittest）：数字码签到栏
    //   1) 检测到 type=1 的考勤后要显示"正在签到：课程"
    //   2) 码能自动读取并填进输入框
    //   3) 点「全部签到」→ 每人一行结果；码错就全失败
    if (window.location.hash === "#digittest") {
      d.querySelector('#tabbar .tab[data-tab="digit"]').click();
      var nowEl = d.getElementById("digit-now");
      var codeEl = d.getElementById("digit-code");
      out.tabCount = d.querySelectorAll("#tabbar .tab").length;
      out.nowText = nowEl ? nowEl.textContent : "";
      out.autoCode = codeEl ? codeEl.value : "";
      out.peopleVisible = d.getElementById("pane-people")
        ? d.getElementById("pane-people").style.display !== "none"
        : null;

      // ① 正确码（自动填的）→ 应该全成功
      d.getElementById("digit-sign").click();
      out.statusOk = (d.getElementById("digit-status") || {}).textContent || "";
      out.rowsOk = d.querySelectorAll("#digit-result .res").length;
      out.firstRowOk = d.querySelector("#digit-result .res")
        ? d.querySelector("#digit-result .res").className
        : "";

      // ② 错码 → 应该全失败，并显示服务端原因
      var codeEl2 = d.getElementById("digit-code");
      codeEl2.value = "0000";
      d.getElementById("digit-sign").click();
      out.statusBad = (d.getElementById("digit-status") || {}).textContent || "";
      out.firstRowBad = d.querySelector("#digit-result .res")
        ? d.querySelector("#digit-result .res").className
        : "";
      out.firstRowBadText = d.querySelector("#digit-result .res .why")
        ? d.querySelector("#digit-result .res .why").textContent
        : "";

      out.calls = (w.__calls || []).filter(function (c) {
        return c.indexOf("signDigitAll(") === 0 || c.indexOf("fetchDigitCode(") === 0;
      });
      sendDiag();
      return;
    }

    sendDiag();

    function sendDiag() {
      new Image().src =
        "http://127.0.0.1:8899/diag?d=" + encodeURIComponent(JSON.stringify(out));
    }

    // 看哪一栏 / 哪张卡：frame.html#scan / #gps / #settings / #location / #monitor
    // 注意：App 是从 localStorage 恢复栏位的（不看 hash），所以这里直接**点那个标签**。
    var hash = window.location.hash.replace("#", "");
    if (hash === "scan" || hash === "gps" || hash === "settings") {
      var t = d.querySelector('#tabbar .tab[data-tab="' + hash + '"]');
      if (t) t.click();
      w.scrollTo(0, 0);
    } else if (hash === "location" || hash === "monitor") {
      if (hash === "location") {
        d.querySelector('#tabbar .tab[data-tab="gps"]').click();
        var lb = d.getElementById("locbox");
        if (lb) lb.open = true;
      } else {
        d.querySelector('#tabbar .tab[data-tab="settings"]').click();
        var mb = d.getElementById("monbox");
        if (mb) mb.open = true;
      }
      w.scrollTo(0, 0);
    } else {
      w.scrollTo(0, 0);
    }
  });
<\/script>
</body></html>`;
fs.writeFileSync(path.join(OUT, "frame.html"), FRAME, "utf8");

console.log(`预览页已生成: ${path.join(OUT, "index.html")}`);
console.log(`窄屏检查页: ${path.join(OUT, "frame.html")}`);
