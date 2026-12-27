import { ChevronLeft } from "lucide-react"
import { Component, type ReactNode } from "react"
import { t } from "./i18n"
import { hardReload } from "./PullReload"

/**
 * Round a pane whose code loads when it is first opened. If that fails (a bad
 * network, a chunk a deploy removed) React would take the whole app down to a
 * white page; this keeps the failure inside the pane.
 *
 * "Try again" is the hard reload: `lazy` remembers a failed import, and Safari
 * a failed preload even across a plain reload, until it is fetched afresh.
 */
export class PaneGuard extends Component<{ onClose: () => void; children: ReactNode }, { failed: boolean; busy: boolean }> {
  state = { failed: false, busy: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="browser-pane">
        <div className="pane-head">
          <span className="pane-title">
            <button className="pane-btn" onClick={this.props.onClose} title={t("Back to the chat")}>
              <ChevronLeft size={16} />
            </button>
          </span>
        </div>
        <div className="placeholder" role="alert">
          <span>{t("This part couldn't load")}</span>
          <button
            className="text-btn"
            disabled={this.state.busy}
            onClick={() => {
              this.setState({ busy: true })
              void hardReload()
            }}
          >
            {this.state.busy ? t("Reloading…") : t("Try again")}
          </button>
        </div>
      </div>
    )
  }
}
