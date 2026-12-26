# 图片工坊（dsh-image-studio）

在 DeepSeek Harness 对话里直接生成图片，点击作品在右侧栏预览、用点选 / 框选 / 圈选标出要改的地方，再让助手基于标注做局部修改或整图修改。Host 调用本机 ComfyUI，Client 只通过同源 `/api/image-studio/*` 私有路由读写作品与标注。

## 功能一览

- **文生图 `generate_image`**：默认模型 Z-Image-Turbo（8 步、`square 1024×1024`），可选 `landscape 1280×720` / `portrait 720×1280`、模型 `chroma`（Chroma1-HD）以及自定义 `negativePrompt`、`seed`。工具结果带作品图片与「点击图片在右侧预览与标注修改」提示。
- **对话内点击作品图**：工具卡片与 Markdown 内联的 `/api/image-studio/artifacts/<id>/image` 图片，左键单击会在右侧栏打开对应作品标签（同一作品只保留一个标签）。右键、带修饰键、已处理过的点击以及面板内图片不会拦截；`blob:` / `data:` / 其他站点图片不会被碰。
- **右侧作品面板**：顶部显示当前版本摘要与作品描述；中间是可交互画布；工具栏提供点选、框选、圈选、清除；下方是修改要求输入框、「让助手修改」「重新生成一张」按钮、等待区与版本缩略图条。
- **局部修改 `edit_image`**：传入 `annotationId` 时，Host 在源图上裁出「标注包围盒 + 上下文外扩 + 8 像素对齐」的局部块，用 FLUX.2 Klein 4B 参考编辑后再贴回原图。贴回时只替换标注区域的羽化权重，**选区外逐字节与源图一致**；输出尺寸与源图相同。选区包围盒面积超过整图 60% 时自动降级为整图编辑，并在结果里标注 `autoFullEdit: true`。
- **整图修改**：不传 `annotationId`（面板上未做选区直接点「让助手修改」）时，Klein 直接基于整图重新生成；「重新生成一张」则会请助手用原提示词重新构图生成一张新作品。
- **版本谱系**：每次修改生成一个不可变新版本（`version` 递增、`parentId` 指向被修改的版本，可从任意旧版本分支）；版本缩略图条只加载 256px WebP 缩略图，不拉全尺寸图。
- **等待反馈**：面板提交后进入等待态，轮询本会话提交时间之后的新作品，并订阅助手会话的 `running` 状态；看到助手结束后若仍无新作品，会明确提示「本轮已结束，未生成新作品，请查看对话」，而不是一直转圈。可随时「取消等待」，取消只停轮询、不会中止助手任务；等待上限 10 分钟。
- **安全边界**：路由全部要求 DSH 登录态且只允许会话所有者访问；作品 ID / 标注 ID 严格校验；永不向客户端泄露 attachmentRef、宿主机路径或后端内部地址；上传到 ComfyUI 的临时文件在任务结束时清理，并每小时清理 24 小时前的残留。

## 环境要求

| 组件 | 要求 |
| --- | --- |
| DSH | ≥ 0.3.0-rc.4，网页端（`dsh.client.platform = web`） |
| Node（构建/测试） | ≥ 22；可直接用 DSH 自带 Electron 的 Node 运行（设置 `ELECTRON_RUN_AS_NODE=1`） |
| ComfyUI | 0.49.3 验证通过；需能加载 Z-Image-Turbo、Chroma1-HD、FLUX.2 Klein 4B 及其文本编码器 / VAE |
| 额外节点 | `UnetLoaderGGUF`（ComfyUI-GGUF，用于 Chroma 与 Klein）；`T5TokenizerOptions`（Chroma 工作流引用） |
| Python | 自动拉起时使用 ComfyUI 安装目录自带虚拟环境的解释器（Windows：`.venv\Scripts\python.exe`，其他平台：`.venv/bin/python`），带 Pillow 与 numpy（ComfyUI 环境已具备）；也可用 `pythonPath` 指定 |

