import {readdirSync, readFileSync} from 'node:fs'
const dir = 'node_modules/typescript/lib'
const libs: Record<string,string> = {}
for (const name of readdirSync(dir)) {
  if (/^lib\.(es[\w.]+|decorators(\.legacy)?)\.d\.ts$/.test(name)) libs[name] = readFileSync(dir + '/' + name, 'utf8')
}
libs['api.d.ts'] = readFileSync('api.d.ts', 'utf8')
// Resolve the daemon's exact source against the same gdp-wired instance as emitFun.
await Bun.write('admission.generated.ts', Bun.file('../daemon/src/cua-policy.ts'))
await Bun.write('libs.json', JSON.stringify(libs))
const build = await Bun.build({entrypoints: ['./cli.ts'], outdir: '../build', naming: 'reflex-workflow.js', target: 'bun', minify: true})
if (!build.success) throw new AggregateError(build.logs)
