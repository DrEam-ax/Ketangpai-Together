/* 课堂派签到 App —— 前端逻辑（网络与扫码都走原生 Android bridge） */

const $ = (s) => document.querySelector(s);
const native = window.Android || null;

const state = {
  accounts: [],
  keys: new Set(),
  selectionReady: false,
  scanning: false,
  ipMode: "perAccount",
  sharedIp: "",
  /** 「点击检测」的序号：原生侧每跑完一次 +1 */
  oneShotSeq: 0,
  /** 当前主成员的 key（切人时待签到列表要重绘） */
  primary: "",
  /** 数字码栏：当前要签的那条考勤 id / 课程名 */
  digitAttence: "",
  digitCourse: "",
  /** 已经为哪条考勤读过码了（避免每 3 秒重复读） */
  digitCodeFor: "",
};

/** 上一次「点击检测」的结果文案（null = 还没点过） */
let lastCheckStatus = "";

// ---------------------------------------------------------------- 日志

function log(msg, cls = "d") {
  const el = $("#log");
  const t = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  el.insertAdjacentHTML(
    "beforeend",
    `<div><span class="d">[${t}]</span> <span class="${cls}">${esc(msg)}</span></div>`,
  );
  el.scrollTop = el.scrollHeight;
}

function esc(s) {
  return String(s).replace(
    /[&<>"']/g,
    (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m],
  );
}

// ---------------------------------------------------------------- 账号

/**
 * 给读屏播报一句话（#live 是 role="status"）。
 * 先清空再写：连着两次相同文本也能重新念。
 */
function announce(text) {
  const el = $("#live");
  if (!el) return;
  if (el.textContent === text) {
    // 同一句话：先清空再写，读屏才会重念一遍
    el.textContent = "";
    requestAnimationFrame(() => {
      el.textContent = text;
    });
  } else {
    // 不同的话就直接写 —— 不要先清空，否则会有一下"空白"窗口
    el.textContent = text;
  }
}

/**
 * 删除成员：**先不真删**，把这一行原地变成一条撤销条（从叉号那儿向左展开），
 * 5 秒后才真的调删除接口。这 5 秒里点「撤销」就原样恢复。
 *
 * 为什么这么做：删错人的代价不小（备注名 + 密码都没了，得重新添加），
 * 确认框只能"防手滑"，这种"删了还能反悔"才是真兜底。
 *
 * 焦点：删除后 -> 「撤销」；撤销后 -> 回到删除按钮；真删后 -> 下一行。
 */
const UNDO_MS = 5000;

function startUndoDelete(row) {
  if (!row || row.classList.contains("undoing")) return;
  const xBtn = row.querySelector("button.x");
  const key = xBtn ? xBtn.dataset.x : "";
  if (!key) return;

  const acc = state.accounts.find((a) => a.key === key) || {};
  const label = acc.name || key;
  // 记下这一行是第几行：真删之后焦点要给"下一行"
  const rows = [...$("#accounts").querySelectorAll(".acc")];
  const index = rows.indexOf(row);

  const bar = document.createElement("div");
  bar.className = "undo-bar";
  bar.innerHTML =
    `<span class="undo-txt">「${esc(label)}」已删除</span>` +
    `<button type="button" class="undo-btn">撤销</button>`;
  row.classList.add("undoing");
  row.appendChild(bar);
  // 行是 <label>：在撤销条上点任何地方都别连带勾选复选框
  bar.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  const undoBtn = bar.querySelector(".undo-btn");
  requestAnimationFrame(() => bar.classList.add("open"));
  announce(`${label} 已删除，${UNDO_MS / 1000} 秒内可以撤销`);
  undoBtn.focus();

  let settled = false;
  const timer = setTimeout(finish, UNDO_MS);

  function restore() {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    bar.classList.remove("open");
    bar.style.pointerEvents = "none";
    announce(`${label} 已恢复`);
    setTimeout(() => {
      bar.remove();
      row.classList.remove("undoing");
      const xb = row.querySelector("button.x");
      if (xb) xb.focus();
    }, 240);
  }

  function finish() {
    if (settled) return;
    settled = true;
    // 高度收到 0，下面的行平滑补上（transition 要在改高度之前就生效）
    row.style.transition =
      "height .28s cubic-bezier(.4,0,.2,1), opacity .22s ease, margin .28s, padding .28s";
    row.style.height = `${row.offsetHeight}px`;
    row.style.overflow = "hidden";
    requestAnimationFrame(() => {
      row.style.height = "0px";
      row.style.opacity = "0";
      row.style.marginTop = "0px";
      row.style.marginBottom = "0px";
      row.style.paddingTop = "0px";
      row.style.paddingBottom = "0px";
    });

    setTimeout(() => {
      native.removeAccount(key);
      state.keys.delete(key);
      loadAccounts();
      announce(`${label} 已删除`);
      // 焦点交给下一行；删的是最后一行就交给上面那行
      const after = [...$("#accounts").querySelectorAll(".acc")];
      const target = after[Math.min(index, after.length - 1)];
      const tb = target ? target.querySelector("button.x") : null;
      if (tb) tb.focus();
    }, 300);
  }

  undoBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    restore();
  });
}

function loadAccounts() {
  if (!native) return;
  let list = [];
  try {
    list = JSON.parse(native.listAccounts());
  } catch {
    list = [];
  }
  state.accounts = list;

  // 只有「首次加载」才默认全选。
  // 之前写成 `if (state.keys.size === 0) 全选`，导致取消全选后集合一空就被立刻勾回来 —— 全选框形同失效。
  if (!state.selectionReady) {
    for (const a of list) state.keys.add(a.key);
    state.selectionReady = true;
  }
  // 剪掉已经被删掉的账号
  for (const k of [...state.keys]) if (!list.some((a) => a.key === k)) state.keys.delete(k);
  // 迁移导出的人选也要跟着账号列表走（删掉的成员不该还留在选中集合里）
  for (const k of [...exportPick]) if (!list.some((a) => a.key === k)) exportPick.delete(k);

  const box = $("#accounts");
  box.innerHTML = "";
  if (list.length === 0) {
    box.innerHTML = `<div class="empty">还没有账号 —— 展开下面「添加账号」加一个。</div>`;
  }
  for (const a of list) {
    const on = state.keys.has(a.key);
    const el = document.createElement("label");
    el.className = "acc" + (on ? " checked" : "");
    el.innerHTML =
      `<input type="checkbox" data-k="${esc(a.key)}" ${on ? "checked" : ""} />` +
      `<span class="who">` +
      `<span class="nm">${esc(a.name || a.key)}</span>` +
      `<span class="sub2">${esc(a.key)}${a.school ? " · " + esc(a.school) : ""}</span>` +
      `</span>` +
      `<span class="ip">${esc(ipLabel(a))}</span>` +
      `<button class="x" data-x="${esc(a.key)}" title="删除">×</button>`;
    box.appendChild(el);
  }

  box.querySelectorAll("input[type=checkbox]").forEach((cb) =>
    cb.addEventListener("change", () => {
      if (cb.checked) state.keys.add(cb.dataset.k);
      else state.keys.delete(cb.dataset.k);
      cb.closest(".acc").classList.toggle("checked", cb.checked);
      syncAllBox();
      count();
    }),
  );
  box.querySelectorAll("button[data-x]").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      startUndoDelete(b.closest(".acc"));
    }),
  );
  syncAllBox();
  count();
  renderExportPick();
}

/** 全选框跟随实际选择状态（全选 / 半选 / 未选）。 */
function syncAllBox() {
  const all = $("#all");
  if (!all) return;
  const total = state.accounts.length;
  const picked = state.keys.size;
  all.checked = total > 0 && picked === total;
  all.indeterminate = picked > 0 && picked < total;
}

function setAll(checked) {
  state.selectionReady = true;
  state.keys.clear();
  if (checked) for (const a of state.accounts) state.keys.add(a.key);
  for (const cb of document.querySelectorAll("#accounts input[type=checkbox]")) {
    cb.checked = checked;
    const card = cb.closest(".acc");
    if (card) card.classList.toggle("checked", checked);
  }
  syncAllBox();
  count();
}

