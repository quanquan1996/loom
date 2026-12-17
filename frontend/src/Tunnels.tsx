import { Plus, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import { authHeaders, type Device } from "./api"
import { t } from "./i18n"

/**
 * Settings → P2P tunnels (`Loom.Tunnels`): saved pairs of a port on one
 * device's 127.0.0.1 and a port on another's, carried straight between the
 * two. Saved once, then only switched; each switch-on lasts an hour.
 */
type Tunnel = {
  id: string
  name: string
  from: string
  from_name: string | null
  from_port: number
  to: string
  to_name: string | null
  to_port: number
  on: boolean
  until: number | null
  state: string | null
  error: string | null
  local: string | null
  remote: string | null
  conns: number
}

const TUNNEL_OS = ["darwin", "linux", "windows"]

async function call(method: string, path = "", body?: object): Promise<{ tunnels?: Tunnel[]; error?: string }> {
  const res = await fetch("/api/tunnels" + path, {
    method,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: body && JSON.stringify(body),
  }).catch(() => null)
  if (!res) return { error: t("loom is unreachable") }
  return res.json().catch(() => ({ error: t("request failed: {status}", { status: res.status }) }))
}

export function TunnelsPage() {
  const [tunnels, setTunnels] = useState<Tunnel[] | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [, tick] = useState(0)

  const apply = (r: { tunnels?: Tunnel[]; error?: string }) => {
    if (r.tunnels) setTunnels(r.tunnels)
    setError(r.error ?? null)
  }

  useEffect(() => {
    void call("GET").then(apply)
    void fetch("/api/devices", { headers: authHeaders() })
      .then((r) => r.json())
      .then((b) => setDevices(b.nodes ?? []))
      .catch(() => {})
    // While the page is open: how each is doing, and the minutes left.
    const iv = setInterval(() => {
      void call("GET").then((r) => r.tunnels && setTunnels(r.tunnels))
      tick((n) => n + 1)
    }, 2000)
    return () => clearInterval(iv)
  }, [])

  const usable = devices.filter((d) => d.os && TUNNEL_OS.includes(d.os))

  return (
    <div className="tunnels">
      <p className="settings-hint">
        {t(
          "A port on one device that reaches a port on another, straight between the two — no relay. Each switch-on lasts 60 minutes. The target port must be in that device's forward_ports.",
        )}
      </p>
      {tunnels?.length === 0 && !adding && <p className="settings-hint">{t("None yet.")}</p>}
      {tunnels?.map((tn) => (
        <div className="settings-row tunnel" key={tn.id}>
          <div className="settings-text">
            <span className="settings-label">{tn.name}</span>
            <span className="settings-hint">
              {tn.from_name ?? "?"} 127.0.0.1:{tn.from_port} → {tn.to_name ?? "?"} :{tn.to_port}
            </span>
            <span className={"settings-hint tunnel-state " + (tn.state ?? "")}>{status(tn)}</span>
          </div>
          <button
            role="switch"
            aria-checked={tn.on}
            aria-label={tn.name}
            className={"switch" + (tn.on ? " on" : "")}
            onClick={() => void call("PUT", `/${tn.id}/switch`, { on: !tn.on }).then(apply)}
          />
          <button
            className="icon-btn"
            title={t("Delete")}
            onClick={() => confirm(t("Delete “{name}”?", { name: tn.name })) && void call("DELETE", `/${tn.id}`).then(apply)}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      {adding ? (
        <NewTunnel
          devices={usable}
          onCancel={() => setAdding(false)}
          onSave={async (body) => {
            const r = await call("POST", "", body)
            apply(r)
            if (!r.error) setAdding(false)
          }}
        />
      ) : (
        <button className="settings-action tunnel-new" onClick={() => setAdding(true)}>
          <Plus /> {t("New tunnel")}
        </button>
      )}
      {error && <p className="device-error">{error}</p>}
    </div>
  )
}

function status(tn: Tunnel): string {
  if (!tn.on) {
    if (tn.state === "failed") return t("Off — failed: {error}", { error: tn.error ?? t("unknown") })
    if (tn.state === "closed" && tn.error) return t("Off — {error}", { error: tn.error })
    return t("Off")
  }
  const left = tn.until ? Math.max(0, Math.ceil((tn.until * 1000 - Date.now()) / 60000)) : 0
  const mins = t("{n} min left", { n: left })
  switch (tn.state) {
    case "connected": {
      const ip = (s: string | null) => (s ?? "").split(" ")[0]
      const conns = tn.conns ? " · " + (tn.conns > 1 ? t("{n} connections", { n: tn.conns }) : t("1 connection")) : ""
      return `${t("Direct")} · ${ip(tn.local)} ↔ ${ip(tn.remote)}${conns} · ${mins}`
    }
    case "checking":
      return `${t("Punching through…")} · ${mins}`
    default:
      return `${t("Starting…")} · ${mins}`
  }
}

function NewTunnel({
  devices,
  onSave,
  onCancel,
}: {
  devices: Device[]
  onSave: (body: object) => Promise<void>
  onCancel: () => void
}) {
  const [name, setName] = useState("")
  const [from, setFrom] = useState(devices[0]?.id ?? "")
  const [fromPort, setFromPort] = useState("5901")
  const [to, setTo] = useState(devices[1]?.id ?? "")
  const [toPort, setToPort] = useState("5900")
  const [busy, setBusy] = useState(false)

  const pick = (value: string, set: (v: string) => void) => (
    <select value={value} onChange={(e) => set(e.target.value)}>
      {devices.map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  )

  return (
    <div className="tunnel-form">
      <label>
        {t("Name")}
        <input value={name} placeholder={t("e.g. Home Mac screen")} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        {t("From (listens on 127.0.0.1)")}
        <span className="tunnel-pair">
          {pick(from, setFrom)}
          <input inputMode="numeric" value={fromPort} onChange={(e) => setFromPort(e.target.value)} />
        </span>
      </label>
      <label>
        {t("To (dials 127.0.0.1)")}
        <span className="tunnel-pair">
          {pick(to, setTo)}
          <input inputMode="numeric" value={toPort} onChange={(e) => setToPort(e.target.value)} />
        </span>
      </label>
      <div className="tunnel-actions">
        <button className="settings-action" onClick={onCancel}>
          {t("Cancel")}
        </button>
        <button
          className="settings-action primary"
          disabled={busy || !from || !to}
          onClick={async () => {
            setBusy(true)
            await onSave({ name, from, from_port: Number(fromPort), to, to_port: Number(toPort) })
            setBusy(false)
          }}
        >
          {t("Save")}
        </button>
      </div>
    </div>
  )
}