插件不假设任何本机固定目录，请按「配置项」设置（插件 `config` 或 `DSH_IMAGE_STUDIO_*` 环境变量）：

- ComfyUI 安装目录：设置 `comfyInstallsDir`（`DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR`）为含 `<实例>/ComfyUI`（有 `main.py` 与 `.venv`）的目录；留空则只连接已运行的 ComfyUI，不自动拉起
- 共享目录：`inputDirectory` / `outputDirectory`（`DSH_IMAGE_STUDIO_INPUT_DIRECTORY` / `DSH_IMAGE_STUDIO_OUTPUT_DIRECTORY`）；留空时从外部已运行实例的 `/system_stats` 启动参数里读出实际 input/output 目录
- 作品数据目录：`%DSH_HOME%\image-studio`（未设置 `DSH_HOME` 时为 `%USERPROFILE%\.dsh\image-studio`）

## 后端探测与所有权

- 启动时探测 `ports`（默认 `[8189, 8188]`）。任一端口已有 ComfyUI：直接复用，**视为外部进程，永不停止**。
- 都没有且 `autoStart: true`：在 `startPort`（默认 8188）拉起 `main.py --port <port> --listen 127.0.0.1 --disable-auto-launch --input-directory <input> --output-directory <output>`，并在数据目录写入 `backend.pid`（包含 PID、端口、`processCreationTime`、实例目录等）。
- DSH 重启后若 8188 仍被自己上次拉起的实例占用：读取 `backend.pid`，仅当 PID 存活且命令行匹配同一 `main.py` / 端口、且 `processCreationTime` 与记录一致时才接管；**`processCreationTime` 缺失或为空时一律不接管**，避免 PID 复用误杀无关进程。
- 插件卸载 / DSH 退出时只停止自己拉起并持有的那一个 PID；不是自己启动的 ComfyUI 不会被动到。
- 工作流里使用的模型文件名不是硬编码，而是每次启动后从 `/object_info` 动态解析；缺节点或模型会返回可读错误（`NODE_MISSING` / `MODEL_MISSING`）。
- 同一 DSH 进程内生成与修改串行排队，显存里切换模型族前会调用 ComfyUI `/free` 卸载旧模型（仅当队列为空）。

## 工具契约

### `generate_image`

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `prompt` | string（必填） | 画面的正向描述 |
| `model` | `auto` \| `zimage` \| `chroma`，默认 `auto` | `auto` 等于 `zimage`；`chroma` 为 Chroma1-HD 26 步 |
| `aspect` | `square` \| `landscape` \| `portrait`，默认 `square` | 1024×1024 / 1280×720 / 720×1280 |
| `negativePrompt` | string，可选 | 自定义负向提示词 |
| `seed` | 整数 1..2147483647，可选 | 省略时随机 |

### `edit_image`

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `instruction` | string（必填） | 修改要求。带 `annotationId` 时必须是「局部自洽」的视觉描述：模型实际只看到局部裁切块，不能出现“她/它/左边那个/原图”等依赖全图的指代 |
| `sourceArtifactId` | `art_<uuid>`，可选 | 要修改的作品；省略时取当前会话最新作品 |
| `annotationId` | `ann_<uuid>`，可选 | 来自右侧面板的标注；必须属于源作品且属于同一会话 |
| `seed` | 整数 1..2147483647，可选 | 省略时随机 |

工具返回（同时也是卡片 `presentationMeta` 的来源）：`artifactId, rootId, parentId, version, action, model, prompt, instruction, width, height, seed, sourceArtifactId, annotationId, editMode, cropRect, featherRadius, autoFullEdit, reason, imageUrl, thumbUrl, metaUrl, createdAt, durationMs, taskId, attachment, markdown`。`markdown` 是围栏块 ```` ```image-studio-artifact\n<作品 ID>\n``` ````：助手把它原样写进最终答复后，客户端注册的 `conversation.chat.markdown.fence` 层会把该语言渲染成可直接显示的图片（不是普通 Markdown 图片语法——DSH 会把以 `/` 开头的普通图片地址当作工作区文件路径，导致「图片无法预览」）；点击即可在右侧栏打开。客户端注册的围栏层只接受合法的 `art_...` ID，流式未闭合或内容非法时回退为普通代码块。

