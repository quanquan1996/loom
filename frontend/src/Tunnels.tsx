import { Plus, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import { authHeaders, type Device } from "./api"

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
  if (!res) return { error: "loom is unreachable" }
  return res.json().catch(() => ({ error: `request failed: ${res.status}` }))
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
    const t = setInterval(() => {
      void call("GET").then((r) => r.tunnels && setTunnels(r.tunnels))
      tick((n) => n + 1)
    }, 2000)
    return () => clearInterval(t)
  }, [])

  const usable = devices.filter((d) => d.os && TUNNEL_OS.includes(d.os))

  return (
    <div className="tunnels">
      <p className="settings-hint">
        A port on one device that reaches a port on another, straight between the two — no relay. Each
        switch-on lasts 60 minutes. The target port must be in that device's forward_ports.
      </p>
      {tunnels?.length === 0 && !adding && <p className="settings-hint">None yet.</p>}
      {tunnels?.map((t) => (
        <div className="settings-row tunnel" key={t.id}>
          <div className="settings-text">
            <span className="settings-label">{t.name}</span>
            <span className="settings-hint">
              {t.from_name ?? "?"} 127.0.0.1:{t.from_port} → {t.to_name ?? "?"} :{t.to_port}
            </span>
            <span className={"settings-hint tunnel-state " + (t.state ?? "")}>{status(t)}</span>
          </div>
          <button
            role="switch"
            aria-checked={t.on}
            aria-label={t.name}
            className={"switch" + (t.on ? " on" : "")}
            onClick={() => void call("PUT", `/${t.id}/switch`, { on: !t.on }).then(apply)}
          />
          <button
            className="icon-btn"
            title="Delete"
            onClick={() => confirm(`Delete “${t.name}”?`) && void call("DELETE", `/${t.id}`).then(apply)}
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
          <Plus /> New tunnel
        </button>
      )}
      {error && <p className="device-error">{error}</p>}
    </div>
  )
}

function status(t: Tunnel): string {
  if (!t.on) {
    if (t.state === "failed") return `Off — failed: ${t.error ?? "unknown"}`
    if (t.state === "closed" && t.error) return `Off — ${t.error}`
    return "Off"
  }
  const left = t.until ? Math.max(0, Math.ceil((t.until * 1000 - Date.now()) / 60000)) : 0
  const mins = `${left} min left`
  switch (t.state) {
    case "connected": {
      const ip = (s: string | null) => (s ?? "").split(" ")[0]
      const conns = t.conns ? ` · ${t.conns} connection${t.conns > 1 ? "s" : ""}` : ""
      return `Direct · ${ip(t.local)} ↔ ${ip(t.remote)}${conns} · ${mins}`
    }
    case "checking":
      return `Punching through… · ${mins}`
    default:
      return `Starting… · ${mins}`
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
        Name
        <input value={name} placeholder="e.g. Home Mac screen" onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        From (listens on 127.0.0.1)
        <span className="tunnel-pair">
          {pick(from, setFrom)}
          <input inputMode="numeric" value={fromPort} onChange={(e) => setFromPort(e.target.value)} />
        </span>
      </label>
      <label>
        To (dials 127.0.0.1)
        <span className="tunnel-pair">
          {pick(to, setTo)}
          <input inputMode="numeric" value={toPort} onChange={(e) => setToPort(e.target.value)} />
        </span>
      </label>
      <div className="tunnel-actions">
        <button className="settings-action" onClick={onCancel}>
          Cancel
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
          Save
        </button>
      </div>
    </div>
  )
}
