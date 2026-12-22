/**
 * 探测「签到签出」（type=4）考勤：怎么建、学生侧返回哪些字段、怎么签入/签出。
 *
 * 已知（教师的网页包 captures/web/app.*.js 里）：
 *   /AttenceApi/addCheckinAttence { courseid, title, duration, checkouttime }
 * 界面文案里有「考勤时长」「分钟后考勤自动结束」「下次考勤时间」「到时自动通知考勤」。
 *
 * 只在**自己的测试课程**里操作（课程名片段从命令行传），结束一律删干净。
 *
 * 用法: node tools/exp-inout.ts <课程名片段> [模式]
 */
import { KtpClient } from "../src/client.ts";
import { loadConfig, resolveAccount, setCachedToken } from "../src/config.ts";

const config = loadConfig();

async function makeClient(label: string): Promise<KtpClient> {
  const account = resolveAccount(label);
  const client = new KtpClient({ label, fakeIpPrefixes: config.fakeIpPrefixes });
  setCachedToken(label, await client.login(account.email, account.password));
  return client;
}

const teacher = await makeClient("teacher");
const stu = await makeClient("stu");

async function findCourse(fragment: string): Promise<string> {
  const res = await teacher.call("/CourseApi/semesterCourseList", {});
  const data = res.json?.data;
  const list: any[] = Array.isArray(data) ? data : (data?.lists ?? []);
  const flat: any[] = [];
  for (const it of list) {
    if (Array.isArray(it?.lists)) flat.push(...it.lists);
    else flat.push(it);
  }
  if (!fragment) {
    console.log("用法: node tools/exp-inout.ts <课程名片段> [mode]");
    for (const c of flat.slice(0, 20)) console.log("  -", c.coursename ?? c.name);
    process.exit(1);
  }
  const hit = flat.find((c) => String(c.coursename ?? c.name ?? "").includes(fragment));
  if (!hit) {
    console.log(`没找到名字里含「${fragment}」的课程`);
    process.exit(1);
  }
  return String(hit.id ?? hit.courseid);
}

const courseid = await findCourse(process.argv[2] ?? "");
const mode = process.argv[3] ?? "try";
console.log("测试课程 id =", courseid, " 模式 =", mode);
process.on("unhandledRejection", (e) => console.error("UNHANDLED:", e));
process.on("uncaughtException", (e) => console.error("UNCAUGHT:", e));

const now = Math.floor(Date.now() / 1000);

/** 建一个考勤，返回 id；失败返回 null 并打印原因 */
async function create(label: string, duration: any, checkouttime: any): Promise<string | null> {
  const res = await teacher.call("/AttenceApi/addCheckinAttence", {
    courseid,
    title: `签入签出实验-${label}(自动删)`.slice(0, 30),
    duration,
    checkouttime,
  });
  const id =
    res.json?.data?.data?.id ??
    res.json?.data?.attenceid ??
    res.json?.data?.attence?.id ??
    null;
  console.log(`\n[${label}] duration=${JSON.stringify(duration)} checkouttime=${JSON.stringify(checkouttime)}`);
  console.log("  ->", JSON.stringify(res.json).slice(0, 420));
  return id ? String(id) : null;
}

async function dumpOngoing(tag: string) {
  console.log(`  [${tag}] 调 getNotFinishAttenceStudent ...`);
  let nf: any;
  try {
    nf = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
  } catch (e) {
    console.error("  stu.call 抛异常:", e);
    return [];
  }
  console.log(`  [${tag}] 返回 status=${nf.status}`);
  const raw = nf.json;
  const lists = raw?.data?.lists ?? raw?.data ?? [];
  console.log(`  [${tag}] 学生 getNotFinishAttenceStudent: ${JSON.stringify(raw).slice(0, 300)}`);
  const arr: any[] = Array.isArray(lists) ? lists : [];
  for (const x of arr) {
    if (String(x.type) === "4") {
      console.log("  >>> type=4 条目:", JSON.stringify(x).slice(0, 700));
    }
  }
  return arr;
}

