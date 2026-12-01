import type { Path } from '../jsutils/Path.ts';

/** @internal */
export class PendingWork<T> {
  readonly pathsToIndex: Map<T, Path | undefined>;
  byPath?: Map<Path | undefined, Set<T>>;

  constructor() {
    this.pathsToIndex = new Map();
  }

  add(path: Path | undefined, value: T): void {
    this.pathsToIndex.set(value, path);
  }

  delete(path: Path | undefined, value: T): boolean {
    if (this.pathsToIndex.delete(value)) {
      return true;
    }
    const byPath = this.byPath;
    if (!byPath) {
      return false;
    }
    let ancestor = path;
    while (true) {
      const values = byPath.get(ancestor);
      if (!values?.delete(value)) {
        return false;
      }
      if (values.size === 0) {
        byPath.delete(ancestor);
      }
      if (!ancestor) {
        return true;
      }
      ancestor = ancestor.prev;
    }
  }

  forEachAt(path: Path | undefined, visit: (value: T) => void): void {
    if (!path) {
      for (const value of this.pathsToIndex.keys()) {
        visit(value);
      }
    } else if (this.pathsToIndex.size > 0) {
      this.indexPendingWork();
    }
    this.byPath?.get(path)?.forEach(visit);
  }

  private indexPendingWork(): void {
    // Index each pending value once, when a subtree lookup first needs it.
    const byPath = (this.byPath ??= new Map());
    for (const [value, workPath] of this.pathsToIndex) {
      let ancestor = workPath;
      while (true) {
        const values = byPath.get(ancestor);
        if (values) {
          values.add(value);
        } else {
          byPath.set(ancestor, new Set([value]));
        }
        if (!ancestor) {
          break;
        }
        ancestor = ancestor.prev;
      }
    }
    this.pathsToIndex.clear();
  }
}
