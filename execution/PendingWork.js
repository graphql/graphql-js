"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PendingWork = void 0;
class PendingWork {
    constructor() {
        this.pathsToIndex = new Map();
    }
    add(path, value) {
        this.pathsToIndex.set(value, path);
    }
    delete(path, value) {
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
    forEachAt(path, visit) {
        if (!path) {
            for (const value of this.pathsToIndex.keys()) {
                visit(value);
            }
        }
        else if (this.pathsToIndex.size > 0) {
            this.indexPendingWork();
        }
        this.byPath?.get(path)?.forEach(visit);
    }
    indexPendingWork() {
        const byPath = (this.byPath ??= new Map());
        for (const [value, workPath] of this.pathsToIndex) {
            let ancestor = workPath;
            while (true) {
                const values = byPath.get(ancestor);
                if (values) {
                    values.add(value);
                }
                else {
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
exports.PendingWork = PendingWork;
//# sourceMappingURL=PendingWork.js.map