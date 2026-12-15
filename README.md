<h1 align="center">GitScope</h1>

<p align="center">
  <strong>English</strong> &nbsp; / &nbsp; <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  Browse Git history, review changes, and trace files on Windows.
</p>

<p align="center">
  <a href="https://github.com/halcyra/GitScope/releases/latest"><img src="docs/assets/get-it-on-github.svg" width="200" height="60" alt="Get it on GitHub"></a>
</p>

![GitScope](docs/assets/gitscope.png)

## Quick start

Requires [Git for Windows](https://git-scm.com/download/win) on `PATH` and [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).

1. Download [`GitScope.exe`](https://github.com/halcyra/GitScope/releases/latest/download/GitScope.exe) and run it.
2. Press **Ctrl+O**, drop a repository folder onto the window, or run `GitScope.exe "D:\Projects\my-repo"`.

## Features

- **Branches & worktrees**: Browse any local or remote branch without changing the checked-out worktree.
- **Changes & reflog**: Unified or side-by-side diffs, one-click **Expand all**, separate staged/unstaged/untracked sections, and local `HEAD` reflog activity.
- **Trace history**: Locate files in any commit (**Ctrl+G**), jump to the commit that introduced a file, and inspect line-level Git Blame.
- **File previews**: Images/SVGs/Android VectorDrawables, audio/video/MPEG-TS, fonts, ZIP/JAR/APK/AAR entries, Gzip/Brotli text, and X.509/PKCS #12 metadata (key contents stay hidden).
- **Flexible layout**: Drag panels to split, tab, float, or pin. Layout and settings are stored in `%LOCALAPPDATA%\GitScope\workspace.json` (override with `GITSCOPE_DATA`).

## Shortcuts

| Shortcut | Action |
| --- | --- |
| **Ctrl+O** | Open repository |
| **Ctrl+K** | Search commits and files |
| **Ctrl+G** | Browse files in selected commit |
| **Ctrl+R** | Refresh |
| **Ctrl+B** | Toggle sidebar |
| **Ctrl+Shift+L** | Reset layout |
| **Esc** | Exit panel maximize |

## Build

Requires Rust 1.90+ (`x86_64-pc-windows-msvc`), Visual Studio C++ Build Tools, Windows SDK, and Git. Output: `target\release\gitscope.exe`.

```powershell
cargo build --release --locked
cargo test --release --locked
```

[Performance benchmarks (zh-CN)](PERFORMANCE.md)

## License

[MIT](LICENSE). Includes styles from [Liquid Glass](ui/glass/LICENSE) and [Lucide icons](ui/LUCIDE-LICENSE).
