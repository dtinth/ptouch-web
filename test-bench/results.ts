/** What the person found out about one case. */
export interface Result {
  verdict: '' | 'pass' | 'fail'
  note: string
  measurements: Record<string, string>
  cutOffset?: number
  /** One line for every run: when, how, and what the page saw. */
  runs: string[]
}

export const emptyResult = (): Result => ({ verdict: '', note: '', measurements: {}, runs: [] })

const KEY = 'ptouch-web test bench'

/** Results are kept in the browser, so that a reload doesn't lose them. */
export function loadResults(): Record<string, Result> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Result>
  } catch {
    return {}
  }
}

export function saveResults(results: Record<string, Result>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(results))
  } catch {
    // The page still works. It only forgets on reload.
  }
}