async function cleanup(id: string | null) {
  if (!id) return;
  const over = await teacher.call("/AttenceApi/overAttence", { id });
  const del = await teacher.call("/AttenceApi/delAttence", { attenceid: id });
  console.log(`  清理 ${id}: over=${over.json?.status} del=${del.json?.status}`);
}

if (mode === "try") {
  // 1) 最可能的：duration=分钟数，checkouttime=unix 秒（在 duration 之后）
  const a = await create("A", 1, now + 120);
  try {
    if (a) {
      await dumpOngoing("A");
      console.log("  用学生的 getAttenceList 看？ 先不");
    }
  } finally {
    await cleanup(a);
  }
}

if (mode === "shapes") {
  const cases: Array<[string, any, any]> = [
    ["B1", "1", String(now + 120)],
    ["B2", 1, "00:02"],
    ["B3", "1", 2],
    ["B4", 30, now + 1800],
  ];
  for (const [l, d, c] of cases) {
    const id = await create(l, d, c);
    try {
      if (id) {
        const nf = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
        const lists = nf.json?.data?.lists ?? [];
        const hit = lists.find((x: any) => String(x.id) === id);
        console.log(`  [${l}] 学生侧可见: ${hit ? "✅" : "❌"}  ` + (hit ? JSON.stringify(hit).slice(0, 600) : ""));
      }
    } finally {
      await cleanup(id);
    }
  }
}

if (mode === "clean") {
  // 清掉之前没删成的实验考勤（学生的未完成列表里，标题带「签入签出实验」的 type=4）
  const nf = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
  const arr: any[] = nf.json?.data?.lists ?? [];
  let n = 0;
  for (const x of arr) {
    if (String(x.type) === "4" && String(x.title ?? "").includes("签入签出实验")) {
      const over = await teacher.call("/AttenceApi/overAttence", { id: x.id });
      const del = await teacher.call("/AttenceApi/delAttence", { attenceid: x.id });
      console.log(`  清理 ${x.id} (${x.title}): over=${over.json?.status} del=${del.json?.status}`);
      n++;
    }
  }
  console.log(`共清理 ${n} 条`);
}

if (mode === "flow") {
  const now2 = Math.floor(Date.now() / 1000);
  const wait = Number(process.argv[4] ?? 90); // 签出时间设在多少秒后
  const id = await create("flow", 3, now2 + wait);
  if (!id) process.exit(1);
  try {
    await dumpOngoing("创建后");
    console.log("\n--- 学生提交签入（checkin {id}）---");
    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ->", JSON.stringify(r1.json).slice(0, 420));

    console.log("\n--- 立刻再提交一次（看是不是签出/报错）---");
    const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ->", JSON.stringify(r2.json).slice(0, 420));

    // 学生侧看到的状态
    const nf2 = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
    const hit2 = (nf2.json?.data?.lists ?? []).find((x: any) => String(x.id) === id);
    console.log("  学生未完成列表里这条:", JSON.stringify(hit2).slice(0, 400));

    // 老师侧看结果
    for (const [label, p, body] of [
      ["getCheckInResult", "/AttenceApi/getCheckInResult", { id }],
      ["getAttenceStudent", "/AttenceApi/getAttenceStudent", { attenceid: id }],
      ["getAttenceList", "/AttenceApi/getAttenceList", { courseid }],
    ] as const) {
      const rr = await teacher.call(p, body);
      console.log(`  老师 ${label}: ${JSON.stringify(rr.json).slice(0, 500)}`);
    }

    const left = Math.max(0, now2 + wait - Math.floor(Date.now() / 1000));
    console.log(`\n等 ${left} 秒到签出时间...`);
    await new Promise((r) => setTimeout(r, (left + 3) * 1000));

    console.log("--- 到点后再提交（应该变成签出）---");
    const r3 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ->", JSON.stringify(r3.json).slice(0, 420));
    const r4 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  再提交一次 ->", JSON.stringify(r4.json).slice(0, 300));

    const nf3 = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
    const hit3 = (nf3.json?.data?.lists ?? []).find((x: any) => String(x.id) === id);
    console.log("  签出后学生未完成列表里还有这条吗:", hit3 ? JSON.stringify(hit3).slice(0, 300) : "没有了");
  } finally {
    await cleanup(id);
  }
}

