import { ChevronRight, Monitor, X } from "lucide-react"
import { useEffect, useState } from "react"
import { createPortal } from "react-dom"
import { DEVICE_ICONS, DeviceIcon, ICON_LABELS, deviceIcon } from "./DeviceIcon"
import { deviceVia, type Via } from "./deviceVia"
import { useP2p } from "./p2p"
import {
  androidInstall,
  checkScreen,
  createDevice,
  forwardOff,
  forwardOn,
  setForwardPort,
  wakeDevice,
  installCommands,
  installScreen,
  type Device,
  type DeviceScreen,
} from "./api"
import { t } from "./i18n"

/**
 * The user's machines that agents can reach through `loom-node` — add,
 * remove, and get the command that installs one.
 *
 * Who is online comes from the lobby channel, so the dots change while the
 * dialog is open. The install command is shown once, right after it is made:
 * the code in it works one time, for a day, and the token it hands the
 * device exists nowhere else.
 */
export function DevicesDialog({
  devices,
  onUpsert,
  onOpenDesktop,
  onClose,
}: {
  devices: Device[]
  onUpsert: (device: Device) => void
  onOpenDesktop: (device: Device) => void
  onClose: () => void
}) {
  const [name, setName] = useState("")
  // The icon for the device being added; null follows the os it reports.
  const [icon, setIcon] = useState<Device["icon"]>(null)
  const [error, setError] = useState<string | null>(null)
  // The device whose install commands are on screen, and its code.
  const [install, setInstall] = useState<{ id: string; code: string } | null>(null)
  // The device whose settings are open.
  const [openId, setOpenId] = useState<string | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose()
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [onClose])

  // Its install code has to come from the server, so this one waits — but
  // says so, and cannot be sent twice.
  const [adding, setAdding] = useState(false)
  const add = async () => {
    const value = name.trim()
    if (value === "" || adding) return
    setAdding(true)
    try {
      const { node, code } = await createDevice(value, icon)
      onUpsert(node)
      setName("")
      setIcon(null)
      setError(null)
      setInstall({ id: node.id, code })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setAdding(false)
    }
  }

  const forward = async (device: Device, port: number | null) => {
    try {
      const { node } = port === null ? await forwardOff(device.id) : await forwardOn(device.id, port)
      onUpsert(node)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  // A setting shows on the tap; the old value comes back if refused.
  const change = async (device: Device, patch: Partial<Device>, call: () => Promise<{ node: Device }>) => {
    onUpsert({ ...device, ...patch })
    try {
      onUpsert((await call()).node)
      setError(null)
    } catch (e) {
      onUpsert(device)
      setError((e as Error).message)
    }
  }

  // When each device was last sent a wake-up. Kept here, not in the row: the
  // row moves to another group, and closes, while the machine starts.
  const [waking, setWaking] = useState<Record<string, number>>({})
  const wake = async (device: Device) => {
    setWaking((w) => ({ ...w, [device.id]: Date.now() }))
    try {
      await wakeDevice(device.id)
      setError(null)
    } catch (e) {
      setWaking(({ [device.id]: _, ...rest }) => rest)
      setError((e as Error).message)
    }
  }

  const putScreen = async (device: Device) => {
    try {
      onUpsert((await installScreen(device.id)).node)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return createPortal(
    <div className="modal-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal devices" role="dialog" aria-label={t("Devices")}>
        <div className="modal-head">
          <span>{t("Devices")}</span>
          <button className="icon-btn" onClick={onClose} title={t("Close")}>
            <X />
          </button>
        </div>

        <div className="device-list">
          {devices.length === 0 && (
            <div className="device-empty">
              {t("No devices yet. Add your Mac, PC or a WSL box, run the command it gives you there, and agents can run commands on it.")}
            </div>
          )}
          {groupDevices(devices).map((g) => (
            <div key={g.label} className="device-group">
              <div className="device-group-label">{t(g.label)}</div>
              {g.devices.map((d) => (
                <div key={d.id}>
                  <DeviceRow
                    device={d}
                    open={openId === d.id}
                    onToggle={() => setOpenId((id) => (id === d.id ? null : d.id))}
                    onForward={(port) => forward(d, port)}
                    onPort={(port) => change(d, { forward_port: port }, () => setForwardPort(d.id, port))}
                    onVnc={() => onOpenDesktop(d)}
                    wokenAt={waking[d.id]}
                    onWake={() => void wake(d)}
                    onCheck={() => checkScreen(d.id).then((r) => onUpsert(r.node))}
                    onInstall={() => void putScreen(d)}
                  />
                  {install?.id === d.id && (
                    <InstallBox code={install.code} onDone={() => setInstall(null)} />
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        {error && <div className="device-error">{error}</div>}

        <form
          className="device-add"
          onSubmit={(e) => {
            e.preventDefault()
            void add()
          }}
        >
          <IconPicker value={icon} onChange={setIcon} />
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("name, e.g. mac")}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          <button type="submit" className="text-btn" disabled={name.trim() === "" || adding}>
            {adding ? t("Adding…") : t("Add")}
          </button>
        </form>
      </div>
    </div>,
    document.body,
  )
}

// Kinds in the order the list shows them; a device that has not said what it
// is comes last.
const KIND_ORDER = ["linux", "windows", "mac", "android", "bot"] as const
const kindRank = (d: Device) => {
  const i = deviceIcon(d)
  return i === null ? KIND_ORDER.length : KIND_ORDER.indexOf(i)
}

/**
 * Online devices grouped by kind (Linux, Windows, Mac, Android, Bot, Other),
 * then every offline one under "Offline" in the same kind order; by name
 * within a group.
 */
function groupDevices(devices: Device[]): { label: string; devices: Device[] }[] {
  const sorted = [...devices].sort((a, b) => kindRank(a) - kindRank(b) || a.name.localeCompare(b.name))
  const groups: { label: string; devices: Device[] }[] = []
  const push = (label: string, d: Device) => {
    const last = groups[groups.length - 1]
    if (last?.label === label) last.devices.push(d)
    else groups.push({ label, devices: [d] })
  }
  for (const d of sorted.filter((d) => d.online)) {
    const i = deviceIcon(d)
    push(i === null ? "Other" : ICON_LABELS[i], d)
  }
  for (const d of sorted.filter((d) => !d.online)) push("Offline", d)
  return groups
}

/**
 * The five marks to pick from when adding a device; tapping the chosen one
 * again unpicks it, so the icon follows the os. Once added it stays.
 */
function IconPicker({ value, onChange }: { value: Device["icon"]; onChange: (icon: Device["icon"]) => void }) {
  return (
    <div className="device-icons" role="radiogroup" aria-label={t("Icon")}>
      {DEVICE_ICONS.map((i) => (
        <button
          key={i}
          type="button"
          role="radio"
          aria-checked={value === i}
          className={"device-icon-pick" + (value === i ? " on" : "")}
          title={t(ICON_LABELS[i])}
          onClick={() => onChange(value === i ? null : i)}
        >
          <DeviceIcon icon={i} />
        </button>
      ))}
    </div>
  )
}

function DeviceRow({
  device,
  open,
  onToggle,
  onForward,
  onPort,
  onVnc,
  wokenAt,
  onWake,
  onCheck,
  onInstall,
}: {
  device: Device
  // Its settings are shown: one device at a time, opened by tapping its row.
  open: boolean
  onToggle: () => void
  // A port to switch forwarding on to, or null for off.
  onForward: (port: number | null) => void
  onPort: (port: number) => void
  onVnc: () => void
  // When a wake-up was last sent to it, if one was.
  wokenAt: number | undefined
  onWake: () => void
  // Look whether the remote screen's program is there; put it there.
  onCheck: () => Promise<void>
  onInstall: () => void
}) {
  const screen = device.screen ?? null
  const looking = useScreenCheck(device, open, onCheck)
  // Nothing to switch on yet: the line is the Install button's.
  const absent = !device.forward && (looking || screen?.state === "missing" || screen?.state === "blocked")
  // The connect button was tapped with the screen off: the panel says what to switch on.
  const [hint, setHint] = useState(false)
  useEffect(() => {
    if (!open || device.forward) setHint(false)
  }, [open, device.forward])
  // How its screen travels right now, while open in the pane.
  const [via, setVia] = useState<Via | undefined>(deviceVia.get(device.id))
  const p2p = useP2p()
  useEffect(() => {
    const update = () => setVia(deviceVia.get(device.id))
    window.addEventListener("loom-device-via", update)
    return () => window.removeEventListener("loom-device-via", update)
  }, [device.id])
  const [port, setPort] = useState(String(device.forward_port))
  useEffect(() => setPort(String(device.forward_port)), [device.forward_port])
  const portNumber = /^\d{1,5}$/.test(port) && +port >= 1 && +port <= 65535 ? +port : null
  // A typed port is kept with the device once the box is left; a bad one reverts.
  const keepPort = () => {
    if (portNumber === null) setPort(String(device.forward_port))
    else if (portNumber !== device.forward_port) onPort(portNumber)
  }


  const system = device.os ? `${device.os}/${device.arch}` : null

  return (
    <div className={"device-item" + (open ? " open" : "")}>
      <div
        className="device"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onToggle())}
      >
        <span
          className={"dot" + (device.online ? " online" : "")}
          title={device.online ? t("online") : t("offline")}
        />
        <DeviceIcon icon={deviceIcon(device)} />
        <div className="device-body">
          <span className="device-name">{device.name}</span>
          <span className="device-meta">
            {[system, device.hostname, seen(device)].filter(Boolean).join(" · ")}
          </span>
        </div>
        {device.online && (
          <button
            className={"device-quick" + (device.forward ? "" : " off")}
            title={device.forward ? t("Open its screen") : t("Switch the remote screen on to open it")}
            aria-label={t("Open {name}'s screen", { name: device.name })}
            onClick={(e) => {
              e.stopPropagation()
              if (device.forward) return onVnc()
              if (!open) onToggle()
              setHint(true)
            }}
          >
            <Monitor />
          </button>
        )}
        <ChevronRight className="device-chevron" />
      </div>

      {open && (
        <div className="device-panel">
          {!device.online && device.wake && <WakeSetting wokenAt={wokenAt} onWake={onWake} />}
          <div className={"device-setting" + (hint ? " hint" : "")}>
            <span className="device-setting-label">
              {t("Remote screen")}
              {p2p && via && (
                <span
                  className={"device-link" + (via === "direct" ? " direct" : "")}
                  title={via === "direct" ? t("Its screen goes straight to the device, peer to peer") : t("Its screen goes through loom; trying for a direct path")}
                >
                  {via === "direct" ? t("direct") : t("relay")}
                </span>
              )}
              {hint && !absent && <span className="device-hint">{t("Switch on to connect")}</span>}
            </span>
            {!looking && <ScreenInstall screen={screen} onInstall={onInstall} />}
            {!absent && (
              <>
                <input
                  className="device-port"
                  value={device.forward ? String(device.forward.port) : port}
                  disabled={!!device.forward}
                  onChange={(e) => setPort(e.target.value.trim())}
                  onBlur={keepPort}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  inputMode="numeric"
                  aria-label={t("Remote screen's port")}
                  title={device.forward ? t("Switch the remote screen off to change the port") : t("The remote screen's port on the device; kept for next time")}
                />
                <button
                  role="switch"
                  aria-checked={!!device.forward}
                  aria-label={t("Remote screen")}
                  title={device.forward ? t("Open on port {port}; off after 30 idle minutes", { port: device.forward.port }) : t("Open port {port} to loom", { port })}
                  className={"switch" + (device.forward ? " on" : "")}
                  disabled={!device.forward && portNumber === null}
                  onClick={() => onForward(device.forward ? null : portNumber)}
                />
              </>
            )}
          </div>
          {screen && !looking && <ScreenNote screen={screen} />}
        </div>
      )}
    </div>
  )
}

/**
 * Looks at an online device each time its settings are opened, and now and
 * then while the user is over at the Mac allowing it. True until the first
 * answer, for a system the program exists for.
 */
function useScreenCheck(device: Device, open: boolean, onCheck: () => Promise<void>) {
  const [failed, setFailed] = useState(false)
  const possible = ["darwin/arm64", "windows/amd64", "android/arm64"].includes(`${device.os}/${device.arch}`)
  const watch = open && device.online && possible
  const waiting = !!device.screen?.missing.length
  useEffect(() => {
    if (!watch) return
    let timer: number | undefined
    let gone = false
    const look = () =>
      onCheck()
        .then(() => setFailed(false), () => setFailed(true))
        .then(() => {
          if (!gone && waiting) timer = window.setTimeout(look, 4000)
        })
    timer = window.setTimeout(look, waiting ? 4000 : 0)
    return () => {
      gone = true
      window.clearTimeout(timer)
    }
  }, [watch, waiting]) // eslint-disable-line react-hooks/exhaustive-deps
  return watch && !device.screen && !failed
}

/** Install, or Update while an older one is there; how far it is while at it. */
function ScreenInstall({ screen, onInstall }: { screen: DeviceScreen | null; onInstall: () => void }) {
  if (!screen || !(screen.step || screen.state === "missing" || screen.state === "outdated")) return null
  const label =
    screen.step === "sending" ? t("Sending…")
    : screen.step === "installing" ? t("Installing…")
    : screen.step === "connecting" ? t("Reconnecting…")
    : screen.state === "outdated" ? t("Update")
    : t("Install")
  return (
    <button className="device-wake" disabled={!!screen.step} onClick={onInstall}>
      {label}
    </button>
  )
}

/** What the user has to do, or what went wrong. */
function ScreenNote({ screen }: { screen: DeviceScreen }) {
  if (screen.step) return null
  const allow = screen.missing.map((m) => (m === "screen" ? t("Screen Recording") : t("Accessibility")))
  const note =
    screen.why === "admin" ? t("loom-node has to run as administrator on that PC first.")
    : screen.why === "macos" ? t("Needs macOS 14 or later.")
    : allow.length ? t("On that Mac, in System Settings → Privacy & Security, allow LoomMacScreen: {what}", { what: allow.join(t(", ")) })
    : null
  return (
    <>
      {note && <div className="device-panel-note">{note}</div>}
      {screen.error && <div className="device-panel-note bad">{screen.error}</div>}
    </>
  )
}

// A hibernating PC takes about a minute to connect again.
const WAKE_MS = 120_000

/** Wake an offline device. The line goes away by itself once it is online. */
function WakeSetting({ wokenAt, onWake }: { wokenAt: number | undefined; onWake: () => void }) {
  const [, tick] = useState(0)
  const left = wokenAt === undefined ? 0 : wokenAt + WAKE_MS - Date.now()
  useEffect(() => {
    if (left <= 0) return
    const timer = setTimeout(() => tick((n) => n + 1), left + 50)
    return () => clearTimeout(timer)
  }, [wokenAt]) // eslint-disable-line react-hooks/exhaustive-deps
  const busy = left > 0

  return (
    <div className="device-setting">
      <span className="device-setting-label">
        {busy ? t("Waking… about a minute") : wokenAt === undefined ? t("Asleep or off") : t("No answer yet")}
      </span>
      <button className="device-wake" disabled={busy} onClick={onWake}>
        {busy ? t("Waking…") : t("Wake")}
      </button>
    </div>
  )
}

function InstallBox({ code, onDone }: { code: string; onDone: () => void }) {
  const [copied, setCopied] = useState<string | null>(null)
  const [tab, setTab] = useState<"unix" | "windows" | "android">("unix")

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(text)
    } catch {
      // No clipboard (an http origin): the text is selectable instead.
    }
  }

  const [unix, windows] = installCommands(code)
  const android = androidInstall(code)

  const tabs = [
    { key: "unix", label: "Mac · Linux" },
    { key: "windows", label: "Windows" },
    { key: "android", label: "Android" },
  ] as const

  // One copyable code/command block with its own Copy button.
  const block = (text: string) => (
    <>
      <div className="install-system">
        <span />
        <button className="text-btn" onClick={() => copy(text)}>
          {copied === text ? t("Copied") : t("Copy")}
        </button>
      </div>
      <code className="install-command" onClick={(e) => selectAll(e.currentTarget)}>
        {text}
      </code>
    </>
  )

  return (
    <div className="install-box">
      <div className="install-tabs">
        {tabs.map((tb) => (
          <button
            key={tb.key}
            className={`install-tab${tab === tb.key ? " active" : ""}`}
            onClick={() => setTab(tb.key)}
          >
            {tb.label}
          </button>
        ))}
      </div>

      {tab === "unix" && (
        <>
          <div className="install-hint">{t("Run in a terminal — works once, within 2 minutes:")}</div>
          {block(unix.command)}
        </>
      )}

      {tab === "windows" && (
        <>
          <div className="install-hint">{t("Run in PowerShell — works once, within 2 minutes:")}</div>
          {block(windows.command)}
        </>
      )}

      {tab === "android" && (
        <>
          <div className="install-hint">
            {t("Install the")}{" "}
            <a href={android.appUrl} target="_blank" rel="noreferrer">
              {t("Loom Node app")}
            </a>
            {t(", open it, and enter this code:")}
          </div>
          {block(code)}
        </>
      )}

      <div className="install-actions">
        <button className="text-btn" onClick={onDone}>
          {t("Done")}
        </button>
      </div>
    </div>
  )
}

function selectAll(el: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(el)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function seen(device: Device): string {
  if (device.online) return t("online")
  if (!device.last_seen_at) return t("never connected")
  const mins = Math.floor((Date.now() - Date.parse(device.last_seen_at)) / 60000)
  if (mins < 1) return t("seen just now")
  if (mins < 60) return t("seen {n}m ago", { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t("seen {n}h ago", { n: hours })
  return t("seen {n}d ago", { n: Math.floor(hours / 24) })
}
