export declare function fetchUsers(id: string): string;
export declare const becomesConst: number;
export declare function addsRequired(a: string, b: number): void;
export declare function dropsParam(a: string): void;
export declare function nowRequired(a: string): void;
export declare function narrowed(a: string): void;
export declare function widened(): string | undefined;
export declare function overloaded(a: string): void;
export declare function constrained<T extends object>(a: T): T;
export declare function moreGenerics<T, U>(a: T): T;
export declare function fine(a: string, extra?: boolean): string;
/** @deprecated use fine */
export declare function soonDeprecated(): void;
export declare class Store {
  get(key: string): string;
  label?: string;
  size: string | number;
}
export interface Options { color: string; size: number }
export interface Frozen { readonly id: string }
export declare enum Level { Low }
export declare enum Mode { Fast = 1, Slow = 3 }
export type Id = string;
export declare function brandNew(): void;
