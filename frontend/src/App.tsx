import {viewStore} from './store'
import {Navigation} from './Navigation'
import {CodeKeys} from './CodeKeys'
import {KeyboardPreferences} from './Settings'
import {Page} from './Page'

export const notification = viewStore<{text: string; bad?: boolean; pane?: string} | null>(null)
function Toast() {
  const message = notification.useSnapshot()
  return (
    <div className="toast-bar" id="toast" role="status">
      {message && (
        <div className={'toast' + (message.bad ? ' bad' : '')}>
          <span>{message.text}</span>
          {message.pane && (
            <button type="button" data-open={message.pane}>
              Open
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Composer() {
  return (
    <div className="dock" id="dock" hidden>
      <Toast />
      <div className="compose-wrap">
        <div className="ask-live" id="askLive" hidden></div>
        <div className="ask-tokens" id="askTokens" hidden></div>
        <form className="compose" id="ask">
          <input type="file" id="askFile" accept="image/*" hidden />
          <button type="button" className="attach-btn" id="askAttach" aria-label="Attach image" title="Attach image">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
            </svg>
          </button>
          <button
            type="button"
            className="attach-btn machine-btn"
            id="askMachineBtn"
            aria-label="Select machine"
            aria-pressed="false"
            title="Select machine (@)"
            hidden
          >
            @
          </button>
          <textarea
            id="askText"
            rows={1}
            placeholder="Ask your agents…"
            enterKeyHint="send"
            autoComplete="off"
          ></textarea>
          <button className="send" id="askSend" type="submit" aria-label="Send" disabled>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path
                d="M8 13V3M3.5 7.5 8 3l4.5 4.5"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </form>
      </div>
    </div>
  )
}

function SessionSheet() {
  return (
    <dialog
      className="sheet"
      id="newSheet"
      aria-label="Start or resume a session"
      hidden
      onCancel={(event) => {
        event.preventDefault()
        document.getElementById('newSheetClose')?.click()
      }}
    >
      <div className="card">
        <div className="grab"></div>
        <div className="seg" id="newSheetTabs">
          <button type="button" data-newtab="spawn" aria-pressed="true">
            New Session
          </button>
          <button type="button" data-newtab="resume" aria-pressed="false">
            Resume Recent
          </button>
        </div>
        <div id="newSheetBody"></div>
        <button type="button" className="done" id="newSheetClose">
          Close
        </button>
      </div>
    </dialog>
  )
}

function KeyboardSheet() {
  return (
    <dialog
      className="sheet"
      id="kbdSheet"
      aria-label="Keyboard settings"
      hidden
      onCancel={(event) => {
        event.preventDefault()
        document.getElementById('kbdSheetClose')?.click()
      }}
    >
      <div className="card">
        <div className="grab"></div>
        <h3 style={{marginTop: 2}}>Keyboard Settings</h3>
        <div id="kbdSheetBody">
          <KeyboardPreferences />
        </div>
        <button type="button" className="done" id="kbdSheetClose">
          Done
        </button>
      </div>
    </dialog>
  )
}

function Lightbox() {
  return (
    <dialog
      className="media-lightbox"
      id="mediaLightbox"
      aria-label="Media preview"
      hidden
      onCancel={(event) => {
        event.preventDefault()
        document.getElementById('mediaLightboxClose')?.click()
      }}
    >
      <button type="button" className="media-lightbox-close" id="mediaLightboxClose" aria-label="Close preview">
        ×
      </button>
      <img id="mediaLightboxImg" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="" />
      <div className="media-lightbox-cap" id="mediaLightboxCap"></div>
    </dialog>
  )
}

function DocumentReader() {
  return (
    <dialog
      className="doc-reader"
      id="docReader"
      aria-label="Document reader"
      hidden
      onCancel={(event) => {
        event.preventDefault()
        document.getElementById('docReaderClose')?.click()
      }}
    >
      <div className="doc-reader-backdrop" id="docReaderBackdrop"></div>
      <section className="doc-reader-sheet">
        <div className="doc-reader-top">
          <div className="doc-reader-handle" id="docReaderHandle" aria-hidden="true"></div>
          <div className="doc-reader-head">
            <div className="doc-reader-meta">
              <b className="doc-reader-title" id="docReaderTitle">
                Document
              </b>
              <span className="doc-reader-path" id="docReaderPath"></span>
            </div>
            <div className="doc-reader-actions">
              <button
                type="button"
                className="doc-reader-btn"
                id="docReaderCopy"
                title="Copy raw text"
                aria-label="Copy raw text"
              >
                Copy
              </button>
              <button type="button" className="doc-reader-close" id="docReaderClose" aria-label="Close document">
                ×
              </button>
            </div>
          </div>
        </div>
        <div className="doc-reader-body" id="docReaderBody"></div>
      </section>
    </dialog>
  )
}

function TerminalSession() {
  return (
    <section className="session" id="session" inert>
      <div className="bar">
        <button type="button" className="back" id="sBack" aria-label="Back">
          <svg width="11" height="18" viewBox="0 0 11 18" fill="none">
            <path
              d="M9 2 2 9l7 7"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button type="button" className="title-btn" id="sTitleBtn" aria-label="Switch session">
          <b id="sTitle"></b>
          <span className="sub">
            <span className="g" id="sGlyph">
              <i></i>
            </span>
            <span id="sStatus"></span>
            <span className="conn-dot" id="sConnDot"></span>
          </span>
        </button>
        <button
          type="button"
          className="kbd-toggle"
          id="sKbdBtn"
          aria-label="Show Code Keys"
          aria-pressed="false"
          title="Hide or show Code Keys"
        >
          <svg
            className="kbd-ico-hide"
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="20" height="12" rx="2.2" />
            <path d="M6 7h.01M10 7h.01M14 7h.01M18 7h.01M7 11h10" />
            <path d="m9 18 3 3 3-3" />
          </svg>
          <svg
            className="kbd-ico-show"
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="2" y="5" width="20" height="14" rx="2.5" />
            <path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M10 13h.01M14 13h.01M18 13h.01M8 16h8" />
          </svg>
        </button>
        <button type="button" className="more" id="sMore" aria-label="Terminal options">
          <svg width="18" height="4" viewBox="0 0 18 4" fill="currentColor">
            <circle cx="2" cy="2" r="2" />
            <circle cx="9" cy="2" r="2" />
            <circle cx="16" cy="2" r="2" />
          </svg>
        </button>
      </div>

      <div className="switcher" id="sSwitcher" hidden></div>

      <div className="menu" id="sMenu" hidden>
        <label>
          Theme <select id="sTheme"></select>
        </label>
        <div className="mrow">
          Font size
          <span className="size">
            <button type="button" id="sSmaller" aria-label="Smaller">
              −
            </button>
            <span id="sFontLabel" style={{font: '600 12px var(--mono)', minWidth: 30, textAlign: 'center'}}>
              12
            </span>
            <button type="button" id="sLarger" aria-label="Larger">
              +
            </button>
          </span>
        </div>
        <button type="button" id="sScaleToggle">
          Scale Mac view <span id="sScaleState">On</span>
        </button>
        <button type="button" id="sTakeOrRelease">
          Fit to phone
        </button>
        <button type="button" id="sKbdToggle">
          Show Code Keys
        </button>
        <button type="button" id="sCopyScreen">
          Copy screen
        </button>
        <button type="button" id="sPaste">
          Paste clipboard
        </button>
        <hr />
        <button type="button" id="sFocusMac">
          Show on Mac
        </button>
        <button type="button" className="danger" id="sCloseSession">
          Close session
        </button>
      </div>

      <div className="term-stage" id="termStage">
        <div className="term-mount" id="termMount"></div>
        <div className="term-touch" id="termTouch"></div>
        <div className="size-pill" id="sizePill" hidden></div>
        <button type="button" className="jump-bottom" id="jumpBottom" hidden>
          ↓ Bottom
        </button>
        <div className="term-toast" id="termToast" hidden></div>
      </div>

      <div className="sdock" id="sdock" hidden>
        <div id="sdockBody">
          <CodeKeys />
        </div>
      </div>

      <input type="file" id="oskFile" accept="image/*" hidden />
    </section>
  )
}

export function App() {
  return (
    <>
      <Page />
      <Composer />
      <Navigation />
      <SessionSheet />
      <KeyboardSheet />
      <Lightbox />
      <DocumentReader />
      <TerminalSession />
    </>
  )
}
