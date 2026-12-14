# Antigravity 账号

在 Paseo 里管理 `agy`（Antigravity CLI）的多个 Google 账号：查看每个账号的额度，一键切换 `agy` 的默认登录，不用再回到终端敲 `aswap`。

## 功能

- 账号列表：邮箱、别名、当前账号标记、停用状态、套餐名。
- 卡片样式对齐 Paseo 原生「使用情况」面板：来源图标、套餐徽标、进度条、重置倒计时与具体时间、更新于时间。
- 同时注册为 Paseo 用量来源（icon.svg），在原生「使用情况」面板与侧边栏摘要中直接显示每个账号的 Gemini 与 Claude/GPT 额度。
- 手机端可用：左侧「插件」分区显示账号入口与当前额度，账号页在手机端按紧凑布局渲染，切换弹层自动变底部抽屉。
- 顶部「已使用 / 剩余」开关可切换百分比和进度条的显示方式，设置按主机保存并在手机端同步。
- 打开页面先读磁盘缓存（毫秒级），不会自动联网；点右上角刷新才读取当前账号和 ACP 凭据额度。
- 一键切换账号，切换后立即读取新账号额度。
- 刷新额度只读取当前账号，不切换 agy 登录；其它账号显示上次成为当前账号时的额度快照。
- 添加账号：在 Paseo 终端里打开 `agy login` 完成 Google 授权，再一键 `aswap add` 保存。- 正在运行的 agy 会话列表（模式、目录、账号）。
- 入口：侧边栏账号行、命令面板「Antigravity 账号与额度」、每个 agent 输入框上方的账号胶囊。

## 工作原理

账号数据来自 [antigravity-swap](https://github.com/hrmasss/antigravity-swap)（MIT）的 `aswap` 命令行：

- `aswap list --json --cached` 读取账号、当前账号、别名和运行中的会话。
- `aswap switch <编号>` 切换账号（由 aswap 完成登录写入与校验）。
- `aswap add` 保存当前 agy 登录为一个新账号。
- 额度通过 `agy usage --json` 读取，包含 Gemini 与 Claude/GPT 两个池的 5 小时、每周窗口。agy 的登录是全机唯一的，因此插件不会为了读额度而切换登录：当前账号实时读取；其它账号优先使用本机 `~/.gemini/antigravity-acp/acp_token.json` 的 ACP 凭据直接向 Google 查询（该凭据带 `aicode` scope 和 project），没有 ACP 凭据时展示上次成为当前账号时保存的额度快照。

在 Windows 上，切换只影响新启动的会话；已经在运行的 agy 会话会继续使用启动时的账号。

## 依赖

- 已安装并登录的 Antigravity CLI（`agy`）。
- [antigravity-swap](https://github.com/hrmasss/antigravity-swap)：`uv tool install antigravity-swap`，或从 Releases 下载 `aswap.exe`。
- 已用 `aswap add` 保存至少一个账号。

## 设置与数据

- 可选环境变量：`ASWAP_BIN` 指定 aswap 可执行文件，`ASWAP_HOME` 指定 aswap 数据目录，`AGY_PATH` 指定 agy 可执行文件，`AGY_ACCOUNTS_PROXY` 覆盖额度与登录请求使用的代理。
- 未设置代理时，读取 Paseo 配置中 `agents.providers.antigravity.env` 的 `HTTPS_PROXY`，再回退到进程环境变量。
- 插件通过 `aswap` 执行切换与保存，通过 `agy usage` 读取当前账号额度；不直接读取或保存登录 token。额度结果在内存中缓存 90 秒。
- 支持的 Paseo 版本：>=0.21.1。支持的操作系统：Windows、macOS、Linux（aswap 的 keyring 支持范围与它自身一致）。
