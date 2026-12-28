"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.IncrementalExecutor = void 0;
const ignoreRejection_ts_1 = require("../../jsutils/ignoreRejection.js");
const invariant_ts_1 = require("../../jsutils/invariant.js");
const isPromise_ts_1 = require("../../jsutils/isPromise.js");
const memoize1_ts_1 = require("../../jsutils/memoize1.js");
const memoize2_ts_1 = require("../../jsutils/memoize2.js");
const Path_ts_1 = require("../../jsutils/Path.js");
const locatedError_ts_1 = require("../../error/locatedError.js");
const ast_ts_1 = require("../../language/ast.js");
const BufferedStreamItems_ts_1 = require("../BufferedStreamItems.js");
const collectFields_ts_1 = require("../collectFields.js");
const Executor_ts_1 = require("../Executor.js");
const PendingWork_ts_1 = require("../PendingWork.js");
const buildExecutionPlan_ts_1 = require("./buildExecutionPlan.js");
const Computation_ts_1 = require("./Computation.js");
const IncrementalPublisher_ts_1 = require("./IncrementalPublisher.js");
const Queue_ts_1 = require("./Queue.js");
const getInheritedDeferUsages = (0, memoize1_ts_1.memoize1)((fieldDetailsList) => {
    const usages = new Set();
    for (const { deferUsage } of fieldDetailsList) {
        if (deferUsage) {
            usages.add(deferUsage);
        }
    }
    return usages;
});
const buildExecutionPlanFromInitial = (0, memoize1_ts_1.memoize1)((groupedFieldSet) => (0, buildExecutionPlan_ts_1.buildExecutionPlan)(groupedFieldSet));
const buildExecutionPlanFromDeferred = (0, memoize2_ts_1.memoize2)((groupedFieldSet, deferUsageSet) => (0, buildExecutionPlan_ts_1.buildExecutionPlan)(groupedFieldSet, deferUsageSet));
class IncrementalExecutor extends Executor_ts_1.Executor {
    constructor(validatedExecutionArgs, sharedExecutionContext, deferUsageSet) {
        super(validatedExecutionArgs, sharedExecutionContext);
        this.deferUsageSet = deferUsageSet;
    }
    getCreateSubExecutor() {
        const validatedExecutionArgs = this.validatedExecutionArgs;
        const sharedExecutionContext = this.sharedExecutionContext;
        return (deferUsageSet) => new IncrementalExecutor(validatedExecutionArgs, sharedExecutionContext, deferUsageSet);
    }
    abort(reason) {
        super.abort(reason);
        const work = this.incrementalWork;
        if (!work) {
            return;
        }
        for (const task of work.tasks) {
            const aborted = task.computation.abort(reason);
            if (!(!(0, isPromise_ts_1.isPromiseLike)(aborted)))
                (0, invariant_ts_1.invariant)(false);
        }
        for (const stream of work.streams) {
            const aborted = stream.queue.abort(reason);
            if (!(!(0, isPromise_ts_1.isPromiseLike)(aborted)))
                (0, invariant_ts_1.invariant)(false);
        }
    }
    buildResponse(data) {
        const work = this.getIncrementalWork();
        if (!work || (work.tasks.length === 0 && work.streams.length === 0)) {
            return super.buildResponse(data);
        }
        if (!(data !== null))
            (0, invariant_ts_1.invariant)(false);
        return this.buildIncrementalResponse(data, work);
    }
    buildIncrementalResponse(data, work) {
        const incrementalPublisher = new IncrementalPublisher_ts_1.IncrementalPublisher();
        return incrementalPublisher.buildResponse(data, this.collectedErrors.errors, work, this.validatedExecutionArgs.externalAbortSignal, this.getFinishSharedExecution());
    }
    executeCollectedRootFields(rootType, rootValue, originalGroupedFieldSet, serially, newDeferUsages) {
        if (newDeferUsages.length === 0) {
            return this.executeRootGroupedFieldSet(rootType, rootValue, originalGroupedFieldSet, serially, undefined);
        }
        if (!(this.validatedExecutionArgs.operation.operation !==
            ast_ts_1.OperationTypeNode.SUBSCRIPTION))
            (0, invariant_ts_1.invariant)(false, '`@defer` directive not supported on subscription operations. Disable `@defer` by setting the `if` argument to `false`.');
        const { newDeliveryGroups, newDeliveryGroupMap } = this.getNewDeliveryGroupMap(newDeferUsages);
        const { groupedFieldSet, newGroupedFieldSets } = this.buildRootExecutionPlan(originalGroupedFieldSet);
        const data = this.executeRootGroupedFieldSet(rootType, rootValue, groupedFieldSet, serially, newDeliveryGroupMap);
        this.getOrCreateIncrementalWork().groups.push(...newDeliveryGroups);
        if (newGroupedFieldSets.size > 0) {
            this.collectExecutionGroups(rootType, rootValue, undefined, newGroupedFieldSets, newDeliveryGroupMap);
        }
        return data;
    }
    getOrCreateIncrementalWork() {
        return (this.incrementalWork ??= { groups: [], tasks: [], streams: [] });
    }
    buildRootExecutionPlan(originalGroupedFieldSet) {
        return buildExecutionPlanFromInitial(originalGroupedFieldSet);
    }
    executeCollectedSubfields(parentType, sourceValue, path, originalGroupedFieldSet, newDeferUsages, fieldDetailsList, deliveryGroupMap) {
        if (newDeferUsages.length > 0) {
            if (!(this.validatedExecutionArgs.operation.operation !==
                ast_ts_1.OperationTypeNode.SUBSCRIPTION))
                (0, invariant_ts_1.invariant)(false, '`@defer` directive not supported on subscription operations. Disable `@defer` by setting the `if` argument to `false`.');
        }
        if (deliveryGroupMap === undefined && newDeferUsages.length === 0) {
            return this.executeFields(parentType, sourceValue, path, originalGroupedFieldSet, deliveryGroupMap);
        }
        const { newDeliveryGroups, newDeliveryGroupMap } = this.getNewDeliveryGroupMap(newDeferUsages, fieldDetailsList, deliveryGroupMap, path);
        const { groupedFieldSet, newGroupedFieldSets } = this.buildSubExecutionPlan(originalGroupedFieldSet);
        const data = this.executeFields(parentType, sourceValue, path, groupedFieldSet, newDeliveryGroupMap);
        if (newDeliveryGroups.length > 0) {
            this.getOrCreateIncrementalWork().groups.push(...newDeliveryGroups);
        }
        if (newGroupedFieldSets.size > 0) {
            this.collectExecutionGroups(parentType, sourceValue, path, newGroupedFieldSets, newDeliveryGroupMap);
        }
        return data;
    }
    buildSubExecutionPlan(originalGroupedFieldSet) {
        return this.deferUsageSet === undefined
            ? buildExecutionPlanFromInitial(originalGroupedFieldSet)
            : buildExecutionPlanFromDeferred(originalGroupedFieldSet, this.deferUsageSet);
    }
    collectExecutionGroups(parentType, sourceValue, path, newGroupedFieldSets, deliveryGroupMap) {
        const createSubExecutor = this.getCreateSubExecutor();
        const { asyncWorkTracker } = this.sharedExecutionContext;
        for (const [deferUsageSet, groupedFieldSet] of newGroupedFieldSets) {
            if (this.aborted) {
                return;
            }
            const deliveryGroups = getDeliveryGroups(deferUsageSet, deliveryGroupMap);
            const executor = createSubExecutor(deferUsageSet);
            const executionGroup = {
                groups: deliveryGroups,
                path,
                computation: new Computation_ts_1.Computation(() => asyncWorkTracker.run(() => executor.executeExecutionGroup(deliveryGroups, parentType, sourceValue, path, groupedFieldSet, deliveryGroupMap)), (reason) => executor.abort(reason)),
            };
            this.getOrCreateIncrementalWork().tasks.push(executionGroup);
            this.pendingTasksAndStreams?.add(path, executionGroup);
            const parentDeferUsages = this.deferUsageSet;
            if (this.validatedExecutionArgs.enableEarlyExecution) {
                if (this.shouldDefer(parentDeferUsages, deferUsageSet)) {
                    Promise.resolve().then(() => executionGroup.computation.prime());
                }
                else {
                    executionGroup.computation.prime();
                }
            }
        }
    }
    executeExecutionGroup(deliveryGroups, parentType, sourceValue, path, groupedFieldSet, deliveryGroupMap) {
        let result;
        try {
            result = this.executeFields(parentType, sourceValue, path, groupedFieldSet, deliveryGroupMap);
        }
        catch (error) {
            this.abort();
            throw error;
        }
        if ((0, isPromise_ts_1.isPromise)(result)) {
            const groupResult = result.then((resolved) => this.buildExecutionGroupResult(deliveryGroups, path, resolved), (error) => {
                this.abort();
                throw error;
            });
            this.sharedExecutionContext.asyncWorkTracker.add(groupResult);
            return groupResult;
        }
        return this.buildExecutionGroupResult(deliveryGroups, path, result);
    }
    buildExecutionGroupResult(deliveryGroups, path, result) {
        const data = result;
        const errors = this.collectedErrors.errors;
        return this.finish({
            value: errors.length
                ? { deliveryGroups, path: (0, Path_ts_1.pathToArray)(path), errors, data }
                : { deliveryGroups, path: (0, Path_ts_1.pathToArray)(path), data },
            work: this.getIncrementalWork(),
        });
    }
    getIncrementalWork() {
        const work = this.incrementalWork;
        const { collectedErrors } = this;
        if (!work || collectedErrors.errors.length === 0) {
            return work;
        }
        const { groups, tasks, streams } = work;
        return {
            groups,
            tasks: tasks.filter(isVisible),
            streams: streams.filter(isVisible),
        };
        function isVisible(taskOrStream) {
            return !collectedErrors.hasNulledPosition(taskOrStream.path);
        }
    }
    getNewDeliveryGroupMap(newDeferUsages, fieldDetailsList, deliveryGroupMap, path) {
        const newDeliveryGroups = [];
        if (deliveryGroupMap !== undefined && newDeferUsages.length === 0) {
            return { newDeliveryGroups, newDeliveryGroupMap: deliveryGroupMap };
        }
        const newDeliveryGroupMap = new Map();
        if (fieldDetailsList !== undefined && deliveryGroupMap !== undefined) {
            for (const deferUsage of getInheritedDeferUsages(fieldDetailsList)) {
                newDeliveryGroupMap.set(deferUsage, deliveryGroupFromDeferUsage(deferUsage, deliveryGroupMap));
            }
        }
        for (const newDeferUsage of newDeferUsages) {
            const parentDeferUsage = newDeferUsage.parentDeferUsage;
            const parent = parentDeferUsage === undefined
                ? undefined
                : deliveryGroupFromDeferUsage(parentDeferUsage, newDeliveryGroupMap);
            const deliveryGroup = {
                path,
                label: newDeferUsage.label,
                parent,
            };
            newDeliveryGroups.push(deliveryGroup);
            newDeliveryGroupMap.set(newDeferUsage, deliveryGroup);
        }
        return {
            newDeliveryGroups,
            newDeliveryGroupMap,
        };
    }
    shouldDefer(parentDeferUsages, deferUsages) {
        return (parentDeferUsages === undefined ||
            !Array.from(deferUsages).every((deferUsage) => parentDeferUsages.has(deferUsage)));
    }
    handleStream(index, path, iterator, streamUsage, info, itemType) {
        if (!iterator.isAsync) {
            const buffered = new BufferedStreamItems_ts_1.BufferedStreamItems(iterator.handle, itemType, this.sharedExecutionContext.asyncWorkTracker);
            if (this.aborted) {
                buffered.return();
                return;
            }
            iterator.handle = buffered;
        }
        const queue = this.buildStreamItemQueue(index, path, iterator, streamUsage.fieldDetailsList, info, itemType);
        const itemStream = {
            label: streamUsage.label,
            path,
            queue,
            initialCount: index,
        };
        this.getOrCreateIncrementalWork().streams.push(itemStream);
        this.pendingTasksAndStreams?.add(path, itemStream);
    }
    buildStreamItemQueue(initialIndex, streamPath, iterator, fieldDetailsList, info, itemType) {
        const createSubExecutor = this.getCreateSubExecutor();
        const { enableEarlyExecution } = this.validatedExecutionArgs;
        const { asyncWorkTracker } = this.sharedExecutionContext;
        return new Queue_ts_1.Queue(async ({ push, stop, onStop, started }) => {
            const activeItems = new Set();
            let currentItem;
            let sourceExhausted = false;
            let stopRequested = false;
            onStop((reason) => {
                stopRequested = true;
                currentItem?.abort(reason);
                for (const executor of activeItems) {
                    if (!executor.aborted) {
                        executor.abort(reason);
                    }
                }
                if (!sourceExhausted) {
                    asyncWorkTracker.closeIterator(iterator.handle);
                }
            });
            const release = asyncWorkTracker.retain();
            onStop(release);
            await (enableEarlyExecution ? Promise.resolve() : started);
            const producer = produce();
            asyncWorkTracker.add(producer);
            return producer;
            async function produce() {
                let index = initialIndex;
                while (!stopRequested) {
                    let iteration;
                    try {
                        if (iterator.isAsync) {
                            iteration = await iterator.handle.next();
                        }
                        else {
                            iteration = iterator.handle.next();
                        }
                    }
                    catch (rawError) {
                        throw (0, locatedError_ts_1.locatedError)(rawError, toNodes(fieldDetailsList), (0, Path_ts_1.pathToArray)(streamPath));
                    }
                    if (iteration.done) {
                        sourceExhausted = true;
                        stopIfDone();
                        return;
                    }
                    if (stopRequested) {
                        asyncWorkTracker.collectListValue(iteration.value, itemType);
                        return;
                    }
                    const itemPath = (0, Path_ts_1.addPath)(streamPath, index, undefined);
                    const executor = createSubExecutor();
                    currentItem = executor;
                    let streamItemResult = executor.completeStreamItem(itemPath, iteration.value, fieldDetailsList, info, itemType);
                    if ((0, isPromise_ts_1.isPromiseLike)(streamItemResult)) {
                        if (enableEarlyExecution) {
                            activeItems.add(executor);
                            asyncWorkTracker.add(streamItemResult.then(settled, settled));
                            function settled() {
                                activeItems.delete(executor);
                                stopIfDone();
                            }
                        }
                        else {
                            streamItemResult = await streamItemResult;
                        }
                    }
                    currentItem = undefined;
                    if (stopRequested) {
                        return;
                    }
                    const itemExecutor = !executor.aborted || executor.incrementalWork
                        ? executor
                        : undefined;
                    const pushResult = push(streamItemResult, itemExecutor);
                    if ((0, isPromise_ts_1.isPromise)(pushResult)) {
                        await pushResult;
                    }
                    index += 1;
                }
            }
            function stopIfDone() {
                if (sourceExhausted && activeItems.size === 0) {
                    (0, ignoreRejection_ts_1.ignoreRejection)(stop());
                }
            }
        }, 100);
    }
    completeStreamItem(itemPath, rawItem, fieldDetailsList, info, itemType) {
        const item = this.observeListItem(rawItem, itemType, itemPath, info);
        let pending;
        if ((0, isPromise_ts_1.isPromiseLike)(item)) {
            pending = this.completePromisedValue(itemType, fieldDetailsList, info, itemPath, item, undefined);
        }
        else {
            let result;
            try {
                result = this.completeValue(itemType, fieldDetailsList, info, itemPath, item, undefined);
            }
            catch (rawError) {
                try {
                    this.handleFieldError(rawError, itemType, fieldDetailsList, itemPath);
                    return this.buildStreamItemResult(null);
                }
                catch (error) {
                    this.abort();
                    throw error;
                }
            }
            if (!(0, isPromise_ts_1.isPromiseLike)(result)) {
                return this.buildStreamItemResult(result);
            }
            pending = result;
        }
        return pending
            .then((value) => this.buildStreamItemResult(value), (rawError) => {
            this.handleFieldError(rawError, itemType, fieldDetailsList, itemPath);
            return this.buildStreamItemResult(null);
        })
            .then(undefined, (error) => {
            this.abort();
            throw error;
        });
    }
    buildStreamItemResult(item) {
        const errors = this.collectedErrors.errors;
        const work = this.getIncrementalWork();
        return this.finish(errors.length > 0
            ? { value: { item, errors }, work }
            : { value: { item }, work });
    }
    cancelWorkAt(path, error) {
        super.cancelWorkAt(path, error);
        const work = this.incrementalWork;
        if (!work) {
            return;
        }
        let pending = this.pendingTasksAndStreams;
        if (!pending) {
            pending = this.pendingTasksAndStreams = new PendingWork_ts_1.PendingWork();
            for (const task of work.tasks) {
                pending.add(task.path, task);
            }
            for (const stream of work.streams) {
                pending.add(stream.path, stream);
            }
        }
        pending.forEachAt(path, (taskOrStream) => {
            pending.delete(taskOrStream.path, taskOrStream);
            const aborted = 'queue' in taskOrStream
                ? taskOrStream.queue.abort(error)
                : taskOrStream.computation.abort(error);
            if (!(!(0, isPromise_ts_1.isPromiseLike)(aborted)))
                (0, invariant_ts_1.invariant)(false);
        });
    }
}
exports.IncrementalExecutor = IncrementalExecutor;
function toNodes(fieldDetailsList) {
    return fieldDetailsList.map((fieldDetails) => fieldDetails.node);
}
function getDeliveryGroups(deferUsageSet, deliveryGroupMap) {
    return Array.from(deferUsageSet).map((deferUsage) => deliveryGroupFromDeferUsage(deferUsage, deliveryGroupMap));
}
function deliveryGroupFromDeferUsage(deferUsage, deliveryGroupMap) {
    return deliveryGroupMap.get(deferUsage);
}
//# sourceMappingURL=IncrementalExecutor.js.map