# 配置覆盖与保存契约

本表来自源码审查，不从真实数据库、账号或私有环境文件读取实值。默认是源码默认，不是部署中的当前值。字段名称使用后端 snake_case；前端 `uploadDrive` 等只是映射名称。

## 证据与生效层次

- 应用初始化/解析/持久化的原始精确行号参照 [审查基线 Application](../.cache/settings-before-r9lr3hjm/source/module/app.py#L407-L1184)；修复实现参照 [当前 Application](../module/app.py)、[配置契约](../module/settings.py)、[Web](../module/web.py)。
- 原始 Web 读取/保存参照 [审查基线 Web](../.cache/settings-before-r9lr3hjm/source/module/web.py#L185-L233)。
- `热`：修改影响后续任务/请求，不更改已下载文件，也不批量重分析历史结果。
- `重连`：已有 Telegram Client、Bot、workers/semaphore 不会因字典赋值重新创建；需重新启动对应账号运行态。已有任务不抢占或迁移。
- `重启`：Web 监听、debug 模式、日志 sink、环境加载属于进程启动配置。
- `旧/未接入`：源码可能存储或解析该名称，但当前主流程没有对应功能。页面不为其宣传新功能。

## 1. 真正应用配置

类型是保存接口接受的契约；原代码大量 `get()` 没有类型检查，修复后拒绝错误类型而不是隐式字符串/真值转换。

|字段|类型 / 默认|用途、生效和原始证据|
|---|---|---|
|`save_path`|非空 `str` / `cwd/downloads`|后续资源保存根目录；`SAVE_PATH` 环境优先。Windows 路径在 Linux 的原兼容转换保留。热；原 A448、523–534。|
|`api_id`|数字 `str` 或正整数 / `""`（未配置）|Telegram 应用 ID，运行时转为整数。配置非空优先，空配置才用 `API_ID`。重连；A450、539。|
|`api_hash`|`str` / `""`|Telegram 应用秘密；配置非空优先，空配置才用 `API_HASH`。公开接口只给已配置状态；空输入保留旧值。重连；A451、540–542。|
|`bot_token`|`str` / `""`|非空 `BOT_TOKEN` 优先于存储值。Bot 是进程级单实例。重连 Bot；A452、543–544；[Bot 构造](../module/bot.py#L1044-L1052)。|
|`media_types`|`list[str]` / `[]`|从 Telegram 消息取 `audio/document/photo/sticker/animation/video/voice/video_note/new_chat_photo` 等媒体。空列表表示不选媒体；不等于 AI 的 `resource_types`。热；A454、551；[媒体元数据](../utils/meta_data.py#L36-L46)。|
|`file_formats`|`dict[str,list[str]]` / `{}`|仅 `audio/document/video` 实际按 MIME 子类型过滤。启用这三类时必须有对应非空数组；首项 `all` 为全选，其余应是无点的小写格式名称。其他媒体不走此格式限制。热；A455、552；[消费者](../media_downloader.py#L260-L284)。|
|`file_path_prefix`|`list[str]` / `[chat_title, media_datetime]`|有序路径段，可选 `chat_title/media_datetime/media_type`。空数组为平铺根目录。热；A461、562–563、906–936。|
|`file_name_prefix`|`list[str]` / `[message_id,file_name]`|有序文件名段，可选 `message_id/file_name/caption`；空数组最终回退为消息 ID。热；A464、569–570、938–977。|
|`file_name_prefix_split`|`str` / `" - "`|文件名段分隔符，可显式设为空字符串。热；A465、616–618。|
|`generate_video_covers`|`bool` / `true`|独立于 AI 开关，对本地完成的视频生成/上传 JPEG 封面，不补做所有历史文件。热；A463、555；[入口](../media_downloader.py#L524-L537)。|
|`hide_file_name`|`bool` / `false`|隐藏部分日志/Bot 进度展示里的文件名，不改变真实文件名/文件库资源名。热；A469、554；[消费者](../module/pyrogram_extension.py#L372-L397)。|
|`max_download_task`|正整数 / `5`|每账号创建的下载 worker 数。现有 workers 不热扩缩。重连；A475、624–626；[创建](../media_downloader.py#L1631-L1637)。|
|`max_concurrent_transmissions`|正整数 / 初始化 `1`，解析缺省为 `max_download_task * 5`（通常 `25`）|Telegram 并发传输 semaphore；不是 ModelBest 的并发。重连；A472、628–632；[semaphore](../module/pyrogram_extension.py#L1424-L1435)。|
|`web_host`|非空 `str` / `0.0.0.0`|监听地址；修复环境 `WEB_HOST` 最终优先，删除原 A619 的二次配置覆盖。重启；A473、546、619。|
|`web_port`|整数 `1..65535` / `5000`|监听端口；修复环境 `WEB_PORT` 最终优先且保留整数类型，删除原 A620 的二次覆盖。重启；A474、547–549、620。|
|`web_login_secret`|`str` / `""`|管理密码；更新非空值后同步登录字典。已有密码时空输入是保留，显式清空也报校验错误，避免设置保存取消登录。A478、645–647；[登录同步](../module/web.py#L1713-L1724)。|
|`debug_web`|`bool` / `false`|选择 Flask debug/use_reloader 启动模式，不由热赋值重建服务。重启；A479、648；[启动](../module/web.py#L368-L426)。|
|`log_level`|Loguru 等级 `str` / `INFO`|文件日志 sink 在 `_check_config` 添加；仅改属性不重配已有 sink。重启；A480、649；[sink](../media_downloader.py#L1038-L1053)。|
|`start_timeout`|正整数 / `60`|HookClient 会话启动超时秒，构造时固定。重连；A481、651–653；[HookClient](../module/pyrogram_extension.py#L1735-L1787)。|
|`language`|`EN/ZH/RU/UA` / `EN`|后端 `_t` 语言。修复热赋值同步 `set_language`；不伪造前端所有文本翻译。A476、634–639、1129–1132；[枚举](../module/language.py#L7-L23)。|
|`date_format`|`str` / `%Y_%m`|消息日期目录的 strftime 格式，不是下载时间区间。热；A489、713–718、760–765；[使用](../media_downloader.py#L340-L343)。|
|`enable_download_txt`|`bool` / `false`|把无媒体的文本消息写为 TXT。热；A491、724–726；[消费者](../media_downloader.py#L554-L578)。|
|`after_upload_telegram_delete`|`bool` / `true`|Telegram 转发后的本地删除；现有实现在 `finally` 内，转发异常也可能删除，须在使用时了解该既有行为；不等于云盘删除开关。热；A477、641–643；[删除位置](../module/pyrogram_extension.py#L299-L321)。|
|`bot_startup_notification_mode`|`off/admin/status_chat` / `off`|仅 Bot 启动时发送可选消息。接受 `none/disabled/disable→off`、`owner→admin`、`chat/status→status_chat` 的旧别名；非空 `BOT_STARTUP_NOTIFICATION_MODE` 优先。下一次 Bot 启动；A482、655–677；[发送](../module/bot.py#L983-L1029)。|
|`bot_status_chat_id`|`str` 或整数 / `""`|状态消息目标；非空 `BOT_STATUS_CHAT_ID` 优先。只在 `status_chat` 模式使用。下一次 Bot 启动；A483、679–682。|
|`bot_download_access_mode`|`self/allowed/public` / `self`|Bot 提交者权限；热。缺少新枚举时兼容旧 bool/名单；A485、691–700；[权限](../module/bot.py#L338-L359)。|
|`allowed_user_ids`|`list[str|int]` / `[]`|`allowed` 模式允许用户 ID/用户名。空列表有效；原 Bot 还维护启动时解析的 ID 缓存，缓存若不随名单撤销更新，旧 ID 仍可能被允许，这是独立现存限制。A486–488、702–711；[缓存优先](../module/bot.py#L273-L292)、[Bot API 同逻辑](../module/bot.py#L435-L454)。|
|`filter_advertisement_list`|`list[str]` / `[]`|字幕/文案包含任一字面子串时跳过普通转发；不是所有下载的统一正则过滤。热；A492–494、728–741、1185–1196；[消费者](../module/bot.py#L2538-L2555)。|
|`replace_advertisement_list`|`list[str]` / `[]`|转发 caption 文案逐项字面替换为空字符串；不是正则。热；A495–497、743–756；[消费者](../module/pyrogram_extension.py#L617-L622)。|
|`group_add_advertisement`|`dict[chat_id,str|null]` / `{}`|给转发目标追加文案。空映射表示关闭。原 JSON 字符串键与 int 消费者不匹配已在 Application 赋值时修复：数字键归一 int，未改转发消费者或新增其他功能。热；A498、758–759；[读取](../module/pyrogram_extension.py#L624-L645)。|
|`forward_limit`|正整数 / `33`|每 60 秒允许的 Telegram 转发调用次数；`0` 不是已实现的“无限制”，若传字符串 `"0"` 原逻辑会令 wait 永久等待。热；A499、767–773；[计数](../module/app.py#L328-L351)、[消费者](../module/pyrogram_extension.py#L730-L730)。|

## 2. Proxy 嵌套结构

顶层 `proxy` 为对象，缺省 `{}` 表示直连；显式 `{}` 或 `null` 清除旧代理，已有 Telegram 会话需要重连。原 A456、558–559。所有账号和 Bot 透传同一代理；不自动把该代理应用到 ModelBest/WebDAV 的 HTTP 请求。

|字段|类型 / 默认|用途|
|---|---|---|
|`proxy.scheme`|`socks4/socks5/http`|启用代理时必填，大小写归一化。|
|`proxy.hostname`|非空 `str`|启用代理时必填。|
|`proxy.port`|整数 `1..65535`|启用代理时必填。|
|`proxy.username`|`str|null` / 空|可选用户。|
|`proxy.password`|`str|null` / 空|秘密；公开值为空，状态在 `_settings.secrets`。空输入保留，显式白名单清除才删除。|

证据：[Application/Client 透传](../media_downloader.py#L1325-L1335)、[Bot 透传](../module/bot.py#L1044-L1052)、[项目代理成员](../utils/updates.py#L27-L43)。

## 3. 云盘 `upload_drive`

缺省 CloudDriveConfig；原字段默认精确见 [CloudDriveConfig](../module/cloud_drive.py#L25-L58)，Application 解析原 A572–614。

|字段|类型 / 默认|用途与限制|
|---|---|---|
|`enable_upload_file`|`bool` / `false`|真实上传门控。修复 WebDAV 主下载分支也检查该值；关闭不清除凭据、不影响既有远程资源。|
|`upload_adapter`|`rclone/aligo/webdav` / `rclone`|上传适配器。更换目标/适配器记为重连项，不中断在途上传。|
|`rclone_path`|非空 `str` / `cwd/rclone/rclone[.exe]`|rclone 可执行文件；不配置其远程账号，rclone 自身配置在外部。|
|`remote_dir`|`str` / `""`|rclone/aligo 远程目录或 WebDAV 根目录；空目录有效。|
|`before_upload_file_zip`|`bool` / `false`|只在 rclone/aligo 生效；WebDAV 当前不打 ZIP。|
|`after_upload_file_delete`|`bool` / `true`|只在 rclone/aligo 生效；WebDAV 当前保留本地完成文件。不得承诺 WebDAV 勾选此项会删除。|
|`webdav_url`|`str` / `""`|WebDAV HTTP(S) 入口，启用 webdav 上传时必填；无 URL 内嵌用户名/密码。|
|`webdav_username`|`str` / `""`|可选 Basic Auth 用户；空用户名按匿名请求。|
|`webdav_password`|`str` / `""`|秘密；空输入保留旧值，显式 `_clear_secrets` 可清除。|

- `dir_cache`、`total_upload_success_file_count`、`aligo` 是运行状态，不公开成配置。[原始定义](../module/cloud_drive.py#L56-L58)。
- rclone/aligo 的 ZIP/删除见 [rclone](../module/cloud_drive.py#L257-L282)、[aligo](../module/cloud_drive.py#L336-L356)。
- WebDAV 当前先完成本地 `.part` 文件再上传，早期 README“直接流式绕过本地存储”已过时。[实际路径](../media_downloader.py#L823-L940)。
- aligo 初始化只在 `pre_run`；当前多账号 runtime 的构造未单独调用 `pre_run`。这不是页面补字段能自动补好的账号初始化，未新增该功能。[初始化](../module/cloud_drive.py#L60-L63)、[runtime](../media_downloader.py#L1297-L1312)。

## 4. ModelBest：保留 `video_classifier` 原节名

提供方固定 `modelbest`，API 根地址固定官方 `https://api.modelbest.ai/v1`；只接受 ModelBest 的视觉/文本型号名单；旧 CPA/OpenAI/Grok Key、地址、型号、Whisper 回退继续移除。规范化与密钥合并仍使用 [ModelBest 专用实现](../module/modelbest.py#L15-L103)。

|字段|类型 / 默认|生效|
|---|---|---|
|`enable`|`bool` / 缺省关闭|启用资源 AI 分析，热；[入口](../media_downloader.py#L435-L444)。|
|`provider`|固定 `modelbest`|只读规范化字段，不是可替换供应商。|
|`api_base`|固定官方地址|只读规范化字段；旧来源 Key 不继承。|
|`model`|视觉枚举 / `MiniCPM-V-4.7-35B-A3B`|另可选 `MiniCPM-V-4.7-1B`；有效存储型号优先，其次视觉环境型号，最后固定默认。|
|`text_model`|文本枚举 / `MiniCPM5-2B`|另可选 `MiniCPM5-1B`；有效存储型号优先，其次环境。|
|`api_key`|`str` / `""`|秘密。ModelBest 专用 public/merge 保留；存储的官方 Key 优先，仅缺省使用 `MODELBEST_API_KEY`，不读取 `OPENAI_API_KEY`。|
|`api_key_configured`|派生 `bool`|只读状态；公开 `api_key` 恒为空。|
|`resource_types`|`list[str]` / 所有 7 类|`video/image/audio/document/archive/software/unknown`，不同于 Telegram 媒体类型；[枚举](../module/resource_analysis/taxonomy.py#L7-L15)。|
|`organize_folders`|`bool` / `true`|仅新下载的分类归档；手动重新分析不移动远程文件；[消费者](../media_downloader.py#L498-L512)。|
|`max_file_size_mb`|正有限数值 / `2048`|分析文件上限 MB。缺省兼容 `max_video_size_mb`，两个入口不同历史钳制应统一由保存校验保证正数；[自动入口](../media_downloader.py#L450-L454)、[手动](../module/resource_analysis/jobs.py#L93-L104)。|
|`max_frames`|正整数 / `6`|分类样本预算，下游分类限制 `1..16`；并不控制全部视频时间线采样。[服务](../module/resource_analysis/service.py#L1597-L1601)。|
|`narrative_frames`|整数 / `24`|标准视频时间线采样限制 `6..24`；单次 deep 操作使用 48，deep 不是持久化 autosync。[服务](../module/resource_analysis/service.py#L1578-L1584)。|
|`timeout`|整数 `5..300` / `60`|AI 单次请求超时秒；[服务](../module/resource_analysis/service.py#L1564-L1568)。|
|`min_confidence`|有限数值 `0..1` / `0.65`|分类置信阈值；原门槛保留，不因 UI 补配置降低。|
|`share_source_text`|`bool` / `false`|只在 `is True` 时向分析提交清理后的发布者文案，不上传渠道/用户 ID。[边界](../module/resource_analysis/source.py#L56-L62)。|
|`use_subtitles`|`bool` / `false`|显式选择本地字幕解析；不自动上传原视频/音轨。[提取](../module/resource_analysis/evidence.py#L628-L641)。|
|`max_audio_seconds`|整数 / `180`|历史有界音频预算，生产转写关闭，但仍供时间线窗口选择；不能宣传为可用的语音识别。[窗口](../module/resource_analysis/evidence.py#L201-L211)。|
|`transcribe`|固定 `false`|生产强制关闭；只保留离线 completion 测试 seam。[服务](../module/resource_analysis/service.py#L1548-L1559)。|
|`audio_transcription_available`|固定 `false`|只读能力状态。|
|`reasoning_effort`|已移除旧字段|normalize 会删除，不公开可编辑开关。|
|`max_video_size_mb`|旧数值别名|只在新 `max_file_size_mb` 缺省时兼容读取，页面使用新名称。|

`RequestAdmission(30 RPM, concurrency=2)`、手动重新分析 executor 2 和队列上限 2 是硬编码运行约束，不是现成配置字段。[准入](../module/modelbest.py#L106-L141)、[手动队列](../module/resource_analysis/jobs.py#L19-L56)。

## 5. chat 规则与运行数据分离

原始构造 [ChatDownloadConfig](../.cache/settings-before-r9lr3hjm/source/module/app.py#L354-L368)、解析 A775–826；过滤执行 [Filter](../module/filter.py#L342-L372)。

|路径|类型 / 默认|分类|
|---|---|---|
|`chat`|`list[object]` / `[]`|按源 chat_id 的规则清单，重连才能重新启动频道遍历；热更新不创建新历史拉取任务。|
|`chat[].chat_id`|非空 `str` 或非零整数|规则目标，必填且唯一。|
|`chat[].download_filter`|`str|null` / `""`|真正规则：空字符串关闭过滤。保存时在合成元数据下解析语法，不对真实消息发请求。|
|`chat[].last_read_message_id`|非负整数 / 新 chat 为 `0`|初始游标兼运行进度；普通设置保存保留旧 chat 的游标，不让旧页面/其他账号覆盖已推进的值。|
|`chat[].upload_telegram_chat_id`|`str|int|null` / `null`|原代码解析了字段，但自动下载创建 TaskNode 时没传该值，属于未接入转发目标。[当前构造](../media_downloader.py#L1205-L1209)。不为其新增假转发行为。|
|`chat[].ids_to_retry` 放在 config|未实现|新结构不从 config 读取此字段；真实失败重试位于 app_data/data/profile.app_data。|
|`data.chat[].ids_to_retry`|`list[int]` / `[]`|运行重试状态；不作为设置字段覆盖。[加载](../module/app.py#L836-L874)。|
|`ids_to_retry_dict/total_task/finish_task/need_check/node`|dict/int/bool/TaskNode|运行内存态；热更新复用现有 ChatDownloadConfig，不重建节点或清空 retry。|

过滤变量有 `message_date/message_id/message_caption/media_file_size/media_width/media_height/media_file_name/media_duration/media_type/file_extension/sender_id/sender_name/reply_to_message_id/message_thread_id` 和 `id/caption/file_size/file_name/topic_id` 别名。[变量](../utils/meta_data.py#L80-L102)。支持 `and/or/&&/||`、比较、整数与 `B/KB/MB/GB/TB`、日期字面量、`r'...'` 正则全匹配。[语法](../module/filter.py#L47-L131)、[正则](../module/filter.py#L213-L238)。空元数据、未知变量或非布尔结果不应被当成有效规则；设置校验不写 yacc table。

## 6. 旧字段、未实现字段、运行状态

- 顶层 `chat_id/last_read_message_id/ids_to_retry/download_filter` 是旧单聊天迁移结构（A791–826），不要把其 `download_filter` 旧映射当新全局过滤字符串。更新过程中只迁移结构，不清理真实重试数据。
- `bot_allow_public_download` 是旧 bool，实际由 `bot_download_access_mode == public` 派生；新页面只编辑三态枚举，兼容字段随之同步（A684–700）。
- `restart_program` 默认 false，原 A560–561 解析，但消费者只在旧 `run_until_all_task_finish` / `_exec_loop`，当前 main 使用 `loop.run_forever` 且不调用旧 wrapper。修复 false 赋值，不宣传成可用“自动重启”功能。[旧 wrapper](../media_downloader.py#L1217-L1247)、[当前 main](../media_downloader.py#L2061-L2062)。
- `drop_no_audio_video` 默认 false，原 A490、720–722 仅解析；生产源码没有消费该属性。保留历史数据，不把它宣称为实际跳过无声视频。
- `bot_setting.download_filter` / bot YAML `download_filter` 是另一个 `list[str]`，目前只加载/追加/保存（[Bot](../module/bot.py#L95-L95)、[赋值](../module/bot.py#L256-L271)、[保存](../module/bot.py#L969-L981)、[追加](../module/bot.py#L1644-L1649)）；任务实际用 `/download`/`/forward` 单次参数，不自动应用这个列表。不要把它写进新的共享 config。
- `temp_save_path/log_file_path/session_file_path` 是 Application 固定目录属性，原 A449、466–467，没有 assign_config 输入字段。`application_name/config_file/app_data_file` 是构造参数，不是当前网页配置。
- `TaskNode` 各类计数、状态、缓存、任务标识，Profile 的 session/account/runtime_enabled 和 app_data，以及 history/activity/catalog/active_tasks 都属于账号/运行数据；不是共享设置 API 要重置的字段。
- `profile.config/profile.bot_setting/active_profile_id` 是旧迁移字段。runtime 只读共享 config，账号只供 session/身份/状态。[runtime](../media_downloader.py#L1297-L1312)、[迁移](../module/profiles.py#L85-L119)。
- 前端 `minSize/dateFrom/dateTo/date/autosync` 不对应当前 backend 字段；页面应隐藏/标未实现，不写入 config 后宣称生效。日期/大小需求已有真正的 `chat[].download_filter` 表达式，但新增表单映射不在此次假定功能中。

## 7. 环境覆盖

Application `load_dotenv()` 先加载普通环境，再加载私有 `modelbest.env(override=False)`；进程现有环境优先，普通 .env 在重复键上又优于后加载的私有文件。修改文件不会覆盖已经加载的进程 env，需进程重启。此审查未读取这两类私有文件。[加载](../.cache/settings-before-r9lr3hjm/source/module/app.py#L437-L442)。

|环境键|优先级/默认|生效|
|---|---|---|
|`SAVE_PATH`|存在时优先于配置；保存接口校验非空|后续任务；修改部署 env 要重启|
|`API_ID/API_HASH`|仅配置值空时兜底|重连；秘密仅状态|
|`BOT_TOKEN`|非空 env 优先于配置|Bot 重连/进程重启|
|`WEB_HOST/WEB_PORT`|env 最终优先；修复二次覆盖|重启|
|`BOT_STARTUP_NOTIFICATION_MODE/BOT_STATUS_CHAT_ID`|非空 env 优先|下一次 Bot 启动|
|`MODELBEST_API_KEY`|仅官方存储 Key 缺省才兜底|下一次请求；更改私有 env 要重启|
|`MODELBEST_VISION_MODEL_ID`，旧 `MODELBEST_MODEL_ID`|仅有效存储视觉型号缺省/旧型号时兜底，仍受 ModelBest 白名单约束|下一次分析|
|`MODELBEST_TEXT_MODEL_ID`|仅有效存储文本型号缺省时兜底|下一次分析|
|`DATABASE_URL`|数据库 DSN；未配置禁用 DB，默认无|进程导入 DB 时连接，不属于 config 表单；秘密不公开|
|`DB_KEEPALIVE_APP_NAME`|`telegram_media_downloader`|重启|
|`DB_KEEPALIVE_INTERVAL_SECONDS`|整数，默认 14400，最小 60；错误值回退 14400|重启|

DB 环境证据：[构造](../module/db.py#L14-L39)、[间隔](../module/db.py#L67-L82)。ModelBest 环境证据：[专用配置](../module/modelbest.py#L54-L85)。

## 8. 公开读取、私有读取和保存

### 公开 config

`_load_current_config()` 只用于客户端视图。新增：

```json
{"_settings":{"revision":"opaque-settings-projection-hmac","secrets":{"api_hash":true,"bot_token":true,"web_login_secret":true,"proxy.password":false,"upload_drive.webdav_password":true},"overrides":{"web_host":{"source":"WEB_HOST","value":"127.0.0.1"}},"restart_fields":["api_id","api_hash","bot_token","proxy","max_download_task","max_concurrent_transmissions","start_timeout","web_host","web_port","debug_web","log_level","upload_drive"]}}
```

秘密原值只存在内部 raw 读取/合并，公开相应字段为空；环境覆盖也只给源和状态，不输出秘密环境值。ModelBest 仍由 `public_modelbest_config` 提供 `api_key_configured` 与固定供应商/型号。metadata 在保存前剔除。

### private getter 调用点

新增 `_raw_current_config()`，深复制原 DB/global config，不经过 public 掩码。内部以下原行号改为 raw：

|原调用|原因|
|---|---|
|Web 1364 `api_profiles_bot_access`|完整读改写防掩码值回写；1378 响应重新 public 投影|
|Web 1515 `api_account_send_code`|解析真实 Telegram API hash|
|Web 1750 `_save_session_and_start_runtime`|登录后更新 API 凭据时保留所有别的秘密|
|Web 1879 `tg_login/connect_saved_session`|从原配置创建 Client|
|Web 1924 `tg_login/new_login`|从原配置创建 Client|

Web 344 账号卡片只读取 Bot 权限，可继续 public；577 bootstrap、587 API GET 必须 public。Web 1034 手动分析原已使用 `_app_instance.video_classifier_config`，WebDAV 原使用 CloudDriveConfig 内部秘密，不应误切 public。[原始 Web](../.cache/settings-before-r9lr3hjm/source/module/web.py)。

### 写入

- incoming 仅更新明确提供的字段；普通 false、`[]`、`{}`、`""` 有明确语义。缺失字段保留存储值，不整份替换原配置。
- 所有秘密缺省/空输入保留；`_clear_secrets` 只允许白名单 dot path，且已有 `web_login_secret` 不允许清除。
- `video_classifier.api_key` 始终使用专用 ModelBest merge；公开标记不能令旧供应商 Key 回流。
- 保存先做完整候选合并、嵌套/数值/枚举/过滤校验，再写 DB。无效返回 `status:error, errors:[{path,message}]`；原 config、账号状态和数据不写入。
- `_settings.revision`（或显式 `revision`）可选；提供时采用 SQL 原子 compare-and-set，不用共享连接的进程锁伪装数据库 CAS。过时响应不覆盖新值。
- 成功响应提供公开 canonical `config`、`changed_fields`、`restart_required`；重连项不宣称已经更新 Client/workers。没有变更不触发重连。
- 不调用清配置缓存/重置账号/迁移数据库/批量重分析；不写真实私有环境文件。

## 9. 回归建议与隔离

测试必须先设 `DATABASE_URL='' MODELBEST_API_KEY='' BOT_TOKEN='' PYTHONDONTWRITEBYTECODE=1`，并 stub 数据库、账号、HTTP、dotenv 和启动回调；只用合成值，不让 import 时 DB 创建连接或 yacc 写表。

必须覆盖：

1. 所有普通 bool true→false、list→[]、group map→{}、proxy→{}、remote_dir→空；缺失字段保持。
2. WebDAV enable false 不发上传；true 才走原上传；WebDAV zip/delete 仍不被假实现。
3. WEB_HOST/PORT env 最终优先、端口整数、env secret 不出现在 public/错误响应。
4. public bootstrap/config/Bot-access 响应无秘密；raw 内部 getter 返回真凭据；登录 API 更新不破坏其他 secret。
5. secret 空/缺失保持、白名单清除成功、密码保护清除报错、metadata 不入库。
6. Proxy/Fileformats/chat/filter/资源类型的类型、边界、重复 ID、未知表达式变量、非布尔表达式、NaN/Infinity 全部失败且零持久化。
7. 可选 revision 两客户端竞态：首个写成功，过时页 409；省略 revision 保持兼容；SQL CAS 失败不热更新。
8. ChatDownloadConfig 热赋值保持 node/retry/游标；新规则仅启动后遍历；设置保存不清 data/profile/history。
9. ModelBest 固定 provider/base、允许型号保留、旧地址/Key 和 OPENAI env 不回流、key blank 合并保留、transcribe false、原质量门槛不变。
10. 多账号共享字段同步、连接级字段仅报告待重连、不自动登录/停账户。

实施后的具体离线测试结果在交付消息列出；本表不会把此前测试数量当成本轮实际运行结果。