if (mode === "flow2") {
  // 更细：签入后都打出来；等到 checkouttime 之后再试各种提交方式
  const now2 = Math.floor(Date.now() / 1000);
  const wait = Number(process.argv[4] ?? 70);
  const id = await create("flow2", 3, now2 + wait);
  if (!id) process.exit(1);
  try {
    console.log("\n--- ① 学生签入 ---");
    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ->", JSON.stringify(r1.json));

    const nf = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
    const hit = (nf.json?.data?.lists ?? []).find((x: any) => String(x.id) === id);
    console.log("  签入后学生未完成列表里还有这条吗:", hit ? JSON.stringify(hit) : "没有了");

    for (const [label, client, p, body] of [
      ["老师 getCheckInResult", teacher, "/AttenceApi/getCheckInResult", { attenceid: id }],
      ["老师 getAttenceStudent", teacher, "/AttenceApi/getAttenceStudent", { attenceid: id }],
      ["老师 getAttenceList", teacher, "/AttenceV2Api/getAttenceList", { attenceid: id }],
      ["学生 getDigitSignInCheckin", stu, "/AttenceApi/getDigitSignInCheckin", { attenceid: id }],
    ] as Array<[string, any, string, any]>) {
      try {
        const rr = await client.call(p, body);
        console.log(`  ${label}: ${JSON.stringify(rr.json).slice(0, 700)}`);
      } catch (e) { console.log(`  ${label} 抛错: ${e}`); }
    }

    const left = Math.max(0, now2 + wait - Math.floor(Date.now() / 1000));
    console.log(`\n--- ② 等到签出时间（${left}s 后）---`);
    await new Promise((r) => setTimeout(r, (left + 3) * 1000));

    for (const [label, body] of [
      ["{id}", { id, code: "", unusual: "", clienttype: 1 }],
      ["{id, type:2}", { id, code: "", unusual: "", clienttype: 1, type: 2 }],
      ["{id, state:2}", { id, code: "", unusual: "", clienttype: 1, state: 2 }],
    ] as Array<[string, any]>) {
      // 用不同的学生账号？同一个学生只能签入一次，重复提交看报错
      const rr = await stu.call("/AttenceApi/checkin", body);
      console.log(`  到点后提交 ${label} -> ${JSON.stringify(rr.json).slice(0, 300)}`);
      if (rr.json?.data?.state === 1) break;
    }

    const nf2 = await stu.call("/AttenceApi/getNotFinishAttenceStudent", { courseid });
    const hit2 = (nf2.json?.data?.lists ?? []).find((x: any) => String(x.id) === id);
    console.log("  到点后学生未完成列表里还有这条吗:", hit2 ? JSON.stringify(hit2) : "没有了");
    const rr2 = await teacher.call("/AttenceApi/getCheckInResult", { attenceid: id });
    console.log("  到点后老师 getCheckInResult:", JSON.stringify(rr2.json).slice(0, 700));
  } finally {
    await cleanup(id);
  }
}

if (mode === "flow3") {
  // 关键：到点后再提交一次，老师端看到的是"签出"还是又一次"签入"？
  const now2 = Math.floor(Date.now() / 1000);
  const wait = Number(process.argv[4] ?? 40);
  const id = await create("flow3", 3, now2 + wait);
  if (!id) process.exit(1);
  const mood = async (tag: string) => {
    const rr = await teacher.call("/AttenceV2Api/getAttenceStudentLists", {
      attenceid: id,
      state: "",
      page: 1,
      name: "",
    });
    console.log(`  [${tag}] 老师 getAttenceStudentLists: ${JSON.stringify(rr.json).slice(0, 1200)}`);
  };
  try {
    console.log("\n--- 签入前 ---");
    await mood("前");
    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  签入 ->", JSON.stringify(r1.json).slice(0, 200));
    await mood("签入后");

    const left = Math.max(0, now2 + wait - Math.floor(Date.now() / 1000));
    console.log(`\n等到签出时间（${left}s）...`);
    await new Promise((r) => setTimeout(r, (left + 3) * 1000));

    console.log("  【到点了】先看老师端状态:");
    await mood("到点未提交");
    const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  到点后提交 ->", JSON.stringify(r2.json).slice(0, 300));
    await mood("提交后");
    const r3 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  再提交一次 ->", JSON.stringify(r3.json).slice(0, 300));
  } finally {
    await cleanup(id);
  }
}

