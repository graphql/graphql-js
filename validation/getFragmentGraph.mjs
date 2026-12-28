import { AccumulatorMap } from "../jsutils/AccumulatorMap.mjs";
import { memoize1 } from "../jsutils/memoize1.mjs";
import { Kind } from "../language/kinds.mjs";
const MAX_CYCLE_NODES = 10;
export const getFragmentGraph = memoize1((context) => {
    const finished = new Set();
    const closingSpreads = new Set();
    const cyclesByRoot = new AccumulatorMap();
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
        if (root.kind !== Kind.FRAGMENT_DEFINITION || finished.has(root)) {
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
//# sourceMappingURL=getFragmentGraph.mjs.map