function count() {
  $("#count").textContent = `已选 ${state.keys.size} / ${state.accounts.length}`;
  loadMonitor(); // 主成员下拉框跟着账号列表走
}

// ---------------------------------------------------------------- 签到提醒

/**
 * 刷新「签到提醒」卡片。
 *
 * 判断有没有课正在签到是原生侧做的（MonitorService），
 * 依据是 getNotFinishAttenceStudent —— 实测它只返回进行中的签到，
 * 建一个考勤立刻出现、overAttence 一结束立刻消失。
 */
function loadMonitor() {
  if (!native) return;
  let r;
  try {
    r = JSON.parse(native.getMonitor());
  } catch {
    return;
  }
  if (!r.ok) return;
  state.oneShotSeq = r.oneShotSeq || 0;
  // 记下主成员：切了人，待签到列表要重绘（否则上一个人的「已签到 ✓」会一直留着）
  state.primary = r.primary || "";

  const sel = $("#primary");
  const cur = r.primary || "";
  // 只重建选项（保留当前选择），避免每次轮询把用户正在操作的下拉框重置掉
  const keys = [...sel.options].map((o) => o.value).join(",");
  const want = ["", ...state.accounts.map((a) => a.key)].join(",");
  if (keys !== want) {
    sel.innerHTML = "";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "（未选择）";
    sel.appendChild(none);
    for (const a of state.accounts) {
      const o = document.createElement("option");
      o.value = a.key;
      o.textContent = a.name || a.key;
      sel.appendChild(o);
    }
  }
  sel.value = cur;

  // 检查频率跟着原生侧的值走（服务重启后也不会跑偏）
  const poll = $("#poll");
  const wantMs = String(r.pollMs || 10000);
  if ([...poll.options].some((o) => o.value === String(Number(wantMs) / 1000))) {
    poll.value = String(Number(wantMs) / 1000);
  }
  // select 的值是代码设进去的，字段文字要跟着刷（否则显示的还是旧的）
  syncPickFields();

  const when = r.lastCheckAt
    ? new Date(r.lastCheckAt).toLocaleTimeString("zh-CN", { hour12: false })
    : null;
  const lines = [];
  lines.push(r.running ? "● 监控运行中" : "○ 未运行");
  if (when) lines.push(`上次检查：${when}`);
  if (r.status) lines.push(r.status);
  if (r.running) {
    // 息屏能不能继续检查，就看这把锁有没有拿到（见 MonitorService.acquireWakeLock）
    lines.push(
      r.wakeLocked ? "● 已保持唤醒：息屏后仍会按时检查" : "⚠️ 没拿到唤醒锁，息屏后可能停止检查",
    );
  }
  if (r.running && !r.notifGranted) lines.push("⚠️ 没有通知权限，收不到提醒");

  const el = $("#mon-status");
  el.textContent = lines.join("\n");
  el.classList.toggle("live", !!r.running);

  const badge = $("#mon-badge");
  if (r.running) {
    const hit = (r.status || "").startsWith("发现正在签到");
    badge.textContent = hit ? "正在签到！" : "监控中";
    badge.style.color = hit ? "var(--danger)" : "var(--ok)";
  } else {
    badge.textContent = "";
  }

  renderAutoSignHint(r);

  // 不在电池优化白名单时，给一个直接申请的入口（国产 ROM 会杀前台服务）
  const wlBtn = $("#mon-whitelist");
  if (wlBtn) wlBtn.style.display = r.batteryIgnored ? "none" : "";

  // 没给通知权限时同理：签到了也看不到任何提示，必须能补救
  const nfBtn = $("#mon-notif");
  if (nfBtn) nfBtn.style.display = r.notifGranted ? "none" : "";

  // 数字码栏：显示检测到的数字码签到
  renderDigit(r);

  renderPending(r.pending || [], lastCheckStatus);

  // 「最早自动签出时间」：值来自原生（可能被别处改过），用户正在编辑时不要覆盖
  const ce = $("#checkout-earliest");
  if (ce && document.activeElement !== ce) ce.value = r.earliestCheckout || "";

  loadLocations();
}

const KIND = { 1: "数字码签到", 2: "定位签到", 3: "扫码签到", 4: "签到签出" };

/**
 * 正在进行的签到列表。
 *
 * 定位签到（type=2）可以一键提交 —— 坐标只是请求参数，不需要人真的在教室。
 * 数字码/扫码需要额外信息（老师念的码 / 现场二维码），所以只显示、不给按钮。
 *
 * 同一份数据画到两个地方：设置栏的「签到提醒」里画全部，
 * GPS 栏只画定位签到（那里才是处理它的地方）。
 */
/**
 * 「签到提醒」里检查频率下面那行小字：说明自动签到会用哪个地点。
 *
 * 没选位置时必须说清楚"定位签到不会自动签" —— 否则用户开了监控以为万无一失，
 * 结果定位签到没被处理，就白等了。但要强调**数字码不受影响**：
 * 那个不需要位置，照样会自动签（码能自己读到）。
 */
function renderAutoSignHint(r) {
  const el = $("#auto-sign-hint");
  if (!el) return;
  const place = r.autoPlace || "";
  if (!place) {
    el.textContent =
      "当前没有选签到位置 —— GPS 签到不会自动签（去「GPS 签到 → 签到位置」选一个）；数字码签到、签到签出不受影响，仍会自动签";
    el.style.color = "var(--warn)";
    return;
  }
  el.textContent = `当前签到位置：${place}。发现 GPS 签到用它自动签，数字码签到自动读码直接签，签到签出自动签入、到窗口后段自动签退`;
  el.style.color = "";
}

// ---------------------------------------------------------------- 自绘选择器

/**
 * 原生 <select> 的弹出列表各家 ROM 长得都不一样、而且很丑。
 * 做法：select 藏起来只当数据源，点同款「字段」时弹一个**居中弹窗** ——
 * 遮罩淡入 + 面板缩放弹簧弹出（动画都在 style.css 里）。
 */
let pickerFor = null;

/**
 * 弹窗打开时锁住背景滚动。
 *
 * 为什么不能只靠 CSS overflow: 弹窗是全屏 fixed 层，手势落在它身上会
 * "chained" 到底下的文档继续滚（Android WebView 尤其明显），于是背景跟着走。
 * 所以：html/body 加 overflow:hidden + body 钉成 position:fixed，
 * 同时把当前滚动位置记下来（锁 fixed 会让页面跳到顶部，解锁时必须滚回去）。
 * 用引用计数，免得两个弹窗叠着时提前解锁。
 */
let scrollLockCount = 0;
let scrollLockY = 0;

function pushScrollLock() {
  if (scrollLockCount++ > 0) return;
  scrollLockY = window.scrollY || window.pageYOffset || 0;
  document.body.style.top = `-${scrollLockY}px`;
  document.documentElement.classList.add("modal-open");
  document.body.classList.add("modal-open");
}

function popScrollLock() {
  if (scrollLockCount === 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount > 0) return;
  document.documentElement.classList.remove("modal-open");
  document.body.classList.remove("modal-open");
  document.body.style.top = "";
  window.scrollTo(0, scrollLockY);
}

/** 把每个字段的显示文字同步成对应 select 当前选中的那项。 */
function syncPickFields() {
  for (const field of document.querySelectorAll(".pick-field")) {
    const sel = $("#" + field.dataset.for);
    if (!sel) continue;
    const opt = sel.options[sel.selectedIndex];
    const val = field.querySelector(".pf-val");
    if (val) val.textContent = opt ? opt.textContent.trim() : "";
  }
}

function closePicker() {
  const mask = $("#modal-mask");
  if (!mask || mask.hidden) return;
  mask.classList.remove("on");
  popScrollLock();
  // 等收回的过渡放完再真正隐藏，否则会"啪"一下消失
  setTimeout(() => {
    mask.hidden = true;
    pickerFor = null;
  }, 220);
}

