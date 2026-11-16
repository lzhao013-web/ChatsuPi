# 配置与存储分层

适用版本：0.8.0。目标平台为 Windows、macOS、Linux，当前实际运行和安装验证以 Windows x64 为主。

## 1. 层级与唯一来源

| 层级 | 类型与入口 | 内容 | 唯一存储 |
| --- | --- | --- | --- |
| 全局 | GlobalConfiguration，global.save | 全局连接、模型配置、多份用户人设、应用背景、默认选择、全局修订版本 | config/global/config.json |
| 全局预设 | GlobalPreset、ModuleTemplate，preset.* | 实体创建模板、模块组合与初始外观，不参与运行时继承 | config/global/presets.json |
| 模块目录 | ModuleDescriptor | 可信模块元数据与表单描述，不是用户配置副本 | 模块定义，启动时注册 |
| 全局凭据 | connection.key、search.key | 模型连接 Key、Tavily/Exa Key | data/credentials/vault.sqlite，safeStorage 加密 |
| 实体 | Entity、ModuleInstance，entity.save | 显示名、头像等外观引用、模块实例、默认开关、实体模块配置 | config/entities/<id>.json |
| 会话 | SessionSettings，session.settings | modelProfileId、userPersonaId、workspaceDirectory | conversations.sqlite 的 sessions.settings_json |
| 会话上下文 | SessionContext | 纳入集合、工具开关、贡献覆盖、名称覆盖、注入与位置等 | sessions.context_json |
| 会话消息 | ChatMessage | 可编辑消息与初始化来源 | sessions.messages_json |
| 会话授权与工具历史 | ToolGrant、ToolGroup | 范围授权、调用组参与状态与位置 | tool_grants、tool_groups |
| 运行 | RunRecord、RunStep、ToolCallRecord | 冻结输入、逐次请求、步骤正文与公开思考、接口用量、工具调用与终态 | chat_runs、request_snapshots、run_steps、tool_calls |

作用层级和文件类别不是同一个维度。会话设置是会话数据的一部分，不另拆到全局配置目录。运行快照保存当时解析后的模型与人设，属于只读证据，不是第二份可编辑配置。

### 图片外观

全局 `appearance.background` 保存应用背景图片 ID，实体和预设的 `appearance.avatar` 保存头像引用。旧 `appearance.cover` 字段及素材继续保留，界面不再提供封面编辑和展示。图片外观与角色设定模块无关，不新增会话级图片覆盖。素材保存到 XDG 数据目录的 `assets/images`，不写入模型请求。选择、移除、预设复制和旧调用方省略外观字段时的规则见 [图片外观说明](appearance.md)。

### 全局模型

连接保存服务类型、接口地址和鉴权方式。模型配置保存连接 ID、供应商模型 ID、最大输出 Token、Temperature 和可选的模型能力覆盖。多个模型配置可以共用一个连接和凭据。同一供应商模型可以创建不同参数的配置。

会话只能选择全局模型配置，不提供自定义接口、Key 或独立生成参数。新会话默认选择只在创建时使用，修改默认值不会切换已有会话。修改某个已引用模型配置影响后续运行，当前运行和旧快照不变。

连接 ID 是凭据归属依据。已有连接的服务类型与地址不能原地改写，需要新建连接，避免将旧 Key 发给新地址。鉴权方式可以显式切换，无鉴权请求不读取 Key。删除被模型引用的连接或被会话引用的模型会被拒绝。

### 上下文窗口自动识别

在原有模型配置中填写连接和供应商模型 ID，即可自动解析上下文窗口，无需另选目录模型。

1. `capabilities.contextWindow` 有值时，使用手动覆盖。清空后恢复自动识别。
2. 接口地址匹配 Pi 内置平台时，只查询该平台的精确模型 ID。地址匹配比较协议、主机、端口和路径边界。
3. 自定义中转地址按精确模型 ID 查询 Pi 目录。只有所有同名条目的窗口一致时才采用，并标为目录参考值。
4. 模型 ID 未收录，或同名条目的窗口不同，显示“窗口未知”。可在“模型能力（可选）”中填写服务的实际值。

目录直接来自 `@earendil-works/pi-ai`，随依赖版本更新。解析过程不额外联网，不把推导值写回用户配置。聊天区展开上下文用量后可查看窗口来源。目录参考值不代表中转服务公布的实际限制。

目录推导值用于窗口展示。兼容接口的运行时窗口仍以显式覆盖为准，避免 SDK 根据参考窗口缩小原有请求的最大输出。连接地址、鉴权方式、请求模型 ID、接口协议、最大输出参数与 Temperature 保持原配置。Anthropic 继续使用原有目录校验。

输入框下方的状态区区分当前已保存输入的估算和最近请求的接口用量。思考、步骤记录与统计范围见 [思考、工具步骤与上下文用量](chat-display.md)。

### 全局用户人设

全局人设保存 ID、称呼和背景，允许维护多份。会话可以选择一份，也可以明确不选择。用户人设模块仍按实体装配，但配置版本 2 只保存 relationship，名称与背景由 ModuleSessionScope.userPersona 提供。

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

数据库版本 7 引入配置分层，版本 8 增加预设初始化标记。当前支持从版本 1 至 7 升级。下面的分层迁移适用于版本 1 至 6：

1. 关闭旧程序。仅当新聊天库不存在时，通过 SQLite backup 复制旧库，保留旧库不删除。
2. 目标配置已存在而新聊天库缺失时拒绝自动覆盖，要求用户一起迁移配置和数据。
3. 按内容与连接身份提取模型和人设，建立稳定 ID 引用。不同生成参数保留为不同模型配置，不按同名人设合并不同背景。
4. 将文件目录移入其实体的已有会话，后续新会话的目录仍为空。迁移已禁用文件工具的身份，保留开关。
5. 保留消息、上下文覆盖、名称覆盖、开场白来源和旧请求快照。原工具授权清除，需要按新归属重新批准。
6. entity_refs 只保留实体身份用于关系约束。移除旧实体配置列、默认模型表及聊天库内凭据表。
7. 凭据先正常解密，再写入独立加密存储。失败时停止，不改成明文，不删除源库。
8. 旧技术验证记录移至 state/development-probe.sqlite。新验证台记录也独立存放，正式入口仍隔离。

从版本 7 升级只增加一次性预设库初始化，实体、会话、覆盖和授权不重写。预设正文保存到 JSON，数据库仅记录初始化标记。详见 [用户预设与模块目录](presets-design.md)。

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
- GlobalSettings.tsx、SessionSettings.tsx、EntityEditor.tsx：分别对应全局、会话和实体入口。

既有贡献默认值跟随、会话覆盖优先、后加模块手动纳入和一次性开场白规则不因本轮改变。
