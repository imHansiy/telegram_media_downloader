# 传输任务快照与空态修复

## 本次确认

已有 Bot 私聊媒体和回执、服务下载日志及数据库记录均证明任务已经处理，不是页面为空就代表任务没有接收。一次只读核验中，持久化记录可正常投影为 5 条活动/上传失败任务和 6 条完成任务；新前端映射也接受这些已有记录。

原页面仅由 `/stream` 的 SSE 更新两个空数组，stream 打开但无任务数据、重连或响应异常时，仍显示“还没有传输任务”。此次针对这一错误空态增加普通请求兜底。

## 新行为

- 进入传输任务页立即读取 `/get_download_list?already_down=false` 和 `...?already_down=true`；每 5 秒刷新。
- 两路快照独立处理、独立 10 秒网络与响应体超时；历史失败不阻断有效活动任务。
- SSE 继续保留；逐列表版本号防止迟到 GET 覆盖更鲜数据。
- 无数据前显示读取中；读失败显示诊断并保留最后成功列表。只有成功的空快照才显示没有任务。
- 异常任务行和时间字段进行隔离，缺少文件名或无效日期不会抛错清空全部列表。
- 离开任务页停止 JSON 轮询并取消请求，SSE 的原全页行为保留。
- 例行快照来源、更新时间与正常重连说明不再占据任务主列表；真正读取失败和载入状态仍显示。
- Bot 接收争用采用固定提示，放入默认折叠的“机器人连接诊断”，不反射可能包含敏感信息的错误原文。

实现：[任务读取控制器](../webui/src/taskFeed.ts)、[主界面接线](../webui/src/App.tsx)、[任务列表空态与提示](../webui/src/components/TaskTable.tsx)。

## 尚存在的运行异常

核验时，同一 Bot Token 的 `getUpdates` 出现 409 争用；本机该进程只记录一次 polling 启动，相关本机连接采样仅发现当前进程。Telegram 的错误不提供另一个消费者的位置。本次没有停止其他部署、修改 webhook、重发任务或消费额外 getUpdates。

云盘同时返回 429 限流，已有上传失败状态和本地完整文件继续保留。本次修复显示它们，不自动重置远程目标、删除文件或重新上传。

后端 pending-only 队列投影、polling 生命周期和跨通道去重风险仍属于独立后端改进；本次没有为了显示而重启正在处理任务的服务。

## 验证

```bash
node --import ./webui/node_modules/tsx/dist/loader.mjs --test tests/webui/*.test.ts
CONFIG_UI_ROOT=.cache/task-feed-build node tests/webui/task_feed.browser.cjs
CONFIG_UI_ROOT=.cache/task-feed-build node tests/webui/config_layout.browser.cjs
```

前端 77 项单测通过，新增任务流 4 个匿名浏览器场景通过，原配置/ModelBest 界面 1264 项断言通过。已有实际任务记录只用于只读投影与映射，未登录或发送额外测试任务。实际 HTTP 资产与测试构建一致，运行进程 PID 保持不变。

[部署验收记录](../.cache/task-feed-deployment.json)。原始 Bot 历史和任务数据的诊断副本均保留在私有 `.cache`，不作为公共报告展示。