## 右侧栏标注与修改流程

1. 点击对话里的作品图，右侧打开「图片工坊」标签（地址形如 `dsh-resource://image-studio/artifact/<artifactId>`，重开 DSH 后标签可恢复）。
2. 选工具：**点选**（单击目标位置，自动生成点选窗口并显示实际虚线裁切框）、**框选**（按住拖动矩形）、**圈选**（依次点击添加顶点，双击或点「闭合选区」，至少 3 个不重复顶点）。新标注会替换旧标注；「清除」清空。画布坐标按实际显示矩形归一化到原图，再经 8px 网格 / 最小边长 / 非退化等校验。
3. 输入修改要求，点「让助手修改」：
   - 无选区：不创建标注，请求文本注明按整图修改；
   - 点选：不需要蒙版；框选 / 圈选：在源图尺寸的离屏画布导出黑白蒙版（白=可修改），并导出同尺寸标注预览图；
   - `POST /api/image-studio/annotations` 保存标注（Host 会用 Pillow 校验蒙版非空且面积不过小），随后把「作品 ID + 版本号 + 标注 ID + 选区说明 + 用户原话」与标注预览图作为一条用户消息入队发送给助手；
   - 助手会调用 `edit_image` 并把新版本写入作品库，面板轮询到后自动切换并清空指令。
4. 「取消等待」只停止面板的轮询与订阅，当前作品与助手任务都不受影响。离开面板会清理所有计时器与订阅。

## HTTP 路由（同源，`auth: required`，仅会话所有者）

