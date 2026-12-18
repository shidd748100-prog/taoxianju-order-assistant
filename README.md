# 陶仙居鱼籽炸酱面 · 扫码点单助手

顾客扫码选餐，后厨收到订单并更新进度，店主可以随时改价、标记售罄或更换菜品图片。堂食和打包共用一份菜单，金额按下单时的价格计算，到店付款。

[下载完整源码](https://github.com/shidd748100-prog/taoxianju-order-assistant/archive/refs/heads/main.zip) · [离线双屏演示](index.html) · [运行与排错](taoxianju/README.md) · [助手规则与五分钟演示脚本](taoxianju/agent.md)

![顾客端菜单和订单进度并排展示](taoxianju/screenshots/01-扫码点单与订单进度.png)

## 先试一单

下载仓库根目录的 [index.html](index.html)，保存后用浏览器打开。如果代码浏览页显示 HTML 源码，使用文件页的下载按钮即可。这个文件已内嵌示例菜品、图片和提示音，无需启动服务。

1. 在左屏点「问问助手」，输入「20 元以内有哪些不辣的面」，给老北京炸酱面加一份。
2. 点「去结算」，选择堂食或打包，填写备注，核对金额后提交。
3. 在右屏后厨查看同号订单，点「接单制作」，观察左屏进度。再点「通知取餐」和「确认已取餐」。
4. 切到「店主后台」，改价或标记售罄，观察顾客端的变化。

离线演示只在当前页面内联动，刷新后清空修改。需要手机扫码和跨设备收单时，请运行下方的 Node.js 服务。

## 用手机扫码

准备 Node.js 18 或更高版本，无需安装第三方依赖。下载完整仓库，在根目录运行以下命令。

```sh
node taoxianju/server.js
```

Windows 也可以双击 [taoxianju/双击启动.cmd](taoxianju/双击启动.cmd)，浏览器会自动打开双屏演示。手机与电脑连接同一可互访的 Wi-Fi 后，在电脑上打开桌码页，选择桌号，再用手机微信扫一扫。

| 本机入口 | 用途 |
| --- | --- |
| [双屏演示](http://127.0.0.1:3080/demo) | 同时查看点餐与后厨、管理或订单进度 |
| [桌码页](http://127.0.0.1:3080/qr.html) | 选择电脑的局域网地址，生成、保存或打印桌码 |
| [顾客页](http://127.0.0.1:3080/?table=03) | 在本机试用 03 桌，支持大字模式、搜索和语音朗读 |
| [后厨看板](http://127.0.0.1:3080/kitchen) | 收单、来单播报、更新进度和打印小票 |
| [店主后台](http://127.0.0.1:3080/admin) | 编辑菜单、价格、供应状态和图片 |

本机演示管理码为 `1234`。其他设备默认只能点餐。要在同一局域网的其他设备上操作店主或后厨页面，请先按[运行说明](taoxianju/README.md)设置自定义管理码。服务使用 HTTP，适用于可信局域网，请勿直接暴露到公网。

## 界面与小票

| [助手推荐](taoxianju/screenshots/02-问菜单与听推荐.png) | [打包核价](taoxianju/screenshots/03-打包订单核价.png) | [后厨收单](taoxianju/screenshots/04-后厨同步收单.png) | [店主管理](taoxianju/screenshots/05-店主改价与售罄.png) |
| --- | --- | --- | --- |
| ![助手问答](taoxianju/screenshots/02-问菜单与听推荐.png) | ![打包确认](taoxianju/screenshots/03-打包订单核价.png) | ![后厨看板](taoxianju/screenshots/04-后厨同步收单.png) | ![改价与售罄](taoxianju/screenshots/05-店主改价与售罄.png) |

还有两个操作示例可供查看，分别是[菜品实拍图上传](taoxianju/screenshots/06-店主编辑菜品.png)和[新单播报与小票预览](taoxianju/screenshots/07-后厨小票预览.png)。

可查看 [58 mm 小票样张](taoxianju/小票样张/58mm.pdf) 与 [80 mm 小票样张](taoxianju/小票样张/80mm.pdf)。小票由浏览器打印，实际纸宽和边距请按打印机调整。

## 数据和适用范围

- 菜名、配料、价格和[图片](taoxianju/美术素材说明.md)均为示例。助手按当前菜单、口味和单份预算匹配，语音朗读取决于设备支持。遇到过敏原或饮食禁忌，请向店员确认。
- 订单金额由服务端以分为单位复核。已提交订单保留当时的价格。订单进度与收款分开，本项目未接入在线支付。
- 顾客在原点餐页刷新后仍可查单。重新扫码或打开新页面会开始新的访问。「我的订单」仅显示本次访问在当前桌下的订单。
- 首次运行服务会创建 `taoxianju/data/`。订单和店主上传的照片只保存在运行服务的电脑上，请另行备份并避免提交。使用自定义数据目录时建议将其放在仓库外。

## 测试与生成离线文件

在仓库根目录运行以下命令。测试使用临时数据和本机随机端口。构建脚本将根据示例菜单和前端代码更新根目录的 `index.html`。

```sh
node --test taoxianju/test/service.test.js taoxianju/test/receipt.test.js
node taoxianju/build-offline.cjs
```

项目使用原生 HTML、CSS 和 JavaScript。二维码组件的许可说明见 [QRCode-LICENSE.txt](taoxianju/public/vendor/QRCode-LICENSE.txt)。