if (mode === "flow4") {
  // 关键实验：duration 给大一点（60）保证签出窗口够宽；在 [checkouttime, overtime] 内提交
  const now2 = Math.floor(Date.now() / 1000);
  const wait = Number(process.argv[4] ?? 30);
  const id = await create("flow4", 60, now2 + wait);
  if (!id) process.exit(1);
  const students = async (tag: string) => {
    for (const st of ["", "0", "1", "all"]) {
      const rr = await teacher.call("/AttenceV2Api/getAttenceStudentLists", {
        attenceid: id, state: st, page: 1, name: "",
      });
      const d = rr.json?.data;
      if (d && Array.isArray(d.lists) && d.lists.length) {
        console.log(`  [${tag}] state=${JSON.stringify(st)} lists[0]: ${JSON.stringify(d.lists[0]).slice(0, 900)}`);
        return;
      }
    }
    console.log(`  [${tag}] lists 全空（attenceCount 另看）`);
  };
  try {
    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ① 签入 ->", JSON.stringify(r1.json).slice(0, 160));
    await students("签入后");

    const left = Math.max(0, now2 + wait - Math.floor(Date.now() / 1000));
    console.log(`  ...等 ${left} 秒到 checkouttime`);
    await new Promise((r) => setTimeout(r, (left + 2) * 1000));
    console.log("  【到点了】");
    const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ② 到点后提交 ->", JSON.stringify(r2.json).slice(0, 240));
    await students("签出后");
    const r3 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ③ 再提交一次 ->", JSON.stringify(r3.json).slice(0, 240));
  } finally {
    await cleanup(id);
  }
}

if (mode === "flow5") {
  const now2 = Math.floor(Date.now() / 1000);
  const wait = Number(process.argv[4] ?? 40);
  const dur = Number(process.argv[5] ?? 30);
  const id = await create("flow5", dur, now2 + wait);
  if (!id) process.exit(1);
  const raw = async (tag: string) => {
    const rr = await teacher.call("/AttenceV2Api/getAttenceStudentLists", {
      attenceid: id, state: "0", page: 1, name: "",
    });
    const d = rr.json?.data ?? {};
    console.log(`  [${tag}] keys=${Object.keys(d).join(",")} lists=${(d.lists ?? []).length} attenceCount=${d.attenceCount} total=${d.total} total_studentCount=${d.total_studentCount}`);
    if ((d.lists ?? []).length) {
      console.log(`     lists[0]=${JSON.stringify(d.lists[0]).slice(0, 900)}`);
    }
    // 再试试不同 state
    for (const st of ["1", "2", "3", "late", "early"]) {
      const r2 = await teacher.call("/AttenceV2Api/getAttenceStudentLists", { attenceid: id, state: st, page: 1, name: "" });
      const l2 = r2.json?.data?.lists ?? [];
      if (l2.length) { console.log(`     state=${st} -> ${l2.length} 条: ${JSON.stringify(l2[0]).slice(0, 600)}`); break; }
    }
  };
  try {
    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ① 签入 ->", r1.json?.data?.state, r1.json?.data?.info);
    await raw("签入后");

    const left = Math.max(0, now2 + wait - Math.floor(Date.now() / 1000));
    console.log(`  ...等 ${left} 秒`);
    await new Promise((r) => setTimeout(r, (left + 2) * 1000));
    const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ② 到点后提交 ->", r2.json?.data?.state, r2.json?.data?.info);
    await raw("签出后");
  } finally {
    await cleanup(id);
  }
}