function openPicker(sel) {
  const mask = $("#modal-mask");
  const list = $("#modal-list");
  if (!sel || !mask || !list) return;
  pickerFor = sel;

  const title = $("#modal-title");
  if (title) title.textContent = sel.dataset.title || "请选择";

  list.innerHTML = "";
  [...sel.options].forEach((opt, i) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "modal-row" + (i === sel.selectedIndex ? " sel" : "");
    row.innerHTML =
      `<span class="mark"></span>` + `<span class="txt">${esc(opt.textContent.trim())}</span>`;
    row.addEventListener("click", () => {
      if (sel.value !== opt.value) {
        sel.value = opt.value;
        // 和原生 select 一样派发 change —— 原来的 handler 一个都不用改
        sel.dispatchEvent(new Event("change"));
      } else {
        syncPickFields();
      }
      closePicker();
    });
    list.appendChild(row);
  });

  const wasHidden = mask.hidden;
  mask.hidden = false;
  if (wasHidden) pushScrollLock(); // 弹窗期间背景不许滚
  // 下一帧再加 .on：同一帧改两个状态，浏览器会直接跳到终点，动画就不跑了
  requestAnimationFrame(() => mask.classList.add("on"));
}

document.querySelectorAll(".pick-field").forEach((field) => {
  field.addEventListener("click", () => openPicker($("#" + field.dataset.for)));
});

// 点遮罩空白处关闭（点面板上不算）
const modalMask = $("#modal-mask");
if (modalMask) {
  modalMask.addEventListener("click", (e) => {
    if (e.target === modalMask) closePicker();
  });
}
const modalCancel = $("#modal-cancel");
if (modalCancel) modalCancel.addEventListener("click", closePicker);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  // 确认框优先（它可能盖在选择器上面）
  const cm = $("#confirm-mask");
  if (cm && !cm.hidden) {
    closeConfirm(false);
    return;
  }
  const mask = $("#modal-mask");
  if (mask && !mask.hidden) closePicker();
});

// 任何 pick-src 的 change 都要把字段文字刷一下
document.addEventListener("change", (e) => {
  if (e.target && e.target.classList && e.target.classList.contains("pick-src")) syncPickFields();
});

// ---------------------------------------------------------------- 确认框

/**
 * 自绘确认框，替代原生 confirm()。
 *
 * 为什么必须换：WebView 里的 confirm() 会走 MainActivity 的 onJsConfirm，
 * 弹出来的是系统 AlertDialog —— 和其它界面完全不搭（用户吐槽过"弹窗仍是原生"）。
 *
 * 样子：毛玻璃面板（半透明 + backdrop-filter）+ 主按钮危险色 + 次按钮幽灵样式，
 * 动画和选择器弹窗共用一套（遮罩淡入、面板弹簧）。
 */
let confirmResolve = null;

function askConfirm(message, opts = {}) {
  const mask = $("#confirm-mask");
  // 没有这个 DOM 就退回原生（正常不会发生，兜底而已）
  if (!mask) return Promise.resolve(window.confirm(message));

  const title = $("#confirm-title");
  const msg = $("#confirm-msg");
  const okBtn = $("#confirm-ok");
  if (title) title.textContent = opts.title || "确认";
  if (msg) msg.textContent = message;
  if (okBtn) {
    okBtn.textContent = opts.okText || "确定";
    okBtn.classList.toggle("danger", opts.danger !== false);
  }

  return new Promise((resolve) => {
    confirmResolve = resolve;
    const wasHidden = mask.hidden;
    mask.hidden = false;
    if (wasHidden) pushScrollLock();
    requestAnimationFrame(() => mask.classList.add("on"));
  });
}

function closeConfirm(value) {
  const mask = $("#confirm-mask");
  if (!mask || mask.hidden) return;
  mask.classList.remove("on");
  popScrollLock();
  setTimeout(() => {
    mask.hidden = true;
  }, 220);
  const r = confirmResolve;
  confirmResolve = null;
  if (r) r(value);
}

const confirmOkBtn = $("#confirm-ok");
if (confirmOkBtn) confirmOkBtn.addEventListener("click", () => closeConfirm(true));
const confirmCancelBtn = $("#confirm-cancel");
if (confirmCancelBtn) confirmCancelBtn.addEventListener("click", () => closeConfirm(false));
const confirmMaskEl = $("#confirm-mask");
if (confirmMaskEl) {
  // 点遮罩空白处 = 取消（和选择器一样）
  confirmMaskEl.addEventListener("click", (e) => {
    if (e.target === confirmMaskEl) closeConfirm(false);
  });
}

function renderPending(list, statusText) {
  const gps = list.filter((x) => x.type === "2");
  paintPending($("#pending"), list);
  paintPending($("#pending-gps"), gps);

  const tip = $("#gps-tip");
  if (tip) {
    const base = gps.length
      ? "点「立即签到」就会用上面「签到位置」里生效的那个坐标提交。"
      : "现在没有进行中的定位签到。点右上角「点击检测」可以立刻查一次（不用一直开着监控）。";
    // 手动检测的结果附在后面（只有点过检测才有）
    tip.textContent = statusText ? base + "\n" + statusText : base;
  }
  const badge = $("#gps-badge");
  if (badge) badge.textContent = gps.length ? `${gps.length} 个待签` : "";

  // 底部标签上的小红点
  const tab = document.querySelector('#tabbar .tab[data-tab="gps"]');
  if (tab) {
    let dot = tab.querySelector(".dot");
    if (gps.length && !dot) {
      dot = document.createElement("span");
      dot.className = "dot";
      tab.appendChild(dot);
    } else if (!gps.length && dot) {
      dot.remove();
    }
  }
}

/**
 * 已经签过的「谁 + 哪条考勤」。
 *
 * 光看考勤 id 不够：同一条定位签到会让**多个人**依次去签（先小明、切主成员再小红），
 * 所以必须按「主成员 + attenceid」记账，否则切了人还以为已经签过。
 */
const signedKeys = new Set();

function signKey(attenceId) {
  return (state.primary || "") + "|" + attenceId;
}

function paintPending(box, list) {
  if (!box) return;
  // 签名里必须带三样东西：
  //   1) 主成员 —— 切了人就得重绘，否则上一个人的「已签到 ✓」会一直留着
  //   2) 每条的已签状态 —— 监控在后台自动签掉之后，id 没变但状态变了，
  //      不放进签名就不会重绘，按钮还显示「立即签到」（用户会以为没签上）
  //   3) 勾选人数 —— 按钮上写着「立即签到（N 人）」，勾选变了要跟着变
  const selCount = state.keys.size;
  const sig =
    (state.primary || "") +
    "#" +
    selCount +
    "#" +
    list.map((x) => x.id + (x.signed ? "!" : "")).join(",");
  if (box.dataset.sig === sig) return; // 真的没变就不重绘，免得按钮点到一半被重建
  box.dataset.sig = sig;
  box.innerHTML = "";
  if (!list.length) return;
  for (const it of list) {
    const el = document.createElement("div");
    el.className = "pend";
    const kind = KIND[it.type] || "签到";
    // signed=true 是监控自动签掉之后原生告诉我们的；signedKeys 是用户手动点的
    const done = it.signed === true || (it.type === "2" && signedKeys.has(signKey(it.id)));
    // 签到签出（type=4）：把服务端给的签出时间显示出来（HH:mm）
    let extra = "";
    if (it.type === "4" && it.checkouttime) {
      const d = new Date(Number(it.checkouttime) * 1000);
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      extra = " · 签出 " + hh + ":" + mm + (done ? "（已签入 ✓）" : "");
    }
    // 勾了几个人就签几个人（和扫码多签一致的思路）
    const idleText = selCount > 1 ? `立即签到（${selCount} 人）` : "立即签到";
    el.innerHTML =
      `<span class="who2">${esc(it.course)}<br /><span class="kind">${esc(kind)}${
        it.title ? " · " + esc(it.title) : ""
      }${esc(extra)}</span></span>` +
      (it.type === "2"
        ? `<button class="mini" data-sign="${esc(it.id)}" data-keys="${selCount}"${
            done ? " disabled" : ""
          }>${done ? "已签到 ✓" : idleText}</button>`
        : "");
    box.appendChild(el);
  }
  box.querySelectorAll("button[data-sign]").forEach((b) =>
    b.addEventListener("click", () => {
      const idle = Number(b.dataset.keys) > 1 ? `立即签到（${b.dataset.keys} 人）` : "立即签到";
      b.disabled = true;
      b.textContent = "提交中…";

      // 勾了几个人就签几个人（和扫码多签一致）
      const keys = [...state.keys];
      const r = JSON.parse(native.signLocationAll(b.dataset.sign, JSON.stringify(keys)));

      if (!r.ok || !r.okCount) {
        b.disabled = false;
        b.textContent = idle;
        const first = (r.results || []).find((x) => !x.ok);
        log(`定位签到失败：${(first && first.message) || r.message || "未知原因"}`, "er");
        return;
      }

      // 逐个人报结果 —— 谁没签上、服务端给的原因是什么，一目了然
      for (const row of r.results || []) {
        log(
          `定位签到 ${row.label}：${row.ok ? "成功" : "失败（" + row.message + "）"}`,
          row.ok ? "ok" : "er",
        );
      }

      const allOk = r.okCount === r.total;
      if (allOk) {
        signedKeys.add(signKey(b.dataset.sign));
        b.textContent = "已签到 ✓";
      } else {
        // 部分成功：保持可点，好让用户补签失败的那几个
        b.disabled = false;
        b.textContent = `已签 ${r.okCount}/${r.total}`;
      }
      log(
        `定位签到 ${r.okCount}/${r.total} 成功${r.place ? `（位置「${r.place}」）` : ""}，坐标 ${r.lat}, ${r.lng}`,
        allOk ? "ok" : "wa",
      );
    }),
  );
}

