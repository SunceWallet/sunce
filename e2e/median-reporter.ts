import { Reporter, TestCase } from "@playwright/test/reporter"

/** Prints the median of what @perf tests record as `{ type: "perf:<name>", description: "<milliseconds>" }` */
export default class MedianReporter implements Reporter {
  private readonly values = new Map<string, number[]>()

  onTestEnd(_: TestCase, result: { annotations: { type: string; description?: string }[] }) {
    for (const { type, description } of result.annotations) {
      if (type.startsWith("perf:")) {
        this.values.set(type, [...(this.values.get(type) || []), Number(description)])
      }
    }
  }

  onEnd() {
    this.values.forEach((values, name) => {
      const sorted = values.slice().sort((a, b) => a - b)
      const middle = sorted.length / 2
      const median = (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2
      process.stdout.write(`${name.replace("perf:", "")}: median ${median} ms of ${values.length} runs (${sorted})\n`)
    })
  }

  printsToStdio() {
    return false
  }
}
