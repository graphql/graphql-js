import type { Path } from "../jsutils/Path.mjs";
/** @internal */
export declare class PendingWork<T> {
    readonly pathsToIndex: Map<T, Path | undefined>;
    byPath?: Map<Path | undefined, Set<T>>;
    constructor();
    add(path: Path | undefined, value: T): void;
    delete(path: Path | undefined, value: T): boolean;
    forEachAt(path: Path | undefined, visit: (value: T) => void): void;
    private indexPendingWork;
}
