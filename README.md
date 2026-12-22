# 课堂派签到助手

[![Download](https://img.shields.io/github/v/release/DrEam-ax/Ketangpai-Together?label=Download&style=for-the-badge&logo=android&logoColor=white)](https://github.com/DrEam-ax/Ketangpai-Together/releases/latest)
[![Release](https://img.shields.io/github/v/release/DrEam-ax/Ketangpai-Together?style=for-the-badge&label=%E6%9C%80%E6%96%B0%E7%89%88&color=4c8dff)](https://github.com/DrEam-ax/Ketangpai-Together/releases/latest)

一个能替**多个**课堂派账号远程签到的工具。手机 App 为主，另附电脑端脚本和控制台。

**👉 [点这里下载最新版 APK](https://github.com/DrEam-ax/Ketangpai-Together/releases/latest)**
（Android 7.0+，装完在设置页底部还能看到当前版本号）

| | |
|---|---|
| **最新版** | [Releases 页面](https://github.com/DrEam-ax/Ketangpai-Together/releases/latest)（APK 都挂在那儿，仓库里不再存安装包） |
| **技术细节** | [app-android/README.md](app-android/README.md)（每个坑都有记录） |
| **电脑端** | `npm run web` 起本地控制台，或 `node src/cli.ts` 命令行 |

> ⚠️ **风险提示（请先读）**
> 本项目绕过的正是课堂派**故意设计**的防代签机制：二维码短时效 + 教师签名 +
> IP 聚集检测 + 定位校验。被判定为代签可能导致**课程考勤记 0 分、账号封禁，
> 乃至学校纪律处分**。请自行权衡，别怪工具。

---

## 一、使用方法

### 1. 添加成员

打开 App，进 **设置 → 添加账号**，填**课堂派账号密码**（手机号即可）。

> 删人也不怕手滑：点右边的 × 后，那一行会**原地变成「已删除 · 撤销」条**，
> **5 秒内点撤销**就原样恢复（这 5 秒里还没真删）；超过 5 秒才真的删掉，行会收起、下面补上来。

- 备注名随便起（`小王`、`小李`…），只用于你自己认人
- 点「添加并验证登录」——会**真实登录一次**，成功才保存
- 加几个都行。**扫码签到时勾选谁，就替谁签**

> 密码只存在你自己手机上（`SharedPreferences`），不上传任何服务器。

### 2. 放行权限

第一次用会依次申请，都点**允许**：

| 权限 | 干什么用 |
|---|---|
| **摄像头** | 扫码签到（必须） |
| **通知** | 签到提醒 + 状态栏图标（Android 13+ 必须手动允许，否则**一条通知都不显示**） |
| **定位** | 只在「读当前位置」时用，用来存教室坐标。**签到本身不读 GPS** |

### 3. 关掉后台限制（想用签到提醒才需要）

国产 ROM 会杀后台，**必须手动加白名单**，否则收不到提醒：

```
设置 → 应用管理 →「课堂派签到」：
· 自启动 / 允许后台运行 → 打开
· 电池 → 不限制后台行为（关掉省电优化）
· 通知 → 允许
```

各家叫法不同：小米＝「自启动」+「省电策略：无限制」，华为＝「应用启动管理：手动管理」，
OPPO/vivo＝「允许后台运行」。

### 4. 扫码签到（需要有人到场扫一次）

**原理**：一份二维码票据可以给**任意多个**账号签到，但学生自己查不到票据 ——
所以必须有个人在教室把二维码扫进来。

1. 让到场的人（或你自己）在 **扫码签到** 栏点「**扫一扫签到**」
2. 对准大屏上的二维码 —— 识别到就**自动提交**，不用再点
3. 下面会列出每个账号的结果（✅ 签到成功 / ❌ 重复签到 等）

- 勾选状态在「扫码签到」和「GPS 签到」两栏是**互通**的
- 扫一次签所有勾选的人 —— 不用一个个换账号

### 5. 定位签到（GPS，不用到场）

**原理**：定位签到的坐标只是**请求体里的一个参数**，服务端直接接受 ——
不需要手机 GPS、不需要影梭改定位、也不需要把微信塞进虚拟机。
（那些手段是为了骗**官方客户端**，它读系统定位；我们是自己发请求。）

**第一次课要做一次**（以后就不用管了）：

1. 人在教室时，进 **GPS 签到 → 签到位置 → 读当前位置**
2. 等它显示精度（`±12 米 · gps` 就很好），然后填个备注名（如 `二教305`）→ **新建**
3. 之后这门课的定位签到，直接一键完成

### 自动签到（开着监控就不用管了）

设置栏的「签到提醒」里，检查频率下面会显示一行：

> 当前签到位置：二教305。发现 GPS 签到用它自动签，数字码签到自动读码直接签，签到签出到点自动签入 / 签出

**只要监控在跑**，检测到下面三类签到就会**直接替主成员签掉** ——
不用盯手机、不用点按钮，签完会弹一条「已自动签到：xxx」的通知（绿底 + 横幅）：

| 类型 | 自动签的前提 | 怎么签 |
|---|---|---|
| **GPS 定位签到** | 必须选了「签到位置」 | 用那个位置的坐标提交 |
| **数字码签到** | 不需要任何准备 | 先自动读出老师那个码，再提交 |
| **签到签出**（type=4） | 不需要任何准备 | 检测到就立刻**签入**；记下签退窗口关闭时间 `overtime`，在签退窗口的 **40% 处**自动提交签出（实测靠近末尾会偶发 30315） |

- 同一条签到只会自动签一次（不会每轮重复提交）
- **没选签到位置时只有 GPS 不自动签**（没坐标可报），那行字会变橙色提示；
  **数字码、签到签出不受影响，照样自动签**
- 读不到数字码（接口收紧权限等情况）时不会硬签，那条会留在列表里让你手动处理
- 想关掉自动签：点「停止」监控即可（或者换成不听签到提醒的那台手机）

> **签到签出是怎么签的**（实测，见 `tools/exp-inout.ts`）：签入和签出用**同一个接口**
> `/AttenceApi/checkin {id}`，服务端按当前时间判断这次算签入还是签出。
> 签入后这条会从学生的「未完成」列表里消失，所以签出时间必须在签入成功时记下来。
>
> **窗口**：签退窗口 = `[checkouttime, overtime)`，其中 `overtime = checkouttime + duration`
> （`duration` 单位是**秒**）。到 `overtime` 就关窗 —— 实测再提交返回 30315「考勤已经结束」。
> `overtime` 学生账号也能读：`/AttenceV2Api/getAttenceList {courseid}` 的
> `data.AttenceList.list[].overtime`（或 `/SummaryApi/attence` 的 `data.data[].overtime`）。
>
> **签出什么时候提交**：实测虽然 `overtime = checkouttime + duration`，但**签退被接受的
> 边界并不是 overtime** —— duration=30 时 +14~+27 秒多次返回 30315「考勤已经结束」，
> 同一个 +20 秒又连成 3 次，有抖动；duration=60 时 +52 秒仍成功。所以不能卡在
> `overtime − 8`。默认取签退窗口的 **40% 处**（`checkouttime + (overtime−checkouttime)×0.4`）
> 提交，留足余量。临近应签时刻用细粒度定时器（`checkoutTick`），不再等 10 秒一轮的轮询。
> 签完弹「✅ 已自动签出：xxx」。
>
> **还能预选「最早自动签出时间」**（设置 → 签到提醒 → 时间框，HH:mm，可留空）：
> 填了之后自动签退不会早于这个时间（比默认的 40% 处更晚），
> 相当于给不想提前签的人加一道保险；留空就是纯卡点。
> 注意 `checkouttime` 必须 ≥ `createtime + duration`，否则老师端会被拒（30304）。

**可以一次签多个人**（和扫码多签一样）：GPS 签到栏里**勾选的人会一起签**。

- 每个账号各自独立发一次请求（自己的 token、自己的假 IP）
- 所以**某个人不在该课程 / 已经签过**，只会让**他自己那一行**失败并显示服务端给的原因，
  **不影响其他人** —— 你的签到不会被别人拖累
- 按钮上会写「立即签到（N 人）」；部分失败时显示「已签 x/N」并保持可点，方便补签

**上课时**：老师开了定位签到 → 手机弹通知 → 通知上直接有「**立即定位签到**」按钮，
点一下就签好了。App 的 **GPS 签到** 栏也会列出正在进行的定位签到，带「立即签到」按钮。

> **要接连签几个人？** 在设置栏把「主成员」换成下一个人，再回来点「立即签到」即可 ——
> 每个位置各自记账，切过人就恢复可点。
>
> 不想一直开着监控？**GPS 签到** 栏右上角有个「**点击检测**」，
> 点一下立刻查一次（约几秒），不用等通知、也不用开着后台服务。

#### 定位方式（重要）

设置里有一项 **定位方式**，决定「读当前位置」时填哪套坐标：

| 选项 | 说明 |
|---|---|
| **高德坐标（GCJ-02）** | 默认。课堂派用的是高德定位，选这个 |
| **本机 GPS 坐标（WGS-84）** | 手机 GPS 原始坐标 |

**为什么会有这个选项**：同一个点，这两套坐标在国内相差 **300~600 米**。
如果签到位置总往一个方向偏几百米、或者签到说不在范围内，就换成另一套试试。

> 也可以**不用 GPS**：直接在高德里长按教室看经纬度，手填进「签到位置」，更可控。

#### 「新建」和「回填」的区别

| 按钮 | 行为 |
|---|---|
| **新建** | 用「备注名 + 输入框里的经纬度」建一个**新**位置（名字重复会报错） |
| **回填** | 把输入框里的经纬度写回**当前选中**的那个位置（名字不变） |

点位置列表里**任意位置**都能选中它，选中后经纬度会自动填到下面输入框；
但**改输入框不会动已存的位置** —— 要让改动生效必须点「回填」。

### 6. 数字码签到（老师念码那种）

有的老师不摆二维码，而是在大屏上放一个**数字码**，让大家自己输进去。这个也能办：

1. 进 **数字码** 栏，点右上角「**检测**」找到正在进行的数字码签到
2. **码会自动读取**并填进输入框（接口里能拿到 —— 实测学生账号也读得到）
3. 上面勾选了谁，点「**全部签到**」就一起签

- 万一没读到码（或码变了、接口收紧了权限），**问一下教室里的人手动输进去**，一样能签
- **开着监控的话连这步都不用点**：检测到数字码签到会自动读码并替主成员签掉（见下面「自动签到」）
- 码不对时服务端会返回「考勤码不正确，请重新输入」，每个人那一行都会列出来
- 和多签一样：每人一次独立请求，某人没这门课 / 已经签过只影响他自己

### 7. 签到提醒

不用一直盯着手机：进 **设置 → 签到提醒**，选一个人当「**主成员**」，
他/她的课**一旦有人在签到**，手机就会弹通知「您的 xxx 课程正在签到，请及时处理」。

- 点「开始监控」，检查频率建议 **10 秒**（每轮要逐门课问一遍，越短越费流量）
- 只在**主成员**的课程里找 —— 一个人盯着就够，也省流量
- 常驻那条通知是**静音**的，只在状态栏留个图标告诉你「在监控」；
  **只有真的检测到签到时候才会响铃/弹横幅**（没检测到不会反复打扰）
- **上课时开着，下课后记得关掉**

### 8. 换手机 / 多设备

**设置 → 成员迁移**：先点选**要导出哪些人**（一行三个小框，默认一个都不选）→
导出成一段文本 → 复制或分享到新手机 → 在新手机「从剪贴板导入」。
可以选**是否包含密码**（不勾选的话导入后要重填密码）。

### 9. 界面（四栏）

```
┌───────────────────────────────┐
│ 课堂派签到                     │
├───────────────────────────────┤
│ 要签的人       已选5/5 ☑全选   │  ← 只在扫码/GPS/数字码 栏出现
├───────────────────────────────┤
│        （当前栏的内容）        │
├───────────────────────────────┤
│ ▣扫码  ◎GPS  #数字码  ⚙设置   │  ← 固定在底部
└───────────────────────────────┘
```

| 栏 | 内容 |
|---|---|
| **扫码签到** | 要签的人 + 「扫一扫签到」+ 签到结果 |
| **GPS 签到** | 要签的人 + 正在进行的定位签到 + 签到位置（位置库） |
| **数字码** | 要签的人 + 检测到的数字码签到 + 自动读到的码 + 「全部签到」 |
| **设置** | 签到提醒、添加账号、定位方式、IP 设置、成员迁移、日志、版本号、获取最新版（可点） |

> 设置里那些「选一个人 / 选频率」的选项都用自绘的**居中弹窗**（遮罩淡入 + 面板弹簧弹出），
> 不是系统原生的下拉列表 —— 各家 ROM 的原生弹窗样式差别太大，而且都很丑。
> 删除之类的**确认框**同样是自绘的毛玻璃弹窗：背景模糊、主按钮危险色、次按钮幽灵样式。

---

## 二、实测结论（2026 版接口，全部亲测）

| 问题 | 结论 |
|---|---|
| 学生能不能不用二维码直接签到？ | ❌ 不能。必须带 `ticketid/expire/sign` |
| 学生能不能自己调接口拿到二维码？ | ❌ 不能，`getQrCode` 返回 `30202 你没有权限访问该班级的信息`（教师权限） |
| 老师发的二维码，学生用自己账号提交行不行？ | ✅ 行。**一份票据签所有账号**，票据跟学生身份无关 |
| 二维码有效期多久？ | ✅ **300 秒**（`expire = 签发时刻 + 300`）。比 2024 年教程里的 ~17 秒宽松得多 |
| 过期的二维码还能签吗？ | ❌ 不能，服务端返回 `此签到二维码已过期失效` |
| 怎么知道哪门课正在二维码签到？ | ✅ 轮询 `/AttenceApi/getNotFinishAttenceStudent`，出现 `type=3` 就是 |
| **定位签到的坐标能不能自己填？** | ✅ **能**。坐标就是请求参数，实测报了 `0,0` 和北京的坐标都被接受（8 次提交全部 `state=1`） |
| **服务端到底验不验"离教室多远"？** | ⚠️ **没验证成功**。详见下面 |
| 学生能不能读到老师设的目标位置？ | ❌ 不能，`/AttenceApi/getLocation` 返回 `30202`（教师权限），所以坐标只能自己填 |
| 数字码能不能读到？ | ✅ **学生账号也能读到**（`getDigitAttence` → `data.data.code`，实测 `code=7032` 提交后 `state=1`）。码错了回「考勤码不正确，请重新输入」 |
| 签到签出怎么签？ | `/AttenceApi/checkin {id}` 提交两次：建完立刻提交 = **签入**（state=1「签到成功」）；`checkouttime` 之后再提交 = **签出**（仍 state=1）；再提交 → 30315「考勤已经结束」。`checkouttime < createtime + duration` → 30304（`duration` 按**秒**） |
| 签退窗口什么时候关？ | ✅ 学生可读 `overtime`（`getAttenceList` → `data.AttenceList.list[].overtime`，= `checkouttime + duration`）。窗口 `[checkouttime, overtime)`，到 overtime 再提交返回 30315 |
| 签到类型 | `1`=数字码 `2`=定位 `3`=二维码 `4`=签到签出 |

### 关于定位签到那个没验证成功的点

我试过很多办法想确认服务端验不验距离，但**造不出"有目标位置"的签到**：
`getLocation` 一直返回 `centerPoint=null, avgLocation={0,0}`。

我试了 6 种建参写法（`latitude/longitude`、`lat/lng`、`centerPoint` 对象/字符串、
`position`）**一个都设不上**；连「让老师自己先签一次」也不行（`avgLocation` 还是 0,0）。
说明真实场景里的目标位置是**老师端 GPS 自动带上的**，接口层设不了。

所以：**我的 8 次成功提交，可能是因为那些签到里根本没有目标位置**。
是否真能远程签，**只能拿真实课堂试一次**：

| 实测结果 | 含义 | 对策 |
|---|---|---|
| 不在教室也能签 | 只记录、不校验距离 | 坐标随便填 |
| 报错 / 不成功 | **确实校验距离** | 必须填教室真实坐标（见「定位方式」） |

**一句话：扫码签到靠的是"5 分钟内的一张二维码照片"；定位签到理论上不用到场，但需要你实测确认。**

---

## 三、电脑端（可选）

```bash
npm install          # 只有 jsqr + jimp 两个纯 JS 依赖
npm run web          # http://127.0.0.1:8787
```

先在 `config.local.json` 里填账号（这个文件已在 `.gitignore` 里）：

```json
{
  "fakeIpPrefixes": ["223.104.", "117.136.", "183.232."],
  "accounts": {
    "stu":     { "email": "学生手机号", "password": "密码" },
    "teacher": { "email": "教师手机号", "password": "密码" }
  }
}
```

`teacher` 这一项只在本地联调（自己造签到测试）时需要。

Web 控制台三个页签：

- **实时状态** —— 自动扫所有课程，哪个课正在签到、是不是二维码签到，一眼看到
- **摄像头扫描** —— 对着二维码／大屏幕逐帧识别，**识别到就自动提交**。
  适合「旧手机架在教室里一直扫」的用法
- **手动签到** —— 朋友发来的二维码照片，直接 **Ctrl+V 粘贴** 就自动解码并签到

命令行：

```bash
node src/cli.ts courses                  # 我的课程（学生号实测 28 门）
node src/cli.ts status                   # 扫所有课程，列出未完成的签到
node src/cli.ts watch --interval 3       # 轮询监听，出现二维码考勤立刻提示
node src/cli.ts qr --url "<二维码URL>"    # 直接提交签到
node src/cli.ts decode shot.png --submit # 从照片/截图解二维码并签到
node src/cli.ts whoami                   # 当前身份
```

> 浏览器摄像头权限只在 `localhost` 或 HTTPS 下可用，所以想让**手机**当扫描器
> 就用 App。识别图片还需要 `python` + `opencv`（本机已装 cv2 4.12），
> 再叠加 `zxing-cpp`（`python -m pip install zxing-cpp`，强烈建议装，拍屏幕的照片基本靠它）。
> 都没有也能跑，只是识别率会明显下降。

---

## 四、协议速查

所有业务接口都是 `POST https://openapiv5.ketangpai.com<Path>`，JSON body，必带 `reqtimestamp`（毫秒）。

**必须伪造的请求头**（服务端会校验 Origin/Referer）：

```
Accept: application/json, text/plain, */*
Content-Type: application/json
User-Agent: ...MicroMessenger/8.0.56...   # 微信内置浏览器
Origin:  https://w.ketangpai.com
Referer: https://w.ketangpai.com/
Sec-Fetch-Site: same-site
token:   <登录拿到的 token>                # 鉴权靠它，不是 Cookie
X-Forwarded-For: <随机国内 IP>             # 多个账号同 IP 提交会被判异常
```

> 浏览器的 `fetch` 会把 `Origin`/`Referer`/`Sec-*` 当禁止头静默丢掉，
> 所以电脑端用 `node:https`（`src/http.ts`）直接发原始请求；**App 里也必须走原生**
> （Java 的 `HttpURLConnection`），原因见 [app-android/README.md](app-android/README.md)。

| 用途 | 接口 | 关键返回 |
|---|---|---|
| 登录 | `/UserApi/login` `{email, password, remember:"1", source_type:1}` | `data.token` |
| 我的课程（学生） | `/courseApi/simpleLists`（**小写 c**） | `data.lists[]` |
| 我的课程（教师） | `/CourseApi/semesterCourseList` | `data[]` |
| 未完成签到 | `/AttenceApi/getNotFinishAttenceStudent` `{courseid}` | `data.lists[].type` |
| 创建二维码考勤 | `/AttenceApi/addNowsAttance` `{courseid, title}` | `data.attenceid`，type=3 |
| 创建定位考勤 | `/AttenceApi/addGPSAttence` `{courseid, title}` | `data.attenceid`，type=2 |
| 取二维码票据 | `/AttenceApi/getQrCode` `{attenceid}` | `data.mobileCheckInUrl`（**教师权限**） |
| **扫码签到** | `/AttenceApi/AttenceResult` `{ticketid, expire, sign}` | `data.state == 8` |
| **定位签到** | `/AttenceApi/checkin` `{id, latitude, longitude, accuracy:"30", clienttype:1}` | `data.state == 1` |
| 数字码签到 | `/AttenceApi/getDigitAttence` → `/AttenceApi/checkin` | `data.state == 1`；码在 `data.data.code`，**学生账号也能读到** |
二维码 URL 长这样：

```
https://w.ketangpai.com/checkIn/checkinCodeResult
  ?type=2&ticketid=<ticketid>
  &expire=1791970516
  &sign=<sign>
  &courseid=<courseid>&randNum=DWDY4MPB
```

真正参与校验的只有 `ticketid`、`expire`、`sign`；`randNum` 只是防重复的随机数。
`sign` 是服务端用类似 HMAC-SHA1 的算法对有效期签的名，**无法自己伪造**，
所以「凭空造一个二维码」这条路是死的。

---

## 五、二维码识别不出来怎么办

App 里是五级兜底（小的、远的、拍屏幕的照片都能认）：

| 顺序 | 手段 |
|---|---|
| ① | **zxing-cpp**（NDK 编译进 App）+ `FixedThreshold`，只处理取景框那一块 |
| ② | ZXing Java（原生库） |
| ③ | zxing-cpp + `LocalAverage`（每 4 帧一次） |
| ④ | ZXing 放大救援 |
| ⑤ | ML Kit（异步） |

> 说实话 ⑤ 从来没成功过（处理了 266 帧，0 命中），它只是留着当保险，还占 12 MB。
> 真正管用的是 ①②。

> 为什么自己编译 zxing-cpp：实测 ZXing Java **在 120 种预处理组合下全部失败**
> （缩放 1–5 倍 × 拉平/锐化/Otsu/中值 × 白边，两种二值化器都试了），
> 而 zxing-cpp 在原生分辨率 + `FixedThreshold` 下直接成功。细节见
> [app-android/README.md](app-android/README.md) 第十五节。

电脑端的 `decode` 是三级流水线：jsQR（最快）→ OpenCV → zxing-cpp（最鲁棒）。
每个引擎会依次尝试多种预处理：原图 → 缩小到 1600px → 放大 2x → Otsu →
自适应二值化 → 中值滤波去摩尔纹 → CLAHE。

**还是识别不出来时，按这个顺序退：**

1. 让朋友**直接把二维码里的 URL 文字**发你（微信扫完能长按复制），粘到「手动签到」的框里 —— 最稳
2. 让朋友发**原图**（微信发「原图」，不要被压缩过的缩略图）
3. 用「摄像头扫描」对着屏幕直接扫，比拍照再传更可靠

> 坑记录：**不要把二维码裁得太紧** —— 四周必须有至少 4 个模块宽的空白（quiet zone），
> 裁掉之后所有引擎都会失效。

---

## 六、IP 伪造（为什么需要）

教师端的考勤表里有一列 **IP**。如果 5 个账号都报同一个 IP，等于自己举报自己。

所以 App 会给每个账号分配一个**固定假 IP**（`X-Forwarded-For`），三种模式：

| 模式 | 说明 |
|---|---|
| 每个账号各自一个固定 IP（默认） | 首次分配后不再变，像各自的住处 |
| 所有账号共用同一个 IP | 适合「就是在一个宿舍里签的」这种说法 |
| 不伪造，用手机真实 IP | 调试用 |

> 踩过的坑：IP 必须凑够 **4 段**（`203.0.113.7` ✅，`223.104.` ❌）。
> 少了段数会被服务端记成 `0.0.0.0`，或者被我们的校验拦掉而**根本没发送** ——
> 后者更糟：服务端会记下你手机的真实出口 IP，五个账号全一样。

---

## 七、目录结构

```
app-android/            Android App（主要形态）
  app/src/main/java/com/ktp/scanner/
    MainActivity.java   界面 + JS Bridge
    ScanActivity.java   原生扫码（zxing-cpp + ZXing + ML Kit 五级兜底）
    ViewfinderView.java 取景框（微信样式，支持捏合变焦）
    KtpApi.java         课堂派 HTTP（原生，能设 Origin/Referer）
    MonitorService.java 前台服务：轮询签到 + 通知
    CheckinHelper.java  定位签到提交
    LocationStore.java  位置库（像"添加成员"那样存多个位置）
    CoordStore.java     定位方式（高德 GCJ-02 / 本机 GPS WGS-84）
    Coord.java          坐标系转换（有单元测试）
    IpUtil.java         假 IP 生成/校验
  app/src/main/assets/www/   界面（HTML/CSS/JS）
  app/src/main/jniLibs/      libktpzxing.so（自己编译的 zxing-cpp）

src/                    电脑端
  http.ts        node:https 裸请求（为了能发 Origin/Referer/Sec-*）
  client.ts      课堂派接口封装
  qr.ts          二维码 URL / JSON 解析
  qrdecode.ts    图片解码（jsQR → OpenCV / zxing-cpp 兜底）
  cli.ts         命令行
  server.ts      本地 Web 服务
public/          Web 控制台前端

tools/           开发/逆向过程留档
  exp-*.ts                   接口实验（含定位签到那几组）
  coord-test/                坐标系转换单元测试（不用手机就能跑）
  ui-preview/                界面布局预览 + 交互验证（不用装机就能测按钮）
  zxing-cpp-build/           zxing-cpp 的 NDK 编译工程
  icon/                      图标生成
dist/            打包好的 APK
```

---

## 八、自己重新打包

```powershell
$env:ANDROID_HOME = 'D:\Android\Sdk'
$env:JAVA_HOME    = '<JDK 17 的路径>'      # 必须是 17，系统 java 若是 23 会失败
cd app-android
.\gradlew.bat assembleDebug --console=plain --no-daemon
.\gradlew.bat --stop                        # 收尾，免得留着守护进程
```

环境：AGP 8.13.0 / Gradle 8.14.3 / JDK 17 / NDK 27.1 / CMake 3.31。

---

## 九、风险与说明

- 这套东西绕过的正是课堂派**故意设计**的防代签机制（二维码短时效 + 教师签名 +
  IP 聚集检测 + 定位校验），被判定为代签可能导致**课程考勤记 0 分、账号封禁、
  乃至学校纪律处分**。请自行权衡。
- 服务端随时可能改接口。实现基于 2026 年的 `openapiv5` 实测，
  协议变化时先跑 `node src/cli.ts whoami` 看鉴权是否还通。
- `config.local.json` 与 `.cache/tokens.json` 里是明文账号/token，**不要提交到 git**
  （已在 `.gitignore`）。
- 联调脚本会在课程里创建并删除考勤记录。请在**自己的测试课程**里跑，别在真实课程里试。
- App 里的账号密码只存在本机 `SharedPreferences`，没有任何上传行为。

---

## 十、隐私与凭据

这个仓库是**公开**的，而开发时非常容易顺手把真实信息写进去 —— 我们真的犯过：
真实姓名、真实课程名、真实学校、真实出口 IP、真实教室坐标（连 App 输入框的
placeholder 都是），甚至一张手机实拍的照片。

**关键教训：一旦提交并推送，光删文件是不够的 —— 历史里还在，必须重写历史。**

### 提交前自动检查（建议每个克隆都装一次）

```bash
npm run privacy                        # 手动扫全仓
git config core.hooksPath .githooks    # 装钩子，之后每次 commit 自动扫
```

`tools/privacy-scan.mjs` 会拦：

| 类型 | 说明 |
|---|---|
| 真实公网 IP | 只放行 RFC 5737 文档保留段（`203.0.113.x`）和私有段 |
| 手机号 | 课堂派账号就是手机号 |
| 课堂派内部 ID | `MDAwMDAwMDAwML` 开头，能定位到具体课程/账号 |
| 明文口令 | `password: "..."` 这种 |
| 不该提交的文件 | `config.local.json`、`.cache/`、签名密钥、编译产物 |

**你自己的私有词**（姓名、学校、手机号、教室坐标）写到仓库根目录的
`privacy.local.txt`，每行一个，`#` 开头是注释。这个文件在 `.gitignore` 里，
**永远不会被提交**，所以可以放心写。

某一行的误报（例如 UA 里的 `Chrome/122.0.0.0`）加 `// privacy-scan:allow` 即可豁免。
另外：**截图、照片这类素材要特别小心** —— 文本扫描看不出图里的内容，而且
APK/zip 里是压缩的，原始字节扫描也搜不到，必须解包再查。

### 万一已经提交了

改文件没用，历史里还在。流程是：

```bash
# 1) 先备份，出事能恢复
git bundle create ../backup.bundle --all

# 2) 用 tree-filter 把每个提交里的敏感串替换掉（顺便删掉不该入库的二进制）
git -c core.autocrlf=false filter-branch -f \
    --tree-filter 'node /path/to/scrub.mjs' -- --all

# 3) 清掉 filter-branch 留下的旧引用并回收，否则旧对象还留在本地
git for-each-ref --format='%(refname)' refs/original | xargs -n1 git update-ref -d
git reflog expire --expire=now --all && git gc --prune=now

# 4) 强推（--force-with-lease 比 --force 安全）
git push --force-with-lease
```

**判断"真的清干净了"的唯一可靠办法**是直接去公网取：

```bash
curl -sI https://raw.githubusercontent.com/<user>/<repo>/<旧SHA>/README.md
# 404 = 已不可达；200 = 那个提交还在，数据仍暴露
```

⚠️ 强推之后，**旧提交在 GitHub 侧仍能按 SHA 取一段时间**（GitHub 不会立即回收
不可达对象，我们实测重写 4 次后仍有 4 个旧 SHA 可访问）。要做到 100% 干净只能：

1. **删掉仓库重建**（最彻底，顺带清掉 push 事件流），或
2. 按 GitHub 官方「移除敏感数据」流程联系 Support 请他们执行 GC

> 重写历史会改变所有提交的 SHA，别人如果克隆过就需要重新克隆。
