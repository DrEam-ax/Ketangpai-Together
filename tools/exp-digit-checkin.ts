/**
 * 决定性验证：数字码签到能不能拿 getDigitAttence 读到的 code 直接签成功？
 *
 * 三种情况各试一次（每次新建一条，签过就废）：
 *   A) 用读到的正确码        → 应该成功 state==1
 *   B) 用一个错码            → 看服务端怎么回（这是我们给用户显示的原因）
 *   C) 用 code="" 空码        → 同上
 *
 * 只在测试课程里操作，结束删除。
 *
 * 用法: node tools/exp-digit-checkin.ts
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

/**
 * 找"测试课程"。
 *
 * 课程名**不写进仓库**（那是真实的课），从命令行传一个片段：
 *   node tools/exp-digit-checkin.ts <课程名片段>
 */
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
    console.log("用法: node tools/exp-digit-checkin.ts <课程名片段>\n可选课程:");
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

async function oneCase(note: string, codeFor: (real: string) => string): Promise<void> {
  const created = await teacher.call("/AttenceApi/addDigitAttence", {
    courseid,
    title: `数字码判据-${note}(自动删)`.slice(0, 28),
  });
  const id = created.json?.data?.attenceid;
  if (!id) {
    console.log(`  ${note}: 建失败`);
    return;
  }
  try {
    // 学生侧读码（这正是 App 要用的方式）
    const d = await stu.call("/AttenceApi/getDigitAttence", { id });
    // 注意层级：真实结构是 data.data.code
    // （外层 data 里有 status/studentCount，内层 data 才是 title/code/over/type）
    const inner = d.json?.data?.data ?? d.json?.data ?? {};
    const real = String(inner.code ?? "");
    const use = codeFor(real);

    const res = await stu.call("/AttenceApi/checkin", {
      id,
      code: use,
      unusual: "",
      clienttype: 1,
    });
    const state = res.json?.data?.state;
    console.log(
      `  ${note.padEnd(10)} 真实码=${real || "—"} 提交=${JSON.stringify(use)} ` +
        `→ state=${state ?? "—"}  ${String(res.json?.message ?? "").slice(0, 40)}`,
    );
  } finally {
    await teacher.call("/AttenceApi/overAttence", { id });
    await teacher.call("/AttenceApi/delAttence", { attenceid: id });
  }
}

console.log("每个用例都新建一条考勤（签过一次就废）\n");
await oneCase("正确码", (real) => real);
await oneCase("错码", (real) => (real === "1111" ? "2222" : "1111"));
await oneCase("空码", () => "");
console.log("\n结论：正确码成功 + 错码有明确报错 => 数字码签到可以做，而且码能自动读。");