/**
 * 「点击检测」：立刻查一次有没有正在进行的定位签到。
 *
 * 原生侧**不等结果** —— 二十多门课挨个问，同步等会卡住界面甚至 ANR。
 * 它只是起个后台线程，跑完把 MonitorService.oneShotSeq +1。
 * 所以这里点完就开始轮询 getMonitor()，看到序号变大就说明跑完了。
 */
$("#gps-check").addEventListener("click", async () => {
  const btn = $("#gps-check");
  if (btn.disabled) return; // 连点忽略
  const before = state.oneShotSeq || 0;
  btn.disabled = true;
  btn.textContent = "检测中…";

  try {
    const r = JSON.parse(native.checkGpsNow());
    if (!r.ok) {
      lastCheckStatus = "检测没启动起来：" + (r.error || "");
      renderPending([], lastCheckStatus);
      log(lastCheckStatus, "er");
      return;
    }

    // 最多等 ~35 秒（28 门课 8 个并发，正常几秒就回来了）
    for (let i = 0; i < 50; i++) {
      await sleep(700);
      let m;
      try {
        m = JSON.parse(native.getMonitor());
      } catch {
        continue;
      }
      state.oneShotSeq = m.oneShotSeq || 0;
      if (state.oneShotSeq > before) {
        lastCheckStatus = m.status || "检测完成";
        renderPending(m.pending || [], lastCheckStatus);
        log(lastCheckStatus, "ok");
        return;
      }
    }
    lastCheckStatus = "检测超时 —— 网络可能不通，或者课程太多没跑完";
    renderPending([], lastCheckStatus);
    log(lastCheckStatus, "wa");
  } finally {
    btn.disabled = false;
    btn.textContent = "点击检测";
  }
});

// ---------------------------------------------------------------- 数字码签到

/**
 * 数字码签到栏。
 *
 * 流程：教室里有人看到大屏上的数字码 → 告诉用户 → 用户在 App 里输一次 →
 * 勾选的人一起签（每人一次独立请求，某人没这门课只影响他自己）。
 *
 * 这条考勤是从「检测」/监控里拿到的（type=1），所以这里只用它来显示"签哪一条"，
 * 数字码本身必须人工输入 —— 它是老师当场念出来的，接口里拿不到
 * （getDigitAttence 是学生接口，但只有**签到人本人**能拿到自己那条的信息；
 *   我们没有"全班数字码"这种接口）。
 */
function renderDigit(r) {
  const nowEl = $("#digit-now");
  const badge = $("#digit-badge");
  if (!nowEl) return;

  const items = (r.pending || []).filter((x) => x.type === "1");
  state.digitAttence = items.length ? items[0].id : "";
  state.digitCourse = items.length ? items[0].course : "";

  if (!items.length) {
    nowEl.textContent =
      "还没找到正在进行的数字码签到 —— 点右上角「检测」（或开着监控），检测到就能签了。";
    nowEl.style.color = "";
    if (badge) badge.textContent = "";
    return;
  }
  const signedAlready = items[0].signed === true;
  nowEl.textContent =
    `正在签到：${items[0].course}${items[0].title ? " · " + items[0].title : ""}` +
    (items.length > 1 ? `（共 ${items.length} 条，用第一条）` : "") +
    (signedAlready ? "（主成员已自动签到 ✓）" : "");
  nowEl.style.color = "var(--ok)";
  if (badge) badge.textContent = signedAlready ? "已签" : "已找到";

  // 换了考勤就重新读一次码（读不到就让用户手动输）
  if (state.digitCodeFor !== items[0].id) {
    state.digitCodeFor = items[0].id;
    const input = $("#digit-code");
    if (input) input.value = "";
    try {
      const c = JSON.parse(native.fetchDigitCode(items[0].id));
      if (c.ok && c.code) {
        if (input) input.value = c.code;
        log(`已自动读取数字码：${c.code}`, "ok");
      } else {
        log("没读到数字码 —— 手动输一下，或问教室里的人", "wa");
      }
    } catch {
      /* 读不到就让用户手输 */
    }
  }
}

/** 把一串结果渲染成"每人一行"（和扫码结果同一套样式）。 */function renderDigitResult(res) {
  const box = $("#digit-result");
  if (!box) return;
  box.innerHTML = "";
  for (const row of res.results || []) {
    const el = document.createElement("div");
    el.className = "res " + (row.ok ? "ok" : "bad");
    el.innerHTML =
      `<span class="t">${row.ok ? "✅" : "❌"}</span>` +
      `<span>${esc(row.label)}</span>` +
      `<span class="why">${esc(row.ok ? "签到成功" : row.message || "失败")}</span>`;
    box.appendChild(el);
  }
}

/** 「检测」：和 GPS 栏那个一样的单次检测，只是这里只关心 type=1。 */
$("#digit-detect").addEventListener("click", async () => {
  const btn = $("#digit-detect");
  if (btn.disabled) return;
  const before = state.oneShotSeq || 0;
  btn.disabled = true;
  btn.textContent = "检测中…";
  try {
    const r = JSON.parse(native.checkGpsNow());
    if (!r.ok) {
      log("检测没启动起来：" + (r.error || ""), "er");
      return;
    }
    for (let i = 0; i < 50; i++) {
      await sleep(700);
      let m;
      try {
        m = JSON.parse(native.getMonitor());
      } catch {
        continue;
      }
      state.oneShotSeq = m.oneShotSeq || 0;
      if (state.oneShotSeq > before) {
        renderDigit(m);
        renderPending(m.pending || [], m.status || "");
        log(m.status || "检测完成", "ok");
        return;
      }
    }
    log("检测超时 —— 网络可能不通", "wa");
  } finally {
    btn.disabled = false;
    btn.textContent = "检测";
  }
});

