# 把 Mac 和 Windows 电脑变成手机桌面

[English](phone-desktop.md) · **简体中文**

在手机上看电脑屏幕，通常是一张要不停放大的小图。这里换了个做法：手机上直接显示一个主屏幕，里面是电脑上的应用，点开哪个，它的窗口就铺满手机。电脑自己的桌面保持原样。

**Mac**

![手机上的 Mac：主屏幕、计算器、文本编辑、多任务](media/phone-desktop/mac.png)

**Windows**

![手机上的 Windows：主屏幕、计算器、快捷键面板](media/phone-desktop/windows.png)

<sub>用手机尺寸的浏览器连真实电脑截取。Mac 主屏幕只显示系统自带应用；Windows 主屏幕上的第三方应用和设备名已遮盖。</sub>

## 能做什么

- 主屏幕、Dock、搜索、多任务，都由网页绘制。
- 点一下是单击，长按是右键，滑动是滚轮。
- 点到输入框会弹出手机键盘；复制粘贴双向可用。
- 快捷键面板（Mac 用 ⌘，Windows 用 Ctrl）。
- 离开时，窗口回到原来的位置。
- 点一下可以切到电脑的完整桌面，再切回来。

## 原理

电脑上的程序创建一块手机形状的虚拟显示器，把一个应用的窗口移上去，再把这块屏编码成 H.264 发出来。网页用 WebCodecs 解码，其余界面自己画。数据走 loom-node：网络允许时 WebRTC 直连，否则经 Loom 中转。

| 部分 | 位置 |
|---|---|
| 网页 | [`PhoneDesk.tsx`](../frontend/src/PhoneDesk.tsx)、[`phoneLine.ts`](../frontend/src/phoneLine.ts)、[`phone/`](../frontend/src/phone) |
| Mac 程序（Swift；macOS 14、Apple 芯片） | [loom-mac-screen 的 `phone-desktop` 分支](https://github.com/quanquan1996/loom-mac-screen/tree/phone-desktop)，fork 自 [EthanLLL 的项目](https://github.com/EthanLLL/loom-mac-screen) |
| Windows 程序（Rust；64 位） | [loom-win-screen](https://github.com/quanquan1996/loom-win-screen) |

反过来，**安卓手机**也可以在网页上当桌面用：每个应用一个窗口，用鼠标和键盘操作。需要 root 和 [loom-android-screen](https://github.com/quanquan1996/loom-android-screen)。

## 安装

1. 用 loom-node 把电脑接入 Loom。Windows 上要以管理员身份运行。
2. 按对应程序的 README 编译安装。Mac 会要“屏幕录制”和“辅助功能”权限；Windows 需要先装 Virtual Display Driver。
3. 在 loom-node 配置的 `forward_ports` 里加上 5960，重启它。
4. 在 Loom 的“设备”里把端口设为 5960，打开**远程画面**。
5. 在手机上打开这台设备的屏幕。

## 已知限制

- 有些应用的最小宽度比手机宽，需要左右滑动看。
- Windows 的锁屏和全屏游戏没有测过。
- 没有声音。
