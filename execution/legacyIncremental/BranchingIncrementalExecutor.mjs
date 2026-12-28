import { AccumulatorMap } from "../../jsutils/AccumulatorMap.mjs";
import { isSameSet } from "../../jsutils/isSameSet.mjs";
import { memoize1 } from "../../jsutils/memoize1.mjs";
import { memoize2 } from "../../jsutils/memoize2.mjs";
import { SetMap } from "../../jsutils/SetMap.mjs";
import { countDeferGroups, DEFAULT_MAX_GROUPS_PER_FIELD, } from "../collectFields.mjs";
import { IncrementalExecutor } from "../incremental/IncrementalExecutor.mjs";
import { BranchingIncrementalPublisher } from "./BranchingIncrementalPublisher.mjs";
const buildBranchingExecutionPlanFromInitial = memoize1((groupedFieldSet) => buildBranchingExecutionPlan(groupedFieldSet));
const buildBranchingExecutionPlanFromDeferred = memoize2((groupedFieldSet, deferUsageSet) => buildBranchingExecutionPlan(groupedFieldSet, deferUsageSet));
export class BranchingIncrementalExecutor extends IncrementalExecutor {
    getCreateSubExecutor() {
        const validatedExecutionArgs = this.validatedExecutionArgs;
        const sharedExecutionContext = this.sharedExecutionContext;
        return (deferUsageSet) => new BranchingIncrementalExecutor(validatedExecutionArgs, sharedExecutionContext, deferUsageSet);
    }
    buildIncrementalResponse(data, work) {
        const incrementalPublisher = new BranchingIncrementalPublisher();
        return incrementalPublisher.buildResponse(data, this.collectedErrors.errors, work, this.validatedExecutionArgs.externalAbortSignal, this.getFinishSharedExecution());
    }
    buildRootExecutionPlan(originalGroupedFieldSet) {
        return buildBranchingExecutionPlanFromInitial(originalGroupedFieldSet);
    }
    buildSubExecutionPlan(originalGroupedFieldSet) {
        return this.deferUsageSet === undefined
            ? buildBranchingExecutionPlanFromInitial(originalGroupedFieldSet)
            : buildBranchingExecutionPlanFromDeferred(originalGroupedFieldSet, this.deferUsageSet);
    }
}
function buildBranchingExecutionPlan(originalGroupedFieldSet, parentDeferUsages = new Set()) {
    const groupedFieldSet = new AccumulatorMap();
    const newGroupedFieldSets = new SetMap();
    for (const [responseKey, fieldGroup] of originalGroupedFieldSet) {
        for (const fieldDetails of limitBranching(fieldGroup)) {
            const deferUsage = fieldDetails.deferUsage;
            const deferUsageSet = deferUsage === undefined
                ? new Set()
                : new Set([deferUsage]);
            if (isSameSet(parentDeferUsages, deferUsageSet)) {
                groupedFieldSet.add(responseKey, fieldDetails);
            }
            else {
                const newGroupedFieldSet = newGroupedFieldSets.getOrInsertComputed(deferUsageSet, () => new AccumulatorMap());
                newGroupedFieldSet.add(responseKey, fieldDetails);
            }
        }
    }
    return {
        groupedFieldSet,
        newGroupedFieldSets,
    };
}
function limitBranching(fields) {
    if (fields.length === 1) {
        return fields;
    }
    const groups = countDeferGroups(fields);
    if (groups === 1) {
        return fields;
    }
    const parentLimit = fields[0].maxGroupsPerField ?? DEFAULT_MAX_GROUPS_PER_FIELD;
    const maxGroupsPerField = Math.floor(parentLimit / groups);
    return fields.map((field) => ({ ...field, maxGroupsPerField }));
}
//# sourceMappingURL=BranchingIncrementalExecutor.mjs.map