/** 「全部签到」：用刚才检测到的那条考勤 + 输入的数字码，给勾选的人一起提交。 */
$("#digit-sign").addEventListener("click", () => {
  const btn = $("#digit-sign");
  if (btn.disabled) return;
  const code = $("#digit-code").value.trim();
  const status = $("#digit-status");

  if (!state.digitAttence) {
    status.textContent = "先点右上角「检测」找到正在进行的数字码签到";
    log("还没找到数字码签到", "wa");
    return;
  }
  if (!code) {
    status.textContent = "数字码是空的 —— 填老师念的那个";
    log("数字码还没填", "wa");
    return;
  }
  if (state.keys.size === 0) {
    status.textContent = "上面一个人都没勾";
    log("没勾选任何人", "wa");
    return;
  }

  btn.disabled = true;
  btn.textContent = "提交中…";
  status.textContent = "";
  try {
    const keys = [...state.keys];
    const r = JSON.parse(native.signDigitAll(state.digitAttence, code, JSON.stringify(keys)));
    if (!r.ok && !r.okCount) {
      const first = (r.results || []).find((x) => !x.ok);
      status.textContent = `全部失败：${(first && first.message) || r.message || "未知原因"}`;
      log(`数字码签到失败：${(first && first.message) || r.message || ""}`, "er");
      renderDigitResult(r);
      return;
    }
    renderDigitResult(r);
    for (const row of r.results || []) {
      log(
        `数字码 ${row.label}：${row.ok ? "成功" : "失败（" + row.message + "）"}`,
        row.ok ? "ok" : "er",
      );
    }
    const allOk = r.okCount === r.total;
    // 没签上的人从勾选里去掉，方便只补签剩下的（和扫码那边的"重试换行"一个思路）
    if (r.failedKeys && r.failedKeys.length && !allOk) {
      for (const k of r.failedKeys) state.keys.delete(k);
      loadAccounts();
    }
    status.textContent = `数字码 ${r.okCount}/${r.total} 成功（码：${code}）`;
    log(`数字码签到 ${r.okCount}/${r.total} 成功`, allOk ? "ok" : "wa");
  } finally {
    btn.disabled = false;
    btn.textContent = "全部签到";
  }
});
// ---------------------------------------------------------------- 签到位置库

// ---------------------------------------------------------------- 三栏切换

const TABS = ["scan", "gps", "digit", "settings"];

/**
 * 切换底部三栏。
 *
 * 「要签的人」在扫码栏和 GPS 栏都要出现，而且勾选状态要互通 ——
 * 所以它**只有一个 DOM 元素**，切栏时只切换它的显示，不做任何状态同步。
 * 设置栏不需要它，就藏起来。
 */
function switchTab(name) {
  if (TABS.indexOf(name) < 0) name = "scan";
  for (const t of TABS) {
    const pane = $("#pane-" + t);
    if (pane) pane.classList.toggle("active", t === name);
  }
  const people = $("#pane-people");
  if (people) people.style.display = name === "settings" ? "none" : "";

  document.querySelectorAll("#tabbar .tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === name);
  });
  state.tab = name;
  try {
    localStorage.setItem("ktp.tab", name);
  } catch {
    /* 隐私模式下可能不让写，无所谓 */
  }
  if (name === "gps") loadLocations();
  window.scrollTo(0, 0);
}

document.querySelectorAll("#tabbar .tab").forEach((b) =>
  b.addEventListener("click", () => switchTab(b.dataset.tab)),
);

// ---------------------------------------------------------------- 签到位置库

/** 上次「读当前位置」拿到的结果（两套坐标都在里面） */
let lastFix = null;

/**
 * 画位置列表。
 *
 * 整行是 <label>，所以**点框内任意位置都能选中**（和成员列表一样的做法）。
 * 选中时把该位置的经纬度**回填到下面的输入框**，方便看清楚当前生效的是哪组坐标；
 * 但反过来改输入框**不会**动已存的位置 —— 要让改动生效得点「回填」。
 * 这样输入框就是个"草稿区"，不会误改数据。
 */
function loadLocations() {
  let r;
  try {
    r = JSON.parse(native.listLocations());
  } catch {
    return;
  }
  if (!r.ok) return;

  const box = $("#locations");
  box.innerHTML = "";
  const list = r.locations || [];
  if (list.length === 0) {
    box.innerHTML = `<div class="empty">还没有保存的位置 —— 在下面填一个，或者在教室里点「读当前位置」。</div>`;
  }
  for (const loc of list) {
    const on = loc.name === r.active;
    const el = document.createElement("label");
    el.className = "acc" + (on ? " checked" : "");
    el.innerHTML =
      `<input type="radio" name="loc" data-use="${esc(loc.name)}" ${on ? "checked" : ""} />` +
      `<span class="who"><span class="nm">${esc(loc.name)}</span>` +
      `<span class="sub2">${esc(loc.lat)}, ${esc(loc.lng)}</span></span>` +
      `<span class="ip">${on ? "生效中" : ""}</span>` +
      `<button class="x" data-del="${esc(loc.name)}" title="删除">×</button>`;
    box.appendChild(el);
  }

  const select = (name) => {
    native.useLocation(name);
    const loc = list.find((x) => x.name === name);
    if (loc) {
      // 选中即回填到草稿区 —— 但改输入框不会反向改位置
      $("#loc-lat").value = loc.lat;
      $("#loc-lng").value = loc.lng;
      $("#loc-name").value = "";
      $("#loc-name").placeholder = `备注名（新建用；「回填」不需要）`;
    }
    log(`签到位置已切换为「${name}」，并把它的坐标填到了下面`, "ok");
    loadLocations();
  };

  box.querySelectorAll("input[data-use]").forEach((rb) =>
    rb.addEventListener("change", () => select(rb.dataset.use)),
  );
  // 整行可点：<label> 会自动勾选里面的 radio 并触发 change，这里不用额外处理。
  // 但 × 在 label 里，要阻止它顺带触发选中。
  box.querySelectorAll("button[data-del]").forEach((b) =>
    b.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!(await askConfirm(`删除位置「${b.dataset.del}」？`, { okText: "删除" }))) return;
      native.removeLocation(b.dataset.del);
      log(`已删除位置「${b.dataset.del}」`, "wa");
      loadLocations();
    }),
  );

  const badge = $("#loc-badge");
  const active = list.find((x) => x.name === r.active);
  if (active) {
    badge.textContent = active.name;
    badge.style.color = "var(--ok)";
  } else {
    badge.textContent = list.length ? "未选" : "";
    badge.style.color = "var(--warn)";
  }
}

/** 新建：用「备注名 + 下面的经纬度」建一个新位置。 */
$("#loc-new").addEventListener("click", () => {
  const name = $("#loc-name").value.trim();
  const lat = $("#loc-lat").value.trim();
  const lng = $("#loc-lng").value.trim();
  if (!name) return log("「新建」要先填个备注名（比如「二教305」）", "wa");
  if (!lat || !lng) return log("经纬度都要填", "wa");
  const r = JSON.parse(native.addLocation(name, lat, lng));
  if (!r.ok) return log(`新建失败：${r.error}`, "er");
  log(`已新建位置「${name}」并设为生效（${lat}, ${lng}）`, "ok");
  $("#loc-name").value = "";
  loadLocations();
});

/** 回填：把下面的经纬度写回**当前选中**的那个位置（名字不变）。 */
$("#loc-fill").addEventListener("click", () => {
  const active = currentActiveName();
  if (!active) return log("先在上面选一个位置，再点「回填」", "wa");
  const lat = $("#loc-lat").value.trim();
  const lng = $("#loc-lng").value.trim();
  if (!lat || !lng) return log("经纬度都要填", "wa");
  const r = JSON.parse(native.refillLocation(active, lat, lng));
  if (!r.ok) return log(`回填失败：${r.error}`, "er");
  log(`已把「${active}」的坐标改成 ${lat}, ${lng}`, "ok");
  loadLocations();
});

