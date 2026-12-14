import {renderToStaticMarkup} from 'react-dom/server'
import {Content, type Screen} from '../src/Page'

// The daemon VM supplies minimal DOM doubles. Render the same pages there
// and run the post-commit hooks that attach to the media and filter stubs.
export function renderHeadless(shell: HTMLElement, screen: Screen) {
  if (screen.kind === 'pair' || screen.kind === 'settings') return
  const markup = renderToStaticMarkup(<Content screen={screen} />)
  if (shell.innerHTML !== markup) shell.innerHTML = markup
  if ('mounted' in screen) screen.mounted()
}