if (mode === "flow6") {
  // 结束后再查名单（可能只有结束后 lists 才有数据）
  const now2 = Math.floor(Date.now() / 1000);
  const wait = Number(process.argv[4] ?? 40);
  const dur = Number(process.argv[5] ?? 30);
  const id = await create("flow6", dur, now2 + wait);
  if (!id) process.exit(1);
  try {
    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ① 签入 ->", r1.json?.data?.state, r1.json?.data?.info);
    const left = Math.max(0, now2 + wait - Math.floor(Date.now() / 1000));
    await new Promise((r) => setTimeout(r, (left + 2) * 1000));
    const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  ② 到点后提交 ->", r2.json?.data?.state, r2.json?.data?.info);

    // 看老师端：先强行结束再查名单
    const ov = await teacher.call("/AttenceApi/overAttence", { id });
    console.log("  overAttence ->", ov.json?.status, ov.json?.message);
    for (const st of ["", "0", "1", "2", "3", "4"]) {
      const rr = await teacher.call("/AttenceV2Api/getAttenceStudentLists", { attenceid: id, state: st, page: 1, name: "" });
      const l = rr.json?.data?.lists ?? [];
      console.log(`  state=${JSON.stringify(st)} lists=${l.length}` + (l.length ? " -> " + JSON.stringify(l[0]).slice(0, 900) : ""));
    }
    const sum = await teacher.call("/SummaryApi/attence", { courseid, page: 1, size: 5 });
    console.log("  SummaryApi/attence:", JSON.stringify(sum.json).slice(0, 900));
  } finally {
    await cleanup(id);
  }
}

if (mode === "probe") {
  // 学生侧能不能读到"签退什么时候关"（overtime/duration 等）？
  const now2 = Math.floor(Date.now() / 1000);
  const id = await create("probe", 30, now2 + 40);
  if (!id) process.exit(1);
  try {
    const probes: Array<[string, any, string, any]> = [
      ["stu getNotFinishAttenceStudent", stu, "/AttenceApi/getNotFinishAttenceStudent", { courseid }],
      ["stu getNotFinishAttence", stu, "/AttenceApi/getNotFinishAttence", { courseid }],
      ["stu getNotFinishAttenceList", stu, "/AttenceApi/getNotFinishAttenceList", { courseid }],
      ["stu getStudentNotFinishAttence", stu, "/AttenceApi/getStudentNotFinishAttence", { courseid }],
      ["stu getAllNotFinishAttence", stu, "/AttenceApi/getAllNotFinishAttence", { courseid }],
      ["stu getDigitAttence", stu, "/AttenceApi/getDigitAttence", { id }],
      ["stu attence {id}", stu, "/AttenceApi/attence", { id }],
      ["stu attence {attenceid}", stu, "/AttenceApi/attence", { attenceid: id }],
      ["stu getCheckInResult", stu, "/AttenceApi/getCheckInResult", { attenceid: id }],
      ["stu getAttenceList v2", stu, "/AttenceV2Api/getAttenceList", { attenceid: id }],
      ["stu getAttenceList v2 course", stu, "/AttenceV2Api/getAttenceList", { courseid }],
      ["stu getAttenceStudentLists", stu, "/AttenceV2Api/getAttenceStudentLists", { attenceid: id, state: "", page: 1, name: "" }],
      ["stu getDigitSignInCheckin", stu, "/AttenceApi/getDigitSignInCheckin", { attenceid: id }],
      ["stu SummaryApi/attence", stu, "/SummaryApi/attence", { courseid, page: 1, size: 3 }],
      ["teacher getNotFinishAttence (老师)", teacher, "/AttenceApi/getNotFinishAttence", { courseid }],
      ["teacher getNotFinishAttenceStudent", teacher, "/AttenceApi/getNotFinishAttenceStudent", { courseid }],
    ];
    for (const [label, client, p, body] of probes) {
      try {
        const rr = await client.call(p, body);
        const s = JSON.stringify(rr.json);
        const hit = s && s.includes(id);
        console.log(`  ${label.padEnd(36)} status=${rr.json?.status} ${rr.json?.message ?? ""} ${hit ? "【含本条】" : ""}`);
        if (hit) {
          // 把含这条的那段打出来
          const idx = s.indexOf(id);
          console.log("      " + s.slice(Math.max(0, idx - 120), idx + 500));
        } else if (rr.json?.status === 1) {
          console.log("      返回(无本条): " + s.slice(0, 240));
        }
      } catch (e) { console.log(`  ${label} 抛错: ${e}`); }
    }
  } finally {
    await cleanup(id);
  }
}