function currentActiveName() {
  const checked = document.querySelector("#locations input[data-use]:checked");
  return checked ? checked.dataset.use : "";
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 读当前位置。
 *
 * 真机上「读出来的位置偏了几百米」，两个原因都要处理：
 *   1. 系统的 getLastKnownLocation **可能来自模拟定位**（影梭之类设的假点）
 *      —— 现在会检测并明确警告（但用户实测没开影梭也偏，所以还有下面这条）
 *   2. **坐标系不一致**：手机给的是 WGS-84，而高德/腾讯地图（课堂派几乎肯定用它）
 *      用的是 GCJ-02「火星坐标」，国内两者差 300~600 米 —— 量级正好对得上。
 *      所以这里**两套都算出来**，让用户对着高德自己判断用哪个。
 */
$("#loc-here").addEventListener("click", async () => {
  const btn = $("#loc-here");
  const hint = $("#loc-hint");
  lastFix = null;

  const s = JSON.parse(native.startLocating());
  if (!s.ok) {
    hint.textContent = s.error || "定位没启动起来";
    return;
  }
  hint.textContent = s.gpsOn
    ? `定位中…（${s.providers || "无可用 provider"}）`
    : "⚠️ 手机的定位（GPS）是关着的，只能靠基站/WiFi 估算，误差可能几百米 —— 建议先打开定位";
  btn.disabled = true;
  btn.textContent = "定位中…";

  let best = null;
  for (let i = 0; i < 14; i++) {
    await sleep(1200);
    const r = JSON.parse(native.readCurrentLocation());
    if (!r.ok) {
      hint.textContent = `定位中… 已等 ${Math.round((i + 1) * 1.2)} 秒`;
      continue;
    }
    best = r;
    const bits = [r.accuracy >= 0 ? `精度 ±${r.accuracy} 米` : "精度未知", r.provider];
    if (r.cached) bits.push("系统缓存");
    hint.textContent = `已获得：${bits.join(" · ")}${r.mock ? "　⚠️ 来自模拟定位！" : ""}`;
    if (!r.mock && r.accuracy >= 0 && r.accuracy <= 30) break;
  }
  native.stopLocatingNow();
  btn.disabled = false;
  btn.textContent = "读当前位置";

  if (!best) {
    hint.textContent = "拿不到定位结果 —— 到窗边或室外再试一次，或直接照抄高德的坐标";
    return;
  }
  lastFix = best;
  applyFix(); // 用设置里选定的定位方式填
});

/**
 * 把 lastFix 填进输入框，并刷新说明文字。
 *
 * 用哪套坐标由**当前设置**（state.coordMode）决定，不是"读取那一刻"的方式 ——
 * 否则在设置里换了定位方式再重填，还会按旧方式填（这个 bug 就是交互验证抓出来的：
 * 之前优先用 lastFix.coordMode，改回高德后输入框纹丝不动）。
 *
 * lastFix 里两套坐标都有，所以这里能直接换，不用重新定位。
 */
function applyFix() {
  if (!lastFix) return;
  const hint = $("#loc-hint");
  const isGcj = (state.coordMode || "gcj") === "gcj";
  const haveBoth = lastFix.latGcj !== undefined && lastFix.latGcj !== "";

  if (haveBoth) {
    $("#loc-lat").value = isGcj ? lastFix.latGcj : lastFix.lat;
    $("#loc-lng").value = isGcj ? lastFix.lngGcj : lastFix.lng;
  } else {
    // 兜底：老版本的结果里可能只有原生挑好的那组
    $("#loc-lat").value = lastFix.latPick || lastFix.lat;
    $("#loc-lng").value = lastFix.lngPick || lastFix.lng;
  }

  const lines = [];
  lines.push(`手机读到（WGS-84 GPS）：${lastFix.lat}, ${lastFix.lng}`);
  lines.push(`换算成高德坐标（GCJ-02）：${lastFix.latGcj}, ${lastFix.lngGcj}`);
  lines.push(`两者相差 ${lastFix.offsetMeters} 米`);
  lines.push("");
  lines.push(
    `按设置里的定位方式，填的是【${isGcj ? "高德坐标 GCJ-02" : "本机 GPS 坐标 WGS-84"}】。\n` +
      `要换另一套，去「设置 → 定位方式」改，再点一次「读当前位置」。`,
  );
  if (lastFix.mock) {
    lines.push("");
    lines.push("⚠️ 这次读到的位置来自模拟定位（影梭之类），不是真实位置。");
  } else if (lastFix.accuracy > 50) {
    lines.push("");
    lines.push(`⚠️ 精度一般（±${lastFix.accuracy} 米），到窗边/室外再点一次会更准。`);
  }
  hint.textContent = lines.join("\n");
}


$("#primary").addEventListener("change", (e) => {
  native.setPrimary(e.target.value);
  const name = e.target.selectedOptions[0]?.textContent ?? "";
  log(e.target.value ? `主成员已设为「${name}」` : "已取消主成员", "ok");
  loadMonitor();
});

$("#poll").addEventListener("change", (e) => {
  const sec = Number(e.target.value);
  native.setPollSeconds(sec);
  log(`检查频率已改为 ${sec} 秒`, "ok");
  loadMonitor();
});

// 最早自动签出时间（HH:mm；清空 = 卡在签退窗口关闭前自动签）
$("#checkout-earliest").addEventListener("change", (e) => {
  const v = e.target.value || "";
  try {
    const r = JSON.parse(native.setEarliestCheckout(v));
    if (!r.ok) {
      log(`设置最早签出时间失败：${r.error || ""}`, "er");
      return;
    }
    log(v ? `最早自动签出时间已设为 ${v}` : "已取消最早签出时间（卡点签出）", "ok");
  } catch {
    log("设置最早签出时间失败", "er");
  }
});

$("#mon-notif").addEventListener("click", () => {
  const r = JSON.parse(native.requestNotificationPermission());
  if (!r.ok) {
    log(`申请通知权限失败：${r.error}`, "er");
  } else if (r.granted) {
    log("通知权限已经有了", "ok");
  } else if (r.fallback) {
    log("系统不再弹授权框了 —— 已打开本应用的通知设置，手动打开「允许通知」", "wa");
  } else {
    log("已弹出通知权限请求，点「允许」", "ok");
  }
  loadMonitor();
});
$("#mon-whitelist").addEventListener("click", () => {
  const r = JSON.parse(native.requestIgnoreBattery());
  if (!r.ok) {
    log(`打开电池优化设置失败：${r.error}`, "er");
  } else if (r.fallback) {
    log("已打开系统的电池优化列表 —— 找到「课堂派签到」，选「不限制 / 允许后台运行」", "ok");
  } else {
    log("已弹出系统的电池优化确认框，点「允许」即可", "ok");
  }
  loadMonitor();
});
$("#mon-start").addEventListener("click", () => {
  const r = JSON.parse(native.startMonitor());
  if (r.ok) {
    log("已开启签到监控（前台服务，会有一条常驻通知）", "ok");
  } else {
    log(`开启失败：${r.error}`, "er");
  }
  setTimeout(loadMonitor, 600);
});

$("#mon-stop").addEventListener("click", () => {
  native.stopMonitor();
  log("已停止签到监控", "wa");
  setTimeout(loadMonitor, 600);
});

// 监控状态定时刷新（服务是独立进程外的东西，页面只能轮询）
setInterval(() => {
  if (!document.hidden) loadMonitor();
}, 3000);

// ---------------------------------------------------------------- IP 策略

function ipLabel(a) {
  if (state.ipMode === "real") return "真实 IP";
  if (state.ipMode === "same") return state.sharedIp || "(待生成)";
  return a.ip || "(待生成)";
}

function loadSettings() {
  if (!native) return;
  try {
    const s = JSON.parse(native.getSettings());
    state.ipMode = s.mode || "perAccount";
    state.sharedIp = s.sharedIp || "";
    state.coordMode = s.coordMode || "gcj";
  } catch {
    state.ipMode = "perAccount";
    state.coordMode = "gcj";
  }
  const sel = $("#ipmode");
  if (sel) sel.value = state.ipMode;
  const hint = $("#iphint");
  if (hint) {
    hint.textContent =
      state.ipMode === "real"
        ? "不发送 X-Forwarded-For，课堂派会记录你手机真实的出口 IP。"
        : state.ipMode === "same"
          ? `所有账号都报同一个 IP：${state.sharedIp}`
          : "每个账号一个固定假 IP（首次分配后不再变，像各自的住处）。";
  }

  const cm = $("#coordmode");
  if (cm) cm.value = state.coordMode;
  const ch = $("#coord-hint");
  if (ch) {
    ch.textContent =
      state.coordMode === "wgs"
        ? "读当前位置时填「手机 GPS 原始坐标（WGS-84）」。\n如果签到位置总往一个方向偏几百米，多半该换成高德坐标。"
        : "读当前位置时填「高德坐标（GCJ-02）」。\n判断方法：在高德里看你现在的位置，和读出来的坐标对得上，就是这套对。";
  }
  const cb = $("#coord-badge");
  if (cb) cb.textContent = state.coordMode === "wgs" ? "GPS" : "高德";
  syncPickFields();
}

$("#coordmode").addEventListener("change", (e) => {
  native.setCoordMode(e.target.value);
  state.coordMode = e.target.value;
  loadSettings();
  // 已经读过位置的话，立刻按新方式重新填一次，省得再跑一遍定位
  if (lastFix) applyFix();
  log(`定位方式已改为「${e.target.value === "wgs" ? "本机 GPS（WGS-84）" : "高德（GCJ-02）"}」`, "ok");
});

// ---------------------------------------------------------------- 解析票据

function parseTicket(text) {
  if (!text) return null;
  const t = String(text).trim();

  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t);
      const g = (...names) => {
        for (const n of names) {
          for (const k of Object.keys(o)) if (k.toLowerCase() === n) return o[k];
        }
        return null;
      };
      const tid = g("ticketid");
      const expire = g("expire");
      const sign = g("sign");
      if (tid && expire && sign) {
        return { ticketid: String(tid), expire: String(expire), sign: String(sign) };
      }
    } catch {
      /* 继续按 URL 解析 */
    }
  }
  const pick = (name) => {
    const m = t.match(new RegExp(name + "=([^&\\s\"']+)", "i"));
    return m ? m[1] : null;
  };
  const ticketid = pick("ticketid");
  const expire = pick("expire");
  const sign = pick("sign");
  return ticketid && expire && sign ? { ticketid, expire, sign } : null;
}

