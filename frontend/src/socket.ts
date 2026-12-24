import { Socket } from "phoenix"
import { checkAuth, getToken } from "./api"

// One shared socket for the whole app; each terminal is a channel on it.
// Relative URL → same-origin, proxied to Phoenix by Vite in dev. The auth
// token is sent as a connect param and verified in UserSocket.connect.
let socket: Socket | null = null

// A refused connect looks exactly like being offline, and phoenix.js retries
// either way. So on an error, ask over HTTP — at most this often, since the
// retries come every few seconds.
const CHECK_INTERVAL_MS = 10_000
let lastCheck = 0

export function getSocket(): Socket {
  if (!socket) {
    // A function, so a reconnect sends whatever token is current rather than
    // the one there was when the socket was made.
    socket = new Socket("/socket", { params: () => ({ token: getToken() }) })
    socket.onError(() => {
      const now = Date.now()
      if (now - lastCheck < CHECK_INTERVAL_MS) return
      lastCheck = now
      void checkAuth()
    })
    socket.connect()
    probeOnResume(socket)
  }
  return socket
}

let probeNow: (() => void) | null = null

/**
 * Check the socket now: a ping, and a reconnect if it goes unanswered. For a
 * message whose ack is slow — the socket may have died while the page was in
 * front, where no resume probe runs, and the heartbeat takes up to a minute
 * to notice.
 */
export function checkConnection() {
  probeNow?.()
}

// Away for less than this and the socket is trusted as it is.
const AWAY_MS = 3_000
// A phone away for longer has had its socket dropped: not worth asking.
const PHONE_GONE_MS = 10_000
const PHONE = window.matchMedia("(pointer: coarse)").matches
// How long a probe may go unanswered before the socket is called dead.
const PROBE_TIMEOUT_MS = 2_000

/**
 * Check the socket the moment the app comes back, rather than waiting for the
 * heartbeat to notice.
 *
 * iOS freezes a backgrounded PWA, and the WebSocket it comes back with often
 * still says OPEN although the server dropped it long ago. phoenix.js only
 * reconnects on its own when the socket is *not* connected, so a zombie like
 * that is found out by the heartbeat: up to 30s until the next one, and another
 * 30s for it to time out — a minute of a conversation that looks live and
 * receives nothing. A ping answered within two seconds settles it either way;
 * an unanswered one gets the reconnect straight away, and each channel's rejoin
 * then fetches only what it missed (`since_seq`, see `useAgent`). A phone that
 * was locked or elsewhere for a while skips the question: its socket is as good
 * as always dead, and the two seconds are what the user waits.
 */
function probeOnResume(s: Socket) {
  let hiddenAt = document.hidden ? Date.now() : 0
  let probing = false

  const probe = () => {
    // Not connected: phoenix.js reconnects on visibility only after an
    // unclean close. Its own `pagehide` closes cleanly and waits for a
    // `pageshow`, which iOS does not always send a PWA it brings back — and
    // then nothing ever reconnects. `connect()` is a no-op while a connection
    // is up or on its way; not after a logout, which dropped this socket.
    if (!s.isConnected()) {
      if (s === socket) s.connect()
      return
    }
    if (probing) return
    probing = true
    let answered = false
    s.ping(() => {
      answered = true
    })
    setTimeout(() => {
      probing = false
      if (!answered && s.isConnected()) restart(s)
    }, PROBE_TIMEOUT_MS)
  }

  probeNow = probe
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now()
    else {
      const away = Date.now() - hiddenAt
      if (PHONE && away > PHONE_GONE_MS && s === socket && s.isConnected()) restart(s)
      else if (away > AWAY_MS) probe()
    }
  })
  // Back from the bfcache, or the network came back: same doubt.
  window.addEventListener("pageshow", (e) => e.persisted && probe())
  window.addEventListener("online", probe)
}

// The private half of phoenix.js (1.8) this needs, typed here so a change to it
// shows up as a type error rather than as a silent no-op.
type SocketInternals = {
  conn: WebSocket | null
  closeWasClean: boolean
  triggerChanError(): void
  clearHeartbeats(): void
  reconnectTimer: { reset(): void }
}

/**
 * Put a new connection in a dead one's place, now. Not `disconnect()` and
 * `connect()`: a zombie's close event may never fire, and then the channels are
 * never told they lost the server — they would sit "joined" on a fresh socket
 * that has none of them, and never rejoin. Nor phoenix.js's own `teardown()`,
 * which first waits for the old one to send what it holds and to say it is
 * closed: up to 1.5 s each, and a dead one does neither.
 */
function restart(s: Socket) {
  const internals = s as unknown as SocketInternals
  const old = internals.conn
  internals.triggerChanError()
  internals.clearHeartbeats()
  internals.reconnectTimer.reset()
  if (old) {
    old.onopen = old.onerror = old.onmessage = old.onclose = null
    internals.conn = null
    old.close()
  }
  internals.closeWasClean = false
  s.connect()
}

/** Close the socket, so the next `getSocket()` starts clean. On logout. */
export function dropSocket() {
  socket?.disconnect()
  socket = null
}
