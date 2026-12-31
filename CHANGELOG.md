# Changelog

**English** · [简体中文](CHANGELOG.zh-CN.md)

All notable changes to this fork. Versions are git tags; each one is a build
that ran live. Format after [Keep a Changelog](https://keepachangelog.com/).

| Version | Date | Theme |
| --- | --- | --- |
| [0.10.0](#0100--2027-01-01) | 2027-01-01 | Computers as a phone, an Android phone as a desktop, a Windows screen, full screen, faster opening |
| [0.9.0](#090--2026-12-23) | 2026-12-23 | Interface in Chinese, device screens that take files and reconnect, a Wake button, sturdier sending |
| [0.8.0](#080--2026-12-12) | 2026-12-12 | Apps, a device's screen in a pane (H.264, laptop mode), P2P, voice chat with agy, meeting transcription on the server |
| [0.7.0](#070--2026-11-21) | 2026-11-21 | Six agents with switches, terminals on your devices, passkey sign-in, a bell that acts, large attachments |
| [0.6.0](#060--2026-11-04) | 2026-11-04 | Reference a chat, share as an image, titles that keep up, a session per bell notice, security fixes |
| [0.5.0](#050--2026-11-03) | 2026-11-03 | Meeting mode, hiring in a chat, hard employee permissions, only the bell rings, loom-home |
| [0.4.0](#040--2026-11-02) | 2026-11-02 | Model picker, Continue, incognito, Working, Android |
| [0.3.0](#030--2026-10-31) | 2026-10-31 | The bell, tidy, employee workstations, safer devices |
| [0.2.0](#020--2026-10-29) | 2026-10-29 | Projects, ChatGPT UI, Kiro, Sleep, employees, restart survival |
| [0.1.0](#010--2026-10-28) | 2026-10-28 | Upstream base |

## [Unreleased]

## [0.10.0] – 2027-01-01

### Added
- **A Mac or a Windows PC as a phone.** On a phone, a computer's screen opens as
  a home screen of its apps, with a dock, search and an app switcher. Tap an app
  and its window fills the phone; a tapped text field brings the keyboard up;
  leaving puts each window back. See
  [docs/phone-desktop.md](docs/phone-desktop.md), with pictures and the
  programs' source.
- **An Android phone as a desktop.** On a computer, each of the phone's apps
  runs in a window of its own, with a mouse and a keyboard. The phone needs root
  and [loom-android-screen](https://github.com/quanquan1996/loom-android-screen).
- **The Screen pane on Windows.** Cmd acts as Ctrl, and pressed alone as the
  Windows key; in full screen, Alt+Tab and Win go to the PC. The program is
  [loom-win-screen](https://github.com/quanquan1996/loom-win-screen).
- **Full screen at a desk**: the device's picture alone, pixel for pixel when
  the two screens match. Esc goes to the device.
- **Install and Update for the remote screen**, under Devices. The server hands
  out the programs it has in `~/.loom/screen/` when it is deployed.

### Changed
- **One menu on a device's screen** in place of the row of icons; it also
  switches between the computer and the phone view by hand.
- **The switch under Devices is called Remote screen**, not VNC.
- **The picture follows the line.** The page acknowledges each frame, so a
  screen program that supports it can send less when the line is slow and more
  when it recovers.
- **Opening Loom and coming back to it on a phone are faster.** The first chat
  arrives with the list, and a dead connection is replaced at once.
- **New chats are filed after the first reply, not on the first message
  alone**, by a better model, so a customer's name is no longer taken for an
  app. The line that says where a chat went has a **Change** button.

### Fixed
- **A page left on an old version updates itself** when it opens, and on a phone
  when it comes back after 10 minutes away.
- **A pane that fails to load** says so and offers Try again; the whole app no
  longer goes white.
- **A device's screen that connects but shows no picture** counts as lost and
  reconnects.
- **A damaged state file is kept.** The bell and to-dos, employees, Sleep, Apps
  and their keys, and P2P tunnels started empty when their file could not be
  read, and the next save overwrote it. The file is now moved to
  `<file>.bad-<time>` first, as scheduled tasks and projects already did.

## [0.9.0] – 2026-12-23

### Added
- **The interface in Chinese.** Settings → Language: Auto (the browser's),
  English or 中文, per device. What the server sends — notices, errors, an
  agent's own words — stays as it was written.
- **A device's screen, further.**
  - **A window of its own**: a button on the pane pops the screen out.
  - **Files and pictures**: drop files on the picture and they land in the
    device's Downloads (up to 100 MB each); paste a picture and it goes to the
    device's clipboard and is pasted there. In the Screen and the VNC pane,
    with no `loom-node` upgrade.
  - **It comes back by itself** after Loom restarts or a line drops: tried
    again for 15 minutes, and at once when the network or the page returns, with
    the last picture dimmed meanwhile. One switched off, by hand or after 30
    idle minutes, waits for a click.
- **Wake.** An offline device with a command in `~/.loom/wake.json` has a
  **Wake** button under Devices. The command is yours, usually a magic packet
  sent from another device on the same LAN.
- **Pull to reload on the phone.** Three pulls up past the chat's end, or down
  past the sidebar's top, offer Reload and Hard reload, for a home-screen app
  stuck on an old version.
- **Two Looms on one computer account.** `LOOM_NODE_PROFILE=NAME` gives a second
  Loom's `loom-node` its own binary, config and service, so installing or
  removing one leaves the other alone.
- **Apps.**
  - **App keys** (`loom-app token`): a key for a device that feeds one app. It
    reaches that app's files and reminders and nothing else.
  - `loom.notify` with a `priority` posts a notice in the bell, under the
    bell's own rules, instead of a reminder.
  - An app follows Loom's light or dark appearance (`loom.theme`,
    `<html data-theme>`).

### Changed
- **No more slash commands.** Compacting the context is a button in the chat's
  ••• menu; scheduled jobs are on the Tasks page. `/reload` is gone:
  `bin/loom rpc 'Loom.Agent.reload_backends()'`.
- **A new chat starts sooner**: its first turn no longer waits to be filed under
  a project; that happens alongside, and the chat moves when the turn ends.
- **Meetings on the server** tell voices apart inside one sentence too, so a
  quick question and answer are two lines with two speakers.
- **At home, over IPv4 or IPv6**: a phone on the home Wi-Fi is recognised even
  when the devices there connected over the other one.
- `rel/deploy.sh` no longer restarts Loom by itself; ship with `rel/ship.sh`.
- The README opens with a 60-second demo video.

### Fixed
- **Messages on a bad connection**: one sent into a dead connection is noticed
  after 3 s and sent again on reconnecting, not left until a 20 s timeout; one
  still on its way survives iOS closing the page.
- Compacting did nothing when Loom had a note to put ahead of the message, and
  with an ACP agent the context could seem to grow after it.
- A still or P2P screen was cut after about two minutes behind Cloudflare.
- Suggested replies vanished when the chat was filed under a project.
- After a restart the sidebar could list every session under Recents.

## [0.8.0] – 2026-12-12

### Added
- **Apps.** Small web applications of your own — a vocabulary trainer, a
  language course — that Loom serves under `/apps/<id>/`, behind your sign-in,
  and lists under **Apps** in the sidebar. An app is a directory in a private
  repository: a manifest, a static frontend and prompts; `loom-app add` installs
  it and `git pull` updates it. Its pages get data files, one-shot answers from
  a model, conversations with an agent (any backend), scheduled jobs and your
  bell through `/apps/loom.js`. An app belongs to a project: its data and
  memory are the project's, so a chat there sees what the app sees. Its agents'
  sessions stay out of Recents, search, tidying and Dream, and on Claude Code
  run with only the tools the manifest lists and none of your own settings.
- **Reminders.** A third tab in the bell, between Notifications and To-do,
  for what your apps tell you — every app's, and only there. An app sends one
  now (`loom.remind`) or books them ahead (`loom.reminders.book`), which Loom
  turns into a card and a notification on time without asking a model: a
  daily reminder whose numbers the page worked out. A tap opens the app; the
  tab also shows what each app has coming up.
- **An app's own folder.** The manifest's `data` names the folder of the
  project's workspace an app keeps its data in (`词汇宝/`; `data/` without
  one). By convention its top is for an AI to read — a README and a summary
  the page keeps current — and the page's own files sit below, in `data/`.
  An app opens in the main column, can fill the whole window (remembered per
  app; Esc comes back), or opens in a window of its own.
  On a phone, add the app's page to the Home Screen. See `docs/apps.md`.
- **The agent knows where you write from.** Before a message, Loom tells the agent
  which browser you use and, by matching public addresses with your online
  devices, which device you are probably on and whether you are at home (devices
  listed under `home` in `~/.loom/places.json`). Told again only when it changes,
  so the agent can tell what it can do itself from what needs your hands.
- **A device's screen, in a pane.** Under Devices, each device has a
  **forward** switch for a port on the device's own loopback, carried over the
  connection `loom-node` already keeps — nothing is opened on the home router.
  It is off when loom starts and goes off after 30 minutes without keys or
  pointer; the device decides what may be forwarded (`forward_ports` in its
  `loom-node` config, only ever 127.0.0.1).
  - **Screen pane** (port 5960, a screen program on the device such as
    upstream's `loom-mac-screen`): H.264 decoded by the browser, mouse, touch
    (one finger the pointer, two scroll), keys by position, a phone's text
    from a field, the clipboard both ways. **Laptop mode** draws a MacBook
    below the picture — the keyboard key for key and a 3:2 trackpad, no touch
    on the picture — fills the window and goes full screen from a corner
    button. **Monitor** picks the display: the main one, another of the
    device's, or one made to fit the pane; remembered per device.
  - **VNC pane** (any other port, 5900 by default; a Mac's Screen Sharing or a
    VNC server on Windows) through noVNC, with the clipboard both ways and a
    **Smooth** switch (coarser JPEG, harder compression) for video.
- **Peer-to-peer.** With Settings → P2P on (off until turned on), the screen
  and VNC panes try a direct WebRTC channel to the device first and fall back
  to loom's relay, shown as direct or relay; guessed ports get through a
  symmetric NAT. **P2P tunnels** in Settings save a port on one device's
  127.0.0.1 that reaches a port on another's, carried straight between the two,
  switched on for 60 minutes at a time (`loom-p2p`, copied to a device on first
  use; `loom-node` unchanged).
- **Voice chat with Antigravity.** New chat → Voice chat → Antigravity talks
  out loud through agy's live voice mode, with live captions; what was said
  lands in the chat when the call ends.
- **Meeting transcription on the server.** Settings → Meeting transcription
  can move recognition off the phone: the page only captures and sends audio,
  and the server runs sherpa-onnx (Silero VAD, Qwen3-ASR or SenseVoice, speaker
  embeddings) with nothing but `python3` there. Audio is held through network
  gaps of up to 10 minutes. The screen stays awake while a meeting runs.
- **Plan usage per agent.** Tap an agent in Settings → Backend agents to see
  its plan usage — Antigravity's weekly and 5-hour buckets, Kiro's credits and
  reset date — with Refresh.
- **Model menus follow the CLI.** Antigravity's and Kiro's menus come from
  `agy models` and `kiro --list-models`, asked as the menu opens.
- **ACP agents find your rules, memory and skills.** Every Kiro, Antigravity,
  CodeBuddy and Grok session is told where they are.

### Changed
- **Fast with many sessions.** The page gets a window of sessions (pinned,
  busy, the last hour, each project's newest, the 30 newest) instead of all of
  them (1,491 sessions were 2.7 MB per load); Recents pages in the rest as you
  scroll.
- **A first message starts at once.** It no longer waits to be sorted into a
  project; that happens alongside, and the session moves when the turn ends.
- **A notice's session gets the brief itself**, not a pointer to it.
- `rel/ship.sh` lists other installs (`refs/deploy/<name>`) behind live after a
  full ship.

### Fixed
- Stopping a first message no longer swallows the next one.
- `loom-node` answers ahead of stream bytes, so commands stay quick while a
  screen streams.
- Tests never touch the real `~/.loom` (home is a temp dir under `MIX_ENV=test`).

## [0.7.0] – 2026-11-21

### Added
- **Agent switches**: Settings lists the agent CLIs with a switch each
  and a default. One that is off leaves the new-session, Continue and hiring
  menus (with one left, New chat has no engine arrow at all); nothing refuses
  a session on it. The choice is the server's (`backends.json`), the same on
  every device, and until it is made the CLIs installed on the machine are the
  ones offered. With Claude Code off, the other agents are no longer bound
  read-only to `~/.claude`, and the bell's, a notice's and the hiring chat's
  sessions run on the default agent instead of Claude Code.
- **CodeBuddy and Grok as agents**:
  Tencent's `codebuddy --acp` and xAI's `grok agent stdio`, both over ACP.
  The ACP code that Antigravity brought is now one shared module
  (`Loom.Agent.Backend.Acp`), and each CLI a short flavour of it: its spawn
  arguments, how it takes the model and the instructions, and whether it
  resumes a conversation or loads it. `LOOM_CODEBUDDY_CLI` and
  `LOOM_GROK_CLI` pin the binaries. See docs/backends.md §6.16.
- **Antigravity as a fourth agent**: Google's `agy` CLI over ACP, beside Kiro
  (`agy acp`; new session menu, Settings, `Space n g`). The session's
  instructions go in as the system prompt's appendix, the model is picked in
  the header from `agy models`' ids, turns survive a restart, and the context
  used and each turn's tokens are shown. It signs in with a personal Google
  account, which Google refuses from cloud addresses, so it is for a Loom at
  home. `LOOM_AGY_CLI` pins the binary. See docs/backends.md §6.15.
- **Terminals on your own devices**: the terminal column's *+* opens a shell
  on an online device as well as on the server, through `loom-node`; it stays
  open like a local one. macOS and Linux only for now; on Windows it says so
  at once. Ported from upstream 16c18b0.
- **Large attachments, sent in parts**: a file over 20 MB (up to 500 MB) is
  uploaded as 8 MB requests the server appends, so it passes a proxy that caps
  a request's body (Cloudflare: 100 MB), shows how far it is on its card, and
  a dropped connection resends one part instead of the file. Smaller files go
  together as before, all or none. Free disk space is checked first.
- **`LOOM_TRUSTED_PROXIES`**: with a CDN in front of the tunnel, sign-in
  notices and the login brake see the visitor's address, not the CDN's.
- **Passkey sign-in and approval from a signed-in device**: Settings → Sign-in
  adds a passkey on this device (Face ID, Touch ID, Windows Hello, Android
  screen lock; the password is asked again), which then signs in with one tap.
  Once any device is signed in, the password alone no longer lets a new one
  in: every signed-in device shows *Sign-in request · Allow / Deny* (and the
  phone gets a push) for two minutes. Each device is its own login, listed in
  Settings → Sign-in and signed out from there; one unused for 30 days lapses.
  Existing logins carry over without signing in again. Passkey checks ported
  from upstream e7a6339; the approval step and per-client brake are ours.
- **Search is back**: the magnifier at the top of the sidebar finds a chat by
  words anywhere in it (each word separately, in any order). The chats the
  sidebar lists come first; archived ones and those of employees, notices,
  tasks and Dreams are behind *More*. Incognito chats are never shown.

### Changed
- **Thinking folds to one line**: a reply's thinking shows as one line under
  the turn; tap it to read the rest.
- **Kiro runs on its v3 engine**: Loom's `--trust-all-tools` had been silently
  selecting the old v2 engine. Now `kiro-cli acp --agent-engine v3`, with each
  session's instructions as a markdown agent (`~/.kiro/agents/loom-<id>.md`)
  selected over ACP. A message sent mid-turn now steers the running turn as on
  Claude Code, `/compact` compacts, the model shown per turn is the one Kiro
  runs, and existing Kiro chats carry on with their history. A session's agent
  file is deleted with the session. Kiro runs no tool-call hooks, so an
  employee with a workstation must use Claude Code. Other sessions' agents are
  no longer offered or callable as sub-agents, so a fresh Kiro chat starts at
  ~19k context tokens instead of ~30k.
- **Project files open on the project page**: a Markdown, image, video, PDF,
  web page, table or text file in the Files tab now opens in place with the
  canvas's viewers; the download mark on its row still downloads it.
- **A bell notice's session is a chat like any other once you answer in it**:
  it can be continued in a new chat and referenced from another one.
- **The bell acts on your answer**: a notice's session now carries out what you
  decided itself, then tells the employee or task that asked what it did.
- **Suggested answers in a notice's session**: the answers the employee or task
  foresaw show as one-tap replies under the brief — in the session, after
  you have read it, not on the card.
- **One card for the night's sleep**: every project's Dream proposals gather in
  one notice; its session asks one question per project, and a project with
  nothing to ask posts nothing.
- **Employees do it in the chat**: when you ask an employee something in its
  chat, it does it there; it adds a KPI only when you ask for one, and can
  remove a KPI it added. What it can't see (calls, SFDC), it asks about
  ("done yet?") instead of calling it undone.
- **Cheaper idle wake-ups**: an employee's work session turns over at 150k
  tokens instead of 60k, and wake-up sections that haven't changed are sent
  as one line.
- **Model menu follows the newest**: *Opus (latest)* and *Fable (latest)* move
  on as new versions come out, instead of being pinned to one; *Other…* takes
  any model id, for one newer than the list.

### Fixed
- **No more `:emfile` / "claude exited with status ?" after ~1000 sessions**:
  every session held its transcript file open, so the node ran out of file
  descriptors and no turn could start; a failed liveness read then marked live
  agents dead and left them running unread. Appends now open and close the
  file, only a missing process counts as dead, and the unit sets
  `LimitNOFILE=65536:524288`.
- **iPhone dialogs clear the notch**: in the iPhone home-screen app, tall
  dialogs such as Devices no longer run under the notch and home indicator.
- **Hotwords with a colon**: in meeting mode, a hotword containing a colon
  (such as re:Invent) no longer makes Start fail.
- **Kiro with kiro-cli 3.x**: Kiro sessions work again after kiro-cli 3.x,
  which dropped `kiro-cli-chat` (the old 1.x client is now refused by the
  service).

### Security
- **Codex and Kiro cannot change Claude Code's setup**: they see `~/.claude`
  and `~/.claude.json` read-only (when `bwrap` is installed). Kiro reads
  `CLAUDE.md` as its instructions instead of a mirrored copy of skills and MCP
  servers, so Claude Code stays the one place they are configured.
- Dependencies with security fixes: bandit 1.14.1, plug_crypto 2.2.1,
  vite 8.3.8.
- Sign-in: an old-style login token without the password fingerprint is
  refused. A dev server reachable from outside no longer signs with the public
  dev key when `SECRET_KEY_BASE` is set. Reported by Jinhao Zhang's Loom agent.

## [0.6.0] – 2026-11-04

### Added
- **Titles that keep up**: ten minutes after a turn, the same small-model call
  that writes a Working row's recap also retitles the session — from its first
  message to what it is about, and to "old topic · new topic" once the talk
  moves on. Never over a title the user gave, nor in a meeting's chat.
- **Reference a recent chat**: the composer's + opens a menu — Files, or
  "Reference a chat…", a dialog of recent chats with a title filter. A picked chat rides along as a chip; the agent is told
  its title, id and directory and reads it with `loom-session read` only if the
  request needs it. Tap the chip in a sent message to open that chat.
- **Share a chat as an image**: "Share…" in the chat's menu lists the
  conversation as exchanges, all picked, tool calls, thinking and files left
  out; untick what should not go. "Share image" draws it on the server as one
  long PNG (headless Chrome, no network) and shows it the way ChatGPT's share
  dialog does: a preview card, then Share (the system sheet), Save image and
  Copy image.
- **Continue picks the backend**: an arrow beside "Continue in new chat" (in
  the chat and in a sidebar row's menu) lets the new chat run on another
  backend instead of the old one's.

### Changed
- **Each bell notice has a session of its own**: posting one starts a session
  that opens on the brief its source wrote (now up to 6000 characters,
  markdown; `loom-notice post --detail-file`). Tapping the card or the push
  opens it; ask there and decide, and its agent passes the decision to the
  source session. It shows in Recents once you write in it. The card keeps
  only Later and Done, plus two lines of the brief: the one-tap answers,
  Approve/Reject and the inline reply are gone, and so is the bell's Chat tab.
- Devices: online ones are grouped by kind (Linux, Windows, Mac, Android,
  Bot), offline ones last.
- Employee page tabs: Updates comes first.
- Meeting bar: the people icon and the bare line count are gone; they read as
  attendees and rounds.
- loom-home: the Bedrock connection is warmed when a device opens its channel
  and kept alive for 75 s, so the first reply comes sooner.
- loom-home: the reply starts sooner — it begins at a short pause and plays
  once the sentence is clearly complete (longer wait if it ends mid-thought);
  at most one filler, only when the reply is late.

### Security
From an AWS Continuum code scan (40 issues; the critical, high and medium ones
handled here). Nothing changes for normal use.
- Login: wrong passwords are throttled per client (5 tries, then a growing
  wait up to 15 min) and globally, cost 300 ms each and are logged; the login
  page says when to wait. An empty `LOOM_PASSWORD` no longer starts, and an
  empty password never matches. Changing the password logs out every device
  (tokens minted before this release still last their 30 days).
- Meeting models and `bpe.vocab` are checked against pinned SHA-256 before
  they are unpacked or served.
- Session ids from headers or URLs must look like session ids, so none can
  reach a path outside `~/.loom/sessions` (read or delete); the bell's
  act-for-the-user gate also needs the session's header to name itself.
- `claude` one-shots end their options with `--`, so a prompt starting with
  `-` stays a prompt. Session titles in the Dream prompt are fenced and
  stripped of control characters.
- loom-node: the install script passes the token on stdin, not on the command
  line; the MQTT broker drops users with an empty password; exec timeouts are
  capped at 30 min; device-reported join fields are length-checked; a
  cleartext `http://` loom URL logs a warning.
- loom-home: optional TLS (`tls`, `mqtt.tls`), per-robot tokens
  (`device_tokens`) or a Device-Id allowlist, an optional local API token; the
  local API refuses browser requests (Origin/Referer, non-loopback Host) and
  only calls tools the robot lists. Conversation history is capped.

## [0.5.0] – 2026-11-03

### Added
- **loom-home** (`home/`): an open home IoT setup on Loom. `loom-node` has a
  minimal MQTT broker (`loom-node mqtt pub|sub`, e.g. on the router); devices
  announce what they can do and take commands over it ([PROTOCOL](home/PROTOCOL.md)).
  A voice server lets xiaozhi-protocol robots control them by speech
  (VAD → SenseVoice → Claude or GPT on Bedrock → local TTS / edge-tts), with
  nothing hard-coded about the devices. Bedrock can be reached directly, through a
  proxy or through your own endpoint (`bedrock.endpoint`).
- **Meeting mode**: "Meeting mode" in a chat's `…` menu listens to a meeting
  (your microphone plus the shared screen's system audio), transcribes it in
  the browser with sherpa-onnx (Chinese + English, voices told apart), and
  sends the agent a batch about every 30 s for live hints; "End" asks for the
  minutes. Batches and quiet turns are folded. The speech models (~230 MB) load
  only after you agree, through the server, with progress. The opening prompt
  can be replaced with `~/.loom/meeting/prompt.md`. Opening it already sends
  the prompt and starts the recognisers, so the agent is ready by Start.
  Product names are favoured as hotwords: AWS by default, plus what the agent
  learns — it reads through misrecognised names, writes the right ones, and
  adds customers, people and products to `~/.loom/meeting/hotwords.txt`
  (the `loom-meeting` skill), which a running meeting picks up at the next
  pause. Ten minutes of silence, or a closed page,
  ends the meeting with minutes as End does.
- **Hire in a chat**: "Describe it in a chat" on top of the hiring form opens
  a chat that talks the job through and creates the employee once you agree.
  The form stays.
- **Hard permissions for an employee's work** (Claude Code): only the tools,
  commands and MCP tools it is allowed, enforced by Claude Code itself, so
  text it reads (mail, web pages) can't talk it into more. Its chat with you
  stays unlimited. Set in a chat; the page shows a summary in words and a
  "Restricted" mark, refusals show in Updates.

### Fixed
- An employee's memory directory in its guard rules: Claude Code turns every
  character but letters and digits into a dash, `_` included.

### Changed
- **Desktop spacing**: a 12px inset keeps controls away from the window edges,
  with rounded content corners, including in full screen. Sidebar resizing and
  installed-app window controls account for the inset.
- **Only the bell rings the phone.** A turn ending no longer sends a
  notification; only bell notices 0–5 do, at once, one each. The 20:00
  digest is gone. Between 00:00 and 07:00 only a 0 rings; the rest go out
  at 07:00. A long job that should wake you posts a notice.
- **0–1 ring through silent mode**: a bell notice at 0–1 also sends a Bark
  critical alert (self-hosted bark-server, `bark` skill), when set up; a 0
  keeps ringing for 30 seconds.
- **Taps answer at once**: New chat opens immediately and the server makes
  the session in the background (the first message waits for it, retrying on
  a weak network). Pin, archive, done, move, rename, delete and to-do ticks
  show on the tap and are put back, with a note, if the server refuses.
  So do the model pick, bell answers, to-dos, employee Wake/Pause/KPI review,
  Boss lines, file rename/delete, Sleep settings and device rename.
- **Employees keep an hour-long prompt cache** when their heartbeat is between
  5 and 60 minutes, so an idle wake-up no longer rewrites its whole context.
- **New app icon**: an interlaced three-loop knot.

## [0.4.0] – 2026-11-02

### Added
- **Model per session**: pick it from the chat header (Claude Code, Codex,
  Kiro); every turn shows the model that answered.
- **Continue in a new chat**: carry a session on by forking it or by reading
  it, from the session menu or the chat header. `loom-sessions` skill.
- **Incognito chats**: sandboxed with `bwrap`, out of Recents, memory and
  projects, kept or pinned on request, deleted 30 days after the last message.
  New chat offers Chat or Incognito chat.
- **Working**: sessions used in the last hour sit above Recents until marked
  Done; on a phone, swipeable cards with title, recap and the last reply.
- **Project page** with Files and Sessions tabs; a chevron back from a chat.
- **Android devices**: `loom-node` as a one-APK install; screen control
  through an AccessibilityService (`loom-node control`).
- **Device icons**: Windows, Mac, Android, Linux or Bot, picked when adding.
- **Resizable desktop sidebar**, width kept per browser.
- **Copy**: tap inline code to copy it; a copy button under every message.
- Sessions a safety classifier stopped are set aside, with a short banner and
  Continue.

### Changed
- Enter sends; Shift/Ctrl/Cmd+Enter is a new line; on a touch keyboard return
  stays a new line and the send button sends.
- `rel/ship.sh` lists the commits since what is live and ships only with
  `--yes`.

### Fixed
- A phone back from sleep reconnects the socket phoenix.js closed on
  pagehide; Reload in the phone's menu.
- The iOS home-screen app's first rows start below iOS's top blur band.
- `loom-node` keeps its token out of dial errors.

### Security
- 20 wrong install codes within 2 minutes void the live ones.

## [0.3.0] – 2026-10-31

### Added
- **The bell**: notices posted by agents with a priority from 0 to 10, a
  background and answers; handled on the card, opening one jumps to its turn,
  Later puts it off. The user's to-dos beside them, and a chat to go through
  both. `loom-notify` skill.
- **Tidy**: retitle, archive (UI-only, listed in Settings) and merge
  sessions; new-since-last-tidy first. `loom-tidy` and `loom-retitle` skills.
- **Employees**: a shared boss profile learned from the boss's words (its own
  page in Settings); a workstation that binds an employee to one device,
  enforced by a hook.
- **Handoff**: `loom-handoff` opens a new session with a brief, once the user
  agrees.
- **Devices**: removing one makes `loom-node` uninstall itself, now or when it
  next connects, with its `$LOOM_WORK` scratch space and logs.
- `rel/ship.sh`: deploys committed code only, and never a build that leaves
  out what is live.

### Changed
- Attachments upload on send, all at once; a message goes whole or not at all.
- Install codes last a day instead of an hour.
- A task's own session is kind `task`, out of the sidebar's lists.
- Employees no longer write a daily report.
- The bell takes Search's place in the sidebar.

### Removed
- Search (from 0.2.0).

## [0.2.0] – 2026-10-29

### Added
- **Projects**: sessions grouped under a shared workspace and instructions;
  pin sessions and move them in and out; a moved session is told about its
  project.
- **Kiro CLI** as a third backend over ACP, with Claude Code's MCP servers
  and skills.
- **Sleep / Dream**: nightly memory consolidation per project, with a report
  and undo.
- **Virtual employees**: agents with a role, KPIs and a daily budget.
- **Turns survive restarts**: Claude Code and Kiro turns carry on through a
  restart or crash and are taken back after it.
- **Tasks**: an HTTP API for `Loom.Cron`, wall-clock times, tasks said in
  words, and a Tasks page.
- **Suggested replies**: a choice card above the composer, several questions
  at once.
- **Drafts** per session, kept on the device and the server, synced across
  devices.
- **Unsent messages** stay with a red "!" to resend; the server deduplicates.
- **Search** by title or content.
- Native **Windows** devices for `loom-node` (PowerShell).
- A phone-shaped browser window and stream.
- Thinking level per session, text size per area, light/dark, an unread mark.
- `loom-guide` skill.

### Changed
- A ChatGPT look throughout: its greys, type and proportions; the phone theme
  measured from ChatGPT's iOS app; glass composer and header; "Recents".
- Tool calls fold from the first one, not once the turn is over.
- Engine marks (Claude, Codex, Kiro) in the chat header.

### Fixed
- One-shot `claude` runs carry the settings' env, so a Bedrock host is logged
  in.
- Terminals kill the shell's whole process group.

## [0.1.0] – 2026-10-28

The fork point: [EthanLLL/loom](https://github.com/EthanLLL/loom) at
`cf1facd`. Claude Code and Codex sessions, terminals, canvas, slides,
scheduled prompts, `loom-node` for macOS/Linux/WSL, the shared browser, PWA
and push notifications.

[0.6.0]: https://github.com/quanquan1996/loom/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/quanquan1996/loom/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/quanquan1996/loom/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/quanquan1996/loom/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/quanquan1996/loom/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/quanquan1996/loom/tree/v0.1.0
