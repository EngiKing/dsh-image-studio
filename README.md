# 图片工坊 · DSH 生图插件

[English](README.en.md) | 简体中文

`dsh-image-studio` 是 DeepSeek Harness（DSH）的本地生图插件：在对话中通过本机 ComfyUI 生图，点击作品在右侧栏预览、用点选 / 框选 / 圈选标注要改的地方，再让助手基于标注做局部修改或整图修改。

![G3 局部编辑前后对比（1280×720）](docs/assets/local-edit-groudon-1280x720.png)

*G3 局部编辑前后对比：左 before，右 after。另一张示例见 [docs/assets/local-edit-cute-square.png](docs/assets/local-edit-cute-square.png)。*

## 核心亮点

- **对话生图 + 右侧栏点选 / 框选 / 圈选标注闭环**：`generate_image` 文生图 → 点击对话里的作品图在右侧栏打开 → 点选 / 框选 / 圈选 → `edit_image` 局部或整图修改 → 不可变新版本与版本谱系。
- **零 npm 依赖**：Host 只用 Node 内置能力（`fetch` / `child_process` / `crypto` / `fs` / `path`），客户端单文件产物 `lib/client.js` 由零依赖脚本 `tools/emit-client.mjs` 从源码生成；不需要 npm install，也没有运行时第三方依赖。
- **无需 ComfyUI 自定义节点的 G3 局部编辑管线**：对标注框裁切并做 8px 对齐、FLUX.2 Klein 4B 参考编辑、羽化贴回原图；选区外逐字节与源图一致，选区超过 60% 自动降级为整图编辑。G3 管线自身不依赖专用局部重绘节点（模型加载所需的通用节点见「前置依赖」）。
- **开箱即用**：自动探测并复用已运行的 ComfyUI，或按配置在 Windows 自动拉起；等待态反馈、版本缩略图、隐私安全边界与中英双语文档齐备。

## 架构

```
浏览器（DSH Client）
  src/client/*  ──tools/emit-client.mjs──▶  lib/client.js   （单文件浏览器 bundle）
        │ 同源 /api/image-studio/* 私有路由
        ▼
Host 插件（src/host/*） ──HTTP──▶  本机 ComfyUI
        │
        └─ src/shared/*（纯逻辑，零依赖，Node 可单测）
```

- **`src/shared`**：选区归一化、几何 / 羽化 / 整图降级阈值、等待状态机、作品清单等纯逻辑（不依赖 Node 或浏览器 API）。
- **`src/host`**：Host 入口与配置中心（`index.js`、`config.js`）、服务（`service.js`、`runner.js`）、HTTP 路由（`routes.js`）、ComfyUI 客户端与后端管理（`comfy-client.js`、`backend-manager.js`）、模型目录（`models.js`）、作品存储（`artifact-store.js`）、图像处理（`image-ops.js` / `image-ops.py`）、PNG 处理、路径与错误。
- **`src/client`**：右侧栏面板（`panel.js`）、对话内图片点击与围栏渲染（`fence.js`、`overlay.js`、`toolview.js`）、客户端 API、纯逻辑与文案。
- **`tools`**：`emit-client.mjs` 零依赖客户端产物构建脚本。
- **`tests`**：`node --test` 单测（共享逻辑、Host 全部模块、客户端纯逻辑与 bundle、打包元数据与文档一致性）。
- **`docs`**：`DETAIL.md` / `DETAIL.en.md` 完整说明与 `docs/assets/` 效果对比图。
- **`experiments`**：历史探针脚本（`klein_local_edit_probe.py`、`phase2_real_backend_retest.mjs`）；临时产物已清理并被 `.gitignore` 忽略。

## 前置依赖

| 组件 | 要求 |
| --- | --- |
| DSH | ≥ 0.3.0-rc.4，网页端（`dsh.client.platform = web`） |
| Node（仅构建 / 测试） | ≥ 22；也可直接用 DSH 自带 Electron 的 Node（`ELECTRON_RUN_AS_NODE=1`） |
| ComfyUI | 0.49.3 验证通过；需能加载 Z-Image-Turbo、Chroma1-HD、FLUX.2 Klein 4B 及文本编码器 / VAE |
| 额外节点 | `UnetLoaderGGUF`（ComfyUI-GGUF，用于 Chroma 与 Klein）；`T5TokenizerOptions`（Chroma 工作流引用） |
| Python | ComfyUI 虚拟环境自带（Windows `.venv\Scripts\python.exe`，其他平台 `.venv/bin/python`），带 Pillow 与 numpy；也可用 `pythonPath` 指定 |

**模型下载与放置**：从 Hugging Face / ModelScope 的模型官方仓库下载，放到 ComfyUI 的模型目录——扩散模型放 `models/diffusion_models/`，文本编码器放 `models/text_encoders/`，VAE 放 `models/vae/`。三族模型的典型文件名：

| 模型族 | 用途 | 典型文件 |
| --- | --- | --- |
| Z-Image-Turbo | 默认文生图（8 步） | z-image 系 `.safetensors`（UNETLoader）、`qwen_3_4b` 文本编码器、`ae.safetensors` |
| Chroma1-HD | 可选文生图（26 步） | chroma 系 `.gguf`（UnetLoaderGGUF）、`t5xxl_fp8_e4m3fn_scaled.safetensors`、`ae.safetensors` |
| FLUX.2 Klein 4B | 局部 / 整图编辑 | flux2-klein-4b 系 `.gguf`（UnetLoaderGGUF）、`qwen_3_4b` 文本编码器、`flux2-vae.safetensors` |

