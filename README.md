# 陶仙居鱼籽炸酱面 · 扫码点单助手

**单店局域网项目 1.1**　顾客扫码选餐，店主更新菜单和桌码，后厨收到订单并推进制作进度。堂食、打包均支持到店付款。门店服务把数据写入本机 SQLite。

[完整源码](https://github.com/shidd748100-prog/taoxianju-order-assistant) · [下载整个项目](https://github.com/shidd748100-prog/taoxianju-order-assistant/archive/refs/heads/main.zip) · [运行手册](taoxianju/README.md) · [功能说明和演示脚本](taoxianju/agent.md) · [验收记录](验收记录.md)

## 从完整工程启动

解压整个项目，安装包含内置 SQLite 的 [Node.js 24 LTS](https://nodejs.org/en/download) 或更高版本。开发与验证用 Node.js 24.22.3。无需安装 npm 依赖。Windows 可双击根目录的 [打开店主后台.cmd](打开店主后台.cmd) 手动开店，或在项目根目录运行以下命令。

```sh
node taoxianju/server.js
```

1. 电脑打开 [双屏点单](http://127.0.0.1:3080/demo)，或分别进入 [后厨](http://127.0.0.1:3080/kitchen)、[店主后台](http://127.0.0.1:3080/admin) 和 [桌码管理](http://127.0.0.1:3080/qr.html)。如果想直接打开双屏，可用 [双击启动.cmd](taoxianju/双击启动.cmd)。
2. 手机与主机连接同一可互访的 Wi-Fi，用微信扫描 01 桌桌码。电脑可直接打开 [01 桌](http://127.0.0.1:3080/?table=01)。手机应使用桌码中的局域网地址。
3. 点月亮或太阳图标切换明暗主题。首次访问跟随系统，同一浏览器的同源窗口同步选择，刷新后仍保留。桌码和小票打印保持白底黑字。
4. 用示例菜单点老北京炸酱面及红烧牛肉面各一份，核对 46 元。后厨查看同号新单并接单，顾客点铃铛查状态、点底栏“订单”查本次明细。

**注意**　上述服务页面共享同一门店数据库，双屏页下单也会入库。做纯演示时先将环境变量 `DATA_DIR` 指向单独的空目录。服务保持运行才能跨设备点单。关闭启动窗口会停服，下次开机请再次手动启动。

| 浅色模式 | 深色模式 |
| --- | --- |
| ![顾客首页浅色](taoxianju/screenshots/09-手机浅色.png) | ![顾客首页深色](taoxianju/screenshots/10-手机深色.png) |

## 工程组成与数据持久化

| 路径 | 职责 |
| --- | --- |
| [public/](taoxianju/public/) | 移动点单、菜品管理、桌码管理、后厨、双屏与打印界面。浏览器只调用 HTTP 接口。 |
| [server.js](taoxianju/server.js) 与 [lib/](taoxianju/lib/) | Node.js 提供静态文件、顾客和店内接口、校验权限、按分核价、重复提交去重及 SSE 实时通知。 |
| [存储入口](taoxianju/lib/storage.js) 与 [SQLite 表结构及事务](taoxianju/lib/sqlite.js) | 运行时自动建立 `taoxianju/data/store.sqlite`，分表保存菜单、桌码、订单、订单明细、进度、版本与管理码校验记录。重启后读原库。实拍图保存在同级 `uploads/`。 |
| [自动化测试](taoxianju/test/) 与 [只读检查](taoxianju/check-db.cjs) | 临时目录运行测试。只读检查可在本机核对库版本、完整性、外键、订单金额和状态，不会显示顾客备注或凭证。 |

旧版升级请先停服并备份整个 `data/`。首次启动会校验旧 `store.json` 并导入 SQLite，保留旧文件。此后仅 SQLite 接收更新。禁止让新旧两个版本同时操作同一目录。恢复时包含初始化标记、照片和数据库，详见[数据与安全说明](taoxianju/安全说明.md)。

```sh
node --test "taoxianju/test/*.test.js"
node taoxianju/check-db.cjs
```

未设置管理码时，只有服务电脑可从本机入口进入店内管理。停服后在项目根目录执行 `node taoxianju/setup-pin.js` 设置管理码。店主与后厨共用管理权限。此版本用于本地和受信任局域网，不提供线上收款，请勿将 3080 端口暴露到公网。

## 模型来源、引用与链接

| 用途 | 实际来源与使用范围 |
| --- | --- |
| 顾客问答与推荐 | 本项目的[本地菜单匹配规则](taoxianju/public/assistant.js)对当前菜单做菜名、分类、口味、单份预算和售罄判断。线上点单流程不调用大语言模型，无需模型权重、API 密钥或推理服务。问题超出菜单范围时提示改换问法或咨询店员。见 [agent.md](taoxianju/agent.md)。 |
| 开发辅助 | 使用 [OpenAI Codex](https://openai.com/codex/) 辅助开发和测试。开发工具不参与门店运行。 |
| 菜品图与标志 | 9 张示例菜图由 OpenAI 内置图像生成工具制作，原始记录未注明具体模型版本。[图像工具说明](https://help.openai.com/en/articles/8932459-creating-images-in-chatgpt) · [生成提示词和文件清单](taoxianju/美术素材说明.md)。面碗 [SVG 标志](taoxianju/public/logo.svg)由本项目绘制。菜名、配料、图片、定价供示范。 |
| 界面参考 | 参考发单方给出的 [Pinterest 页面](https://www.pinterest.com/pin/1144125480381559504/) 构图，结合用户提供的点单、桌码和票据示例实现。交付包不含聊天截图或店主上传的照片。 |
| 朗读和来单提示 | 顾客端使用设备提供的 [Web Speech API](https://developer.mozilla.org/zh-CN/docs/Web/API/Web_Speech_API)。后厨使用 Windows 离线中文语音生成的[“来单了”提示音](taoxianju/public/new-order.wav)，播放不成功时尝试设备语音。 |
| 桌码生成 | 浏览器内置 [qrcode-terminal 0.12.0](https://github.com/gtanner/qrcode-terminal) 所含的 [Kazuhiko Arase 二维码实现](https://github.com/kazuhikoarase/qrcode-generator)。见[随附许可](taoxianju/public/vendor/QRCode-LICENSE.txt)。 |
| 存储与实时消息 | [Node.js 24 内置 SQLite](https://nodejs.org/download/release/latest-v24.x/docs/api/sqlite.html) · [SQLite](https://www.sqlite.org/index.html) · [SSE 服务端事件](https://developer.mozilla.org/zh-CN/docs/Web/API/Server-sent_events)。所有程序依赖均为本地文件或 Node 内置模块，运行时无 CDN 依赖。

## 附加预览

[离线双屏预览](index.html) 用于单机体验，刷新清空本次操作，不连接 SQLite。使用 `node taoxianju/build-offline.cjs` 可重新生成。实际点餐和重启验证请使用服务版。
