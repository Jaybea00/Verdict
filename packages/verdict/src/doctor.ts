// Pure helpers for diagnose_experiment: event-name matching and a sample-ratio check.

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

export type EventMatch =
  | { kind: "exact"; nearMisses: string[] }
  | { kind: "near-miss"; candidates: string[] }
  | { kind: "missing" };

/**
 * Compares a metric's event name with the event names the warehouse has actually received.
 * Event names are case-sensitive, so "Output_Used" never counts towards "output_used".
 */
export function matchEvent(expected: string, received: string[]): EventMatch {
  const others = received.filter((r) => r !== expected && !r.startsWith("$"));
  const near = others.filter((r) => norm(r) === norm(expected) || levenshtein(norm(r), norm(expected)) <= 2);
  if (received.includes(expected)) return { kind: "exact", nearMisses: near };
  if (near.length) return { kind: "near-miss", candidates: near };
  return { kind: "missing" };
}

/** Upper tail of the standard normal, via the complementary error function (Abramowitz–Stegun 7.1.26). */
function erfc(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return x >= 0 ? y : 2 - y;
}

/**
 * Chi-square test of observed arm counts against the intended split. Two arms only (df = 1), which
 * covers our experiments; returns null otherwise or when there's too little data.
 */
export function srmPValue(observed: Record<string, number>, intendedPct: Record<string, number>): number | null {
  const arms = Object.keys(intendedPct);
  if (arms.length !== 2) return null;
  const total = arms.reduce((a, k) => a + (observed[k] ?? 0), 0);
  if (total < 100) return null;
  const chi = arms.reduce((a, k) => {
    const exp = (total * intendedPct[k]) / 100;
    return exp > 0 ? a + ((observed[k] ?? 0) - exp) ** 2 / exp : a;
  }, 0);
  return erfc(Math.sqrt(chi / 2)); // P(X > chi) for df = 1
}
