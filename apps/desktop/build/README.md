# 应用图标

图标来自用户提供的透明 PNG。等比例缩小，保留原图配色、透明背景和边缘纹理，没有重绘。

- `icon.png`：1024×1024 主图，用于 macOS 和 Linux 打包。
- `icon.ico`：Windows 图标，包含 16、24、32、48、64、128、256 像素版本，用于程序、安装器和卸载器。
- `../src/renderer/public/app-icon.png`：256×256 版本，用于应用窗口、页面图标、标题栏标识和欢迎页。

PNG 使用 Lanczos3 缩放。ICO 由锁定版本 electron-builder 的图标工具从主图生成。macOS 打包时由同一工具将主图转换为 ICNS，不在仓库中重复保存较大的 ICNS 文件。更换主图后，需要同步生成 ICO 和界面 PNG。

根目录 `icon-source.png` 是本地原始上传文件，已加入 `.gitignore`，不会覆盖或上传。普通构建不需要该文件，仓库中的三个图标文件总计约 1.20 MiB。

Windows 使用 `signExecutable: false` 关闭代码签名，但保留 EXE 图标与版本信息写入。不要改回 `signAndEditExecutable: false`，否则 EXE 会保留 Electron 默认图标。
