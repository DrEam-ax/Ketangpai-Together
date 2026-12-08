/**
 * 数字码探测：把 getDigitAttence 的原始返回打出来（老师 / 学生各看一遍），
 * 然后再用老师读到的码去签。
 *
 * 上一次实验学生读到 code=5878，这次读到空 —— 得搞清楚差异在哪。
 *
 * 用法: node tools/exp-digit-raw.ts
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

async function findCourse(): Promise<string> {
  const res = await teacher.call("/CourseApi/semesterCourseList", {});
  const data = res.json?.data;
  const list: any[] = Array.isArray(data) ? data : (data?.lists ?? []);
  const flat: any[] = [];
  for (const it of list) {
    if (Array.isArray(it?.lists)) flat.push(...it.lists);
    else flat.push(it);
  }
  return String(flat.find((c) => String(c.coursename ?? c.name ?? "").includes(process.argv[2] ?? "\u0000"))?.id);
}

const courseid = await findCourse();
const created = await teacher.call("/AttenceApi/addDigitAttence", {
  courseid,
  title: "数字码原始返回(自动删)",
});
const id = created.json?.data?.attenceid;
console.log("建考勤:", JSON.stringify(created.json)?.slice(0, 200), "\nid =", id);

try {
  for (const round of [1, 2]) {
    console.log(`--- 第 ${round} 轮读取 ---`);
    for (const [who, client] of [
      ["老师", teacher],
      ["学生", stu],
    ] as const) {
      const d = await client.call("/AttenceApi/getDigitAttence", { id });
      console.log(`  ${who}: ${JSON.stringify(d.json)?.slice(0, 320)}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  // 用老师读到的码去签
  const t = await teacher.call("/AttenceApi/getDigitAttence", { id });
  const code = String(
    t.json?.data?.code ?? t.json?.data?.digitcode ?? t.json?.data?.number ?? "",
  );
  console.log(`\n老师读到的码 = ${JSON.stringify(code)}`);

  for (const use of [code, "1111"]) {
    const res = await stu.call("/AttenceApi/checkin", {
      id,
      code: use,
      unusual: "",
      clienttype: 1,
    });
    console.log(
      `  提交 ${JSON.stringify(use)} → state=${res.json?.data?.state ?? "—"} ` +
        `${String(res.json?.message ?? "").slice(0, 40)}`,
    );
  }
} finally {
  await teacher.call("/AttenceApi/overAttence", { id });
  await teacher.call("/AttenceApi/delAttence", { attenceid: id });
  console.log("\n已清理");
}
