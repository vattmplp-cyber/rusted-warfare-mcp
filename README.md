# rusted-warfare-mcp

给 [Rusted Warfare (铁锈战争) / RWPP](https://corrodinggames.com/) 用的 MCP 服务 + 进程内探针扩展：让 AI 代理读战局、造兵、指挥部队。

纯 stdio JSON-RPC，**无第三方依赖**（只用 Node 内置模块）。

```
AI 客户端 ── MCP(stdio) ──> server.mjs ──HTTP──> 游戏内探针扩展(127.0.0.1:17999) ──> 游戏对象
                                   └──PowerShell 合成点击──> 侧栏面板（建造/生产）
```

## 它解决什么

游戏没有 IPC 接口。这套东西分两条路：

1. **读**：进程内扩展反射调用 RWPP 的 Koin 容器与游戏内部对象，暴露 HTTP 只读接口（战局、单位、面板动作、战役列表）。
2. **写**：
   - 能直接下命令的走 API（选中部队、改资金、开战役、房主局刷兵）；
   - 只能在 UI 上点的走**合成点击**（建造、生产、移动/攻击令），自带窗口校准与前台校验。

## ⚠️ 成熟度：实验品，别当生产工具

这套东西是**试错试出来的**，不是训练出来的。说清楚现状：

- **模型端没有经过任何专门训练。** 它会读接口、会点面板，但怎么打、先造什么、什么时候撤，全靠现场试。实测打**战役第一关**（Normal 难度，也就是最小难度）花了 **10 分 30 秒**，造了 55 台坦克、损失 20 台才勉强推平一个只有 1 座工厂的基地。
- **只在 1 台机器、1 个版本上验证过**：RWPP 1.6.2、Windows、1920×1080 物理分辨率、125% 缩放。换分辨率、换缩放、改 HUD 缩放，面板坐标全部作废，得重新标定。
- **面板坐标是硬编码的经验值**（行距 53、纵向偏移 92、左右列 1380/1484）。不同面板的行数不同，坐标不能复用；每次都得用 `rw_panel_map` 现算。
- **合成点击依赖窗口在前台**。游戏失焦或 ESC 菜单打开时画面会冻结，点击全部无效——这不是 bug，是游戏自己的行为。
- **后期关卡完全没有验证。** 第一关没有防空压力、没有多兵种配合；第二关之后会遇到空中单位，纯坦克流会被打穿。多工厂并行生产也只在理论层面成立，没实测。
- **`/act?do=use` 是空实现**——动作对象背后的 handler 字节码就是 `return;`，这条路游戏里根本没实现，别再试。
- **原生建造/排产（`build2` / `enqueue` / `moveall`）是 2026-11-03 新增的半成品**：方法签名已用 `javap` 对本地 `game-lib.jar` 逐条核对、编译通过，但**游戏内验证没做完**。只有 `rw_buildmenu`（菜单枚举）是实测通的。别把未验证的接口当生产手段。

换句话说：**能演示，能打通第一关，但离"可靠"还远**。想拿它打完整战役，需要大量人工兜底。上面这些限制在 [作战档案/](作战档案/README.md) 里有逐条复盘。

## 快速开始

### 1. 构建并安装探针扩展

需要 JDK 17 和 RWPP 的 API jar（见 [探针说明.md](探针说明.md)）。

```bash
./build.sh                 # 产出 probe.jar
copy probe.jar  <游戏目录>\extension\probe.jar
```

扩展目录里要有 `info.toml`（本仓库自带），然后在 RWPP 的 `io.github.rwpp.config.EnabledExtensions.toml` 里启用它：

```toml
values = [ "probe" ]
```

扩展**只在游戏启动时加载**，改完要重启游戏。

### 2. 首次启动与本地认证

首次启动游戏扩展时，会在当前 Windows 用户目录创建随机访问令牌：

```text
%USERPROFILE%\.rwpp-probe\probe.token
```

令牌由 256 位随机数生成。请勿提交到 Git、上传或分享令牌文件。游戏和 MCP 必须由同一个 Windows 用户运行。若令牌丢失，停止游戏后删除该文件并重新启动扩展，即可生成新令牌；随后重启 MCP。

注册 MCP：

```json
"rusted-warfare": {
  "command": "node",
  "args": ["<本仓库路径>/mcp/server.mjs"]
}
```

默认端口为 `17999`；如需更改，游戏与 MCP 环境中的 `RWPP_PROBE_PORT` 必须一致。`RWPP_PROBE_ROOT` 仅用于选择记录数据目录；可执行脚本和静态文档始终从当前仓库读取。HTTP 仅绑定 `127.0.0.1`，使用基于本地密钥的 HMAC 双向挑战应答，并拒绝浏览器 Origin 请求；密钥本身不会通过 HTTP 发送。

### 3. 自检

```bash
node tools/mcp-smoke.mjs    # initialize + tools/list + 一次调用
node tools/mcp-test.mjs     # 顺带验证 rw_playbook / rw_panel_map
```

## 工具（17 个）

| 工具 | 读/写 | 作用 |
| --- | --- | --- |
| `rw_probe_ping` | 读 | 探针是否在线（构建号、运行时长） |
| `rw_state` | 读 | 战局快照：经济/生产/战斗/UI/选中/相机 |
| `rw_tactical_map` | 读 | 主战术态势：友军/敌军/中立对象、坐标网格、兵种构成、与上次查询相比的动态变化，并自动附加当前地图的缓存结构摘要 |
| `rw_map_layout` | 读 | 活动地图 TMX 尺寸、图层、瓦片集/内嵌瓦片属性、触发对象；可按需请求某一层完整 RLE 网格 |
| `rw_screenshot` | 读 | 按需返回真实游戏窗口截图（MCP image）；不自动轮询、不主动切换焦点 |
| `rw_units` | 读 | 单位坐标/稳定 ID、HP/最大 HP、攻击距离、移动类型、建造者标记、当前目标及是否在摄像机视口内 |
| `rw_panel` | 读 | 当前选中单位的面板动作（名字 + 说明） |
| `rw_buildmenu` | 读 | **原生枚举建造菜单**（`index/name/desc/price`），不依赖分辨率 |
| `rw_missions` | 读 | 战役关卡清单 |
| `rw_act` | 写 | `move` / `select` / `credits` / `spawn` / `mission` / `startmatch` / `unpause` / `use` / **`build2`** / **`enqueue`** / **`moveall`** |
| `rw_panel_map` | 读 | 把面板动作换算成可点击坐标（`index/name/x/y`，附 `click`、`ctrlClick`） |
| `rw_click` | 写 | 合成点击：`"x,y"` 普通、`"x,y,c"` Ctrl、`"x,y,r"` 右键，分号分隔多项 |
| `rw_playbook` | 读 | 操作要点；`doc=guide/build/mission1/index` 读对应文档 |
| `rw_records_tail` | 读 | 记录尾部 N 行 |
| `rw_records_list` | 读 | 记录文件列表 |
| `rw_summarize` | 读 | 记录摘要（按键/点击/经济/战斗/UI/选中） |
| `rw_timeline` | 读 | 合并时间线 |

## 战场感知

- `rw_tactical_map` 是主要数值态势入口：一次合并读取 `rw_state` + `rw_units`，生成按世界像素划分的空间网格、友军/敌军/中立兵种分布，以及和上次调用相比的单位出现、消失、移动、受伤和修复变化。首次查询或地图改变时，还会附加一次缓存的 TMX 结构摘要。
- `rw_map_layout` 读取当前实际加载的 `GameMap` 文件流，安全解析 TMX：地图边界/像素尺寸、瓦片大小、图层、瓦片集引用、内嵌 tile properties、Triggers/UnitObjects 对象和房间 fogMode/revealedMap 设置。使用 `layer="Ground", includeGrid=true` 可取得该层逐行 RLE GID 网格；同理可查 Items、Units 或其他层。
- Ground/Items 的 GID 只有在 TMX 内嵌 tileset tile properties 时才会得到语义标签（例如 `water`, `water-bridge`, `lava`, `cliff-soft`, `large-cliff`, `large-rock`, `block-land`, `res_pool`）。若 tileset 是外部引用且 tile 属性没有嵌入，工具会保留 tileset source/GID，并明确说明属性不可用，不臆测。
- `rw_tactical_map` / `rw_map_layout` 只在 AI 请求时计算；不后台轮询、不自动附带大网格。读取 Ground/Items/Units 全图是按需操作，适合地图加载/变化时或 AI 需要规划路径时调用。
- `rw_screenshot` 是独立的可选视觉检查。它将当前 RWPP 客户端窗口图像作为 MCP image 返回，不会主动将游戏窗口切到前台。建议只在需要核对视觉地形、遮挡、HUD 或识别 TMX 属性无法表达的细节时调用。
- 每个单位还会带 maxHP、攻击距离、MovementType、建造者标记、当前攻击目标，以及 `inCameraViewport`（由 `World.getAllObjectOnScreen()` 得到）。视口标记只表示对象在当前摄像机画面范围内，不等于 fog-of-war 可见。
- 房间 fogMode/revealedMap 是全局配置，不等于每个敌方单位/地图格的实际可见状态；这一点仍需单独研究。

## 探针接口

只读：`/ping` `/state` `/units` `/panel` `/missions` `/buildmenu` `/records` `/tail`
写：`/act?do=move|select|credits|spawn|mission|startmatch|unpause|use|build2|enqueue|moveall`

`/act?do=use` 是空实现——动作对象背后的 handler 本身就是 `return;`，这条路没实现。
生产 / 升级走 `enqueue`（建筑侧 `building.a(entry,false)`），建造走 `build2`（`units.y.a(ctx,type,-1,x,y)`）。
**这两条 2026-11-03 新增，编译通过但游戏内验证未完成**，详见 [UI-MAP.md](UI-MAP.md) 第七节。

## 安全与隐私

- HTTP API 先校验服务器 HMAC 证明，再接受一次性客户端 HMAC 证明；密钥本身不会通过 HTTP 发送。服务拒绝非本地 Host、浏览器 Origin 和非 GET 请求。
- MCP 从 `%USERPROFILE%\.rwpp-probe\probe.token` 读取令牌；游戏与 MCP 应由同一个 Windows 用户启动。
- 默认不记录聊天内容、玩家姓名、键盘按键或光标位置。只有显式设置 `RWPP_PROBE_RECORD_KEYS=1` / `RWPP_PROBE_RECORD_CURSOR=1` 才会记录相应的诊断数据。
- 已移除外部绝对路径 `rwpp-maintain.mjs` 执行入口；PowerShell 不再使用 `ExecutionPolicy Bypass`。
- MCP 会在发出请求前限制动作参数、数值范围和批量点击数量。

## 已知限制

- 探针只绑定 `127.0.0.1`，HTTP API 需要本地随机 Bearer-токен；`/cmd` 和 `/cmdlist` 路由已移除。不要分享 `probe.token`。
- 扩展只在游戏启动时加载，改代码必须重启游戏。
- `/act?do=move` 用的是内部 `e(float,float)`，坐标语义和 `/units` 的世界坐标对不上——**指挥用右键点击，别用它**。
- 合成点击要求游戏窗口在前台且尺寸未变；失焦或 ESC 菜单打开时画面冻结、点击无效。
- **一座建筑只有一条生产队列**，Ctrl+点击只是往同一条队里塞 10 个；要提速得用建造者多造几座工厂。
- 面板格子坐标不能跨面板复用，每次用 `rw_panel_map` 现算。
- 应使用 `rw_map_layout` 读取活动地图 TMX 的真实边界；observedBounds 仅代表当前返回对象的位置范围。
- 若地图引用外部 TSX/tileset 且没有嵌入逐 tile 属性，GID 本身不代表已确认的水域/障碍语义；后续还需从游戏资源包解析对应 TSX。
- 敌方实体的 fog-of-war 可见性没有经过验证；AI 应结合当前窗口截图/游戏可见信息判断能否实际观察到敌人。
- `rw_screenshot` 使用 Windows `PrintWindow` 捕获 RWPP 客户端区；若系统/渲染器拒绝该捕获，会明确报错，不会擅自切换前台或截取其他窗口。

## 文档

| 文件 | 内容 |
| --- | --- |
| [探针说明.md](探针说明.md) | 扩展契约、构建、部署、接口细节 |
| [画面操作指南.md](画面操作指南.md) | 窗口校准、坐标基准、点击纪律、踩过的坑 |
| [UI-MAP.md](UI-MAP.md) | UI 功能 → 底层调用对照，含卡点 |
| [鼠标脚本化调查.md](鼠标脚本化调查.md) | 合成鼠标点击为什么进不去、试过的所有路子 |
| [作战档案/](作战档案/README.md) | 实战复盘：首战、建造流程推导、战役第一关通关 |

## 逆向依据

游戏本体是混淆 Jar（类名可读、方法字段 1~2 字母）。本项目的接口签名全部**对着本机 `game-lib.jar` 用 `javap` 核对**，不靠猜名字。

2026-11-03 吸收了另一位逆向者在 Steam 版上的成果（原生建造配方、建筑侧排产入口、空壳方法清单、`units.av` 命令枚举、`eh` 稳定对象 ID），签名逐条复核通过后写进 [UI-MAP.md](UI-MAP.md) 第七节。混淆映射在同一套（RWPP 与 Steam 版同 `game-lib.jar`），但这些结论来自对方实测，我们这边只验证到菜单枚举。

## 许可证

[MIT](LICENSE) © 2026 blackeeg

仓库里不含游戏本体与游戏资源；使用时请遵守 Rusted Warfare 自身的使用条款。
