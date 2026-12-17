<p align="center"><b>简体中文</b>　·　<a href="README.en.md">English</a></p>

![DSH Desk 桌面助手，划词翻译与快捷框交互示意](docs/zh.png)

# DSH Desk · 桌面助手

[![Release](https://img.shields.io/github/v/release/EvenZ2001/dsh-desk?color=177969)](https://github.com/EvenZ2001/dsh-desk/releases/latest) ![Windows](https://img.shields.io/badge/Windows-DSH%20Desktop-182440) [![MIT](https://img.shields.io/badge/license-MIT-b44928)](LICENSE)

读到一句难懂的英文，选中它，点 **翻译**。想知道换个语境该怎么说？在同一张卡片里追问。值得留下的讨论，点 **继续到 DSH**，带着原文和回答回到完整会话。

**[下载预构建包](https://github.com/EvenZ2001/dsh-desk/releases/latest/download/dsh-desk.tgz)**　·　[安装](#安装)　·　[快捷键](#快捷键)　·　[反馈问题](https://github.com/EvenZ2001/dsh-desk/issues)

## 三种日常用法

| 手头正在做的事 | 试试这样做 |
| --- | --- |
| **读文档** | 在 DSH 或外部应用选中文字，解释、总结、翻译或问一问。卡片可以拖动、固定和折叠。常用的改写要求也能做成自定义动作。 |
| **排查报错** | 截取报错区域，交给支持图片的模型。快捷框能选项目、Agent 预设和模型，临时问题可以选「不选项目」。 |
| **找文件** | 快捷框里按 `Ctrl + K`，直接搜 Everything 索引。找到文件后可以打开、定位目录或复制路径，按 `Esc` 回到对话。 |

## 安装

需要 Windows 版 DeepSeek Harness Desktop，插件声明的 DSH 版本范围为 `^0.3.0-rc.3`。先在 DSH 中配置可用模型。如果正在用 `dsh-float` 或 `dsh-floating-assistant`，建议先停用，避免两个工具栏或快捷键冲突。

在 DSH 的 **插件 → 添加插件** 中使用下面的安装地址。也可以在已安装 DSH CLI 的终端运行以下命令，两种方式任选一种。

```text
https://github.com/EvenZ2001/dsh-desk/releases/download/v1.0.1/dsh-desk.tgz
```

```powershell
dsh plugin add https://github.com/EvenZ2001/dsh-desk/releases/download/v1.0.1/dsh-desk.tgz
```

启用后按 `Alt + Space`，输入一个问题。首次启动若找不到本机 Electron，插件会联网下载运行时。文件搜索需要另外安装并运行 [Everything 1.5](https://www.voidtools.com/forum/viewforum.php?f=12)，其他功能可单独使用。

## 快捷键

| 默认按键 | 功能 |
| --- | --- |
| `Alt + Space` | 呼出或隐藏快捷框 |
| `Ctrl + Alt + Shift + S` | 截图提问 |
| `Alt + Q` | 手动划词，需先在设置里开启 |
| `Ctrl + K` | 快捷框内切换到文件搜索 |
| `Enter` / `Ctrl + Enter` / `Ctrl + Shift + C` | 在搜索结果中打开文件、定位文件、复制路径 |

## 把它调成顺手的样子

打开 **桌面助手** 的插件设置。默认采用 Claude 风格，明暗跟随系统，也可以换成 Codex 或 DSH 风格。

- **经常复制文字？** 关掉自动弹出，改成长按 Ctrl、长按右键或手动快捷键。长按默认 550 毫秒。右键可能同时显示应用自己的菜单。
- **只想在阅读器里用？** 设置应用白名单。临时想安静一会儿，在划词栏的 `···` 里暂停 15 分钟，或排除当前应用。
- **快捷键没反应？** 检查快捷框设置里实际注册的按键，释放冲突后重试，或录制新组合。
- **能连上却搜不到？** 在「搜索」页测试实例，再到 Everything 本身查同一文件，确认所在磁盘已被索引。

## 数据与权限

插件包含 Windows 原生辅助进程，会监听启用的快捷键和选区手势，按配置读取选区、上下文或通过 OCR 识别区域。请排除涉及敏感数据的应用。执行 AI 动作时，相关内容会交给 DSH 配置的模型和工具处理。Everything 搜索通过本机管道完成。

快捷框与划词的历史开关各自独立。关闭历史后，主动点击「继续到 DSH」仍会保存这段会话。附件、日志、记忆和模型服务商的数据保留规则另行生效。

## 开发与贡献

在 Windows 上使用 Node.js 24。仓库已包含构建好的客户端和浮窗脚本。

```powershell
npm ci
npm run build
npm test
npm pack
```

部分集成测试依赖 Electron、Windows 原生模块或 Everything 实例。提交问题时请注明 DSH 版本、屏幕缩放、来源应用和复现步骤，截图请遮盖路径和对话。

基于 `dsh-float` 和 `dsh-floating-assistant` 的工作扩展。感谢原作者。遵循 [MIT](LICENSE)，保留[快捷框许可](LICENSE-float)、[划词许可](LICENSE-selection)及随包第三方许可。
