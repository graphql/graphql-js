import { invariant } from "../../jsutils/invariant.mjs";
import { isSameSet } from "../../jsutils/isSameSet.mjs";
import { SetMap } from "../../jsutils/SetMap.mjs";
export function buildExecutionPlan(originalGroupedFieldSet, parentDeferUsages = new Set()) {
    const groupedFieldSet = new Map();
    const newGroupedFieldSets = new SetMap();
    for (const [responseKey, fieldDetailsList] of originalGroupedFieldSet) {
        const filteredDeferUsageSet = getFilteredDeferUsageSet(fieldDetailsList);
        if (isSameSet(filteredDeferUsageSet, parentDeferUsages)) {
            groupedFieldSet.set(responseKey, fieldDetailsList);
            continue;
        }
        const newGroupedFieldSet = newGroupedFieldSets.getOrInsertComputed(filteredDeferUsageSet, () => new Map());
        newGroupedFieldSet.set(responseKey, fieldDetailsList);
    }
    return {
        groupedFieldSet,
        newGroupedFieldSets,
    };
}
function getFilteredDeferUsageSet(fieldDetailsList) {
    const filteredDeferUsageSet = new Set();
    for (const fieldDetails of fieldDetailsList) {
        const deferUsage = fieldDetails.deferUsage;
        if (deferUsage === undefined) {
            filteredDeferUsageSet.clear();
            return filteredDeferUsageSet;
        }
        filteredDeferUsageSet.add(deferUsage);
    }
    if (filteredDeferUsageSet.size === 1) {
        return filteredDeferUsageSet;
    }
    const depths = new Set();
    for (const deferUsage of filteredDeferUsageSet) {
        depths.add(deferUsage.depth);
    }
    if (depths.size > 1) {
        for (const deferUsage of filteredDeferUsageSet) {
            for (const depth of depths) {
                if (depth < deferUsage.depth &&
                    filteredDeferUsageSet.has(ancestorAtDepth(deferUsage, depth))) {
                    filteredDeferUsageSet.delete(deferUsage);
                    break;
                }
            }
        }
    }
    return filteredDeferUsageSet;
}
function ancestorAtDepth(deferUsage, depth) {
    let ancestor = deferUsage;
    while (ancestor.depth > depth) {
        const { parentDeferUsage, jump } = ancestor;
        if (!(parentDeferUsage !== undefined && jump !== undefined))
            invariant(false);
        ancestor = jump.depth >= depth ? jump : parentDeferUsage;
    }
    return ancestor;
}
//# sourceMappingURL=buildExecutionPlan.mjs.map