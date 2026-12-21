import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react"
import { authHeaders } from "./api"
import { t } from "./i18n"

/**
 * Files onto a device through its screen (Screen.tsx, Browser.tsx): a file
 * dropped on the picture lands in the device's Downloads folder, a picture
 * pasted with Cmd/Ctrl+V lands on its clipboard and the paste key follows.
 * The server's side is `LoomWeb.DeviceFilesController`.
 */

const PART = 8 * 1024 * 1024
const MAX = 100 * 1024 * 1024

type Note = { text: string; error?: boolean; busy?: boolean }

function uploadId() {
  // Not randomUUID: that needs a secure context, and a LAN address is not one.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")
}

async function failure(res: Response) {
  const detail = await res.json().catch(() => null)
  return new Error(detail?.error ?? t("failed: {status}", { status: res.status }))
}

/** One file to the device's Downloads, in parts; resolves with the name it got there. */
async function sendFile(device: string, file: File, onSent: (sent: number) => void): Promise<string> {
  const upload = uploadId()
  let offset = 0
  let failures = 0
  for (;;) {
    const q = new URLSearchParams({ upload, offset: String(offset), size: String(file.size), name: file.name })
    let res: Response | null = null
    try {
      res = await fetch(`/api/devices/${device}/files?${q}`, {
        method: "PUT",
        headers: { ...authHeaders(), "Content-Type": "application/octet-stream" },
        body: file.slice(offset, offset + PART),
      })
    } catch {
      // The network: tried again below.
    }
    if (res?.ok) {
      const body = await res.json()
      if (typeof body.name === "string") return body.name
      offset = body.received
      failures = 0
      onSent(offset)
      continue
    }
    if (res?.status === 409) {
      offset = (await res.json()).received
      continue
    }
    if (res && res.status !== 408 && res.status !== 429 && res.status < 500) throw await failure(res)
    // The device's own errors (502) will not get better by sending again.
    if (res?.status === 502 || ++failures > 4) throw res ? await failure(res) : new Error(t("the connection may be weak"))
    await new Promise((done) => setTimeout(done, 1000 * 2 ** failures))
  }
}

/** Any picture as PNG, which every clipboard on the far side takes. */
async function png(image: Blob): Promise<Blob> {
  if (image.type === "image/png") return image
  const bitmap = await createImageBitmap(image)
  const c = document.createElement("canvas")
  c.width = bitmap.width
  c.height = bitmap.height
  c.getContext("2d")!.drawImage(bitmap, 0, 0)
  return new Promise((done, fail) => c.toBlob((b) => (b ? done(b) : fail(new Error("not a picture"))), "image/png"))
}

/** The picture in a paste, if it holds one. */
export function pastedImage(e: ClipboardEvent): File | null {
  for (const item of Array.from(e.clipboardData?.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) return item.getAsFile()
  }
  return null
}

/** The picture on this computer's clipboard, asked for (a prompt, in some browsers). */
export async function clipboardImage(): Promise<Blob | null> {
  try {
    for (const item of (await navigator.clipboard?.read?.()) ?? []) {
      const type = item.types.find((ty) => ty.startsWith("image/"))
      if (type) return await item.getType(type)
    }
  } catch {
    // Refused, or nothing readable.
  }
  return null
}

/**
 * The drop target and paste helper for one device's screen. Spread
 * `stageProps` on the picture's stage and render `layer` inside it.
 */
export function useDeviceFiles(device: { id: string; name: string }) {
  const [over, setOver] = useState(false)
  const [note, setNote] = useState<Note | null>(null)
  const depth = useRef(0)
  const clear = useRef<number | undefined>(undefined)
  const busy = useRef(false)

  const show = useCallback((n: Note | null, ms?: number) => {
    clearTimeout(clear.current)
    setNote(n)
    if (n && ms) clear.current = window.setTimeout(() => setNote(null), ms)
  }, [])
  useEffect(() => () => clearTimeout(clear.current), [])

  const sendFiles = useCallback(
    async (files: File[]) => {
      if (busy.current) return show({ text: t("Still sending the last ones"), error: true }, 3000)
      const big = files.find((f) => f.size > MAX)
      if (big) return show({ text: t("{name} is larger than 100 MB", { name: big.name }), error: true }, 5000)
      busy.current = true
      const saved: string[] = []
      try {
        for (const [i, f] of files.entries()) {
          const of = files.length > 1 ? ` (${i + 1}/${files.length})` : ""
          show({ text: t("Sending {name}…", { name: f.name }) + of, busy: true })
          saved.push(
            await sendFile(device.id, f, (sent) =>
              show({ text: t("Sending {name}…", { name: f.name }) + ` ${Math.floor((sent / f.size) * 100)}%` + of, busy: true }),
            ),
          )
        }
        show({ text: t("In Downloads on {device}: {names}", { device: device.name, names: saved.join(", ") }) }, 6000)
      } catch (e) {
        show({ text: (e as Error).message, error: true }, 8000)
      } finally {
        busy.current = false
      }
    },
    [device.id, device.name, show],
  )

  /** Put `image` on the device's clipboard, then `press` its paste key. */
  const pasteImage = useCallback(
    async (image: Blob, press: () => void) => {
      show({ text: t("Copying the picture over…"), busy: true })
      try {
        const res = await fetch(`/api/devices/${device.id}/clipboard`, {
          method: "PUT",
          headers: { ...authHeaders(), "Content-Type": "image/png" },
          body: await png(image),
        })
        if (!res.ok) throw await failure(res)
        press()
        show(null)
      } catch (e) {
        show({ text: (e as Error).message, error: true }, 8000)
      }
    },
    [device.id, show],
  )

  const files = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files")
  const stageProps = {
    onDragEnter: (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      depth.current++
      setOver(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = "copy"
    },
    onDragLeave: (e: DragEvent) => {
      if (!files(e)) return
      if (--depth.current <= 0) {
        depth.current = 0
        setOver(false)
      }
    },
    onDrop: (e: DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      depth.current = 0
      setOver(false)
      const items = Array.from(e.dataTransfer.items ?? [])
      if (items.some((it) => it.webkitGetAsEntry?.()?.isDirectory)) {
        return show({ text: t("Folders can't be sent; zip it first"), error: true }, 5000)
      }
      const list = Array.from(e.dataTransfer.files)
      if (list.length) void sendFiles(list)
    },
  }

  const layer: ReactNode = (
    <>
      {over && (
        <div className="device-drop">
          <div>{t("Drop to put it in Downloads on {device}", { device: device.name })}</div>
        </div>
      )}
      {note && (
        <div className={"device-note" + (note.error ? " error" : "")} onClick={() => !note.busy && show(null)}>
          {note.text}
        </div>
      )}
    </>
  )

  return { stageProps, layer, pasteImage }
}
