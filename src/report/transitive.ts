// Shared view of the transitive findings for the renderers.
import type { ApiChange, Report, TransitiveImpact } from '../model/types.js';

/** Breaking changes listed per dependency before the rest are summarised. */
export const MAX_TRANSITIVE_CHANGES = 10;

export interface TransitiveView {
  impact: TransitiveImpact;
  shown: ApiChange[];
  hidden: number;
}

/** The impacts of `report` with each change list cut to `MAX_TRANSITIVE_CHANGES`. */
export function transitiveView(report: Report): TransitiveView[] {
  return (report.transitive ?? []).map((impact) => ({
    impact,
    shown: impact.breaking.slice(0, MAX_TRANSITIVE_CHANGES),
    hidden: Math.max(0, impact.breaking.length - MAX_TRANSITIVE_CHANGES),
  }));
}

/** `zod 3.22.4 → 4.0.0 (declared ^3.22.0 → ^4.0.0)` */
export function transitiveTitle(i: TransitiveImpact): string {
  return `${i.dependency} ${i.from} → ${i.to} (declared ${i.fromRange} → ${i.toRange})`;
}

/** How the package's own declaration files bring the dependency in. */
export function transitiveVia(i: TransitiveImpact): string {
  return `exposed by ${i.via.slice(0, 3).join(', ')}${i.via.length > 3 ? `, +${i.via.length - 3} more` : ''}`;
}
