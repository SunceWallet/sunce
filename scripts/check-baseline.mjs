// Compares type and lint errors with check-baseline.json, and fails only if a file has more of a kind than before.
// After fixing some, run with --update to lower the baseline.
import { execFile } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const baselinePath = join(root, "scripts/check-baseline.json")

function run(script, args) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [join(root, "node_modules", script), ...args],
      { cwd: root, maxBuffer: 2 ** 28 },
      (error, stdout, stderr) => {
        // Both exit with 1 or 2 if they find errors, and print those to stdout
        if (error && !stdout) reject(Error(`${script} did not run: ${stderr || error.message}`))
        else resolve(stdout)
      }
    )
  })
}

async function findTypeErrors() {
  const output = await run("typescript/bin/tsc", ["--project", "scripts/check-tsconfig.json", "--noEmit", "--pretty", "false"])
  const errors = Array.from(output.matchAll(/^(.+?)\((\d+),\d+\): error (TS\d+): (.*)$/gm))
  const total = output.match(/^\S.*error TS\d+/gm)?.length ?? 0
  // For example a broken tsconfig.json, which is reported without a file
  if (errors.length !== total) throw Error(`Unexpected output from tsc:\n${output}`)
  return errors.map(([, file, line, rule, message]) => ({ file: file.split(sep).join("/"), line, rule, message }))
}

async function findLintErrors() {
  const files = JSON.parse(await run("eslint/bin/eslint.js", ["--ext", ".ts,.tsx", "--format", "json", "src"]))
  return files.flatMap(({ filePath, messages }) =>
    messages
      .filter(({ severity }) => severity === 2)
      .map(({ line, message, ruleId }) => ({
        file: relative(root, filePath).split(sep).join("/"),
        line,
        rule: ruleId ?? "parse-error",
        message
      }))
  )
}

const errors = (await Promise.all([findTypeErrors(), findLintErrors()])).flat()
const keyOf = ({ file, rule }) => `${file} ${rule}`
const counts = {}
for (const key of errors.map(keyOf).sort()) counts[key] = (counts[key] ?? 0) + 1

if (process.argv.includes("--update")) {
  writeFileSync(baselinePath, JSON.stringify(counts, null, 2) + "\n")
  console.log(`Baseline updated: ${errors.length} errors`)
} else {
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"))
  const risen = Object.keys(counts).filter(key => counts[key] > (baseline[key] ?? 0))
  const fallen = Object.keys(baseline).filter(key => (counts[key] ?? 0) < baseline[key])

  for (const key of risen) {
    console.error(`${key}: ${counts[key]} errors, ${baseline[key] ?? 0} in the baseline`)
    for (const error of errors.filter(item => keyOf(item) === key)) {
      console.error(`  ${error.file}:${error.line} ${error.message}`)
    }
  }
  if (fallen.length > 0) {
    console.log(`Fewer errors than in the baseline. Lower it with "npm run check -- --update":\n  ${fallen.join("\n  ")}`)
  }
  console.log(risen.length > 0 ? "New type or lint errors" : `No new errors (${errors.length} known ones)`)
  process.exitCode = risen.length > 0 ? 1 : 0
}