function fmtTime(epochSeconds) {
  return new Date(Number(epochSeconds) * 1000).toLocaleTimeString("zh-CN", { hour12: false });
}

// ---------------------------------------------------------------- 结果渲染

function render(headline, results, note) {
  const box = $("#result");
  let html = headline ? `<div class="dim small" style="margin:8px 0">${esc(headline)}</div>` : "";
  for (const r of results || []) {
    html +=
      `<div class="res ${r.ok ? "ok" : "bad"}"><span class="t">${r.ok ? "✅" : "❌"}</span>` +
      `<span>${esc(r.label || r.key)}</span>` +
      `<span class="why">${esc(r.ok ? "签到成功" : r.message || "失败")}${
        r.ip ? "<br>IP " + esc(r.ip) : ""
      }</span></div>`;
  }
  if (note) {
    html += `<div class="res bad"><span class="t">!</span><span class="why">${esc(note)}</span></div>`;
  }
  box.innerHTML = html;
}

// ---------------------------------------------------------------- 扫码流程

function setScanning(on) {
  state.scanning = on;
  const btn = $("#scan");
  btn.disabled = on;
  btn.textContent = on ? "等待扫码 …" : "扫一扫签到";
}

function startScan() {
  if (!native) return log("原生 bridge 不可用（是不是用浏览器打开的？）", "er");
  if (state.keys.size === 0) return log("请至少勾选一个账号", "wa");
  setScanning(true);
  $("#result").innerHTML = `<div class="dim small" style="margin:8px 0">正在打开相机 …</div>`;
  native.startScan();
}

/** 扫码成功后，把票据提交给所有勾选的账号。 */
function handleScannedText(text) {
  const ticket = parseTicket(text);
  if (!ticket) {
    render("扫到的不是签到码", [], String(text).slice(0, 120));
    log("扫到内容但不是课堂派签到码", "wa");
    return;
  }

  const left = Number(ticket.expire) - Date.now() / 1000;
  if (left < -2) {
    render(`票据 ${fmtTime(ticket.expire)} 失效（已过期 ${Math.abs(left).toFixed(0)} 秒）`, [], "重新扫一张新的二维码");
    log(`票据已过期 ${Math.abs(left).toFixed(0)} 秒`, "er");
    return;
  }

  const keys = [...state.keys];
  const raw = native.submitQr(JSON.stringify(keys), ticket.ticketid, ticket.expire, ticket.sign);
  const out = JSON.parse(raw);
  const results = out.results || [];
  render(
    `${fmtTime(ticket.expire)} 失效 · 剩余 ${left.toFixed(0)} 秒 · 成功 ${out.okCount}/${results.length}`,
    results,
  );
  log(`扫码提交：成功 ${out.okCount}/${results.length}`, out.okCount > 0 ? "ok" : "er");
  for (const r of results) if (!r.ok) log(`　${r.label} 失败：${r.message}`, "wa");
}

// 由原生侧回调（MainActivity.callJs）
window.onScanResult = function (text, source) {
  setScanning(false);
  // 记下是哪个检测器认出来的 —— 排查「小二维码扫不上」时这是最关键的一条信息
  if (source) log(`识别方式：${source}`, "d");
  try {
    handleScannedText(text);
  } catch (err) {
    render("出错", [], String(err && err.message ? err.message : err));
    log(`出错：${err}`, "er");
  }
};

window.onScanCancelled = function () {
  setScanning(false);
  $("#result").innerHTML = `<div class="dim small" style="margin:8px 0">已取消扫码</div>`;
};

window.onScanError = function (message) {
  setScanning(false);
  render("打不开相机", [], message);
  log(`扫码失败：${message}`, "er");
};

// ---------------------------------------------------------------- 事件

$("#scan").addEventListener("click", startScan);

$("#ipmode").addEventListener("change", (e) => {
  native.setIpMode(e.target.value);
  loadSettings();
  loadAccounts();
  log(`IP 策略已改为「${e.target.selectedOptions[0].textContent}」`, "ok");
});

$("#reroll").addEventListener("click", () => {
  native.rerollIps();
  loadSettings();
  loadAccounts();
  log("已重新随机所有账号的 IP", "ok");
});

$("#all").addEventListener("change", (e) => {
  setAll(e.target.checked);
});

$("#add").addEventListener("click", () => {
  if (!native) return log("原生 bridge 不可用", "er");
  const key = $("#k").value.trim();
  const email = $("#e").value.trim();
  const password = $("#p").value;
  if (!key || !email || !password) return log("备注名 / 手机号 / 密码都要填", "wa");
  $("#addhint").textContent = "正在登录验证 …";
  try {
    const out = JSON.parse(native.addAccount(key, email, password));
    if (out.ok) {
      $("#addhint").textContent = `已添加：${out.name}（${out.school || "—"}）`;
      $("#k").value = $("#e").value = $("#p").value = "";
      loadAccounts();
      log(`已添加账号 ${key} -> ${out.name}`, "ok");
    } else {
      $("#addhint").textContent = `添加失败：${out.error}`;
      log(`添加失败：${out.error}`, "er");
    }
  } catch (err) {
    $("#addhint").textContent = `添加失败：${err}`;
  }
});

// ---------------------------------------------------------------- 成员迁移

/**
 * 「要导出哪些人」的选中集合。
 *
 * 默认**一个都不选** —— 导出谁必须是明确点过的，不能一打开就顺手把全班导出去。
 */
const exportPick = new Set();

/** 画「要导出哪些人」那一排小框（一行三个）。 */
function renderExportPick() {
  const box = $("#exp-pick");
  if (!box) return;
  box.innerHTML = "";
  if (state.accounts.length === 0) {
    box.innerHTML = `<div class="empty">还没有成员</div>`;
    syncPickHint();
    return;
  }
  for (const a of state.accounts) {
    const on = exportPick.has(a.key);
    const el = document.createElement("label");
    el.className = "pick" + (on ? " on" : "");
    // 显示**备注名**（key，你自己起的那个），不是课堂派上的真实姓名（name）。
    // 真实姓名往往带一长串班级前缀，一行三个框放不下，会被截成一样的开头，根本认不出谁是谁。
    el.innerHTML =
      `<input type="checkbox" data-e="${esc(a.key)}" ${on ? "checked" : ""} />` +
      `<span class="nm2" title="${esc(a.name || "")}">${esc(a.key || a.name)}</span>`;
    box.appendChild(el);
  }
  box.querySelectorAll("input[data-e]").forEach((cb) =>
    cb.addEventListener("change", () => {
      if (cb.checked) exportPick.add(cb.dataset.e);
      else exportPick.delete(cb.dataset.e);
      cb.closest(".pick").classList.toggle("on", cb.checked);
      syncPickHint();
    }),
  );
  syncPickHint();
}

