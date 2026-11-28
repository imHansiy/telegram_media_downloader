# ModelBest 识别后端

当前资源识别统一调用 [ModelBest 官方多模态 API](https://platform.modelbest.ai/console/docs/api/multimodal)，不运行 OpenBMB 本地权重。

## 模型与接口

| 用途 | 默认型号 | 可选低延迟型号 |
| --- | --- | --- |
| 图像、视频采样画面、带图核验 | `MiniCPM-V-4.7-35B-A3B` | `MiniCPM-V-4.7-1B` |
| 文档正文、文件清单、已接受事件的简介写作 | `MiniCPM5-2B` | `MiniCPM5-1B` |

固定地址为 `https://api.modelbest.ai/v1/chat/completions`，采用 Bearer 鉴权和非流式 JSON 请求。视觉请求显式关闭思考模式；文本请求使用服务默认参数。仅解析最终 `message.content`，版本别名如 `MiniCPM5-2B-0822` 可正常使用。

[统一配置](../module/modelbest.py) 保证旧 CPA/OpenAI 地址、Grok 参数和旧供应商 Key 不进入新请求。自动下载、手动完整重分析、深度分析和简介更新共用相同路由。缓存已切到 pipeline 38。

## 私有运行环境

应用可从进程环境或项目根目录的 `modelbest.env` 读取：

```dotenv
MODELBEST_API_KEY=your_modelbest_api_key
MODELBEST_VISION_MODEL_ID=MiniCPM-V-4.7-35B-A3B
MODELBEST_TEXT_MODEL_ID=MiniCPM5-2B
MODELBEST_MODEL_ID=MiniCPM-V-4.7-35B-A3B
```

私有环境文件须采用模式 `600`；Git 和 Docker 上下文已排除 `*.env`。网页只显示 Key 是否已配置，不回显服务端识别 Key；留空保存继续使用已有 ModelBest Key。数据库原节名 `video_classifier` 保留，新增 `provider`、`text_model`、`api_key_configured` 等字段。

## 证据与能力边界

- 视频仍采用本地 FFmpeg/FFprobe 抽帧及真实时间戳，再将采样图像交给视觉模型，保留既有覆盖检查。生产链不直接上传整个视频。
- 原生 `video_url` 协议已用合成短片验证；它不是默认生产采样方式。
- 文档正文与压缩包清单继续由确定性的本地解析器提取；扫描 PDF 的 OCR 是独立能力，本次没有新增。
- 当前 Key 的目录未包含语音识别型号，旧 Whisper 生产调用已停用，`transcribe` 固定为 `false`。`VoxCPM2` 是语音合成，不用于转写。
- 已允许的本地字幕解析仍由原 `use_subtitles` 开关控制；字幕与发布者文案的选择不会因换模自动开启。
- 无实际内容证据或分类不明确时，结果继续保持待确认；不通过降低阈值强制归类。
- 历史分类、简介和任务数据保留；不自动批量重跑资源库。

## 请求与质量约束

本阶段 JSON Schema 会作为明确输出契约写入提示词，随后进行本地 Draft202012 校验；不依赖未核验的服务器 `response_format/json_schema` 参数。原分类、引用、时间窗、事实终审及合格旧结果保留逻辑不变。

默认进程级请求控制为 30 RPM、2 个同时请求。HTTP 402 单独标识额度问题，429 与瞬态网络错误保留有界重试；不自动回退旧供应商。

## 回归入口

```bash
DATABASE_URL='' MODELBEST_API_KEY='' PYTHONDONTWRITEBYTECODE=1 \
  .venv-linux/bin/python -m unittest \
  tests.module.test_modelbest_config \
  tests.module.test_modelbest_completion \
  tests.module.test_analysis_request_policy \
  tests.module.test_analysis_recovery \
  tests.module.test_download_analysis \
  tests.module.test_resource_library

node --import ./webui/node_modules/tsx/dist/loader.mjs --test tests/webui/*.test.ts
node tests/webui/config_layout.browser.cjs
```

本次关键后端集成 117 项通过，前端 TypeScript 单元 21 项通过，4 屏幕 × 明暗主题 × 可编辑/只读的 64 个设置场景共 1264 项断言通过。

真实接口验证中，合成图形经过视觉接口与 JSON 解析但主分类保持待确认；合成 Python 课程文本完成分类和核验。既有广泛质量测试中的 `frame_19` 原始活动码夹具在保存的旧基线上也失败，未为迁移而修改质量判定语义。

相关结果：[设置回归报告](../.cache/modelbest-ui-verification.json)、[真实资源请求记录](../.cache/modelbest-live/verification.json)。这些记录仅使用合成资源，不包含真实 API Key 或用户媒体。
