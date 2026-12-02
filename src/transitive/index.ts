export { analyseTransitive, isLeaked, symbolKey } from './analyse.js';
export type { DependencyResolver, TransitiveDeps } from './analyse.js';
export { findLeakedDependencies, splitSpecifier } from './leaks.js';
export type { LeakedDependency } from './leaks.js';
