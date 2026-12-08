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
| `loom.notify({summary, priority, key, needs, detail})` | Post to your bell. |
| `loom.push.state()` | This device and the app's own notifications: `on`, `off`, `denied`, `unsupported`, or `install` (an iPhone that has not added the app to its Home Screen). |
| `loom.push.enable()` / `.disable()` | Turn them on for this device — from a tap, as the browser asks the user then — or off. |
| `loom.push.send({title, body, path, tag})` | A notification on the app's devices now. A tap opens the app at `path`. |
| `loom.push.schedule([{key, at, title, body, path}])` | Book notifications ahead (`at` in ms; up to 60, at most 62 days on), replacing every earlier booking. Loom sends each at its time; one missed by more than two hours is dropped. |
| `loom.push.scheduled()` | What is booked. |
| `loom.events(fn)` | `{type: "files", path}` when a page wrote a file, `{type: "turn", session, agent, ok}` when an agent's turn ended. Returns a function that stops it. |

The same over HTTP, under `/api/apps/<id>/`, with Loom's bearer token: see
`LoomWeb.AppController`.

## The app's own notifications

An app can have notifications of its own, apart from your bell: they show the
app's icon and its words, a tap opens the app, and the bell's rules (priority,
quiet hours) do not apply. Each device turns them on in the app itself
(`loom.push.enable()`); on an iPhone that needs the app added to the Home
Screen and opened from there. Loom serves the service worker for them at
`/apps/<id>/_sw.js`, scoped to the app; the app writes none of its own.

For a reminder, let the page book it: when it saves progress it knows what
tomorrow holds, so it books tomorrow's notification with the right numbers
(`loom.push.schedule`), and books today's away once today's work is done. No
model is asked and no job runs.

## Where things are

- **Data** is `data/` in the workspace of the app's project. Pages read and
  write it through `loom.files`; agents work in the workspace and write there
  directly. A chat you open in that project sees the same files.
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
