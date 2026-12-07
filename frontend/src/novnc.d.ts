// The parts of noVNC's RFB that `Browser.tsx` uses; the package ships no types.
declare module "@novnc/novnc" {
  export type CursorImage = { rgbaPixels: Uint8Array; w: number; h: number; hotx: number; hoty: number }
  export default class RFB extends EventTarget {
    static cursors: { none: CursorImage; dot: CursorImage }
    // The message that hands the server our clipboard (extended clipboard).
    static messages: { extendedClipboardProvide(sock: unknown, formats: number[], data: string[]): void }
    showDotCursor: boolean
    constructor(target: HTMLElement, url: string, options?: { wsProtocols?: string[] })
    scaleViewport: boolean
    clipViewport: boolean
    dragViewport: boolean
    qualityLevel: number
    compressionLevel: number
    background: string
    sendKey(keysym: number, code: string | null, down?: boolean): void
    sendCredentials(creds: { username?: string; password?: string; target?: string }): void
    disconnect(): void
    clipboardPasteFrom(text: string): void
  }
}
