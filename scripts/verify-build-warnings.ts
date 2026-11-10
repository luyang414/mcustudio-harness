import { execSync } from 'node:child_process'

let output = ''
try {
  output = execSync('pnpm build 2>&1', { encoding: 'utf8' })
} catch (error) {
  const failure = error as { stdout?: string; stderr?: string }
  output = `${failure.stdout ?? ''}${failure.stderr ?? String(error)}`
  console.error(output)
  process.exit(1)
}
const warnings = output.split('\n').filter((line) => /warning/i.test(line))
if (warnings.length > 0) {
  console.error(warnings.join('\n'))
  process.exit(1)
}
console.log('build produced no warnings')