if (mode === "window") {
  // 验签退窗口到底关在哪：duration 是"每次考勤的持续时间"（秒）还是别的？
  //   case A: 窗口内（checkouttime + duration - 4）提交 -> 应该成功（证明窗口确实延伸到了 overtime 附近）
  //   case B: overtime 之后再提交 -> 应该 30315（证明窗口在 overtime 关）
  const which = process.argv[4] ?? "A";
  const now2 = Math.floor(Date.now() / 1000);
  const dur = 30;
  const id = await create("win" + which, dur, now2 + 40);
  if (!id) process.exit(1);
  try {
    // 读学生侧 getAttenceList 看 overtime
    const gl = await stu.call("/AttenceV2Api/getAttenceList", { courseid });
    const arr: any[] = gl.json?.data?.AttenceList?.list ?? [];
    const row = arr.find((x: any) => String(x.id) === id);
    console.log("  学生 getAttenceList 这条:", JSON.stringify(row).slice(0, 420));
    const ct = Number(row?.checkouttime ?? 0);
    const ot = Number(row?.overtime ?? 0);
    console.log(`  createtime=${row?.createtime} checkouttime=${ct} duration=${row?.duration} overtime=${ot}  overtime-checkouttime=${ot - ct}`);

    const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  签入 ->", r1.json?.data?.state, r1.json?.data?.info);

    const target = which === "A" ? (ot - 4) : (ot + 2);
    const wait = target - Math.floor(Date.now() / 1000);
    console.log(`  case ${which}: 等到 ${target}（${wait > 0 ? "约 " + wait + " 秒后" : "已经过了"}）提交签出...`);
    if (wait > 0) await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
    const nowS = Math.floor(Date.now() / 1000);
    console.log(`  提交时刻 now=${nowS}  (checkouttime ${ct}, overtime ${ot}, 距 overtime ${ot - nowS}s)`);
    const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
    console.log("  提交 ->", JSON.stringify(r2.json).slice(0, 260));
  } finally {
    await cleanup(id);
  }
}

if (mode === "win2") {
  // 扫一遍：签退窗口在 checkouttime 之后多久关？duration 是"每次考勤的持续时间"的话，窗口长度可能不是 duration。
  const offsets = (process.argv[4] ?? "2,12,22").split(",").map(Number);
  const dur = Number(process.argv[5] ?? 30);
  for (const off of offsets) {
    const now2 = Math.floor(Date.now() / 1000);
    const id = await create("off" + off, dur, now2 + dur + 3);
    if (!id) { console.log("  建失败，跳过"); continue; }
    try {
      const gl = await stu.call("/AttenceV2Api/getAttenceList", { courseid });
      const row = (gl.json?.data?.AttenceList?.list ?? []).find((x: any) => String(x.id) === id);
      const ct = Number(row?.checkouttime ?? 0), ot = Number(row?.overtime ?? 0);
      const r1 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
      const target = ct + off;
      const wait = target - Math.floor(Date.now() / 1000);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait * 1000 + 300));
      const nowS = Math.floor(Date.now() / 1000);
      const r2 = await stu.call("/AttenceApi/checkin", { id, code: "", unusual: "", clienttype: 1 });
      console.log(`  [off +${off}s] ct=${ct} ot=${ot} (ot-ct=${ot - ct}) 签入=${r1.json?.data?.state} 提交=${nowS}(+${nowS - ct}) -> status=${r2.json?.status} state=${r2.json?.data?.state} ${r2.json?.message}`);
    } finally { await cleanup(id); }
  }
}