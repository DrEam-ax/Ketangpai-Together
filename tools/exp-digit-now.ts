/**
 * 验证「数字码签到」到底怎么走。
 *
 * 已知（summary 里的旧结论）：/AttenceApi/getDigitAttence → /AttenceApi/checkin，state==1。
 * 但有两件事没验过：
 *   1) 老师侧用什么接口建"数字码"考勤？type 是不是 1？
 *   2) 数字码本身能不能从 getDigitAttence 读到？（能读到的话，我们就知道"正确码"长什么样）
 *
 * 只在**你自己的测试课程**里操作（课程名从命令行传片段），结束一定删干净。
 *
 * 用法: node tools/exp-digit-now.ts <课程名片段>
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

/** 找测试课程（名字匹配，避免写死课程 id） */
async function findCourse(): Promise<{ id: string; name: string }> {
  const res = await teacher.call("/CourseApi/semesterCourseList", {});
  const data = res.json?.data;
  const list: any[] = Array.isArray(data) ? data : (data?.lists ?? []);
  const flat: any[] = [];
  for (const it of list) {
    if (Array.isArray(it?.lists)) flat.push(...it.lists);
    else flat.push(it);
  }
  const fragment = process.argv[2] ?? "";
  const hit = flat.find((c) => String(c.coursename ?? c.name ?? "").includes(fragment));
  if (!fragment || !hit) {
    console.log(
      fragment ? `没找到名字里含「${fragment}」的课程，可选：` : "用法: node tools/exp-digit-now.ts <课程名片段>\n可选课程：",
      flat.slice(0, 10).map((c) => c.coursename ?? c.name),
    );
    process.exit(1);
  }
  return { id: String(hit.id ?? hit.courseid), name: String(hit.coursename ?? hit.name) };
}

const course = await findCourse();
console.log(`测试课程: ${course.name}  ${course.id}\n`);

/** 试几种建"数字码"考勤的写法，看哪个能建出 type=1 */
const CREATORS = [
  { name: "addDigitAttence", path: "/AttenceApi/addDigitAttence" },
  { name: "addNumberAttence", path: "/AttenceApi/addNumberAttence" },
  { name: "addCodeAttence", path: "/AttenceApi/addCodeAttence" },
];

let created: { id: string; how: string } | null = null;

for (const c of CREATORS) {
  const res = await teacher.call(c.path, {
    courseid: course.id,
    title: `数字码实验-${c.name}(自动删)`,
  });
  const id = res.json?.data?.attenceid;
  console.log(
    `  试 ${c.name.padEnd(18)} status=${res.json?.status} ${id ? `id=${id}` : String(res.json?.message ?? "").slice(0, 40)}`,
  );
  if (id) {
    created = { id, how: c.name };
    break;
  }
}

if (!created) {
  console.log("\n❌ 没能用这些接口建数字码考勤 —— 说明老师端走的是别的接口/参数");
  process.exit(0);
}

try {
  console.log(`\n✅ 用 ${created.how} 建成功: attenceid=${created.id}`);

  // 1) 学生侧看这条考勤是什么 type
  const notFinish = await stu.call("/AttenceApi/getNotFinishAttenceStudent", {
    courseid: course.id,
  });
  const lists = notFinish.json?.data?.lists ?? [];
  const mine = lists.find((x: any) => String(x.id) === created!.id);
  console.log(
    `  学生侧看得到它吗: ${mine ? "✅ 看得到" : "❌ 看不到（可能只对已签到的人可见）"}` +
      (mine ? `  type=${mine.type}  title=${mine.title}` : ""),
  );

  // 2) 数字码能不能读出来（老师 / 学生）
  for (const [who, client] of [
    ["老师", teacher],
    ["学生", stu],
  ] as const) {
    const d = await client.call("/AttenceApi/getDigitAttence", { id: created.id });
    const data = d.json?.data;
    const code =
      data?.code ?? data?.digitcode ?? data?.number ?? data?.codenum ?? data?.checkincode ?? null;
    console.log(
      `  ${who} getDigitAttence: status=${d.json?.status} code=${code ?? "—"} ` +
        `全部字段=${JSON.stringify(data).slice(0, 200)}`,
    );
  }
} finally {
  const over = await teacher.call("/AttenceApi/overAttence", { id: created.id });
  const del = await teacher.call("/AttenceApi/delAttence", { attenceid: created.id });
  console.log(`\n清理: over=${over.json?.status} del=${del.json?.status}`);
}
