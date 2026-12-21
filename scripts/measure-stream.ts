// Compatibility entry point. All terminal access and measurement live in Rust.
const adapter = Bun.spawnSync(['sh', new URL('./terminal-adapter.sh', import.meta.url).pathname], {stderr:'inherit'})
if (!adapter.success) process.exit(adapter.exitCode)
const probe = Bun.spawnSync([adapter.stdout.toString().trim(), 'measure', ...process.argv.slice(2)], {stdout:'inherit', stderr:'inherit'})
process.exit(probe.exitCode)