function syncPickHint() {
  const el = $("#exp-pick-hint");
  if (!el) return;
  const n = exportPick.size;
  const total = state.accounts.length;
  el.textContent = n
    ? `已选 ${n} / ${total} 人`
    : `还没选人（共 ${total} 个）—— 点上面的框，或点「全选」`;
}

$("#exp-all").addEventListener("click", () => {
  for (const a of state.accounts) exportPick.add(a.key);
  renderExportPick();
});

$("#exp-none").addEventListener("click", () => {
  exportPick.clear();
  renderExportPick();
});

function setMigrateHint(text) {
  const el = $("#migrate-hint");
  if (el) el.textContent = text;
}

/** 生成导出串（不复制）。分享前也会用到。只导出选中的那些人。 */
function buildExport() {
  const withSecrets = $("#exp-secrets").checked;
  const keys = [...exportPick];
  if (keys.length === 0) {
    const msg = "还没选要导出谁 —— 先在上面点选，或点「全选」";
    setMigrateHint(msg);
    log(msg, "wa");
    return null;
  }
  const r = JSON.parse(native.exportAccounts(withSecrets, JSON.stringify(keys)));
  if (!r.ok) {
    log(`导出失败：${r.error}`, "er");
    setMigrateHint(`导出失败：${r.error}`);
    return null;
  }
  $("#exp-out").value = r.payload;
  return r;
}

function doExportCopy() {
  const r = buildExport();
  if (!r) return;
  const c = JSON.parse(native.copyToClipboard(r.payload));
  if (c.ok) {
    setMigrateHint(
      `已导出 ${r.count} 个成员并复制到剪贴板${r.withSecrets ? "（含密码，别外传）" : "（不含密码）"}`,
    );
    log(`已导出 ${r.count} 个成员到剪贴板`, "ok");
  } else {
    setMigrateHint(`已生成但复制失败：${c.error} —— 可以长按下面文本框手动复制`);
    log(`复制到剪贴板失败：${c.error}`, "wa");
  }
}

function doExportShare() {
  const r = buildExport();
  if (!r) return;
  const s = JSON.parse(native.shareText(r.payload));
  if (s.ok) {
    setMigrateHint(`已调起分享（${r.count} 个成员）`);
    log(`已调起系统分享`, "ok");
  } else {
    setMigrateHint(`分享失败：${s.error}`);
  }
}

function doImport(payload, from) {
  if (!payload || !payload.trim()) {
    log("没有可导入的内容", "wa");
    setMigrateHint("没有可导入的内容");
    return;
  }
  const replace = $("#imp-replace").checked;
  const r = JSON.parse(native.importAccounts(payload, replace));
  if (!r.ok) {
    log(`导入失败：${r.error}`, "er");
    setMigrateHint(`导入失败：${r.error}`);
    return;
  }
  setMigrateHint(
    `从${from}导入完成：新增 ${r.added}、更新 ${r.updated}，当前共 ${r.total} 个成员` +
      (r.withSecrets ? "" : "（这份数据不含密码，需要重新填）"),
  );
  log(`导入完成：新增 ${r.added}、更新 ${r.updated}，共 ${r.total}`, "ok");
  // 导入后让新成员默认全选
  state.selectionReady = false;
  state.keys.clear();
  loadSettings();
  loadAccounts();
}

function doImportClipboard() {
  const c = JSON.parse(native.readClipboard());
  if (!c.ok) {
    log(`读剪贴板失败：${c.error}`, "er");
    setMigrateHint(`读剪贴板失败：${c.error}`);
    return;
  }
  if (!c.text || !c.text.trim()) {
    log("剪贴板是空的", "wa");
    setMigrateHint("剪贴板是空的 —— 先在上面「导出并复制」，或先在旧手机上复制好");
    return;
  }
  doImport(c.text, "剪贴板");
}

$("#exp-copy").addEventListener("click", doExportCopy);
$("#exp-share").addEventListener("click", doExportShare);
$("#imp-clip").addEventListener("click", doImportClipboard);
$("#imp-text").addEventListener("click", () => doImport($("#exp-out").value, "文本框"));

// ---------------------------------------------------------------- 启动

/**
 * 密码框能不能"粘贴"的处理。
 *
 * 页面里密码框用的是 type="text" + CSS 的 -webkit-text-security: disc（涂成圆点）。
 * 为什么不用 type="password"：国产 ROM 见到它就会调起「安全键盘」，
 * 那个键盘通常没有粘贴 —— 用户没法把密码粘进去。
 *
 * 万一某个 WebView 不支持 -webkit-text-security，就退回真正的 password 框：
 * 宁可牺牲粘贴，也不能让密码明文显示在屏幕上。
 */
function guardPasswordMask() {
  const p = $("#p");
  if (!p) return;
  const probe = document.createElement("input");
  probe.style.webkitTextSecurity = "disc";
  if (!probe.style.webkitTextSecurity) {
    p.type = "password";
    p.placeholder = "密码";
    p.classList.remove("pw");
    log("这个系统的 WebView 不支持密码圆点遮罩，已退回普通密码框（可能无法粘贴）", "wa");
  }
}

/**
 * 设置页最底部那行版本号。
 *
 * 为什么要有它：朋友们装的是不同版本，界面上不显示的话根本对不上号 ——
 * "我这里是这样的啊" / "我这儿没这个按钮" 这类对话全靠它。
 */
function renderVersion() {
  const el = $("#app-version");
  if (!el) return;
  let v;
  try {
    v = JSON.parse(native.getVersion());
  } catch {
    return;
  }
  if (!v.ok) {
    el.textContent = "当前版本号：未知";
    return;
  }
  el.textContent = `当前版本号：${v.versionName}`;
}

/**
 * 设置页底部「获取最新版」那个网址：点了用系统浏览器打开。
 *
 * 用桥接 openUrl 而不是 <a href> —— WebView 里点普通链接会让 WebView 自己跳走，
 * 界面就没了（我们没写 shouldOverrideUrlLoading 去拦）。
 * 网址文本直接从 DOM 读，避免和 HTML 里那份写重。
 */
function bindRepoLink() {
  const el = $("#app-repo-url");
  if (!el) return;
  const open = () => {
    const url = (el.textContent || "").trim();
    if (!url) return;
    try {
      const r = JSON.parse(native.openUrl(url));
      if (!r.ok) log(`打开链接失败：${r.error || ""}`, "wa");
    } catch {
      // 老版本没有这个桥接：至少把链接复制出去
      try {
        native.copyToClipboard(url);
      } catch {
        /* ignore */
      }
      log("这个版本还不能直接打开链接，网址已复制", "wa");
    }
  };
  el.addEventListener("click", open);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  });
}

(function main() {
  $("#env").textContent = native ? "原生扫码 · 原生网络" : "bridge 不可用";
  if (!native) {
    log("没有检测到 Android bridge —— 这个页面必须在 App 里打开。", "er");
    return;
  }

  // 恢复上次停留的那一栏
  let tab = "scan";
  try {
    const saved = localStorage.getItem("ktp.tab");
    // 恢复上次那一栏，但**不恢复「设置」** —— 一打开就落在设置页，
    // 加上某个版本遮罩的 bug，看着就像"卡住了"（用户报过）。设置页随时点得进去。
    if (saved && saved !== "settings" && TABS.indexOf(saved) >= 0) tab = saved;
  } catch {
    /* ignore */
  }
  switchTab(tab);

  guardPasswordMask();
  renderVersion();
  bindRepoLink();
  loadSettings();
  loadAccounts();
  loadMonitor();
  if (state.accounts.length === 0) {
    $("#addbox").open = true;
    switchTab("settings"); // 一个账号都没有时直接把设置栏打开，省得用户找
  }
  log("就绪。点「扫一扫签到」对准二维码即可。");
})();
