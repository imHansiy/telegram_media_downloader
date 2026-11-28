# 配置选择操作

配置保存的字段、类型和后台行为保持不变；此改动只减少常用配置的手工输入。

## 选择控件

- 并发下载数、Telegram 并发传输数、启动超时、转发预算、代理端口和 Web 端口：常用数字下拉选择，另有自定义数字。
- 归档日期格式：常用 `strftime` 格式下拉，另有自定义值。
- 文件名分隔符：短横线、下划线、空格、空字符串和句点等选项，保存准确原字符串。
- 文件名组成：常用组合下拉；自定义时按行选择消息 ID、原文件名、文案，可以增删及调整顺序。
- 自定义目录层级：按行选择来源、日期、媒体类型，可以增删、上移和下移；空列表表示平铺。
- 音频、视频和文档格式：选择全部或指定格式，再勾选常见 MIME 子类型；旧的其他格式保留，可逐项删除或新增自定义子类型。

地址、实际路径、账户 ID、凭据及复杂过滤表达式仍保留文本输入。ModelBest 的精细参数和既有默认模型没有改变。

## 保存与自定义

选择“自定义”只进入编辑模式，不改变已有设置。原有数字、特殊分隔符、日期格式、有序/重复 token、空列表和未知格式在主动修改前保留。模式切换到全部格式会明确替换为单独的 `all`，不把它和指定格式混用。

新增组合按钮会标记未保存；只有后台确认保存后才清除草稿。环境固定项仍显示实际值并只读，秘密字段仍不回显。配置保存继续携带 revision，并沿用已有并发冲突与游标保护。

保存后若目录组合恰好与已有预设一致，页面会按服务器返回的规范化结果显示该预设；再次选择自定义可继续编辑，配置内容未被额外改写。

实现：[预设定义](../webui/src/selectionPresets.ts)、[可复用选择组件](../webui/src/components/SettingSelectors.tsx)。

## 回归入口

```bash
node --import ./webui/node_modules/tsx/dist/loader.mjs --test tests/webui/*.test.ts
CONFIG_UI_ROOT=.cache/selectors-build node tests/webui/settings_selectors.browser.cjs
CONFIG_UI_ROOT=.cache/selectors-build node tests/webui/settings_complete.browser.cjs
CONFIG_UI_ROOT=.cache/selectors-build node tests/webui/config_layout.browser.cjs
```

上述浏览器测试运行匿名随机端口夹具，不登录真实账号、不读取实际 API Key、不修改实际配置。回归使用合成数据覆盖下拉值、连续自定义输入、组合排序、格式增删、只读布局与真实保存协议。
