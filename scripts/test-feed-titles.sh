#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cases=app/Tests/FeedTitleHarness/cases.json
node --check web/app.js
node - "$cases" <<'JS'
const fs = require('node:fs')
const assert = require('node:assert/strict')
const src = fs.readFileSync('web/app.js', 'utf8')
const cases = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const title = require('node:vm').runInNewContext(
  src.slice(src.indexOf('function webLinks('), src.indexOf('function openWebLink(')) +
  src.slice(src.indexOf('  const esc ='), src.indexOf('  const store =')) +
  src.slice(src.indexOf('  function isMdNoiseDivider'), src.indexOf('  function renderFeedMd(')) +
  '\nfeedDisplayTitle'
)
for (const [source, raw, body, expected] of cases) assert.equal(title(raw, body, source), expected, body)
console.log('Web feed titles passed', cases.length, 'cases')
JS
[ "$(uname)" = Darwin ] || exit 0
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
swiftc app/Sources/ReflexShared/FeedMarkdownView.swift app/Tests/FeedTitleHarness/main.swift -o "$work/test"
"$work/test" "$cases"
