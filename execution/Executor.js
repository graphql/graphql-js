"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Executor = exports.getStreamUsage = exports.collectSubfields = void 0;
const inspect_ts_1 = require("../jsutils/inspect.js");
const invariant_ts_1 = require("../jsutils/invariant.js");
const isAsyncIterable_ts_1 = require("../jsutils/isAsyncIterable.js");
const isIterableObject_ts_1 = require("../jsutils/isIterableObject.js");
const isPromise_ts_1 = require("../jsutils/isPromise.js");
const Path_ts_1 = require("../jsutils/Path.js");
const promiseReduce_ts_1 = require("../jsutils/promiseReduce.js");
const promiseWithResolvers_ts_1 = require("../jsutils/promiseWithResolvers.js");
const toError_ts_1 = require("../jsutils/toError.js");
const ensureGraphQLError_ts_1 = require("../error/ensureGraphQLError.js");
const GraphQLError_ts_1 = require("../error/GraphQLError.js");
const locatedError_ts_1 = require("../error/locatedError.js");
const ast_ts_1 = require("../language/ast.js");
const definition_ts_1 = require("../type/definition.js");
const diagnostics_ts_1 = require("../diagnostics.js");
const AbortedGraphQLExecutionError_ts_1 = require("./AbortedGraphQLExecutionError.js");
const buildResolveInfo_ts_1 = require("./buildResolveInfo.js");
const cancellablePromise_ts_1 = require("./cancellablePromise.js");
const collectFields_ts_1 = require("./collectFields.js");
const createSharedExecutionContext_ts_1 = require("./createSharedExecutionContext.js");
const getStreamUsage_ts_1 = require("./getStreamUsage.js");
Object.defineProperty(exports, "getStreamUsage", { enumerable: true, get: function () { return getStreamUsage_ts_1.getStreamUsage; } });
const hooks_ts_1 = require("./hooks.js");
const PendingWork_ts_1 = require("./PendingWork.js");
const ResolverAbortController_ts_1 = require("./ResolverAbortController.js");
const values_ts_1 = require("./values.js");
exports.collectSubfields = (0, collectFields_ts_1.createSubfieldCollector)();
class CollectedErrors {
    constructor() {
        this._errors = [];
    }
    get errors() {
        return this._errors;
    }
    add(error, path) {
        if (this.hasNulledPosition(path)) {
            return;
        }
        (this._errorPositions ??= new Set()).add(path);
        this._errors.push(error);
    }
    hasNulledPosition(startPath) {
        if (!this._errorPositions) {
            return false;
        }
        let path = startPath;
        while (!this._errorPositions.has(path)) {
            if (path === this._lastLiveParent || path === undefined) {
                this._lastLiveParent = startPath?.prev;
                return false;
            }
            path = path.prev;
        }
        return true;
    }
}
const defaultAbortReason = new Error('This operation was aborted');
class Executor {
    constructor(validatedExecutionArgs, sharedExecutionContext) {
        this.validatedExecutionArgs = validatedExecutionArgs;
        this.aborted = false;
        this.abortReason = defaultAbortReason;
        this.collectedErrors = new CollectedErrors();
        if (sharedExecutionContext === undefined) {
            this.resolverAbortController = new ResolverAbortController_ts_1.ResolverAbortController();
            this.sharedExecutionContext = (0, createSharedExecutionContext_ts_1.createSharedExecutionContext)(this.resolverAbortController.getAbortSignal);
        }
        else {
            this.sharedExecutionContext = sharedExecutionContext;
        }
        const { getAbortSignal, getAsyncHelpers, promiseAll } = this.sharedExecutionContext;
        this.getAbortSignal = getAbortSignal;
        this.getAsyncHelpers = getAsyncHelpers;
        this.promiseAll = promiseAll;
    }
    executeRootSelectionSet(serially) {
        if (!(0, diagnostics_ts_1.shouldTrace)(diagnostics_ts_1.executeRootSelectionSetChannel)) {
            return this.executeRootSelectionSetImpl(serially);
        }
        return (0, diagnostics_ts_1.traceMixed)(diagnostics_ts_1.executeRootSelectionSetChannel, this.buildExecuteContextFromValidatedArgs(this.validatedExecutionArgs), () => this.executeRootSelectionSetImpl(serially));
    }
    buildExecuteContextFromValidatedArgs(args) {
        return {
            schema: args.schema,
            document: args.document,
            operation: args.operation,
            rawVariableValues: args.rawVariableValues,
            operationName: args.operation.name?.value,
            operationType: args.operation.operation,
        };
    }
    executeRootSelectionSetImpl(serially) {
        const externalAbortSignal = this.validatedExecutionArgs.externalAbortSignal;
        let removeExternalAbortListener;
        if (externalAbortSignal) {
            externalAbortSignal.throwIfAborted();
            const onExternalAbort = () => {
                this.abort(externalAbortSignal.reason);
            };
            removeExternalAbortListener = () => externalAbortSignal.removeEventListener('abort', onExternalAbort);
            externalAbortSignal.addEventListener('abort', onExternalAbort);
        }
        const maybeRemoveExternalAbortListener = () => {
            removeExternalAbortListener?.();
        };
        let result;
        try {
            const { schema, fragments, rootValue, operation, variableValues, hideSuggestions, } = this.validatedExecutionArgs;
            const { operation: operationType, selectionSet } = operation;
            const rootType = schema.getRootType(operationType);
            if (rootType == null) {
                throw new GraphQLError_ts_1.GraphQLError(`Schema is not configured to execute ${operationType} operation.`, { nodes: operation });
            }
            const { groupedFieldSet, newDeferUsages } = (0, collectFields_ts_1.collectFields)(schema, fragments, variableValues, rootType, selectionSet, hideSuggestions, undefined, undefined, this.sharedExecutionContext.suggestionBudget);
            result = this.executeCollectedRootFields(rootType, rootValue, groupedFieldSet, serially ?? operationType === ast_ts_1.OperationTypeNode.MUTATION, newDeferUsages);
            if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                const promise = result.then((data) => {
                    maybeRemoveExternalAbortListener();
                    return this.buildResponse(data);
                }, (error) => {
                    maybeRemoveExternalAbortListener();
                    this.addError((0, ensureGraphQLError_ts_1.ensureGraphQLError)(error), undefined);
                    return this.buildResponse(null);
                });
                this.sharedExecutionContext.asyncWorkTracker.add(promise);
                const { promise: cancellablePromise, abort: abortResultPromise } = (0, cancellablePromise_ts_1.withCancellation)(promise.then((resolved) => this.finish(resolved)));
                this.abortResultPromise = () => {
                    maybeRemoveExternalAbortListener();
                    abortResultPromise(this.createAbortedExecutionError(promise));
                };
                if (this.aborted) {
                    this.abortResultPromise();
                }
                return cancellablePromise;
            }
            maybeRemoveExternalAbortListener();
        }
        catch (error) {
            maybeRemoveExternalAbortListener();
            this.addError((0, ensureGraphQLError_ts_1.ensureGraphQLError)(error), undefined);
            return this.finish(this.buildResponse(null));
        }
        return this.finish(this.buildResponse(result));
    }
    abort(reason) {
        if (this.aborted) {
            return;
        }
        this.aborted = true;
        if (reason !== undefined) {
            this.abortReason = reason;
        }
        this.abortResultPromise?.();
        this.resolverAbortController?.abort(this.abortReason);
        this.closePendingLists();
    }
    finish(result) {
        if (this.aborted) {
            throw this.createAbortedExecutionError(result);
        }
        this.aborted = true;
        this.closePendingLists();
        return result;
    }
    createAbortedExecutionError(result) {
        return new AbortedGraphQLExecutionError_ts_1.AbortedGraphQLExecutionError(this.abortReason, result);
    }
    getFinishSharedExecution() {
        const resolverAbortController = this.resolverAbortController;
        const asyncWorkFinishedHook = this.validatedExecutionArgs.hooks?.asyncWorkFinished;
        if (asyncWorkFinishedHook === undefined) {
            return (reason) => resolverAbortController?.abort(reason);
        }
        const validatedExecutionArgs = this.validatedExecutionArgs;
        const sharedExecutionContext = this.sharedExecutionContext;
        return (reason) => {
            resolverAbortController?.abort(reason);
            (0, hooks_ts_1.runAsyncWorkFinishedHook)(validatedExecutionArgs, sharedExecutionContext, asyncWorkFinishedHook);
        };
    }
    buildResponse(data) {
        this.getFinishSharedExecution()();
        const errors = this.collectedErrors.errors;
        return errors.length ? { errors, data } : { data };
    }
    executeCollectedRootFields(rootType, rootValue, originalGroupedFieldSet, serially, _newDeferUsages) {
        return this.executeRootGroupedFieldSet(rootType, rootValue, originalGroupedFieldSet, serially, undefined);
    }
    executeRootGroupedFieldSet(rootType, rootValue, groupedFieldSet, serially, positionContext) {
        return serially
            ? this.executeFieldsSerially(rootType, rootValue, undefined, groupedFieldSet, positionContext)
            : this.executeFields(rootType, rootValue, undefined, groupedFieldSet, positionContext);
    }
    executeFieldsSerially(parentType, sourceValue, path, groupedFieldSet, positionContext) {
        const createResultMap = this.validatedExecutionArgs.createResultMap;
        let tracingChannel = (0, diagnostics_ts_1.shouldTrace)(diagnostics_ts_1.resolveChannel)
            ? diagnostics_ts_1.resolveChannel
            : undefined;
        return (0, promiseReduce_ts_1.promiseReduce)(groupedFieldSet, (results, [responseName, fieldDetailsList]) => {
            const fieldPath = (0, Path_ts_1.addPath)(path, responseName, parentType.name);
            if (this.aborted) {
                this.skipField(parentType, fieldDetailsList, fieldPath, results);
                return results;
            }
            const result = this.executeField(parentType, sourceValue, fieldDetailsList, fieldPath, positionContext, tracingChannel);
            if (result === undefined) {
                return results;
            }
            if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                return result.then((resolved) => {
                    results[responseName] = resolved;
                    tracingChannel = (0, diagnostics_ts_1.shouldTrace)(diagnostics_ts_1.resolveChannel)
                        ? diagnostics_ts_1.resolveChannel
                        : undefined;
                    return results;
                });
            }
            results[responseName] = result;
            return results;
        }, createResultMap ? createResultMap() : Object.create(null));
    }
    executeFields(parentType, sourceValue, path, groupedFieldSet, positionContext) {
        const createResultMap = this.validatedExecutionArgs.createResultMap;
        const results = createResultMap ? createResultMap() : Object.create(null);
        let promiseKeys;
        let promises;
        const tracingChannel = (0, diagnostics_ts_1.shouldTrace)(diagnostics_ts_1.resolveChannel)
            ? diagnostics_ts_1.resolveChannel
            : undefined;
        try {
            for (const [responseName, fieldDetailsList] of groupedFieldSet) {
                const fieldPath = (0, Path_ts_1.addPath)(path, responseName, parentType.name);
                if (this.aborted) {
                    this.skipField(parentType, fieldDetailsList, fieldPath, results);
                    continue;
                }
                const result = this.executeField(parentType, sourceValue, fieldDetailsList, fieldPath, positionContext, tracingChannel);
                if (result !== undefined) {
                    results[responseName] = result;
                    if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                        if (promiseKeys === undefined || promises === undefined) {
                            promiseKeys = [responseName];
                            promises = [result];
                        }
                        else {
                            promiseKeys.push(responseName);
                            promises.push(result);
                        }
                    }
                }
            }
        }
        catch (error) {
            if (promises !== undefined) {
                this.sharedExecutionContext.asyncWorkTracker.addValues(promises);
            }
            throw error;
        }
        if (promiseKeys === undefined || promises === undefined) {
            return results;
        }
        return this.promiseAll(promises).then((resolvedValues) => {
            for (let i = 0; i < promiseKeys.length; ++i) {
                results[promiseKeys[i]] = resolvedValues[i];
            }
            return results;
        });
    }
    skipField(parentType, fieldDetailsList, path, results) {
        const fieldDef = this.validatedExecutionArgs.schema.getField(parentType, fieldDetailsList[0].node.name.value);
        if (fieldDef) {
            const error = new Error('Aborted!');
            this.handleFieldError(error, fieldDef.type, fieldDetailsList, path);
            results[path.key] = null;
        }
    }
    executeField(parentType, source, fieldDetailsList, path, positionContext, tracingChannel) {
        const validatedExecutionArgs = this.validatedExecutionArgs;
        const { schema, contextValue, variableValues, hideSuggestions } = validatedExecutionArgs;
        const firstFieldDetails = fieldDetailsList[0];
        const firstNode = firstFieldDetails.node;
        const fieldName = firstNode.name.value;
        const fieldDef = schema.getField(parentType, fieldName);
        if (!fieldDef) {
            return;
        }
        const returnType = fieldDef.type;
        let resolveFn = fieldDef.resolve ?? validatedExecutionArgs.fieldResolver;
        if (tracingChannel !== undefined) {
            const originalResolveFn = resolveFn;
            resolveFn = (s, args, c, info) => (0, diagnostics_ts_1.traceMixed)(tracingChannel, this.buildResolveContext(args, info, fieldDef.resolve === undefined), () => originalResolveFn(s, args, c, info));
        }
        const info = (0, buildResolveInfo_ts_1.buildResolveInfo)(validatedExecutionArgs, fieldDef, toNodes(fieldDetailsList), parentType, path, this.getAbortSignal, this.getAsyncHelpers);
        try {
            const args = (0, values_ts_1.getArgumentValues)(fieldDef, firstNode, variableValues, firstFieldDetails.fragmentVariableValues, hideSuggestions, this.sharedExecutionContext.suggestionBudget);
            const result = resolveFn(source, args, contextValue, info);
            if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                return this.completePromisedValue(returnType, fieldDetailsList, info, path, result, positionContext);
            }
            const completed = this.completeValue(returnType, fieldDetailsList, info, path, result, positionContext);
            if ((0, isPromise_ts_1.isPromiseLike)(completed)) {
                return this.handleCompletionRejection(completed, returnType, fieldDetailsList, path);
            }
            return completed;
        }
        catch (rawError) {
            this.handleFieldError(rawError, returnType, fieldDetailsList, path);
            return null;
        }
    }
    buildResolveContext(args, info, isDefaultResolver) {
        let cachedFieldPath;
        return {
            fieldName: info.fieldName,
            alias: String(info.path.key),
            parentType: info.parentType.name,
            fieldType: String(info.returnType),
            args,
            isDefaultResolver,
            get fieldPath() {
                cachedFieldPath ??= (0, Path_ts_1.pathToArray)(info.path).join('.');
                return cachedFieldPath;
            },
        };
    }
    handleFieldError(rawError, returnType, fieldDetailsList, path) {
        const error = (0, locatedError_ts_1.locatedError)(rawError, toNodes(fieldDetailsList), (0, Path_ts_1.pathToArray)(path));
        if (this.validatedExecutionArgs.errorPropagation &&
            (0, definition_ts_1.isNonNullType)(returnType)) {
            throw error;
        }
        this.addError(error, path, returnType);
    }
    completeValue(returnType, fieldDetailsList, info, path, result, positionContext) {
        if (result instanceof Error) {
            throw result;
        }
        if ((0, definition_ts_1.isNonNullType)(returnType)) {
            const completed = this.completeValue(returnType.ofType, fieldDetailsList, info, path, result, positionContext);
            if (completed === null) {
                throw new Error(`Cannot return null for non-nullable field ${info.parentType}.${info.fieldName}.`);
            }
            return completed;
        }
        if (result == null) {
            return null;
        }
        if ((0, definition_ts_1.isListType)(returnType)) {
            return this.completeListValue(returnType, fieldDetailsList, info, path, result, positionContext);
        }
        if ((0, definition_ts_1.isLeafType)(returnType)) {
            return this.completeLeafValue(returnType, result);
        }
        if ((0, definition_ts_1.isAbstractType)(returnType)) {
            return this.completeAbstractValue(returnType, fieldDetailsList, info, path, result, positionContext);
        }
        if ((0, definition_ts_1.isObjectType)(returnType)) {
            return this.completeObjectValue(returnType, fieldDetailsList, info, path, result, positionContext);
        }
        (0, invariant_ts_1.invariant)(false, 'Cannot complete value of unexpected output type: ' + (0, inspect_ts_1.inspect)(returnType));
    }
    completePromisedValue(returnType, fieldDetailsList, info, path, result, positionContext) {
        return result.then((resolved) => {
            try {
                if (this.isPathAborted(path)) {
                    this.sharedExecutionContext.asyncWorkTracker.collectListValue(resolved, returnType);
                    throw new Error('Aborted!');
                }
                const completed = this.completeValue(returnType, fieldDetailsList, info, path, resolved, positionContext);
                if ((0, isPromise_ts_1.isPromiseLike)(completed)) {
                    return this.handleCompletionRejection(completed, returnType, fieldDetailsList, path);
                }
                return completed;
            }
            catch (rawError) {
                this.handleFieldError(rawError, returnType, fieldDetailsList, path);
                return null;
            }
        }, (rawError) => {
            this.handleFieldError(rawError, returnType, fieldDetailsList, path);
            return null;
        });
    }
    async collectAsyncIterableValue(returnType, fieldDetailsList, info, path, items, positionContext, list) {
        const tracker = this.sharedExecutionContext.asyncWorkTracker;
        const itemType = returnType.ofType;
        const streamUsage = this.getListStreamUsage(path, fieldDetailsList, items, returnType);
        const asyncIterator = items[Symbol.asyncIterator]();
        const completedResults = [];
        let containsPromise = false;
        let closed = false;
        const listClosers = (this.listClosers ??= new PendingWork_ts_1.PendingWork());
        listClosers.add(path, close);
        try {
            if (this.aborted) {
                close(new Error('Aborted!'));
            }
            let index = 0;
            while (!closed) {
                if (streamUsage?.initialCount === index && this.handleStream) {
                    this.handleStream(index, path, { handle: asyncIterator, isAsync: true }, streamUsage, info, itemType);
                    break;
                }
                const iteration = await asyncIterator.next();
                if (iteration.done) {
                    break;
                }
                const item = iteration.value;
                if (closed) {
                    tracker.collectListValue(item, itemType);
                    return;
                }
                const pending = this.completeMaybePromisedListItemValue(item, completedResults, itemType, fieldDetailsList, info, (0, Path_ts_1.addPath)(path, index, undefined), positionContext);
                if (pending) {
                    tracker.add(pending.then(undefined, close));
                    containsPromise = true;
                }
                index++;
            }
            if (listClosers.delete(path, close)) {
                list.resolve(containsPromise ? Promise.all(completedResults) : completedResults);
            }
        }
        catch (error) {
            close(error);
        }
        function close(error) {
            if (listClosers.delete(path, close)) {
                closed = true;
                list.reject(error);
                tracker.closeIterator(asyncIterator);
            }
        }
    }
    completeListValue(returnType, fieldDetailsList, info, path, result, positionContext) {
        if ((0, isAsyncIterable_ts_1.isAsyncIterable)(result)) {
            const list = (0, promiseWithResolvers_ts_1.promiseWithResolvers)();
            const collecting = this.collectAsyncIterableValue(returnType, fieldDetailsList, info, path, result, positionContext, list);
            this.sharedExecutionContext.asyncWorkTracker.add(collecting.catch(list.reject));
            return list.promise;
        }
        if (!(0, isIterableObject_ts_1.isIterableObject)(result)) {
            throw new GraphQLError_ts_1.GraphQLError(`Expected Iterable, but did not find one for field "${info.parentType}.${info.fieldName}".`);
        }
        return this.completeIterableValue(returnType, fieldDetailsList, info, path, result, positionContext);
    }
    getListStreamUsage(path, fieldDetailsList, result, returnType) {
        try {
            return typeof path.key === 'number'
                ? undefined
                : (0, getStreamUsage_ts_1.getStreamUsage)(this.validatedExecutionArgs, fieldDetailsList);
        }
        catch (error) {
            this.sharedExecutionContext.asyncWorkTracker.collectListValue(result, returnType);
            throw error;
        }
    }
    completeIterableValue(returnType, fieldDetailsList, info, path, items, positionContext) {
        const itemType = returnType.ofType;
        const streamUsage = this.getListStreamUsage(path, fieldDetailsList, items, returnType);
        let containsPromise = false;
        const completedResults = [];
        let index = 0;
        const iterator = items[Symbol.iterator]();
        let reading = false;
        try {
            while (true) {
                if (this.aborted) {
                    throw new Error('Aborted!');
                }
                if (streamUsage?.initialCount === index && this.handleStream) {
                    this.handleStream(index, path, { handle: iterator }, streamUsage, info, itemType);
                    break;
                }
                reading = true;
                const iteration = iterator.next();
                if (iteration.done) {
                    break;
                }
                const item = iteration.value;
                reading = false;
                if (this.aborted) {
                    this.sharedExecutionContext.asyncWorkTracker.collectListValue(item, itemType);
                    continue;
                }
                const itemPath = (0, Path_ts_1.addPath)(path, index, undefined);
                if (this.completeMaybePromisedListItemValue(item, completedResults, itemType, fieldDetailsList, info, itemPath, positionContext)) {
                    containsPromise = true;
                }
                index++;
            }
        }
        catch (error) {
            const asyncWorkTracker = this.sharedExecutionContext.asyncWorkTracker;
            if (containsPromise) {
                asyncWorkTracker.addValues(completedResults);
            }
            if (reading) {
                asyncWorkTracker.closeIterator(iterator);
            }
            else {
                asyncWorkTracker.collectIteratorPromises(iterator, itemType);
            }
            throw error;
        }
        return containsPromise
            ? this.promiseAll(completedResults)
            : completedResults;
    }
    completeMaybePromisedListItemValue(rawItem, completedResults, itemType, fieldDetailsList, info, itemPath, positionContext) {
        const item = this.observeListItem(rawItem, itemType, itemPath, info);
        if ((0, isPromise_ts_1.isPromiseLike)(item)) {
            const pending = this.completePromisedValue(itemType, fieldDetailsList, info, itemPath, item, positionContext);
            completedResults.push(pending);
            return pending;
        }
        try {
            const completedItem = this.completeValue(itemType, fieldDetailsList, info, itemPath, item, positionContext);
            if ((0, isPromise_ts_1.isPromiseLike)(completedItem)) {
                const pending = this.handleCompletionRejection(completedItem, itemType, fieldDetailsList, itemPath);
                completedResults.push(pending);
                return pending;
            }
            completedResults.push(completedItem);
        }
        catch (rawError) {
            this.handleFieldError(rawError, itemType, fieldDetailsList, itemPath);
            completedResults.push(null);
        }
    }
    observeListItem(value, type, path, info) {
        try {
            const hook = this.validatedExecutionArgs.hooks?.beforeCompleteListItem;
            if (hook === undefined) {
                return value;
            }
            const result = hook(path, info);
            if (result !== undefined && (0, isPromise_ts_1.isPromiseLike)(result)) {
                this.sharedExecutionContext.asyncWorkTracker.add(result);
                throw new TypeError('beforeCompleteListItem must complete synchronously.');
            }
            this.validatedExecutionArgs.externalAbortSignal?.throwIfAborted();
            return value;
        }
        catch (error) {
            this.sharedExecutionContext.asyncWorkTracker.collectListValue(value, type);
            return (0, toError_ts_1.toError)(error);
        }
    }
    handleCompletionRejection(completed, returnType, fieldDetailsList, path) {
        return completed.then(undefined, (rawError) => {
            this.handleFieldError(rawError, returnType, fieldDetailsList, path);
            return null;
        });
    }
    completeLeafValue(returnType, result) {
        const coerced = returnType.coerceOutputValue(result);
        if (coerced == null) {
            throw new Error(`Expected \`${(0, inspect_ts_1.inspect)(returnType)}.coerceOutputValue(${(0, inspect_ts_1.inspect)(result)})\` to ` +
                `return non-nullable value, returned: ${(0, inspect_ts_1.inspect)(coerced)}`);
        }
        return coerced;
    }
    completeAbstractValue(returnType, fieldDetailsList, info, path, result, positionContext) {
        const validatedExecutionArgs = this.validatedExecutionArgs;
        const { schema, contextValue } = validatedExecutionArgs;
        const resolveTypeFn = returnType.resolveType ?? validatedExecutionArgs.typeResolver;
        const runtimeType = resolveTypeFn(result, contextValue, info, returnType);
        if ((0, isPromise_ts_1.isPromiseLike)(runtimeType)) {
            return runtimeType.then((resolvedRuntimeType) => {
                if (this.isPathAborted(path)) {
                    throw new Error('Aborted!');
                }
                return this.completeObjectValue(this.ensureValidRuntimeType(resolvedRuntimeType, schema, returnType, fieldDetailsList, info, result), fieldDetailsList, info, path, result, positionContext);
            });
        }
        return this.completeObjectValue(this.ensureValidRuntimeType(runtimeType, schema, returnType, fieldDetailsList, info, result), fieldDetailsList, info, path, result, positionContext);
    }
    ensureValidRuntimeType(runtimeTypeName, schema, returnType, fieldDetailsList, info, result) {
        if (runtimeTypeName == null) {
            throw new GraphQLError_ts_1.GraphQLError(`Abstract type "${returnType}" must resolve to an Object type at runtime for field "${info.parentType}.${info.fieldName}". Either the "${returnType}" type should provide a "resolveType" function or each possible type should provide an "isTypeOf" function.`, { nodes: toNodes(fieldDetailsList) });
        }
        if (typeof runtimeTypeName !== 'string') {
            throw new GraphQLError_ts_1.GraphQLError(`Abstract type "${returnType}" must resolve to an Object type at runtime for field "${info.parentType}.${info.fieldName}" with ` +
                `value ${(0, inspect_ts_1.inspect)(result)}, received "${(0, inspect_ts_1.inspect)(runtimeTypeName)}", which is not a valid Object type name.`);
        }
        const runtimeType = schema.getType(runtimeTypeName);
        if (runtimeType == null) {
            throw new GraphQLError_ts_1.GraphQLError(`Abstract type "${returnType}" was resolved to a type "${runtimeTypeName}" that does not exist inside the schema.`, { nodes: toNodes(fieldDetailsList) });
        }
        if (!(0, definition_ts_1.isObjectType)(runtimeType)) {
            throw new GraphQLError_ts_1.GraphQLError(`Abstract type "${returnType}" was resolved to a non-object type "${runtimeTypeName}".`, { nodes: toNodes(fieldDetailsList) });
        }
        if (!schema.isSubType(returnType, runtimeType)) {
            throw new GraphQLError_ts_1.GraphQLError(`Runtime Object type "${runtimeType}" is not a possible type for "${returnType}".`, { nodes: toNodes(fieldDetailsList) });
        }
        return runtimeType;
    }
    completeObjectValue(returnType, fieldDetailsList, info, path, result, positionContext) {
        if (returnType.isTypeOf) {
            const isTypeOf = returnType.isTypeOf(result, this.validatedExecutionArgs.contextValue, info);
            if ((0, isPromise_ts_1.isPromiseLike)(isTypeOf)) {
                return isTypeOf.then((resolvedIsTypeOf) => {
                    if (this.isPathAborted(path)) {
                        throw new Error('Aborted!');
                    }
                    if (!resolvedIsTypeOf) {
                        throw this.invalidReturnTypeError(returnType, result, fieldDetailsList);
                    }
                    return this.collectAndExecuteSubfields(returnType, fieldDetailsList, path, result, positionContext);
                });
            }
            if (!isTypeOf) {
                throw this.invalidReturnTypeError(returnType, result, fieldDetailsList);
            }
        }
        return this.collectAndExecuteSubfields(returnType, fieldDetailsList, path, result, positionContext);
    }
    invalidReturnTypeError(returnType, result, fieldDetailsList) {
        return new GraphQLError_ts_1.GraphQLError(`Expected value of type "${returnType}" but got: ${(0, inspect_ts_1.inspect)(result)}.`, { nodes: toNodes(fieldDetailsList) });
    }
    collectAndExecuteSubfields(returnType, fieldDetailsList, path, result, positionContext) {
        const { groupedFieldSet, newDeferUsages } = this.sharedExecutionContext.collectSubfields(this.validatedExecutionArgs, returnType, fieldDetailsList);
        return this.executeCollectedSubfields(returnType, result, path, groupedFieldSet, newDeferUsages, fieldDetailsList, positionContext);
    }
    executeCollectedSubfields(parentType, sourceValue, path, originalGroupedFieldSet, _newDeferUsages, _fieldDetailsList, _positionContext) {
        return this.executeFields(parentType, sourceValue, path, originalGroupedFieldSet, undefined);
    }
    addError(error, path, returnType) {
        this.collectedErrors.add(error, path);
        if (!(0, definition_ts_1.isLeafType)((0, definition_ts_1.getNullableType)(returnType))) {
            this.cancelWorkAt(path, error);
        }
    }
    cancelWorkAt(path, error) {
        this.listClosers?.forEachAt(path, (close) => close(error));
    }
    isPathAborted(path) {
        return this.aborted || this.collectedErrors.hasNulledPosition(path);
    }
    closePendingLists() {
        this.listClosers?.forEachAt(undefined, (close) => close(new Error('Aborted!')));
    }
}
exports.Executor = Executor;
function toNodes(fieldDetailsList) {
    return fieldDetailsList.map((fieldDetails) => fieldDetails.node);
}
//# sourceMappingURL=Executor.js.map