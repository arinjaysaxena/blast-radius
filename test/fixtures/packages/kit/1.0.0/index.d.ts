export declare function gone(): void;
export declare function fetchUser(id: string): string;
export declare function becomesConst(): void;
export declare function addsRequired(a: string): void;
export declare function dropsParam(a: string, b: number): void;
export declare function nowRequired(a?: string): void;
export declare function narrowed(a: string | number): void;
export declare function widened(): string;
export declare function overloaded(a: string): void;
export declare function overloaded(a: number): void;
export declare function constrained<T>(a: T): T;
export declare function moreGenerics<T>(a: T): T;
export declare function fine(a: string): string;
export declare function soonDeprecated(): void;
export declare class Store {
  get(key: string): string;
  clear(): void;
  label: string;
  size: string;
}
export interface Options { color: string; size?: number }
export interface Frozen { id: string }
export declare enum Level { Low, High }
export declare enum Mode { Fast = 1, Slow = 2 }
export type Id = string | number;
