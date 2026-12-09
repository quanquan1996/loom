---
name: loom-apps
description: Build, install and update a Loom app — a small web application of the user's own that Loom serves under /apps/<id>/ and lends its agents to (a vocabulary trainer, a language course, a tracker). Use when the user asks to make or change an app in Loom, add something to the sidebar's Apps, "做个 app / 做个背单词 / 给 app 加个功能 / 更新一下 app / 装到 Loom 里", or asks how an app calls an agent or stores its data.
---

# loom-apps: the user's own apps in Loom

An app is a directory: a manifest, a static frontend, and prompts for its
agents. Loom serves the frontend at `/apps/<id>/` behind the user's sign-in,
lists it under **Apps** in the sidebar, and gives its pages five things: data
files, one-shot answers from a model, conversations with an agent, scheduled
jobs, and the user's bell. There is no server of the app's own to write.

The full reference — every manifest field and every call — is
`docs/apps.md` in the Loom repository. Read it before writing an app.

## Where apps live

The user keeps their apps in one private repository, a directory per app. Ask
where it is if you do not know; do not start a second one.

    <repo>/<id>/loom-app.json     manifest
    <repo>/<id>/web/index.html    frontend (static; no build step unless needed)
    <repo>/<id>/agent/*.md        prompts

## Install and update

    loom-app add <id> <dir> --project <应用's id>       every app, into the one apps project
    loom-app list
    loom-app remove <id>

Loom reads the directory at every request: after an edit or a `git pull`
there is nothing to restart. The user reloads the page.

## How to build one well

- **Agents write files, pages read files.** A model takes seconds to answer;
  a page should open at once. Have a job write the day's content to
  `data/…json` ahead of time and let the page read it. Call a model while the
  user waits only for what cannot be prepared: grading what they just typed,
  a conversation.
- **A reminder is booked, not a job.** `loom.reminders.book` books the app's
  reminders ahead with words the page already knows (tomorrow's counts, at
  the time the user picked in the app); Loom turns each into a card in the
  bell's Reminders tab and a notification, with no model. Everything an app
  says lands in that tab, `loom.notify` included.
- **`loom.ask` for one answer, `loom.sessions` for a conversation.** `ask`
  keeps nothing and has no tools. A session remembers, may use the tools its
  agent is given, and streams.
- **Say the output format in the agent's prompt**, exactly: the reply goes to
  code. For JSON use `loom.askJSON`, which copes with a fenced answer.
- **Name models in full** (`claude-haiku-5-5`, `claude-sonnet-5-5`): an app's
  agent runs without the user's settings, where aliases such as `sonnet`
  resolve to whatever Claude Code ships with.
- **Give an agent the fewest tools that do the job.** `[]` for a grader;
  `["Read"]` to read the data; `["Read", "Write"]` to write it. File tools
  are held to the project's workspace.
- **The page is a phone app first**: viewport meta, safe-area padding, and
  relative URLs throughout. To be installable (Home Screen on a phone,
  "Install" on a desktop) it needs a `manifest.webmanifest` with
  `"display": "standalone"`, `"scope": "./"`, `"start_url": "./"` and PNG
  icons named `icon-192.png` and `icon-512.png`, plus
  `<link rel="apple-touch-icon" href="icon-180.png">` — iOS takes no SVG. Loom
  serves the manifest and `icon*` files without the sign-in cookie, as the
  installing browser asks for them that way; nothing else. Copy `cihuibao/web/`'s manifest and icons.
- **A Home Screen app on iOS runs the code it cached**, `no-cache` or not
  (2026-12-09: after a data move it kept reading the old path and showed an
  empty app). Load the page's own JS and CSS from `index.html` with a
  version query (`app.js?v=` + `Date.now()`), and change data paths only
  together with that.
- **Offline and light on data**: copy 词汇宝's `web/sw.js` (network first
  with the cached ETag for the code, cached copy offline; big static files
  checked by ETag, so unchanged costs a 304; immutable media cache first).
  Copy the server's state into `localStorage` on every open, not only on
  save, or the app opens empty offline.
- **An empty or unreadable state overwrites nothing shared.** A page that
  could not read its data must not book reminders, rewrite the summary or
  save over the server's copy: wait until it has real state.
- **Data and memory are the project's.** Every app goes into the one apps
  project (`应用`, `loom-app add <id> <dir> --project <its id>`), with its
  own folder there named by the manifest's `data` (`"data": "词汇宝"`). That
  folder's top is for an AI: `README.md` (what the app is, what each file
  means) and a summary the page rewrites as it saves (`进度.md`); the page's
  raw files go in `data/` below it. A chat in that project sees the same
  files and memory as the app's agents — say so when the user asks where
  their progress is.

## Check it

Open `/apps/<id>/` in Loom's browser (the `browser` skill) or ask the user
to; watch the page's console. An agent's refused tool calls are in
`~/.loom/apps-log/<id>.blocked.jsonl`, and what `ask` cost in
`~/.loom/apps-log/<id>.usage.jsonl`.
