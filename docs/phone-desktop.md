# A Mac or a Windows PC as a phone

**English** · [简体中文](phone-desktop.zh-CN.md)

A computer's screen on a phone is a small picture to pinch at. Here the phone
gets a home screen of the computer's apps instead. Tap one and its window fills
the phone. The computer's own desktop stays as it is.

**A Mac**

![A Mac's home screen, Calculator, TextEdit and the app switcher, on a phone](media/phone-desktop/mac.png)

**A Windows PC**

![A PC's home screen, Calculator and the shortcuts sheet, on a phone](media/phone-desktop/windows.png)

<sub>Taken from real computers through a phone-sized browser. The Mac's home
screen shows only the system's own apps; on the PC's, third-party apps and the
device's name are painted over.</sub>

## What it does

- Home screen, dock, search and app switcher, drawn by the page.
- A tap is a click, a long press the right button, a swipe the wheel.
- A tapped text field brings up the phone's keyboard; copy and paste work both ways.
- A sheet of shortcuts (⌘ on a Mac, Ctrl on Windows).
- Leaving puts each window back where it was.
- One tap goes to the computer's whole desktop and back.

## How it works

The program on the computer makes a virtual display shaped like a phone, moves
one app's window onto it and sends that display as H.264. The page
decodes it with WebCodecs and draws the rest. It travels over loom-node: direct
by WebRTC when the networks allow, through Loom otherwise.

| Part | Where |
|---|---|
| The page | [`PhoneDesk.tsx`](../frontend/src/PhoneDesk.tsx), [`phoneLine.ts`](../frontend/src/phoneLine.ts), [`phone/`](../frontend/src/phone) |
| Mac program (Swift; macOS 14, Apple silicon) | [loom-mac-screen, branch `phone-desktop`](https://github.com/quanquan1996/loom-mac-screen/tree/phone-desktop), a fork of [EthanLLL's](https://github.com/EthanLLL/loom-mac-screen) |
| Windows program (Rust; 64-bit) | [loom-win-screen](https://github.com/quanquan1996/loom-win-screen) |

**An Android phone** can be a desktop on the page the other way round: each app in
a window of its own, with a mouse and a keyboard. It takes root and
[loom-android-screen](https://github.com/quanquan1996/loom-android-screen).

## Set it up

1. Join the computer to Loom with loom-node. On Windows it must run as administrator.
2. Build and install the program for it, as its README says. A Mac asks for
   Screen Recording and Accessibility; Windows needs Virtual Display Driver.
3. Add 5960 to `forward_ports` in loom-node's config and restart it.
4. In Loom, under Devices, set the port to 5960 and switch **Remote screen** on.
5. Open the device's screen on your phone.

## Known limits

- Some apps have a smallest width above the phone's; those are slid sideways.
- On Windows, the locked screen and full-screen games are untested.
- No sound.
