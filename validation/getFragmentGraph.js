"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getFragmentGraph = void 0;
const AccumulatorMap_ts_1 = require("../jsutils/AccumulatorMap.js");
const memoize1_ts_1 = require("../jsutils/memoize1.js");
const kinds_ts_1 = require("../language/kinds.js");
const MAX_CYCLE_NODES = 10;
exports.getFragmentGraph = (0, memoize1_ts_1.memoize1)((context) => {
    const finished = new Set();
    const closingSpreads = new Set();
    const cyclesByRoot = new AccumulatorMap_ts_1.AccumulatorMap();
    const active = new Map();
    const spreadPath = [];
    function enter(fragment, parent) {
        active.set(fragment, spreadPath.length);
        return {
            fragment,
            spreads: context.getFragmentSpreads(fragment.selectionSet),
            index: 0,
            parent,
        };
    }
    for (const root of context.getDocument().definitions) {
        if (root.kind !== kinds_ts_1.Kind.FRAGMENT_DEFINITION || finished.has(root)) {
            continue;
        }
        let visit = enter(root);
        while (visit) {
            const spread = visit.spreads[visit.index++];
            if (spread === undefined) {
                active.delete(visit.fragment);
                finished.add(visit.fragment);
                visit = visit.parent;
                spreadPath.pop();
                continue;
            }
            const target = context.getFragment(spread.name.value);
            if (!target || finished.has(target)) {
                continue;
            }
            const start = active.get(target);
            if (start === undefined) {
                spreadPath.push(spread);
                visit = enter(target, visit);
                continue;
            }
            closingSpreads.add(spread);
            const end = start + MAX_CYCLE_NODES - 1;
            cyclesByRoot.add(root, {
                spread,
                via: spreadPath.slice(start, end),
                truncated: spreadPath.length > end,
            });
        }
    }
    return { dependencyOrder: finished, closingSpreads, cyclesByRoot };
});
//# sourceMappingURL=getFragmentGraph.js.map