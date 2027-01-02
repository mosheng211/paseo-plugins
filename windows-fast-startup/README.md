# Paseo Windows Fast-Startup Optimizer

将 Windows 版 Paseo 桌面端启动从 **28~39 秒** 优化至 **~0.43 秒（热启秒开）/ ~6 秒（全冷启）**。

## 根因定位

1. `desktop-settings.json` 默认 `keepRunningAfterQuit: false`：每次关闭桌面端都会终止内建 daemon，导致下次打开必须完整冷启动。
2. `app.asar` 内 `plugins/compiler.js` 无磁盘编译缓存且 `DEFAULT_POOL_SIZE = 2`：每次 daemon 启动都会通过 `esbuild` + 完整 `typescript` 编译器从零重编所有已启用用户插件（15 插件冷编译实测 **29.7s**）。
3. `plugins/runtime.js` 默认 `DEFAULT_LAUNCH_CONCURRENCY = 4`：插件子进程串行分批启动，且 `bootstrap.js` 在所有插件就绪前阻塞 WebSocket 连接。

## 优化效果（实测，Paseo v0.23.3，15 个用户插件）

| 场景 | 优化前 | 优化后 | 提升 |
| --- | --- | --- | --- |
| 桌面端重开（daemon 常驻） | 28.8s ~ 38.7s | **~0.43s** | **~67x** |
| daemon 全冷启动到 UI 就绪 | 28.8s ~ 38.7s | **5.25s（总 6.07s）** | **~5.5x** |
| 15 用户插件编译耗时 | 29,665ms | **113ms**（磁盘缓存命中） | **262.5x** |

## 文件说明

- `scripts/paseo-asar-patcher.mjs`：零依赖 Electron ASAR 补丁器（完整保留 Pickle 对齐与 SHA256 块校验），注入持久化插件编译缓存（`%USERPROFILE%\.paseo\plugin-compile-cache\v1\`，基于源码/锁文件/daemon 版本指纹自动失效，支持 `PASEO_DISABLE_PLUGIN_COMPILE_CACHE=1` 绕过）+ 提升 `DEFAULT_POOL_SIZE` (2→6) 与 `DEFAULT_LAUNCH_CONCURRENCY` (4→16)。
- `scripts/optimize-paseo-windows.ps1`：一键应用、状态检查与完整回滚脚本。
- `scripts/start-paseo-daemon-hidden.vbs`：Windows 登录无黑框静默预热 daemon 封装。
- `scripts/apply-asar-detached.ps1`：脱离 Paseo 进程树自动停机、替换 `app.asar` 并重启 Paseo 的独立脚本。

## 快速使用

```powershell
# 1. 热启动秒开 + 预热编译缓存 + 构建已校验的 staged app.asar（Paseo 运行时可直接执行）
powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\optimize-paseo-windows.ps1" -Mode Live

# 2. 激活 app.asar 冷启动补丁（会自动备份 app.asar.bak-<ver> 并重启 Paseo；Paseo 升级后重跑即可）
powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\optimize-paseo-windows.ps1" -Mode ApplyAsar

# 3. 查看状态 / 完整回滚
powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\optimize-paseo-windows.ps1" -Mode Status
powershell -NoProfile -ExecutionPolicy Bypass -File ".\scripts\optimize-paseo-windows.ps1" -Mode Rollback
```
