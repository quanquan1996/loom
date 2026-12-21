# Apps

An app is a small web application of your own that Loom serves and lends its
agents to: a vocabulary trainer, a language course, a tracker. You write a
static frontend and a manifest; Loom gives it sign-in, storage, agents, a
schedule and your bell. There is no backend of the app's own.

    my-apps/                     a private repository, one directory per app
      vocab/
        loom-app.json            the manifest
        web/index.html           the frontend
        agent/tutor.md           prompts

    loom-app add vocab ./my-apps/vocab --new-project "Vocabulary"

The app is then at `/apps/vocab/` and under **Apps** in the sidebar. Loom
reads the directory at every request, so an edit or a `git pull` is the whole
of an update.

## The manifest

```json
{
  "name": "Vocabulary",
  "description": "Ten interview words a day",
  "web": "web",
  "data": "Vocabulary",
  "utc_offset": 480,
  "agents": {
    "grader": { "backend": "claude", "model": "claude-haiku-5-5", "tools": [], "prompt": "agent/grader.md" },
    "tutor":  { "backend": "claude", "model": "claude-sonnet-5-5", "tools": ["Read"], "prompt": "agent/tutor.md" },
    "words":  { "tools": ["Read", "Write"], "prompt": "agent/words.md" }
  },
  "jobs": {
    "daily": { "cron": "0 5 * * *", "agent": "words", "prompt": "Write today's word set." }
  }
}
```

| Field | Meaning |
| --- | --- |
| `name`, `description` | Shown in the sidebar and the page's head. |
| `web` | The frontend's directory, `web` by default. |
| `data` | The folder of the project's workspace the app's data is in: one plain name (`词汇宝`); `data` by default. |
| `utc_offset` | Minutes east of UTC that job times are read in; UTC by default. A job may carry its own. |
| `agents.<name>.backend` | `claude` (the default), `codex`, `kiro`, `codebuddy`, `grok` — one Loom has switched on. |
| `agents.<name>.model` | The model, in full. `ask_model` names another for `ask`, which otherwise uses this one, or Haiku. |
| `agents.<name>.tools` | The tools the agent has, and no others. A name, or one of Claude Code's rules: `Bash(python3:*)`. |
| `agents.<name>.prompt` | What the agent is told: the text, or the path of a file in the app's directory. |
| `jobs.<name>` | `cron` (five fields), `agent`, `prompt`: sent to a fresh session of the agent at each match. |

## What a page can do

```html
<script src="/apps/loom.js"></script>
```

| Call | What it does |
| --- | --- |
| `loom.me()` | The app: name, agents, jobs and when each last ran. |
| `loom.files.json(path, fallback)` / `.text` / `.get` | Read a data file. |
| `loom.files.put(path, value)` | Write one whole; an object is stored as JSON. |
| `loom.files.list(prefix)` / `.delete(path)` | |
| `loom.ask(agent, prompt)` / `loom.askJSON` | One answer. No tools, nothing kept. |
| `loom.sessions.create(agent)` | A conversation with an agent: `{id}`. |
| `loom.sessions.send(id, text, {onText, onTool})` | Send; resolves to the reply, streamed through `onText`. |
| `loom.sessions.get(id)` / `.list()` / `.stop(id)` / `.delete(id)` | |
| `loom.jobs.run(name)` | Run a manifest job now. |
| `loom.remind({body, title, tag})` | A reminder now: in the bell's **Reminders** tab and on your devices. An app keeps one per `tag`; a newer replaces the older. |
| `loom.reminders.book([{key, at, body, title, tag}])` | Book reminders ahead (`at` in ms; up to 60, at most 62 days on), replacing every earlier booking. Each becomes a reminder at its time; one missed by more than two hours is dropped. |
| `loom.reminders.booked()` | What is booked. |
| `loom.notify({summary, key, priority?})` | A reminder too; with a `priority` (0–10) a notice in the bell instead, as an agent's: its band decides the notification, a 0–1 rings Bark, and the bell's rules (quiet nights, one urgent a day per app) hold. |
| `loom.events(fn)` | `{type: "files", path}` when a page wrote a file, `{type: "turn", session, agent, ok}` when an agent's turn ended. Returns a function that stops it. |
| `loom.theme` | `"dark"` or `"light"`: Loom's appearance. `loom.js` also puts it on `<html data-theme>` (and `color-scheme`) and keeps it current when it is switched in Loom, so style `:root[data-theme="light"]` rather than `prefers-color-scheme`, and load `loom.js` in the `<head>` so the page never flashes the other one. |

