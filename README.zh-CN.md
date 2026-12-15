<h1 align="center">GitScope</h1>

<p align="center">
  <a href="README.md">English</a> &nbsp; / &nbsp; <strong>简体中文</strong>
</p>

<p align="center">
  在 Windows 上浏览 Git 历史、审阅改动、追溯文件。
</p>

<p align="center">
  <a href="https://github.com/halcyra/GitScope/releases/latest"><img src="docs/assets/get-it-on-github.svg" width="200" height="60" alt="Get it on GitHub"></a>
</p>

![GitScope](docs/assets/gitscope.png)

## 快速开始

需要 [Git for Windows](https://git-scm.com/download/win)（加入 `PATH`）和 [Microsoft Edge WebView2 运行时](https://developer.microsoft.com/en-us/microsoft-edge/webview2/)。

1. 下载 [`GitScope.exe`](https://github.com/halcyra/GitScope/releases/latest/download/GitScope.exe) 直接运行。
2. 按 **Ctrl+O** 选择仓库、拖入文件夹，或执行 `GitScope.exe "D:\Projects\my-repo"`。

## 功能

- **分支与工作树**：浏览本地或远程分支历史，不切换当前工作树。
- **变更与操作记录**：支持统一 / 并排 Diff、一键全部展开、已暂存 / 未暂存 / 未跟踪分组，以及本地 `HEAD` reflog 记录。
- **历史追溯**：在所选提交中定位文件（**Ctrl+G**）、查找文件引入提交、查看 Git Blame 并跳转到对应提交。
- **文件预览**：支持图片 / SVG / Android VectorDrawable、音视频 / MPEG-TS、字体、ZIP/JAR/APK/AAR 目录、Gzip/Brotli 文本，以及 X.509/PKCS #12 证书信息（密钥原文隐藏）。
- **自由布局**：面板可拖拽分栏、合并标签页、独立浮窗或锁定。配置保存在 `%LOCALAPPDATA%\GitScope\workspace.json`（可通过 `GITSCOPE_DATA` 指定目录）。

## 快捷键

| 快捷键 | 操作 |
| --- | --- |
| **Ctrl+O** | 打开仓库 |
| **Ctrl+K** | 搜索提交与文件 |
| **Ctrl+G** | 浏览所选提交中的文件 |
| **Ctrl+R** | 刷新 |
| **Ctrl+B** | 显示 / 隐藏侧栏 |
| **Ctrl+Shift+L** | 恢复默认布局 |
| **Esc** | 退出面板最大化 |

## 从源码构建

需要 Rust 1.90+（`x86_64-pc-windows-msvc`）、Visual Studio C++ 生成工具、Windows SDK 和 Git。产物为 `target\release\gitscope.exe`。

```powershell
cargo build --release --locked
cargo test --release --locked
```

[交互性能实测](PERFORMANCE.md)

## 许可

采用 [MIT 许可](LICENSE)，界面样式与图标来自 [Liquid Glass](ui/glass/LICENSE) 和 [Lucide](ui/LUCIDE-LICENSE)。