模型文件名不写死：每次启动后从 `/object_info` 动态匹配；匹配不到会给出「未配置 / 未找到模型」的引导。也可用 `modelMap` / `DSH_IMAGE_STUDIO_MODEL_MAP` 显式指定，详见 [docs/DETAIL.md](docs/DETAIL.md)。

## 安装

1. 取得本仓库目录（解压或 `git clone`）。
2. 通过 DSH 插件管理器安装本目录：`plugin_manager install_bundle`（或插件管理器的本地安装入口）。**无需 `npm install` 或构建**，`lib/client.js` 已随仓库提交。
3. 按下方配置 `comfyInstallsDir`（或给 `inputDirectory` / `outputDirectory` 等），重启 / 重新加载 DSH。
4. 在对话里调用 `generate_image`；点击作品图即可在右侧栏标注并用 `edit_image` 修改。

## 配置项

优先级（低 → 高）：**内置默认值 → 插件 `config` → `DSH_IMAGE_STUDIO_*` 环境变量**。布尔值接受 true/false、1/0、yes/no、on/off；`ports` 接受数组或逗号分隔字符串；`modelMap` 接受 JSON 字符串或对象。每个配置项都有同名环境变量（前缀 `DSH_IMAGE_STUDIO_`，如 `DSH_IMAGE_STUDIO_HOST`、`DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR`、`DSH_IMAGE_STUDIO_MODEL_MAP`）。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `host` | `127.0.0.1` | ComfyUI 地址 |
| `ports` | `[8189, 8188]` | 探测端口（按顺序） |
| `autoStart` | `true` | 无实例时是否自动拉起（仅 Windows；其他平台自动降级为连接外部实例） |
| `startPort` | `8188` | 自动拉起的端口 |
| `startupTimeoutMs` / `startupPollMs` | `180000` / `1000` | 启动等待超时与轮询间隔 |
| `comfyInstallsDir` | 空 | ComfyUI 安装目录（其下 `<实例>/ComfyUI` 含 `main.py` 与 `.venv`）；留空只连外部实例 |
| `inputDirectory` / `outputDirectory` | 空 | 共享输入 / 输出目录；留空从外部实例 `/system_stats` 读取 |
| `uploadMaxAgeMs` | `86400000` | 上传临时文件最大年龄（24 小时） |
| `pythonPath` | 空 | ComfyUI Python；默认自动找安装目录下的虚拟环境解释器 |
| `keepComfyOutput` | `false` | 仅调试：让 ComfyUI 把输出保存到共享目录 |
| `runTimeoutMs` / `pollIntervalMs` | `600000` / `800` | 任务超时 / 进度轮询间隔 |
| `clientId` | `dsh-image-studio` | ComfyUI 客户端 id |
| `thumbWidth` | `256` | 缩略图宽度 |
| `maskMinPixels` / `maskMinSide` | `16` / `8` | 蒙版最小像素 / 最小边长 |
| `maxAnnotationBytes` | `25165824`（24 MiB） | 标注请求体上限 |
| `modelMap` | `{}` | 按模型族覆盖模型文件名：`{"zimage":{"unet":"...","clip":"...","vae":"..."},"chroma":{...},"klein":{...}}`（角色 `unet` / `clip` / `vae`） |

完整配置、HTTP 路由与排障见 [docs/DETAIL.md](docs/DETAIL.md)（English: [docs/DETAIL.en.md](docs/DETAIL.en.md)）。

## 平台支持

- **Windows**：支持 `autoStart`（在 `startPort` 拉起 `main.py`）及自启进程的孤儿校验、退出回收（`taskkill /PID <pid> /T /F` 只用在自己拉起的进程树）。
- **macOS / Linux**：支持连接已启动的外部 ComfyUI；`autoStart` 自动降级为连接外部实例并在日志中说明，不会报错崩溃。虚拟环境 Python 默认找 `.venv/bin/python`（可用 `pythonPath` 覆盖）。
- 所有平台都不会停止不是本插件启动的 ComfyUI。

## 隐私边界

- `/api/image-studio/*` 全部要求 DSH 登录态且只允许会话所有者访问；作品 / 标注 ID 严格校验。
- 永不向客户端泄露 attachmentRef、宿主机路径或后端内部地址；不向任何远程服务器发送数据。
- 作品数据只在本机 `%DSH_HOME%\image-studio`（未设置时为 `%USERPROFILE%\.dsh\image-studio`）与 DSH 附件库；上传到 ComfyUI 的临时文件在任务结束时清理，每小时清理 24 小时前残留。
- 本插件不修改、不停止外部已运行的 ComfyUI 进程。

## 开发与测试

```powershell
node tools/emit-client.mjs           # 重新生成 lib/client.js
node tools/emit-client.mjs --check   # 校验产物与源码同步
node --test                          # 全量单测
```

没有系统 Node 时，可设置 `ELECTRON_RUN_AS_NODE=1` 并用 DSH 自带 Electron 的 Node 运行同样的参数。`package.json` 也提供 `npm run build:client`、`npm run check:client`、`npm test` 脚本（仅脚本别名，无依赖安装）。

## 许可证

MIT — 见 [LICENSE](LICENSE)。
