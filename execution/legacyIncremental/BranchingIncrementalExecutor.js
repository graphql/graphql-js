"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BranchingIncrementalExecutor = void 0;
const AccumulatorMap_ts_1 = require("../../jsutils/AccumulatorMap.js");
const isSameSet_ts_1 = require("../../jsutils/isSameSet.js");
const memoize1_ts_1 = require("../../jsutils/memoize1.js");
const memoize2_ts_1 = require("../../jsutils/memoize2.js");
const SetMap_ts_1 = require("../../jsutils/SetMap.js");
const collectFields_ts_1 = require("../collectFields.js");
const IncrementalExecutor_ts_1 = require("../incremental/IncrementalExecutor.js");
const BranchingIncrementalPublisher_ts_1 = require("./BranchingIncrementalPublisher.js");
const buildBranchingExecutionPlanFromInitial = (0, memoize1_ts_1.memoize1)((groupedFieldSet) => buildBranchingExecutionPlan(groupedFieldSet));
const buildBranchingExecutionPlanFromDeferred = (0, memoize2_ts_1.memoize2)((groupedFieldSet, deferUsageSet) => buildBranchingExecutionPlan(groupedFieldSet, deferUsageSet));
class BranchingIncrementalExecutor extends IncrementalExecutor_ts_1.IncrementalExecutor {
    getCreateSubExecutor() {
        const validatedExecutionArgs = this.validatedExecutionArgs;
        const sharedExecutionContext = this.sharedExecutionContext;
        return (deferUsageSet) => new BranchingIncrementalExecutor(validatedExecutionArgs, sharedExecutionContext, deferUsageSet);
    }
    buildIncrementalResponse(data, work) {
        const incrementalPublisher = new BranchingIncrementalPublisher_ts_1.BranchingIncrementalPublisher();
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
exports.BranchingIncrementalExecutor = BranchingIncrementalExecutor;
function buildBranchingExecutionPlan(originalGroupedFieldSet, parentDeferUsages = new Set()) {
    const groupedFieldSet = new AccumulatorMap_ts_1.AccumulatorMap();
    const newGroupedFieldSets = new SetMap_ts_1.SetMap();
    for (const [responseKey, fieldGroup] of originalGroupedFieldSet) {
        for (const fieldDetails of limitBranching(fieldGroup)) {
            const deferUsage = fieldDetails.deferUsage;
            const deferUsageSet = deferUsage === undefined
                ? new Set()
                : new Set([deferUsage]);
            if ((0, isSameSet_ts_1.isSameSet)(parentDeferUsages, deferUsageSet)) {
                groupedFieldSet.add(responseKey, fieldDetails);
            }
            else {
                const newGroupedFieldSet = newGroupedFieldSets.getOrInsertComputed(deferUsageSet, () => new AccumulatorMap_ts_1.AccumulatorMap());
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
    const groups = (0, collectFields_ts_1.countDeferGroups)(fields);
    if (groups === 1) {
        return fields;
    }
    const parentLimit = fields[0].maxGroupsPerField ?? collectFields_ts_1.DEFAULT_MAX_GROUPS_PER_FIELD;
    const maxGroupsPerField = Math.floor(parentLimit / groups);
    return fields.map((field) => ({ ...field, maxGroupsPerField }));
}
//# sourceMappingURL=BranchingIncrementalExecutor.js.map