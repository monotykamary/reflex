// Shared by the standalone terminal and app scripts. Positions are UTF-16 offsets.
function webLinks(text: string, escaped = false) {
  const links: {start: number; text: string; href: string}[] = []
  for (const match of text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"'`\x00-\x1f│┃║]+/gi)) {
    // Only the Markdown renderer has already escaped its text.
    let label = escaped ? match[0].split(/&(?:gt|lt|quot|#39);/)[0] : match[0]
    const balance = (open: string, close: string) => label.split(close).length - label.split(open).length
    const excess = {')': balance('(', ')'), ']': balance('[', ']'), '}': balance('{', '}')}
    while (label) {
      const last = label.at(-1)
      if (excess[last] > 0) excess[last]--
      else if (!/[.,;:!?]/.test(last) || (escaped && label.endsWith('&amp;'))) break
      label = label.slice(0, -1)
    }
    const href = /^www\./i.test(label) ? 'https://' + label : label
    if (/^https?:\/\/[^/?#\s]/i.test(href)) links.push({start: match.index, text: label, href})
  }
  return links
}

function openWebLink(href: string) {
  if (!/^https?:\/\//i.test(href)) return
  // Android intercepts top-level navigation in WebViewClient. It has no popup window.
  if (/ReflexAndroid/.test(navigator.userAgent)) location.assign(href)
  else window.open(href, '_blank', 'noopener,noreferrer')
}