The same over HTTP, under `/api/apps/<id>/`, with Loom's bearer token: see
`LoomWeb.AppController`.

### App keys: a device that feeds an app

A phone pushing its texts into an app, a sensor writing readings: give it a
key of its own rather than Loom's token.

    loom-app token phone oneplus     # prints lat_…, once
    loom-app tokens
    loom-app revoke-token phone oneplus

The key acts for that one app: its files (read, list, write, delete), its
reminders (`notify`, `reminders`) and `me`. `ask`, sessions and jobs, other
apps and the rest of Loom answer 403. Only the key's hash is kept
(`~/.loom/app-tokens.json`).

    curl -H "Authorization: Bearer lat_…" -X PUT -d @calls.json \
         https://loom.example/api/apps/phone/files/calls/2026-12-21.json

## Reminders

What an app tells you goes to the bell's **Reminders** tab, between
Notifications and To-do: every app's there, none among the agents'
notices. Each also notifies your devices, titled with the app's name, and a
tap — on the notification or the card — opens Loom on the app. Below the
open ones, the tab shows the next one each app has booked.

For a daily reminder, let the page book it: when it saves progress it knows
what the next days hold, so it books them with the right numbers
(`loom.reminders.book`), and drops today's once today's work is done. No
model is asked and no job runs.

## Where things are

- **Data** is the app's folder in the workspace of its project (the
  manifest's `data`; `data/` without one). Pages read and write it through
  `loom.files`, with paths inside that folder; agents work in the workspace
  and write there directly. A chat you open in that project sees the same
  files.
- **Its top is for an AI to read**: a `README.md` saying what the app is and
  what each file means, and a summary the page rewrites as things change
  (`进度.md`: where the user is, what is next). The page's own files go
  below, in `data/` (`data/state.json`, `data/log/…`). A chat asked about the
  app reads one short file, not the app's internals.
- **One project for the apps.** Install every app into the same project
  (`应用`), each with its own folder there, so the apps' data stays out of
  the projects the user works in.
- **Memory** is the project's too: on Claude Code an app's agent loads and
  keeps the memory of that workspace, the same one a chat in the project has.
- **Sessions** an app starts are Loom sessions of a kind of their own
  (`app:<id>:<agent>`). They stream and survive a restart like any other, and
  are listed only by the app: not in Recents, search, tidying or Dream.
- **Logs**: `~/.loom/apps-log/<id>.usage.jsonl` (what each `ask` cost) and
  `<id>.blocked.jsonl` (tool calls an agent was refused).

## Sign-in

An app is private to you. Its pages are served to a cookie (`loom_app`,
`Path=/apps`, `HttpOnly`) that only Loom's own token can buy; a browser
without it is sent to sign in to Loom and comes back. The sign-in page is
shown under the app's own address (`/apps/<id>/_signin`), so an installed app
signs in inside its own window. The API takes the token
itself, never the cookie. Only the web manifest and files named `icon*`,
`apple-touch-icon*` or `favicon*` are served without it: a browser installing
the app fetches those without cookies.

In Loom an app opens in the main column. The buttons in its head make it
fill the whole window (remembered per app; Esc or the small button comes
back) or open it in a window of its own, which is the app's page by itself.

An app can be installed as an application of its own: on a phone, open its
page in the browser and add it to the Home Screen; on a desktop, open it in
its own window and use the browser's "Install" (Edge: Apps → Install this site
as an app). Give it a `manifest.webmanifest` with `"scope": "./"`,
`"start_url": "./"`, `"display": "standalone"` and an icon. It signs in once;
after that the sign-in lasts as Loom's does (30 days without use).

## What an app is trusted with

- **Its frontend is as trusted as Loom.** It runs on Loom's origin and can
  reach what Loom's own frontend can. Install only code that is yours. This is
  why the frontend comes from the app's directory and nowhere else: no agent
  of the app can write there.
- **Its agents are held to the manifest**, on Claude Code: the listed tools
  and no others, file tools inside the project's workspace (and reading the
  app's own directory), and none of your own Claude Code settings, global
  instructions, skills or MCP servers — only the app's prompt and the
  project's memory. The other backends have no such switch yet: an agent on
  one of them runs as any session of theirs does.
