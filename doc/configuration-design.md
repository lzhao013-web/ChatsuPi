# 配置与存储分层

适用版本：0.8.0。目标平台为 Windows、macOS、Linux，当前实际运行和安装验证以 Windows x64 为主。配置按复用范围和修改影响分层，不为每个界面复制一份资源，设计取舍见[设计原则](design-principles.md#2-配置分层按归属保存而不是到处复制)。

## 1. 层级与唯一来源

| 层级 | 类型与入口 | 内容 | 唯一存储 |
| --- | --- | --- | --- |
| 全局 | GlobalConfiguration，global.save | 全局连接、模型配置、多份用户人设、应用背景、默认选择、全局修订版本 | config/global/config.json |
| 全局预设 | GlobalPreset、ModuleTemplate，preset.* | 创建实体时使用的模块组合，不参与运行时继承 | config/global/presets.json |
| 模块目录 | ModuleDescriptor | 可信模块元数据与表单描述，不是用户配置副本 | 模块定义，启动时注册 |
| 全局凭据 | connection.key、search.key | 模型连接 Key、Tavily/Exa Key | data/credentials/vault.sqlite，safeStorage 加密 |
| 实体 | Entity、ModuleInstance，entity.save | 显示名、头像等外观引用、模块实例、默认开关、实体模块配置 | config/entities/<id>.json |
| 会话 | SessionSettings，session.settings | modelProfileId、userPersonaId、workspaceDirectory、thinkingLevel | conversations.sqlite 的 sessions.settings_json |
| 会话上下文 | SessionContext | 纳入集合、工具开关、贡献覆盖、名称覆盖、注入与位置等 | sessions.context_json |
| 会话消息 | ChatMessage | 可编辑消息与初始化来源 | sessions.messages_json |
| 会话授权与工具历史 | ToolGrant、ToolGroup | 范围授权、调用组参与状态与位置 | tool_grants、tool_groups |
| 运行 | RunRecord、RunStep、ToolCallRecord | 冻结输入、逐次请求、步骤正文与公开思考、接口用量、工具调用与终态 | chat_runs、request_snapshots、run_steps、tool_calls |

作用层级和文件类别不是同一个维度。会话设置是会话数据的一部分，不另拆到全局配置目录。运行快照保存当时解析后的模型与人设，属于只读证据，不是第二份可编辑配置。

### 界面入口与作用范围

左侧顶部固定“新建实体”和“预设库”，底部固定全局设置，只有中间的实体与会话列表独立滚动。当前实体行保留新建会话的“＋”，实体设置与删除实体收进“⋯”更多菜单。实体设置用「基本信息」和「模块装配」标签分别编辑名称、头像和模块。切换标签保留草稿，底栏提供统一的保存与另存为预设入口。更多菜单支持键盘操作，删除仍需确认并检查活动运行及关联会话。

会话顶栏始终保持单行。左侧显示实体头像、实体名和会话名。右侧的“会话设置”统一管理模型、用户人设和工作目录，“上下文”打开侧栏，“更多会话操作”提供手动插入消息和历史请求。上下文侧栏从顶栏下方展开，先展示模块参与，再展示内容与覆盖。存在工具模块或工具记录时，侧栏提供“工具与授权”入口。“正文 · 跟随实体”和“正文 · 本会话覆盖”只描述正文来源，注入位置、模板模式和参与状态仍可分别恢复。

### 设置按归属分组，作用范围保持独立

“全局设置”使用分组导航：

- **应用**：模型配置、运行预算、外观。
- **模块**：用户人设、网络工具。只有声明全局设置的模块才显示入口，不依赖当前实体是否装配该模块。

用户人设页管理人设库和新会话默认人设，左侧选择人设，右侧编辑称呼与背景。网络工具页独立保存 Tavily、Exa 凭据。搜索后端和能力开关仍属于实体的 Web 工具模块，关系说明仍属于实体的用户人设模块。会话继续选择模型、人设和工作目录。

普通配置切换页面时保留草稿，底部固定显示保存状态和操作。“保存并继续”保存所有页面的普通配置及待保存的模型连接凭据，留在设置中。“保存全局设置”保存后关闭。搜索凭据单独保存，不会顺带提交其他页面的草稿。切换页面或搜索服务前，未保存的搜索 Key 需要确认放弃。

会话设置提供“管理模型配置”和“管理用户人设”，直接进入对应全局页面。关闭或保存全局设置后返回会话设置，保留尚未保存的会话选择与目录。

模块通过可序列化的 `globalSettings` 声明编辑器标识、标签、说明和保存方式，设置中心据此生成模块导航。模块目录中的 `editor` 继续描述实体级表单。专用全局编辑器在前端集中登记，核心不按具体模块 ID 生成页面。

本次调整设置归属与界面组织，不变更 `GlobalConfiguration` 的字段、配置版本、文件布局或凭据库，无需数据迁移。人设仍以稳定 ID 被会话引用，凭据仍统一加密保存，预设不复制人设库或凭据。

### 图片外观

全局 `appearance.background` 保存应用背景图片 ID，实体的 `appearance.avatar` 保存头像引用。预设及会话不保存外观。实体的旧 `appearance.cover` 引用及素材继续保留，界面不再提供封面编辑和展示。图片外观与角色设定模块无关。素材保存到 XDG 数据目录的 `assets/images`，不写入模型请求。选择、移除和省略外观字段时的规则见 [图片外观说明](guides/appearance.md)。

### 全局模型

连接保存服务类型、接口地址和鉴权方式。模型配置保存连接 ID、供应商模型 ID、最大输出 Token、Temperature、可选默认思考强度（`thinkingLevel`）和可选的模型能力覆盖（含思考控制协议 `capabilities.thinkingControl`）。多个模型配置可以共用一个连接和凭据。同一供应商模型可以创建不同参数的配置。

日常切换模型时，点击输入框底栏主按钮左侧的模型 ID。列表以供应商模型 ID 为主，辅以连接名和配置名，方便区分使用同一模型的不同配置。对于支持思考控制或已设置思考强度的模型，模型 ID 左侧同时提供紧凑的思考强度快捷切换，用于按当前会话覆盖默认思考强度或恢复“跟随模型默认”/“跟随服务端默认”。选择后立即保存，只影响当前会话的下一次请求。生成中仍显示当前模型与思考强度，但不可切换。草稿、历史消息、上下文、其他会话和已有请求快照保持不变。如果需要同时调整模型、思考强度、人设或工作目录，仍可通过“会话设置”统一修改和保存。

在“全局设置 → 应用 → 模型配置”中管理连接和模型：

- 左侧选择提供方连接，右侧统一管理地址、凭据和该连接下的多个模型。默认打开当前会话模型所属的连接，没有当前会话时使用新会话默认模型所属的连接。
- 新建连接后可一起填写地址和 Key，点击“保存并继续”后获取模型列表。Key 仍按连接 ID 独立加密保存，不进入配置 JSON。设置保存成功但凭据保存失败时，界面明确说明部分保存结果，并保留待修正的 Key。
- “获取模型列表”从已保存的连接读取可用模型，可筛选、多选添加。已有模型标为“已添加”，不会重复导入。服务不提供列表、列表为空或请求失败时，可用“手动添加模型”填写模型 ID。
- 最大输出、Temperature、默认思考强度和能力覆盖收在“生成参数与模型能力”中。“复制配置”保留这些参数并创建新的配置 ID，适合给同一模型保存不同参数。
- 新会话默认模型、会话设置和新建实体中的模型选项也按连接分组，显示配置名称与实际模型 ID。

会话只能选择全局模型配置，不提供自定义接口、Key、最大输出或 Temperature；思考强度遵循“模型设默认，会话可选覆盖”规则，未覆盖时跟随模型默认，切换模型后若旧覆盖不被新模型支持，保留原设置并在输入区提示修正或恢复默认，不静默删改。新会话默认选择只在创建时使用，修改默认值不会切换已有会话。修改某个已引用模型配置影响后续运行，当前运行和旧快照不变。

模型列表通过只读的 `ChatApi.connectionModels(connectionId)` 获取，不修改模型配置。主进程只使用已保存的连接和该连接的凭据。Anthropic 查询官方 `/v1/models` 并读取后续页，OpenAI 兼容接口在已配置的地址下查询 `/models`。请求不跟随重定向，无鉴权连接不发送 Authorization。列表请求有 20 秒总时限和单页 2 MiB 响应限制，错误不透传服务响应正文。获取列表只在用户点击时发生，不自动导入参数或覆盖现有配置。

连接 ID 是凭据归属依据。已有连接的服务类型与地址不能原地改写，需要新建连接，避免将旧 Key 发给新地址。鉴权方式可以显式切换，无鉴权请求不读取 Key。删除被模型引用的连接或被会话引用的模型会被拒绝。

### 上下文窗口自动识别

在原有模型配置中填写连接和供应商模型 ID，即可自动解析上下文窗口，无需另选目录模型。

1. `capabilities.contextWindow` 有值时，使用手动覆盖。清空后恢复自动识别。
2. 接口地址匹配 Pi 内置平台时，只查询该平台的精确模型 ID。地址匹配比较协议、主机、端口和路径边界。
3. 自定义中转地址按精确模型 ID 查询 Pi 目录。只有所有同名条目的窗口一致时才采用，并标为目录参考值。
4. 模型 ID 未收录，或同名条目的窗口不同，显示“窗口未知”。可在“模型能力（可选）”中填写服务的实际值。

目录直接来自 `@earendil-works/pi-ai`，随依赖版本更新。解析过程不额外联网，不把推导值写回用户配置。聊天区展开上下文用量后可查看窗口来源。目录参考值不代表中转服务公布的实际限制。

目录推导值用于窗口展示。兼容接口的运行时窗口仍以显式覆盖为准，避免 SDK 根据参考窗口缩小原有请求的最大输出。连接地址、鉴权方式、请求模型 ID、接口协议、最大输出参数与 Temperature 保持原配置。Anthropic 继续使用原有目录校验。

输入框下方的状态区区分当前已保存输入的估算和最近请求的接口用量。思考、步骤记录与统计范围见 [思考、工具步骤与上下文用量](guides/chat-display.md)。

### 全局用户人设

在“全局设置 → 模块 → 用户人设”中维护多份人设，保存 ID、称呼和背景。在“会话设置 → 使用用户人设”中选择一份，也可以明确不选择，点击“保存会话设置”后生效。用户人设模块仍按实体装配，但配置版本 2 只保存 relationship，名称与背景由 ModuleSessionScope.userPersona 提供。

会话贡献与名称覆盖规则保留，切换人设不会自动清空覆盖。旧消息、开场白和历史快照不重写。没有选择人设时，启用模板若引用缺少的 {{user}} 会明确报错。新建实体时可为首个会话选择人设，带此变量的开场白须选择有效人设，或先修改、停用开场白。为已有实体新建会话仍使用全局默认选择。

### 会话文件目录

文件模块配置版本 2 只保存 read、list、search。ModuleSessionScope.workspaceDirectory 来自会话，不再从实体配置读取。

未选择目录时明确标为未配置。目录变更须等待当前运行结束，撤销当前会话文件模块的已保存授权，不改变其他会话或 Web 工具身份。保存目录不是授权执行，实际调用仍有路径检查和用户批准。

## 2. XDG 目录

遵守 XDG Base Directory Specification 的配置、数据、状态和缓存分类。环境变量值必须是当前平台的绝对路径，相对值按规范忽略。

| 变量 | 未设置或为空时的默认目录 | ChatsuPi 用途 |
| --- | --- | --- |
| XDG_CONFIG_HOME | ~/.config | chatsupi/global/config.json、chatsupi/global/presets.json、chatsupi/entities/ |
| XDG_DATA_HOME | ~/.local/share | chatsupi/conversations.sqlite、chatsupi/credentials/、chatsupi/assets/images/ |
| XDG_STATE_HOME | ~/.local/state | chatsupi/electron/、显式开发验证数据 |
| XDG_CACHE_HOME | ~/.cache | chatsupi/electron/ 中的磁盘缓存 |

Windows 也采用该项目约定，~ 由系统用户主目录解析，例如 C:\Users\<用户>\.config\chatsupi。不把 POSIX 分隔符或 Windows 盘符写死在业务层。

CHATSUPI_USER_DATA 是测试或显式隔离根目录，在其下面分为 config、data、state、cache，同时从根目录下的 chatsupi.sqlite 检查旧格式。它覆盖所有 XDG 路径，避免测试接触真实配置。

Electron 的 userData 和 sessionData 都指向持久 state/electron。只通过 disk-cache-dir 把可重建磁盘缓存放到 cache/electron。Windows 的 safeStorage 依赖 Local State，首次迁移会在目标不存在时保留旧文件，不将其归类为缓存。清理 cache 不应破坏凭据。

## 3. 持久化与迁移

全局关联资源放在一个 JSON 文件内，通过一次替换保存，避免连接与模型分文件后的部分更新。实体按 ID 分文件。

ConfigFiles 是文件边界，ChatStore 是会话事务边界。配置变更在同一 SQLite 事务中写入 config_publications 队列，提交后以临时文件、刷写和原子重命名发布。发布完成后移除队列记录。队列不是第二份设置入口。

启动先恢复未发布记录。文件已是目标内容时只清理队列，原内容指纹不符时停止并提示冲突，不覆盖外部修改。此机制提供应用中断恢复，不把跨文件操作宣称为单个文件系统事务。

配置优先通过界面管理。手工修改已有文件应关闭应用、保留 ID 和结构并更新 revision。没有文件监视或任意配置文件导入功能，新增实体不能仅靠在 entities 目录放一个 JSON 文件。

数据库版本 7 引入配置分层，版本 8 增加预设初始化标记，当前版本为 9。支持从版本 1 至 8 按顺序迁移。下面的分层迁移适用于版本 1 至 6：

1. 关闭旧程序。仅当新聊天库不存在时，通过 SQLite backup 复制旧库，保留旧库不删除。
2. 目标配置已存在而新聊天库缺失时拒绝自动覆盖，要求用户一起迁移配置和数据。
3. 按内容与连接身份提取模型和人设，建立稳定 ID 引用。不同生成参数保留为不同模型配置，不按同名人设合并不同背景。
4. 将文件目录移入其实体的已有会话，后续新会话的目录仍为空。迁移已禁用文件工具的身份，保留开关。
5. 保留消息、上下文覆盖、名称覆盖、开场白来源和旧请求快照。原工具授权清除，需要按新归属重新批准。
6. entity_refs 只保留实体身份用于关系约束。移除旧实体配置列、默认模型表及聊天库内凭据表。
7. 凭据先正常解密，再写入独立加密存储。失败时停止，不改成明文，不删除源库。
8. 旧技术验证记录移至 state/development-probe.sqlite。新验证台记录也独立存放，正式入口仍隔离。

版本 7 到 8 只增加一次性预设库初始化，实体、会话、覆盖和授权不重写。预设正文保存到 JSON，数据库仅记录初始化标记。详见 [用户预设与模块目录](reference/presets-design.md)。

版本 8 到 9 增加运行的回复归属与生成步骤记录，从既有模型消息、替换目标和冻结输入恢复能够确认的关联，不改写历史请求或工具上下文位置。

备份时需关闭程序并同时保留 config、data 及凭据所需的 state/electron。SQLite 开启 WAL，运行时只拷贝主 sqlite 文件不是可靠备份。加密凭据可能绑定系统用户与平台，不承诺跨机器直接解密，跨平台迁移可能需要重新输入 Key。

## 4. 平台与验证声明

- Windows、macOS、Linux 是设计目标，不仅为 Windows 设计后再移植。
- 路径解析对三平台分别做纯规则测试。真实文件权限、密钥环、原生依赖、签名、安装和卸载仍需各平台实机验证。
- Linux 若仅提供 basic_text 凭据后端，拒绝保存与读取 Key，不使用明文降级。
- 打包配置提供 Windows NSIS、macOS DMG/ZIP、Linux AppImage 目标。目标声明不代表构建或安装已验证。
- 本轮桌面与安装验收在 Windows x64 后台进行。macOS/Linux 实际兼容验收在开发尾声执行。

## 5. 实现位置

- packages/core/src/contracts/configuration.ts：明确命名的全局资源、会话设置与模块会话作用域。
- packages/core/src/storage/paths.ts：平台路径和 XDG 解析。
- packages/core/src/storage/config-files.ts：分层 JSON 与待发布恢复。
- packages/core/src/storage/migrate-configuration.ts：旧配置归属迁移。
- apps/desktop/src/main/storage.ts：SQLite 备份、凭据及验证记录迁移装配。
- GlobalSettings.tsx、ProviderModels.tsx：分组设置中心与按连接管理模型。
- chat/settings/ModuleSettings.tsx、NetworkSettings.tsx、PersonaSettings.tsx：模块全局编辑器登记、搜索凭据和人设库。
- chat/settings/RunBudgetSettings.tsx：分组预算与超时表单。
- ModelOptions.tsx：会话设置、新建实体和全局默认选择中按连接分组的模型选项。
- packages/core/src/pi/connection-models.ts：连接模型列表请求与响应边界。
- SessionSettings.tsx、EntityEditor.tsx：会话和实体入口。

既有贡献默认值跟随、会话覆盖优先、后加模块手动纳入和一次性开场白规则不因本轮改变。
