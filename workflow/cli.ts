// Runs on the caller. Only a trusted --model or --host runs outside QuickJS.
import ts from 'typescript'
import * as gdp from 'gdp-wired'
import {emitFun, emitRule} from 'gdp-wired/emit'
import {resolve, dirname, basename, join} from 'node:path'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import libs from './libs.json'
import {admission, admissionLaws, admit} from './admission.generated.ts'

const arg = JSON.parse(await Bun.stdin.text())
const file = resolve(arg.file)
const dir = dirname(file)
const virtual = join(dir, '.reflex-types')
const policyFile = join(virtual, 'policy.ts')
const entry = join(virtual, 'entry.ts')
const api = join(virtual, 'api.d.ts')
const files = new Map(Object.entries<string>(libs).map(([k,v]) => [join(virtual,k), v]))
const source = readFileSync(file, 'utf8')
const mode = arg.host ? 'host' : 'embedded'
const proofs: Array<Pick<ReturnType<typeof emitFun>, "name" | "digest" | "laws">> = []

function requireProof(result: ReturnType<typeof emitFun>) {
  if (!result.allProven || !result.laws.length ||
      result.laws.some(l => !l.proven || !l.checked || l.assumes?.length)) {
    throw Error('A workflow law is missing, unproven, or depends on assumptions')
  }
  proofs.push({name: result.name, digest: result.digest, laws: result.laws})
}

async function compile() {
  requireProof(emitFun(admission, {laws: admissionLaws()}))
  if (arg.model) {
    // Explicit opt-in. Never discover or import a sibling model automatically.
    const model = (await import(pathToFileURL(resolve(arg.model)).href)).default
    if (typeof model !== 'function') throw Error('Export a default function accepting the provided gdp-wired API')
    const {decision, rule, laws, stepLaws} = await model(gdp)
    if (!!decision === !!rule) throw Error('Specify one gdp-wired decision or rule')
    const result = decision ? emitFun(decision, {laws, name: 'decide'}) :
      emitRule(rule, {laws, stepLaws, from: 'any'})
    requireProof(result)
    files.set(policyFile, result.source)
  }
  // Body syntax is convenient for direct scripts. Modules support imports,
  // typed helpers and reusable dependencies.
  const kind = arg.host ? 'HostCua' : 'Cua'
  const module = ts.isExternalModule(ts.createSourceFile(file, source, ts.ScriptTarget.Latest))
  files.set(file, module ? source : 'export default async function workflow(cua: ' + kind + ') {\n' + source + '\n}')
  files.set(entry, 'import workflow from ' + JSON.stringify('../' + basename(file)) +
    ';\nconst execute: (cua: ' + kind + ') => unknown = workflow; export default execute')
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, skipLibCheck: true, noEmit: true, allowImportingTsExtensions: true,
    lib: ['lib.es2022.d.ts'], types: arg.host ? undefined : [], paths: {'reflex:policy': [policyFile]},
  }
  const host = ts.createCompilerHost(options)
  host.getDefaultLibFileName = () => join(virtual, 'lib.es2022.d.ts')
  host.getDefaultLibLocation = () => virtual
  host.directoryExists = p => p === virtual || ts.sys.directoryExists(p)
  host.fileExists = p => files.has(p) || ts.sys.fileExists(p)
  host.readFile = p => files.get(p) ?? ts.sys.readFile(p)
  host.getSourceFile = (p, target) => {
    const text = host.readFile(p)
    return text === undefined ? undefined : ts.createSourceFile(p, text, target, true)
  }
  const program = ts.createProgram([entry, api], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  if (diagnostics.length) throw Error(ts.formatDiagnostics(diagnostics.slice(0,12), host))
  const build = await Bun.build({
    entrypoints: [file], target: arg.host ? 'bun' : 'browser', format: arg.host ? 'esm' : 'cjs', minify: true,
    throw: false,
    plugins: [{name: 'reflex', setup(builder) {
      builder.onResolve({filter: /^reflex:policy$/}, () => ({path: policyFile, namespace: 'policy'}))
      builder.onLoad({filter: /.*/, namespace: 'policy'}, () => ({contents: files.get(policyFile)!, loader: 'ts'}))
      builder.onLoad({filter: /\.ts$/}, ({path}) => path === file ? {contents: files.get(file)!, loader: 'ts'} : undefined)
    }}],
  })
  if (!build.success) throw Error(build.logs.map(String).join('\n'))
  if (build.outputs.length !== 1) throw Error('A workflow must bundle into one file')
  const js = await build.outputs[0].text()
  if (arg.model && !program.getSourceFile(policyFile)) throw Error('Import the supplied model from reflex:policy')
  const script = arg.host ? js : 'return await (async function(module){const exports=module.exports;\n' +
    js + '\nreturn module.exports.default(cua)})({exports:{}})'
  const bytes = Buffer.byteLength(script)
  if (!arg.host && bytes > 65536) throw Error('QuickJS scripts are limited to 64 KiB')
  const sha256 = new Bun.CryptoHasher('sha256').update(script).digest('hex')
  if (arg.command !== 'script') return {mode, bytes, sha256, proofs}
  if (!arg.host) return {script}
  let used = 0
  const dispatch = async (op: string, machine = arg.machine, tool?: string, args?: unknown) => {
    if (!admit({approved: true, observing: false, read: false, profile: false, needsProfile: false, used, limit: arg.maxCalls}).allow)
      throw Error('Workflow call budget exhausted')
    used++
    if (typeof machine !== 'string' || !/^[\w.-]+$/.test(machine)) throw Error('Invalid machine')
    if (op === 'call' && (typeof tool !== 'string' || !/^[a-z_]+$/.test(tool))) throw Error('Invalid tool')
    const child = Bun.spawn([arg.python, '-I', arg.cli, '--on', machine, '--session', arg.owner, op, ...(tool ? [tool, '-'] : [])],
      {stdin: new Blob([JSON.stringify(args ?? {})]), stdout: 'pipe', stderr: 'pipe'})
    const [out, err, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    if (status) throw Error(err)
    return JSON.parse(out)
  }
  const client = {
    call: (tool: string, args: unknown, machine?: string) => dispatch('call', machine, tool, args),
    status: (machine?: string) => dispatch('status', machine),
    handoff: (machine?: string) => dispatch('handoff', machine),
  }
  const scratch = mkdtempSync(join(tmpdir(), 'reflex-workflow-'))
  try {
    const target = join(scratch, 'host.mjs')
    writeFileSync(target, script, {mode: 0o600})
    const execute = (await import(pathToFileURL(target).href)).default
    return {result: await execute(client), calls: used}
  } finally { rmSync(scratch, {recursive: true, force: true}) }
}
try {
  console.log = console.error
  const output = await compile()
  process.stdout.write(JSON.stringify(output) + '\n')
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exitCode = 1
}