前缀 `/api/image-studio`（`registerImageStudioRoutes`）：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /artifacts/<id>` | 作品详情：`{ artifact, lineage }`（`lineage` 为同谱系版本摘要升序） |
| `GET / HEAD /artifacts/<id>/image[?thumb=1]` | 全尺寸 PNG（按实际存储嗅探 `Content-Type`），或 `thumb=1` 时 256px WebP 缩略图；`Cache-Control: private, max-age=31536000, immutable` |
| `GET /sessions/<sessionId>/artifacts?limit=20` | 该会话作品摘要（最新在前，`limit` 默认 20、上限 100） |
| `POST /annotations` | JSON `{ sessionId, artifactId, kind, geometry, maskPngBase64?, annotatedPngBase64? }`，返回标注 ID、包围盒、裁切框、羽化半径、`autoFullEdit` 等；请求体上限 48MB |

错误统一为 `{ "error": { "code", "message", "details"? } }`，不暴露宿主机路径或内部堆栈。蒙版/标注预览必须是与源图同尺寸的合法 PNG；蒙版不能为空或过小。

## 数据与隐私

- 全尺寸作品 PNG 由 DSH 附件服务保存（`ctx.get('attachments').saveImage`），作品元数据只存 `meta.json` 与约 256px 的 `thumb.webp`，不把大图重复写入作品目录。
- 入库附件前会**剥离 PNG 的 `tEXt/iCCP/eXIf/pHYs/tIME` 等辅助块**（只保留 `IHDR/PLTE/IDAT/IEND/tRNS`）。原因：DSH 附件规范化遇到携带元数据的 PNG 会重编码为 JPEG（实测 1024×1024 约 104KB、有损）；剥离后无元数据 PNG 可原样透传，后续局部编辑读取的源图仍是像素无损的 PNG。
- 所有数据只在本机：`%DSH_HOME%\image-studio\artifacts\<id>\`、`%DSH_HOME%\image-studio\annotations\<id>\`、`tmp/`、`backend.pid`；DSH 附件库位于你现有的 DSH 数据目录。插件不向任何远程服务器发送数据。
- 本地编辑的临时文件（源图、裁切块、生成块、贴回图）都在任务结束的 `finally` 里删除；请求取消（`exec.signal`）后不会继续写作品。

## 配置项（apply 的 config 对象）

优先级（低→高）：内置默认值 → 插件 `config` → 环境变量 `DSH_IMAGE_STUDIO_*`。布尔值接受 true/false、1/0、yes/no、on/off；`ports` 接受数组或逗号分隔字符串；`modelMap` 接受 JSON 字符串或对象。

- 通用：`dataDir`、`dshHome`
- 后端：`host`（默认 `127.0.0.1`）、`ports`（默认 `[8189, 8188]`）、`autoStart`（默认 `true`；仅 Windows 支持自动拉起，其他平台自动降级为连接外部已启动的 ComfyUI 实例）、`startPort`（8188）、`startupTimeoutMs`（180000）、`startupPollMs`（1000）、`comfyInstallsDir`（默认空：不假设任何本机目录）、`inputDirectory`、`outputDirectory`、`uploadMaxAgeMs`（86400000）、`pythonPath`（默认空：自动查找安装目录下的虚拟环境）
- 服务：`keepComfyOutput`（默认 `false`，仅调试时让 ComfyUI 保存输出到共享 output 目录，正常只用 PreviewImage 临时节点）、`runTimeoutMs`（默认 600000）、`pollIntervalMs`（默认 800）、`clientId`（`dsh-image-studio`）、`thumbWidth`（256）、`maskMinPixels`（16）、`maskMinSide`（8）、`maxAnnotationBytes`（默认 24 MiB）
- 模型：`modelMap` 按模型族覆盖 `/object_info` 候选匹配，形如 `{"zimage":{"unet":"...","clip":"...","vae":"..."},"chroma":{...},"klein":{...}}`（角色：`unet` / `clip` / `vae`）

环境变量与配置项一一对应：`DSH_IMAGE_STUDIO_HOST`、`DSH_IMAGE_STUDIO_PORTS`、`DSH_IMAGE_STUDIO_AUTOSTART`、`DSH_IMAGE_STUDIO_START_PORT`、`DSH_IMAGE_STUDIO_STARTUP_TIMEOUT_MS`、`DSH_IMAGE_STUDIO_STARTUP_POLL_MS`、`DSH_IMAGE_STUDIO_COMFY_INSTALLS_DIR`、`DSH_IMAGE_STUDIO_INPUT_DIRECTORY`、`DSH_IMAGE_STUDIO_OUTPUT_DIRECTORY`、`DSH_IMAGE_STUDIO_UPLOAD_MAX_AGE_MS`、`DSH_IMAGE_STUDIO_PYTHON_PATH`、`DSH_IMAGE_STUDIO_KEEP_COMFY_OUTPUT`、`DSH_IMAGE_STUDIO_RUN_TIMEOUT_MS`、`DSH_IMAGE_STUDIO_POLL_INTERVAL_MS`、`DSH_IMAGE_STUDIO_CLIENT_ID`、`DSH_IMAGE_STUDIO_THUMB_WIDTH`、`DSH_IMAGE_STUDIO_MASK_MIN_PIXELS`、`DSH_IMAGE_STUDIO_MASK_MIN_SIDE`、`DSH_IMAGE_STUDIO_MAX_ANNOTATION_BYTES`、`DSH_IMAGE_STUDIO_MODEL_MAP`。

## 常见问题排查

| 现象 | 排查 |
| --- | --- |
| 工具报后端不可用 / `BACKEND_UNAVAILABLE` | 本机 8188/8189 无 ComfyUI 且自动启动失败：确认 `comfyInstallsDir` 下有含 `main.py` 与虚拟环境 Python（Windows 为 `.venv\Scripts\python.exe`，其他平台为 `.venv/bin/python`）的安装目录，或设置 `pythonPath`，或手动启动 ComfyUI 后重试 |
| `NODE_MISSING` | ComfyUI 缺少工作流所需节点：装好 ComfyUI-GGUF（`UnetLoaderGGUF`）等自定义节点并重启后端 |
| `MODEL_MISSING` | 模型未放入 ComfyUI 的 `models/diffusion_models`、`text_encoders`、`vae` 等目录，或文件名不符合对应模型族特征（Z-Image / Chroma / Klein、qwen_3_4b / t5xxl、ae / flux2-vae）；也可用 `modelMap` 显式指定文件名 |
| 生成超时 | 首次加载大模型较慢；可用 `seed` 重试，或调大服务端 `runTimeoutMs`；确认显存足够（切换模型族会自动 `/free`） |
| 面板提示「本轮已结束，未生成新作品」 | 助手这轮没有调用 `edit_image`/`generate_image`：请查看对话里助手的回复（例如模型名不可用、工具被拒绝等），再重新提交 |
| 图片很慢才出 / 点击图片没反应 | 确认点击的是本插件作品路由图片（`/api/image-studio/artifacts/<id>/image`），且是左键单击且未按修饰键；其他图片不受影响 |
| 局部修改后选区外有变化 | 设计上不会：请查看工具返回的 `editMode` 是否为 `local`；若 `autoFullEdit: true`（选区占比 > 60%）表示已按整图重画 |

## 卸载 / 回滚

- 在 DSH 插件管理器中禁用或移除本插件即可停止路由、工具与卡片；本插件**不会**修改或停止外部正在运行的 ComfyUI 进程。
- 如需彻底清除作品：删除 `%DSH_HOME%\image-studio` 目录；已存入 DSH 附件库的图片按 DSH 的附件管理方式处理。ComfyUI 安装目录本身不受影响。
- 回滚版本：重新安装旧版本包即可，数据格式带版本号校验，不兼容时工具会报 `STORE_FAILED` 而不会损坏旧文件。

## 开发与验证

- 纯逻辑在 `src/shared`（选区归一化、几何/羽化/整图降级阈值、等待状态机、作品清单），Host 在 `src/host`，Client 在 `src/client`。
- 客户端产物 `lib/client.js` 由零依赖脚本 `tools/emit-client.mjs` 生成（只支持本项目的 ESM 子集：跨行命名/命名空间导入与行首命名导出；禁止 `export default`、re-export 与 `react` 之外的裸导入）。修改客户端或共享模块后运行：
  - `node tools/emit-client.mjs` 重新生成；`node tools/emit-client.mjs --check` 校验同步（单测也会逐字节校验）。
  - `node --test` 运行全量单测（在无 Node 的环境下用 DSH 自带 Electron 的可执行文件：`ELECTRON_RUN_AS_NODE=1 <DSH 可执行文件> --test`）。
- 单测覆盖：共享几何/清单/等待机、Host 全部模块（含路由鉴权、路径安全、进程所有权、PNG 元数据剥离）、客户端纯逻辑与 bundle 注册/点击拦截、打包元数据与 locale/docs 一致性。

## 键盘操作与稳定性细节

- 标注画布可聚焦：方向键移动虚拟光标（按住 Shift 加速），Enter / 空格按当前工具落点或确认选区；多边形工具下 Shift+Enter 闭合；Backspace 撤回最后一个顶点；Esc 取消当前草稿或拖拽。
- 图片加载失败时禁止标注与提交，并提供「重试加载图片」；轮询新作品遇到临时网络错误只显示提示并继续重试，直到超时或收到结果。
- 「取消等待」只停止自动检查与切换，不会取消助手回合。自动启动的后端进程在 Windows 上用 `taskkill /PID <pid> /T /F` 回收自家进程树；外部已有的 ComfyUI 一律不碰。
