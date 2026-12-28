/** @category Execution */

import { inspect } from '../jsutils/inspect.ts';
import { invariant } from '../jsutils/invariant.ts';
import { isAsyncIterable } from '../jsutils/isAsyncIterable.ts';
import { isIterableObject } from '../jsutils/isIterableObject.ts';
import { isPromiseLike } from '../jsutils/isPromise.ts';
import type { ObjMap } from '../jsutils/ObjMap.ts';
import type { Path } from '../jsutils/Path.ts';
import { addPath, pathToArray } from '../jsutils/Path.ts';
import type { PromiseOrValue } from '../jsutils/PromiseOrValue.ts';
import { promiseReduce } from '../jsutils/promiseReduce.ts';
import type { PromiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';
import { promiseWithResolvers } from '../jsutils/promiseWithResolvers.ts';
import { toError } from '../jsutils/toError.ts';

import { ensureGraphQLError } from '../error/ensureGraphQLError.ts';
import type { GraphQLFormattedError } from '../error/GraphQLError.ts';
import { GraphQLError } from '../error/GraphQLError.ts';
import { locatedError } from '../error/locatedError.ts';

import type { FieldNode } from '../language/ast.ts';
import { OperationTypeNode } from '../language/ast.ts';

import type {
  GraphQLAbstractType,
  GraphQLLeafType,
  GraphQLList,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLResolveInfo,
  GraphQLResolveInfoHelpers,
} from '../type/definition.ts';
import {
  getNullableType,
  isAbstractType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
} from '../type/definition.ts';
import type { GraphQLSchema } from '../type/schema.ts';

import type {
  GraphQLExecuteRootSelectionSetContext,
  GraphQLResolveContext,
  MinimalTracingChannel,
} from '../diagnostics.ts';
import {
  executeRootSelectionSetChannel,
  resolveChannel,
  shouldTrace,
  traceMixed,
} from '../diagnostics.ts';

import { AbortedGraphQLExecutionError } from './AbortedGraphQLExecutionError.ts';
import { buildResolveInfo } from './buildResolveInfo.ts';
import { withCancellation } from './cancellablePromise.ts';
import type {
  DeferUsage,
  FieldDetailsList,
  GroupedFieldSet,
  SubfieldCollector,
} from './collectFields.ts';
import { collectFields, createSubfieldCollector } from './collectFields.ts';
import type { SharedExecutionContext } from './createSharedExecutionContext.ts';
import { createSharedExecutionContext } from './createSharedExecutionContext.ts';
import type { ValidatedExecutionArgs } from './ExecutionArgs.ts';
import type { StreamUsage } from './getStreamUsage.ts';
import { getStreamUsage } from './getStreamUsage.ts';
import { runAsyncWorkFinishedHook } from './hooks.ts';
import type { ListIterator } from './ListIterator.ts';
import { PendingWork } from './PendingWork.ts';
import { ResolverAbortController } from './ResolverAbortController.ts';
import { getArgumentValues } from './values.ts';

/* eslint-disable max-params */
// This file contains a lot of such errors but we plan to refactor it anyway
// so just disable it for entire file.

/**
 * Terminology
 *
 * "Definitions" are the generic name for top-level statements in the document.
 * Examples of this include:
 * 1) Operations (such as a query)
 * 2) Fragments
 *
 * "Operations" are a generic name for requests in the document.
 * Examples of this include:
 * 1) query,
 * 2) mutation
 *
 * "Selections" are the definitions that can appear legally and at
 * single level of the query. These include:
 * 1) field references e.g `a`
 * 2) fragment "spreads" e.g. `...c`
 * 3) inline fragment "spreads" e.g. `...on Type { a }`
 *
 * @internal
 */

/**
 * A memoized collection of relevant subfields with regard to the return
 * type. Memoizing ensures the subfields are not repeatedly calculated, which
 * saves overhead when resolving lists of values.
 *
 * @deprecated Use createSubfieldCollector() to create a cache per execution.
 * @internal
 */
export const collectSubfields: SubfieldCollector = createSubfieldCollector();

/** @internal */
export { getStreamUsage };

class CollectedErrors {
  private _errorPositions?: Set<Path | undefined>;
  private _lastLiveParent: Path | undefined;
  private _errors: Array<GraphQLError> = [];

  get errors(): ReadonlyArray<GraphQLError> {
    return this._errors;
  }

  add(error: GraphQLError, path: Path | undefined): void {
    // Do not modify errors list if the execution position for this error or
    // any of its ancestors has already been nulled via error propagation.
    // This check should be unnecessary for implementations able to implement
    // actual cancellation.
    if (this.hasNulledPosition(path)) {
      return;
    }
    (this._errorPositions ??= new Set()).add(path);
    this._errors.push(error);
  }

  hasNulledPosition(startPath: Path | undefined): boolean {
    if (!this._errorPositions) {
      return false;
    }
    let path = startPath;
    while (!this._errorPositions.has(path)) {
      // Sibling fields and list items share the same ancestors.
      if (path === this._lastLiveParent || path === undefined) {
        this._lastLiveParent = startPath?.prev;
        return false;
      }
      path = path.prev;
    }
    return true;
  }
}

/**
 * Represents the response produced by executing a GraphQL operation.
 * @typeParam TData - Shape of the execution data payload.
 * @typeParam TExtensions - Shape of the extensions payload.
 */
export interface ExecutionResult<
  TData = ObjMap<unknown>,
  TExtensions = ObjMap<unknown>,
> {
  /** Errors raised while parsing, validating, or executing the operation. */
  errors?: ReadonlyArray<GraphQLError>;
  /** Data returned by execution, or null when execution could not produce data. */
  data?: TData | null;
  /** Additional non-standard metadata included in the execution result. */
  extensions?: TExtensions;
}

/**
 * A JSON-serializable GraphQL execution result.
 * @typeParam TData - Shape of the formatted data payload.
 * @typeParam TExtensions - Shape of the formatted extensions payload.
 */
export interface FormattedExecutionResult<
  TData = ObjMap<unknown>,
  TExtensions = ObjMap<unknown>,
> {
  /** Errors raised while parsing, validating, or executing the operation. */
  errors?: ReadonlyArray<GraphQLFormattedError>;
  /** Data returned by execution, or null when execution could not produce data. */
  data?: TData | null;
  /** Additional non-standard metadata included in the formatted result. */
  extensions?: TExtensions;
}

const defaultAbortReason = new Error('This operation was aborted');

/** @internal */
export class Executor<
  TPositionContext = undefined, // No position context by default
  TAlternativeInitialResponse = ExecutionResult, // No alternative by default
> {
  validatedExecutionArgs: ValidatedExecutionArgs;
  aborted: boolean;
  abortReason: unknown;
  sharedExecutionContext: SharedExecutionContext;
  collectedErrors: CollectedErrors;
  abortResultPromise: (() => void) | undefined;
  resolverAbortController: ResolverAbortController | undefined;
  getAbortSignal: () => AbortSignal | undefined;
  getAsyncHelpers: () => GraphQLResolveInfoHelpers;
  promiseAll: <T>(
    values: ReadonlyArray<PromiseOrValue<T>>,
  ) => Promise<Array<T>>;
  listClosers?: PendingWork<(error: unknown) => void>;

  constructor(
    validatedExecutionArgs: ValidatedExecutionArgs,
    sharedExecutionContext?: SharedExecutionContext,
  ) {
    this.validatedExecutionArgs = validatedExecutionArgs;
    this.aborted = false;
    this.abortReason = defaultAbortReason;
    this.collectedErrors = new CollectedErrors();

    if (sharedExecutionContext === undefined) {
      this.resolverAbortController = new ResolverAbortController();
      this.sharedExecutionContext = createSharedExecutionContext(
        this.resolverAbortController.getAbortSignal,
      );
    } else {
      this.sharedExecutionContext = sharedExecutionContext;
    }
    const { getAbortSignal, getAsyncHelpers, promiseAll } =
      this.sharedExecutionContext;
    this.getAbortSignal = getAbortSignal;
    this.getAsyncHelpers = getAsyncHelpers;
    this.promiseAll = promiseAll;
  }

  executeRootSelectionSet(
    serially?: boolean,
  ): PromiseOrValue<ExecutionResult | TAlternativeInitialResponse> {
    if (!shouldTrace(executeRootSelectionSetChannel)) {
      return this.executeRootSelectionSetImpl(serially);
    }
    return traceMixed(
      executeRootSelectionSetChannel,
      this.buildExecuteContextFromValidatedArgs(this.validatedExecutionArgs),
      () => this.executeRootSelectionSetImpl(serially),
    );
  }

  /**
   * Build a root-selection-set tracing context from validated execution
   * arguments. The operation has already been selected during argument
   * validation.
   * @internal
   */
  buildExecuteContextFromValidatedArgs(
    args: ValidatedExecutionArgs,
  ): GraphQLExecuteRootSelectionSetContext {
    return {
      schema: args.schema,
      document: args.document,
      operation: args.operation,
      rawVariableValues: args.rawVariableValues,
      operationName: args.operation.name?.value,
      operationType: args.operation.operation,
    };
  }

  executeRootSelectionSetImpl(
    serially?: boolean,
  ): PromiseOrValue<ExecutionResult | TAlternativeInitialResponse> {
    const externalAbortSignal = this.validatedExecutionArgs.externalAbortSignal;
    let removeExternalAbortListener: (() => void) | undefined;
    if (externalAbortSignal) {
      externalAbortSignal.throwIfAborted();
      const onExternalAbort = () => {
        this.abort(externalAbortSignal.reason);
      };
      removeExternalAbortListener = () =>
        externalAbortSignal.removeEventListener('abort', onExternalAbort);
      externalAbortSignal.addEventListener('abort', onExternalAbort);
    }

    const maybeRemoveExternalAbortListener = () => {
      removeExternalAbortListener?.();
    };

    let result: PromiseOrValue<ObjMap<unknown>>;
    try {
      const {
        schema,
        fragments,
        rootValue,
        operation,
        variableValues,
        hideSuggestions,
      } = this.validatedExecutionArgs;

      const { operation: operationType, selectionSet } = operation;

      const rootType = schema.getRootType(operationType);
      if (rootType == null) {
        throw new GraphQLError(
          `Schema is not configured to execute ${operationType} operation.`,
          { nodes: operation },
        );
      }

      const { groupedFieldSet, newDeferUsages } = collectFields(
        schema,
        fragments,
        variableValues,
        rootType,
        selectionSet,
        hideSuggestions,
        undefined,
        undefined,
        this.sharedExecutionContext.suggestionBudget,
      );

      result = this.executeCollectedRootFields(
        rootType,
        rootValue,
        groupedFieldSet,
        serially ?? operationType === OperationTypeNode.MUTATION,
        newDeferUsages,
      );

      if (isPromiseLike(result)) {
        const promise = result.then(
          (data) => {
            maybeRemoveExternalAbortListener();
            return this.buildResponse(data);
          },
          (error: unknown) => {
            maybeRemoveExternalAbortListener();
            this.addError(ensureGraphQLError(error), undefined);
            return this.buildResponse(null);
          },
        );
        this.sharedExecutionContext.asyncWorkTracker.add(promise);
        const { promise: cancellablePromise, abort: abortResultPromise } =
          withCancellation(promise.then((resolved) => this.finish(resolved)));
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
    } catch (error) {
      maybeRemoveExternalAbortListener();
      this.addError(ensureGraphQLError(error), undefined);
      return this.finish(this.buildResponse(null));
    }
    return this.finish(this.buildResponse(result));
  }

  abort(reason?: unknown): void {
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

  finish<T>(result: T): T {
    if (this.aborted) {
      throw this.createAbortedExecutionError(result);
    }
    this.aborted = true;
    this.closePendingLists();
    return result;
  }

  createAbortedExecutionError<T>(
    result: PromiseOrValue<T>,
  ): AbortedGraphQLExecutionError<T> {
    return new AbortedGraphQLExecutionError(this.abortReason, result);
  }

  getFinishSharedExecution(): (reason?: unknown) => void {
    const resolverAbortController = this.resolverAbortController;
    const asyncWorkFinishedHook =
      this.validatedExecutionArgs.hooks?.asyncWorkFinished;
    if (asyncWorkFinishedHook === undefined) {
      return (reason) => resolverAbortController?.abort(reason);
    }

    const validatedExecutionArgs = this.validatedExecutionArgs;
    const sharedExecutionContext = this.sharedExecutionContext;
    return (reason) => {
      resolverAbortController?.abort(reason);
      runAsyncWorkFinishedHook(
        validatedExecutionArgs,
        sharedExecutionContext,
        asyncWorkFinishedHook,
      );
    };
  }

  /**
   * Given a completed execution context and data, build the `{ errors, data }`
   * response defined by the "Response" section of the GraphQL specification.
   *
   * @internal
   */
  buildResponse(
    data: ObjMap<unknown> | null,
  ): ExecutionResult | TAlternativeInitialResponse {
    this.getFinishSharedExecution()();
    const errors = this.collectedErrors.errors;
    return errors.length ? { errors, data } : { data };
  }

  executeCollectedRootFields(
    rootType: GraphQLObjectType,
    rootValue: unknown,
    originalGroupedFieldSet: GroupedFieldSet,
    serially: boolean,
    _newDeferUsages: ReadonlyArray<DeferUsage>,
  ): PromiseOrValue<ObjMap<unknown>> {
    return this.executeRootGroupedFieldSet(
      rootType,
      rootValue,
      originalGroupedFieldSet,
      serially,
      undefined,
    );
  }

  executeRootGroupedFieldSet(
    rootType: GraphQLObjectType,
    rootValue: unknown,
    groupedFieldSet: GroupedFieldSet,
    serially: boolean,
    positionContext?: TPositionContext,
  ): PromiseOrValue<ObjMap<unknown>> {
    return serially
      ? this.executeFieldsSerially(
          rootType,
          rootValue,
          undefined,
          groupedFieldSet,
          positionContext,
        )
      : this.executeFields(
          rootType,
          rootValue,
          undefined,
          groupedFieldSet,
          positionContext,
        );
  }

  /**
   * Implements the "Executing selection sets" section of the spec
   * for fields that must be executed serially.
   *
   * @internal
   */
  executeFieldsSerially(
    parentType: GraphQLObjectType,
    sourceValue: unknown,
    path: Path | undefined,
    groupedFieldSet: GroupedFieldSet,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    const createResultMap = this.validatedExecutionArgs.createResultMap;
    let tracingChannel = shouldTrace(resolveChannel)
      ? resolveChannel
      : undefined;

    return promiseReduce(
      groupedFieldSet,
      (results, [responseName, fieldDetailsList]) => {
        const fieldPath = addPath(path, responseName, parentType.name);
        if (this.aborted) {
          this.skipField(parentType, fieldDetailsList, fieldPath, results);
          return results;
        }
        const result = this.executeField(
          parentType,
          sourceValue,
          fieldDetailsList,
          fieldPath,
          positionContext,
          tracingChannel,
        );
        if (result === undefined) {
          return results;
        }
        if (isPromiseLike(result)) {
          return result.then((resolved) => {
            results[responseName] = resolved;
            tracingChannel = shouldTrace(resolveChannel)
              ? resolveChannel
              : undefined;
            return results;
          });
        }
        results[responseName] = result;
        return results;
      },
      createResultMap ? createResultMap() : Object.create(null),
    );
  }

  /**
   * Implements the "Executing selection sets" section of the spec
   * for fields that may be executed in parallel.
   *
   * @internal
   */
  executeFields(
    parentType: GraphQLObjectType,
    sourceValue: unknown,
    path: Path | undefined,
    groupedFieldSet: GroupedFieldSet,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    const createResultMap = this.validatedExecutionArgs.createResultMap;
    const results = createResultMap ? createResultMap() : Object.create(null);
    let promiseKeys: Array<string> | undefined;
    let promises: Array<PromiseLike<unknown>> | undefined;
    const tracingChannel = shouldTrace(resolveChannel)
      ? resolveChannel
      : undefined;

    try {
      for (const [responseName, fieldDetailsList] of groupedFieldSet) {
        const fieldPath = addPath(path, responseName, parentType.name);
        if (this.aborted) {
          this.skipField(parentType, fieldDetailsList, fieldPath, results);
          continue;
        }
        const result = this.executeField(
          parentType,
          sourceValue,
          fieldDetailsList,
          fieldPath,
          positionContext,
          tracingChannel,
        );

        if (result !== undefined) {
          results[responseName] = result;
          if (isPromiseLike(result)) {
            // Both arrays are initialized together. Checking both lets
            // TypeScript narrow their types without a `!` assertion.
            if (promiseKeys === undefined || promises === undefined) {
              promiseKeys = [responseName];
              promises = [result];
            } else {
              promiseKeys.push(responseName);
              promises.push(result);
            }
          }
        }
      }
    } catch (error) {
      if (promises !== undefined) {
        this.sharedExecutionContext.asyncWorkTracker.addValues(promises);
      }
      throw error;
    }

    // If there are no promises, we can just return the object
    if (promiseKeys === undefined || promises === undefined) {
      return results;
    }

    // Otherwise, results is a map from field name to the result of resolving that
    // field, which is possibly a promise. Return a promise that will return this
    // same map, but with any promises replaced with the values they resolved to.
    return this.promiseAll(promises).then((resolvedValues) => {
      for (let i = 0; i < promiseKeys.length; ++i) {
        results[promiseKeys[i]] = resolvedValues[i];
      }
      return results;
    });
  }

  skipField(
    parentType: GraphQLObjectType,
    fieldDetailsList: FieldDetailsList,
    path: Path,
    results: ObjMap<unknown>,
  ): void {
    const fieldDef = this.validatedExecutionArgs.schema.getField(
      parentType,
      fieldDetailsList[0].node.name.value,
    );
    if (fieldDef) {
      const error = new Error('Aborted!');
      this.handleFieldError(error, fieldDef.type, fieldDetailsList, path);
      results[path.key] = null;
    }
  }

  /**
   * Implements the "Executing fields" section of the spec
   * In particular, this function figures out the value that the field returns by
   * calling its resolve function, then calls completeValue to complete promises,
   * coercing scalars, or execute the sub-selection-set for objects.
   *
   * @internal
   */
  executeField(
    parentType: GraphQLObjectType,
    source: unknown,
    fieldDetailsList: FieldDetailsList,
    path: Path,
    positionContext: TPositionContext | undefined,
    tracingChannel: MinimalTracingChannel<GraphQLResolveContext> | undefined,
  ): PromiseOrValue<unknown> {
    const validatedExecutionArgs = this.validatedExecutionArgs;
    const { schema, contextValue, variableValues, hideSuggestions } =
      validatedExecutionArgs;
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
      resolveFn = (s, args, c, info) =>
        traceMixed(
          tracingChannel,
          this.buildResolveContext(args, info, fieldDef.resolve === undefined),
          () => originalResolveFn(s, args, c, info),
        );
    }

    const info = buildResolveInfo(
      validatedExecutionArgs,
      fieldDef,
      toNodes(fieldDetailsList),
      parentType,
      path,
      this.getAbortSignal,
      this.getAsyncHelpers,
    );

    // Get the resolve function, regardless of if its result is normal or abrupt (error).
    try {
      // TODO: Document that resolvers should treat arguments and all nested
      // values, including custom scalar values, as read-only because field
      // argument coercion may be memoized in the future.
      const args = getArgumentValues(
        fieldDef,
        firstNode,
        variableValues,
        firstFieldDetails.fragmentVariableValues,
        hideSuggestions,
        this.sharedExecutionContext.suggestionBudget,
      );

      // The resolve function's optional third argument is a context value that
      // is provided to every resolve function within an execution. It is commonly
      // used to represent an authenticated user, or request-specific caches.
      const result = resolveFn(source, args, contextValue, info);

      if (isPromiseLike(result)) {
        return this.completePromisedValue(
          returnType,
          fieldDetailsList,
          info,
          path,
          result,
          positionContext,
        );
      }

      const completed = this.completeValue(
        returnType,
        fieldDetailsList,
        info,
        path,
        result,
        positionContext,
      );

      if (isPromiseLike(completed)) {
        return this.handleCompletionRejection(
          completed,
          returnType,
          fieldDetailsList,
          path,
        );
      }
      return completed;
    } catch (rawError) {
      this.handleFieldError(rawError, returnType, fieldDetailsList, path);
      return null;
    }
  }

  /**
   * Build a graphql:resolve channel context for a single field invocation.
   *
   * `fieldPath` is exposed as a lazy getter because serializing the response
   * path is O(depth) and APMs that depth-filter or skip default resolvers
   * often never read it. `args` is passed through by reference.
   * @internal
   */
  buildResolveContext(
    args: ObjMap<unknown>,
    info: GraphQLResolveInfo,
    isDefaultResolver: boolean,
  ): GraphQLResolveContext {
    let cachedFieldPath: string | undefined;
    return {
      fieldName: info.fieldName,
      alias: String(info.path.key),
      parentType: info.parentType.name,
      fieldType: String(info.returnType),
      args,
      isDefaultResolver,
      get fieldPath() {
        cachedFieldPath ??= pathToArray(info.path).join('.');
        return cachedFieldPath;
      },
    };
  }

  handleFieldError(
    rawError: unknown,
    returnType: GraphQLOutputType,
    fieldDetailsList: FieldDetailsList,
    path: Path,
  ): void {
    const error = locatedError(
      rawError,
      toNodes(fieldDetailsList),
      pathToArray(path),
    );

    // If the field type is non-nullable, then it is resolved without any
    // protection from errors, however it still properly locates the error.
    if (
      this.validatedExecutionArgs.errorPropagation &&
      isNonNullType(returnType)
    ) {
      throw error;
    }

    // Otherwise, error protection is applied, logging the error and resolving
    // a null value for this field if one is encountered.
    this.addError(error, path, returnType);
  }

  /**
   * Implements the instructions for completeValue as defined in the
   * "Value Completion" section of the spec.
   *
   * If the field type is Non-Null, then this recursively completes the value
   * for the inner type. It throws a field error if that completion returns null,
   * as per the "Nullability" section of the spec.
   *
   * If the field type is a List, then this recursively completes the value
   * for the inner type on each item in the list.
   *
   * If the field type is a Scalar or Enum, ensures the completed value is a legal
   * value of the type by calling the `coerceOutputValue` method of GraphQL type
   * definition.
   *
   * If the field is an abstract type, determine the runtime type of the value
   * and then complete based on that type
   *
   * Otherwise, the field type expects a sub-selection set, and will complete the
   * value by executing all sub-selections.
   *
   * @internal
   */
  completeValue(
    returnType: GraphQLOutputType,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    result: unknown,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<unknown> {
    // If result is an Error, throw a located error.
    if (result instanceof Error) {
      throw result;
    }

    // If field type is NonNull, complete for inner type, and throw field error
    // if result is null.
    if (isNonNullType(returnType)) {
      const completed = this.completeValue(
        returnType.ofType,
        fieldDetailsList,
        info,
        path,
        result,
        positionContext,
      );
      if (completed === null) {
        throw new Error(
          `Cannot return null for non-nullable field ${info.parentType}.${info.fieldName}.`,
        );
      }
      return completed;
    }

    // If result value is null or undefined then return null.
    if (result == null) {
      return null;
    }

    // If field type is List, complete each item in the list with the inner type
    if (isListType(returnType)) {
      return this.completeListValue(
        returnType,
        fieldDetailsList,
        info,
        path,
        result,
        positionContext,
      );
    }

    // If field type is a leaf type, Scalar or Enum, coerce to a valid value,
    // returning null if coercion is not possible.
    if (isLeafType(returnType)) {
      return this.completeLeafValue(returnType, result);
    }

    // If field type is an abstract type, Interface or Union, determine the
    // runtime Object type and complete for that type.
    if (isAbstractType(returnType)) {
      return this.completeAbstractValue(
        returnType,
        fieldDetailsList,
        info,
        path,
        result,
        positionContext,
      );
    }

    // If field type is Object, execute and complete all sub-selections.
    if (isObjectType(returnType)) {
      return this.completeObjectValue(
        returnType,
        fieldDetailsList,
        info,
        path,
        result,
        positionContext,
      );
      /* node:coverage ignore next 7 */
    }
    // Not reachable, all possible output types have been considered.
    invariant(
      false,
      'Cannot complete value of unexpected output type: ' + inspect(returnType),
    );
  }

  completePromisedValue(
    returnType: GraphQLOutputType,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    result: PromiseLike<unknown>,
    positionContext: TPositionContext | undefined,
  ): PromiseLike<unknown> {
    // We rely on Promises/A+ chaining. Since `then` returns a promise,
    // we can chain directly without wrapping in Promise.resolve.
    return result.then(
      (resolved) => {
        try {
          if (this.isPathAborted(path)) {
            this.sharedExecutionContext.asyncWorkTracker.collectListValue(
              resolved,
              returnType,
            );
            throw new Error('Aborted!');
          }
          const completed = this.completeValue(
            returnType,
            fieldDetailsList,
            info,
            path,
            resolved,
            positionContext,
          );
          if (isPromiseLike(completed)) {
            return this.handleCompletionRejection(
              completed,
              returnType,
              fieldDetailsList,
              path,
            );
          }
          return completed;
        } catch (rawError) {
          this.handleFieldError(rawError, returnType, fieldDetailsList, path);
          return null;
        }
      },
      (rawError: unknown) => {
        this.handleFieldError(rawError, returnType, fieldDetailsList, path);
        return null;
      },
    );
  }

  /** @internal */
  async collectAsyncIterableValue(
    returnType: GraphQLList<GraphQLOutputType>,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    items: AsyncIterable<unknown>,
    positionContext: TPositionContext | undefined,
    list: PromiseWithResolvers<ReadonlyArray<unknown>>,
  ): Promise<void> {
    const tracker = this.sharedExecutionContext.asyncWorkTracker;
    const itemType = returnType.ofType;
    const streamUsage = this.getListStreamUsage(
      path,
      fieldDetailsList,
      items,
      returnType,
    );
    const asyncIterator = items[Symbol.asyncIterator]();
    const completedResults: Array<unknown> = [];
    let containsPromise = false;
    let closed = false;
    const listClosers = (this.listClosers ??= new PendingWork());
    listClosers.add(path, close);
    try {
      if (this.aborted) {
        close(new Error('Aborted!'));
      }
      let index = 0;
      while (!closed) {
        if (streamUsage?.initialCount === index && this.handleStream) {
          this.handleStream(
            index,
            path,
            { handle: asyncIterator, isAsync: true },
            streamUsage,
            info,
            itemType,
          );
          break;
        }
        // eslint-disable-next-line no-await-in-loop
        const iteration = await asyncIterator.next();
        if (iteration.done) {
          break;
        }
        const item = iteration.value;
        if (closed) {
          tracker.collectListValue(item, itemType);
          return;
        }
        const pending = this.completeMaybePromisedListItemValue(
          item,
          completedResults,
          itemType,
          fieldDetailsList,
          info,
          addPath(path, index, undefined),
          positionContext,
        );
        if (pending) {
          // A non-null item can fail while the next pull is still pending.
          tracker.add(pending.then(undefined, close));
          containsPromise = true;
        }
        index++;
      }
      if (listClosers.delete(path, close)) {
        list.resolve(
          containsPromise ? Promise.all(completedResults) : completedResults,
        );
      }
    } catch (error) {
      close(error);
    }

    function close(error: unknown): void {
      if (listClosers.delete(path, close)) {
        closed = true;
        list.reject(error);
        tracker.closeIterator(asyncIterator);
      }
    }
  }

  handleStream?(
    index: number,
    path: Path,
    iterator: ListIterator,
    streamUsage: StreamUsage,
    info: GraphQLResolveInfo,
    itemType: GraphQLOutputType,
  ): void;

  /**
   * Complete a list value by completing each item in the list with the
   * inner type
   *
   * @internal
   */
  completeListValue(
    returnType: GraphQLList<GraphQLOutputType>,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    result: unknown,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ReadonlyArray<unknown>> {
    if (isAsyncIterable(result)) {
      const list = promiseWithResolvers<ReadonlyArray<unknown>>();
      const collecting = this.collectAsyncIterableValue(
        returnType,
        fieldDetailsList,
        info,
        path,
        result,
        positionContext,
        list,
      );
      // A pending pull can deliver more work after the list result has settled.
      this.sharedExecutionContext.asyncWorkTracker.add(
        collecting.catch(list.reject),
      );
      return list.promise;
    }

    if (!isIterableObject(result)) {
      throw new GraphQLError(
        `Expected Iterable, but did not find one for field "${info.parentType}.${info.fieldName}".`,
      );
    }

    return this.completeIterableValue(
      returnType,
      fieldDetailsList,
      info,
      path,
      result,
      positionContext,
    );
  }

  getListStreamUsage(
    path: Path,
    fieldDetailsList: FieldDetailsList,
    result: unknown,
    returnType: GraphQLList<GraphQLOutputType>,
  ): StreamUsage | undefined {
    try {
      // Do not stream inner lists of multi-dimensional lists.
      return typeof path.key === 'number'
        ? undefined
        : getStreamUsage(this.validatedExecutionArgs, fieldDetailsList);
    } catch (error) {
      this.sharedExecutionContext.asyncWorkTracker.collectListValue(
        result,
        returnType,
      );
      throw error;
    }
  }

  completeIterableValue(
    returnType: GraphQLList<GraphQLOutputType>,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    items: Iterable<unknown>,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ReadonlyArray<unknown>> {
    const itemType = returnType.ofType;
    const streamUsage = this.getListStreamUsage(
      path,
      fieldDetailsList,
      items,
      returnType,
    );

    let containsPromise = false;
    const completedResults: Array<unknown> = [];
    let index = 0;
    const iterator = items[Symbol.iterator]();
    let reading = false;
    try {
      while (true) {
        if (this.aborted) {
          throw new Error('Aborted!');
        }
        if (streamUsage?.initialCount === index && this.handleStream) {
          this.handleStream(
            index,
            path,
            { handle: iterator },
            streamUsage,
            info,
            itemType,
          );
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
          this.sharedExecutionContext.asyncWorkTracker.collectListValue(
            item,
            itemType,
          );
          continue;
        }

        // No need to modify the info object containing the path,
        // since from here on it is not ever accessed by resolver functions.
        const itemPath = addPath(path, index, undefined);

        if (
          this.completeMaybePromisedListItemValue(
            item,
            completedResults,
            itemType,
            fieldDetailsList,
            info,
            itemPath,
            positionContext,
          )
        ) {
          containsPromise = true;
        }

        index++;
      }
    } catch (error) {
      const asyncWorkTracker = this.sharedExecutionContext.asyncWorkTracker;
      if (containsPromise) {
        asyncWorkTracker.addValues(completedResults);
      }
      if (reading) {
        asyncWorkTracker.closeIterator(iterator);
      } else {
        asyncWorkTracker.collectIteratorPromises(iterator, itemType);
      }
      throw error;
    }

    // Return the array directly if every collected item completed synchronously.
    return containsPromise
      ? this.promiseAll(completedResults)
      : completedResults;
  }

  // Append the item and return its promise when completion is asynchronous.
  completeMaybePromisedListItemValue(
    rawItem: unknown,
    completedResults: Array<unknown>,
    itemType: GraphQLOutputType,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    itemPath: Path,
    positionContext: TPositionContext | undefined,
  ): PromiseLike<unknown> | undefined {
    const item = this.observeListItem(rawItem, itemType, itemPath, info);
    if (isPromiseLike(item)) {
      const pending = this.completePromisedValue(
        itemType,
        fieldDetailsList,
        info,
        itemPath,
        item,
        positionContext,
      );
      completedResults.push(pending);
      return pending;
    }

    try {
      const completedItem = this.completeValue(
        itemType,
        fieldDetailsList,
        info,
        itemPath,
        item,
        positionContext,
      );

      if (isPromiseLike(completedItem)) {
        const pending = this.handleCompletionRejection(
          completedItem,
          itemType,
          fieldDetailsList,
          itemPath,
        );
        completedResults.push(pending);
        return pending;
      }

      completedResults.push(completedItem);
    } catch (rawError) {
      this.handleFieldError(rawError, itemType, fieldDetailsList, itemPath);
      completedResults.push(null);
    }
  }

  observeListItem(
    value: unknown,
    type: GraphQLOutputType,
    path: Path,
    info: GraphQLResolveInfo,
  ): unknown {
    try {
      const hook = this.validatedExecutionArgs.hooks?.beforeCompleteListItem;
      if (hook === undefined) {
        return value;
      }
      const result: unknown = hook(path, info);
      if (result !== undefined && isPromiseLike(result)) {
        this.sharedExecutionContext.asyncWorkTracker.add(result);
        throw new TypeError(
          'beforeCompleteListItem must complete synchronously.',
        );
      }
      this.validatedExecutionArgs.externalAbortSignal?.throwIfAborted();
      return value;
    } catch (error) {
      this.sharedExecutionContext.asyncWorkTracker.collectListValue(
        value,
        type,
      );
      return toError(error);
    }
  }

  handleCompletionRejection(
    completed: PromiseLike<unknown>,
    returnType: GraphQLOutputType,
    fieldDetailsList: FieldDetailsList,
    path: Path,
  ): PromiseLike<unknown> {
    // A promise-like value can provide then without catch.
    return completed.then(undefined, (rawError: unknown) => {
      this.handleFieldError(rawError, returnType, fieldDetailsList, path);
      return null;
    });
  }

  /**
   * Complete a Scalar or Enum by serializing to a valid value, returning
   * null if serialization is not possible.
   *
   * @internal
   */
  completeLeafValue(returnType: GraphQLLeafType, result: unknown): unknown {
    const coerced = returnType.coerceOutputValue(result);
    if (coerced == null) {
      throw new Error(
        `Expected \`${inspect(returnType)}.coerceOutputValue(${inspect(result)})\` to ` +
          `return non-nullable value, returned: ${inspect(coerced)}`,
      );
    }
    return coerced;
  }

  /**
   * Complete a value of an abstract type by determining the runtime object type
   * of that value, then complete the value for that type.
   *
   * @internal
   */
  completeAbstractValue(
    returnType: GraphQLAbstractType,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    result: unknown,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    const validatedExecutionArgs = this.validatedExecutionArgs;
    const { schema, contextValue } = validatedExecutionArgs;
    const resolveTypeFn =
      returnType.resolveType ?? validatedExecutionArgs.typeResolver;
    const runtimeType = resolveTypeFn(result, contextValue, info, returnType);

    if (isPromiseLike(runtimeType)) {
      return runtimeType.then((resolvedRuntimeType) => {
        if (this.isPathAborted(path)) {
          throw new Error('Aborted!');
        }
        return this.completeObjectValue(
          this.ensureValidRuntimeType(
            resolvedRuntimeType,
            schema,
            returnType,
            fieldDetailsList,
            info,
            result,
          ),
          fieldDetailsList,
          info,
          path,
          result,
          positionContext,
        );
      });
    }

    return this.completeObjectValue(
      this.ensureValidRuntimeType(
        runtimeType,
        schema,
        returnType,
        fieldDetailsList,
        info,
        result,
      ),
      fieldDetailsList,
      info,
      path,
      result,
      positionContext,
    );
  }

  ensureValidRuntimeType(
    runtimeTypeName: unknown,
    schema: GraphQLSchema,
    returnType: GraphQLAbstractType,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    result: unknown,
  ): GraphQLObjectType {
    if (runtimeTypeName == null) {
      throw new GraphQLError(
        `Abstract type "${returnType}" must resolve to an Object type at runtime for field "${info.parentType}.${info.fieldName}". Either the "${returnType}" type should provide a "resolveType" function or each possible type should provide an "isTypeOf" function.`,
        { nodes: toNodes(fieldDetailsList) },
      );
    }

    if (typeof runtimeTypeName !== 'string') {
      throw new GraphQLError(
        `Abstract type "${returnType}" must resolve to an Object type at runtime for field "${info.parentType}.${info.fieldName}" with ` +
          `value ${inspect(result)}, received "${inspect(
            runtimeTypeName,
          )}", which is not a valid Object type name.`,
      );
    }

    const runtimeType = schema.getType(runtimeTypeName);
    if (runtimeType == null) {
      throw new GraphQLError(
        `Abstract type "${returnType}" was resolved to a type "${runtimeTypeName}" that does not exist inside the schema.`,
        { nodes: toNodes(fieldDetailsList) },
      );
    }

    if (!isObjectType(runtimeType)) {
      throw new GraphQLError(
        `Abstract type "${returnType}" was resolved to a non-object type "${runtimeTypeName}".`,
        { nodes: toNodes(fieldDetailsList) },
      );
    }

    if (!schema.isSubType(returnType, runtimeType)) {
      throw new GraphQLError(
        `Runtime Object type "${runtimeType}" is not a possible type for "${returnType}".`,
        { nodes: toNodes(fieldDetailsList) },
      );
    }

    return runtimeType;
  }

  /**
   * Complete an Object value by executing all sub-selections.
   *
   * @internal
   */
  completeObjectValue(
    returnType: GraphQLObjectType,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    path: Path,
    result: unknown,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    // If there is an isTypeOf predicate function, call it with the
    // current result. If isTypeOf returns false, then raise an error rather
    // than continuing execution.
    if (returnType.isTypeOf) {
      const isTypeOf = returnType.isTypeOf(
        result,
        this.validatedExecutionArgs.contextValue,
        info,
      );

      if (isPromiseLike(isTypeOf)) {
        return isTypeOf.then((resolvedIsTypeOf) => {
          if (this.isPathAborted(path)) {
            throw new Error('Aborted!');
          }
          if (!resolvedIsTypeOf) {
            throw this.invalidReturnTypeError(
              returnType,
              result,
              fieldDetailsList,
            );
          }
          return this.collectAndExecuteSubfields(
            returnType,
            fieldDetailsList,
            path,
            result,
            positionContext,
          );
        });
      }

      if (!isTypeOf) {
        throw this.invalidReturnTypeError(returnType, result, fieldDetailsList);
      }
    }

    return this.collectAndExecuteSubfields(
      returnType,
      fieldDetailsList,
      path,
      result,
      positionContext,
    );
  }

  invalidReturnTypeError(
    returnType: GraphQLObjectType,
    result: unknown,
    fieldDetailsList: FieldDetailsList,
  ): GraphQLError {
    return new GraphQLError(
      `Expected value of type "${returnType}" but got: ${inspect(result)}.`,
      { nodes: toNodes(fieldDetailsList) },
    );
  }

  collectAndExecuteSubfields(
    returnType: GraphQLObjectType,
    fieldDetailsList: FieldDetailsList,
    path: Path,
    result: unknown,
    positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    // Collect sub-fields to execute to complete this value.
    const { groupedFieldSet, newDeferUsages } =
      this.sharedExecutionContext.collectSubfields(
        this.validatedExecutionArgs,
        returnType,
        fieldDetailsList,
      );

    return this.executeCollectedSubfields(
      returnType,
      result,
      path,
      groupedFieldSet,
      newDeferUsages,
      fieldDetailsList,
      positionContext,
    );
  }

  executeCollectedSubfields(
    parentType: GraphQLObjectType,
    sourceValue: unknown,
    path: Path | undefined,
    originalGroupedFieldSet: GroupedFieldSet,
    _newDeferUsages: ReadonlyArray<DeferUsage>,
    _fieldDetailsList: FieldDetailsList,
    _positionContext: TPositionContext | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    return this.executeFields(
      parentType,
      sourceValue,
      path,
      originalGroupedFieldSet,
      undefined,
    );
  }

  addError(
    error: GraphQLError,
    path: Path | undefined,
    returnType?: GraphQLOutputType,
  ): void {
    this.collectedErrors.add(error, path);
    if (!isLeafType(getNullableType(returnType))) {
      this.cancelWorkAt(path, error);
    }
  }

  cancelWorkAt(path: Path | undefined, error: GraphQLError): void {
    this.listClosers?.forEachAt(path, (close) => close(error));
  }

  private isPathAborted(path: Path): boolean {
    return this.aborted || this.collectedErrors.hasNulledPosition(path);
  }

  private closePendingLists(): void {
    this.listClosers?.forEachAt(undefined, (close) =>
      close(new Error('Aborted!')),
    );
  }
}

function toNodes(fieldDetailsList: FieldDetailsList): ReadonlyArray<FieldNode> {
  return fieldDetailsList.map((fieldDetails) => fieldDetails.node);
}
