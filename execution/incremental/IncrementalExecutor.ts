/** @category Incremental Execution */
/* eslint-disable max-params */
import { ignoreRejection } from '../../jsutils/ignoreRejection.ts';
import { invariant } from '../../jsutils/invariant.ts';
import { isPromise, isPromiseLike } from '../../jsutils/isPromise.ts';
import { memoize1 } from '../../jsutils/memoize1.ts';
import { memoize2 } from '../../jsutils/memoize2.ts';
import type { ObjMap } from '../../jsutils/ObjMap.ts';
import type { Path } from '../../jsutils/Path.ts';
import { addPath, pathToArray } from '../../jsutils/Path.ts';
import type { PromiseOrValue } from '../../jsutils/PromiseOrValue.ts';
import type { SetMap } from '../../jsutils/SetMap.ts';
import type {
  GraphQLError,
  GraphQLFormattedError,
} from '../../error/GraphQLError.ts';
import { locatedError } from '../../error/locatedError.ts';
import type { FieldNode } from '../../language/ast.ts';
import { OperationTypeNode } from '../../language/ast.ts';
import type {
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLResolveInfo,
} from '../../type/definition.ts';
import { BufferedStreamItems } from '../BufferedStreamItems.ts';
import type {
  DeferUsage,
  FieldDetailsList,
  GroupedFieldSet,
} from '../collectFields.ts';
import { collectSubfields as _collectSubfields } from '../collectFields.ts';
import type { SharedExecutionContext } from '../createSharedExecutionContext.ts';
import type { ValidatedExecutionArgs } from '../ExecutionArgs.ts';
import type { ExecutionResult, FormattedExecutionResult } from '../Executor.ts';
import { Executor } from '../Executor.ts';
import type { StreamUsage } from '../getStreamUsage.ts';
import type { ListIterator } from '../ListIterator.ts';
import { PendingWork } from '../PendingWork.ts';
import type { DeferUsageSet, ExecutionPlan } from './buildExecutionPlan.ts';
import { buildExecutionPlan } from './buildExecutionPlan.ts';
import { Computation } from './Computation.ts';
import { IncrementalPublisher } from './IncrementalPublisher.ts';
import { Queue } from './Queue.ts';
import type { Group, Stream, Task, Work } from './WorkQueue.ts';
const getInheritedDeferUsages = memoize1(
  (fieldDetailsList: FieldDetailsList) => {
    const usages = new Set<DeferUsage>();
    for (const { deferUsage } of fieldDetailsList) {
      if (deferUsage) {
        usages.add(deferUsage);
      }
    }
    return usages;
  },
);
const buildExecutionPlanFromInitial = memoize1(
  (groupedFieldSet: GroupedFieldSet) => buildExecutionPlan(groupedFieldSet),
);
const buildExecutionPlanFromDeferred = memoize2(
  (groupedFieldSet: GroupedFieldSet, deferUsageSet: DeferUsageSet) =>
    buildExecutionPlan(groupedFieldSet, deferUsageSet),
);
/**
 * Results for an operation that produced incremental payloads.
 * @typeParam TInitialData - Shape of the initial result data payload.
 * @typeParam TDeferredData - Shape of deferred fragment data payloads.
 * @typeParam TStreamItem - Shape of streamed list items.
 * @typeParam TExtensions - Shape of extensions payloads.
 */
export interface ExperimentalIncrementalExecutionResults<
  TInitialData = ObjMap<unknown>,
  TDeferredData = ObjMap<unknown>,
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> {
  /** Initial execution result delivered before subsequent incremental payloads. */
  initialResult: InitialIncrementalExecutionResult<TInitialData, TExtensions>;
  /** Async stream of incremental payloads delivered after the initial result. */
  subsequentResults: AsyncGenerator<
    SubsequentIncrementalExecutionResult<
      TDeferredData,
      TStreamItem,
      TExtensions
    >,
    void,
    void
  >;
}
/**
 * JSON-serializable form of incremental execution results.
 * @typeParam TInitial - Shape of the formatted initial result data payload.
 * @typeParam TDeferredData - Shape of formatted deferred fragment data payloads.
 * @typeParam TStreamItem - Shape of formatted streamed list items.
 * @typeParam TExtensions - Shape of formatted extensions payloads.
 */
export interface FormattedExperimentalIncrementalExecutionResults<
  TInitial = ObjMap<unknown>,
  TDeferredData = ObjMap<unknown>,
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> {
  /** Formatted initial execution result. */
  initialResult: FormattedInitialIncrementalExecutionResult<
    TInitial,
    TExtensions
  >;
  /** Async stream of formatted incremental payloads. */
  subsequentResults: AsyncGenerator<
    FormattedSubsequentIncrementalExecutionResult<
      TDeferredData,
      TStreamItem,
      TExtensions
    >,
    void,
    void
  >;
}
/**
 * Initial execution result for an operation that produced incremental payloads.
 * @typeParam TData - Shape of the initial data payload.
 * @typeParam TExtensions - Shape of the extensions payload.
 */
export interface InitialIncrementalExecutionResult<
  TData = ObjMap<unknown>,
  TExtensions = ObjMap<unknown>,
> extends ExecutionResult<TData, TExtensions> {
  /** Data produced by the initial execution payload. */
  data: TData;
  /** Incremental payloads that are still pending after the initial result. */
  pending: ReadonlyArray<PendingResult>;
  /** Indicates that subsequent incremental payloads will follow. */
  hasNext: true;
  /** Additional non-standard metadata included in the initial result. */
  extensions?: TExtensions;
}
/**
 * JSON-serializable form of an initial incremental execution result.
 * @typeParam TInitialData - Shape of the formatted initial data payload.
 * @typeParam TExtensions - Shape of the formatted extensions payload.
 */
export interface FormattedInitialIncrementalExecutionResult<
  TInitialData = ObjMap<unknown>,
  TExtensions = ObjMap<unknown>,
> extends FormattedExecutionResult<TInitialData, TExtensions> {
  /** Formatted data produced by the initial execution payload. */
  data: TInitialData;
  /** Formatted list of incremental payloads still pending after the initial result. */
  pending: ReadonlyArray<PendingResult>;
  /** Indicates whether subsequent incremental payloads will follow. */
  hasNext: boolean;
  /** Additional non-standard metadata included in the formatted initial result. */
  extensions?: TExtensions;
}
/**
 * Subsequent payload produced by incremental execution.
 * @typeParam TDeferredData - Shape of deferred fragment data payloads.
 * @typeParam TStreamItem - Shape of streamed list items.
 * @typeParam TExtensions - Shape of the extensions payload.
 */
export interface SubsequentIncrementalExecutionResult<
  TDeferredData = ObjMap<unknown>,
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> {
  /** Incremental payloads that became pending with this response. */
  pending?: ReadonlyArray<PendingResult>;
  /** Deferred or streamed payloads delivered by this response. */
  incremental?: ReadonlyArray<
    IncrementalResult<TDeferredData, TStreamItem, TExtensions>
  >;
  /** Incremental payloads that completed with this response. */
  completed?: ReadonlyArray<CompletedResult>;
  /** Indicates whether more incremental payloads will follow. */
  hasNext: boolean;
  /** Additional non-standard metadata included in this payload. */
  extensions?: TExtensions;
}
/**
 * JSON-serializable form of a subsequent incremental execution payload.
 * @typeParam TDeferredData - Shape of formatted deferred fragment data payloads.
 * @typeParam TStreamItem - Shape of formatted streamed list items.
 * @typeParam TExtensions - Shape of formatted extensions payloads.
 */
export interface FormattedSubsequentIncrementalExecutionResult<
  TDeferredData = ObjMap<unknown>,
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> {
  /** Indicates whether more incremental payloads will follow. */
  hasNext: boolean;
  /** Formatted incremental payloads that became pending with this response. */
  pending?: ReadonlyArray<PendingResult>;
  /** Formatted deferred or streamed payloads delivered by this response. */
  incremental?: ReadonlyArray<
    FormattedIncrementalResult<TDeferredData, TStreamItem, TExtensions>
  >;
  /** Formatted incremental payloads that completed with this response. */
  completed?: ReadonlyArray<FormattedCompletedResult>;
  /** Additional non-standard metadata included in this formatted payload. */
  extensions?: TExtensions;
}
/**
 * Incremental payload produced by a deferred fragment.
 * @typeParam TDeferredData - Shape of deferred fragment data.
 * @typeParam TExtensions - Shape of extensions payloads.
 */
export interface IncrementalDeferResult<
  TDeferredData = ObjMap<unknown>,
  TExtensions = ObjMap<unknown>,
> {
  /** Identifier matching this payload to a pending deferred fragment. */
  id: string;
  /** Path from the deferred fragment location to this payload. */
  subPath?: ReadonlyArray<string | number>;
  /** Errors raised while executing the deferred fragment. */
  errors?: ReadonlyArray<GraphQLError>;
  /** Data produced by the deferred fragment. */
  data: TDeferredData;
  /** Additional non-standard metadata included in this payload. */
  extensions?: TExtensions;
}
/**
 * JSON-serializable form of a deferred fragment payload.
 * @typeParam TDeferredData - Shape of formatted deferred fragment data.
 * @typeParam TExtensions - Shape of formatted extensions payloads.
 */
export interface FormattedIncrementalDeferResult<
  TDeferredData = ObjMap<unknown>,
  TExtensions = ObjMap<unknown>,
> {
  /** Formatted errors raised while executing the deferred fragment. */
  errors?: ReadonlyArray<GraphQLFormattedError>;
  /** Formatted data produced by the deferred fragment. */
  data: TDeferredData;
  /** Identifier matching this payload to a pending deferred fragment. */
  id: string;
  /** Path from the deferred fragment location to this payload. */
  subPath?: ReadonlyArray<string | number>;
  /** Additional non-standard metadata included in this formatted payload. */
  extensions?: TExtensions;
}
/**
 * Incremental payload produced by a streamed list field.
 * @typeParam TStreamItem - Shape of streamed list items.
 * @typeParam TExtensions - Shape of extensions payloads.
 */
export interface IncrementalStreamResult<
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> {
  /** Identifier matching this payload to a pending stream. */
  id: string;
  /** Path from the streamed field location to these items. */
  subPath?: ReadonlyArray<string | number>;
  /** Errors raised while producing streamed items. */
  errors?: ReadonlyArray<GraphQLError>;
  /** Streamed list items delivered by this payload. */
  items: ReadonlyArray<TStreamItem>;
  /** Additional non-standard metadata included in this payload. */
  extensions?: TExtensions;
}
/**
 * JSON-serializable form of a streamed list payload.
 * @typeParam TStreamItem - Shape of formatted streamed list items.
 * @typeParam TExtensions - Shape of formatted extensions payloads.
 */
export interface FormattedIncrementalStreamResult<
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> {
  /** Formatted errors raised while producing streamed items. */
  errors?: ReadonlyArray<GraphQLFormattedError>;
  /** Formatted streamed list items delivered by this payload. */
  items: ReadonlyArray<TStreamItem>;
  /** Identifier matching this payload to a pending stream. */
  id: string;
  /** Path from the streamed field location to these items. */
  subPath?: ReadonlyArray<string | number>;
  /** Additional non-standard metadata included in this formatted payload. */
  extensions?: TExtensions;
}
/**
 * Deferred fragment or streamed list payload produced by incremental execution.
 * @typeParam TDeferredData - Shape of deferred fragment data.
 * @typeParam TStreamItem - Shape of streamed list items.
 * @typeParam TExtensions - Shape of extensions payloads.
 */
export type IncrementalResult<
  TDeferredData = ObjMap<unknown>,
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> =
  | IncrementalDeferResult<TDeferredData, TExtensions>
  | IncrementalStreamResult<TStreamItem, TExtensions>;
/**
 * JSON-serializable deferred fragment or streamed list payload.
 * @typeParam TDeferredData - Shape of formatted deferred fragment data.
 * @typeParam TStreamItem - Shape of formatted streamed list items.
 * @typeParam TExtensions - Shape of formatted extensions payloads.
 */
export type FormattedIncrementalResult<
  TDeferredData = ObjMap<unknown>,
  TStreamItem = unknown,
  TExtensions = ObjMap<unknown>,
> =
  | FormattedIncrementalDeferResult<TDeferredData, TExtensions>
  | FormattedIncrementalStreamResult<TStreamItem, TExtensions>;
/** @internal */
export interface PendingResult {
  id: string;
  path: ReadonlyArray<string | number>;
  label?: string;
}
/** @internal */
export interface CompletedResult {
  id: string;
  errors?: ReadonlyArray<GraphQLError>;
}
/** @internal */
export interface FormattedCompletedResult {
  id: string;
  errors?: ReadonlyArray<GraphQLFormattedError>;
}
interface ExecutionGroup extends Task<
  ExecutionGroupValue,
  StreamItemValue,
  DeliveryGroup,
  ItemStream
> {
  groups: ReadonlyArray<DeliveryGroup>;
  path: Path | undefined;
  computation: Computation<ExecutionGroupResult>;
}
/** @internal */
export interface DeliveryGroup extends Group<DeliveryGroup> {
  path: Path | undefined;
  label: string | undefined;
  parent: DeliveryGroup | undefined;
}
/** @internal */
export interface ItemStream extends Stream<
  ExecutionGroupValue,
  StreamItemValue,
  DeliveryGroup,
  ItemStream
> {
  path: Path;
  label: string | undefined;
  initialCount: number;
}
/** @internal */
export interface ExecutionGroupValue {
  deliveryGroups: ReadonlyArray<DeliveryGroup>;
  path: ReadonlyArray<string | number>;
  errors?: ReadonlyArray<GraphQLError>;
  data: ObjMap<unknown>;
}
/** @internal */
export type IncrementalWork = Work<
  ExecutionGroupValue,
  StreamItemValue,
  DeliveryGroup,
  ItemStream
>;
interface CollectedIncrementalWork {
  groups: Array<DeliveryGroup>;
  tasks: Array<ExecutionGroup>;
  streams: Array<ItemStream>;
}
/** @internal */
export interface ExecutionGroupResult {
  value: ExecutionGroupValue;
  work?: IncrementalWork | undefined;
}
/** @internal */
export interface StreamItemValue {
  errors?: ReadonlyArray<GraphQLError>;
  item: unknown;
}
/** @internal */
export interface StreamItemResult {
  value: StreamItemValue;
  work?: IncrementalWork | undefined;
}
/** @internal */
export class IncrementalExecutor<
  TExperimental = ExperimentalIncrementalExecutionResults,
> extends Executor<ReadonlyMap<DeferUsage, DeliveryGroup>, TExperimental> {
  deferUsageSet?: DeferUsageSet | undefined;
  incrementalWork?: CollectedIncrementalWork;
  pendingTasksAndStreams?: PendingWork<ExecutionGroup | ItemStream>;
  constructor(
    validatedExecutionArgs: ValidatedExecutionArgs,
    sharedExecutionContext?: SharedExecutionContext,
    deferUsageSet?: DeferUsageSet,
  ) {
    super(validatedExecutionArgs, sharedExecutionContext);
    this.deferUsageSet = deferUsageSet;
  }
  getCreateSubExecutor(): (
    deferUsageSet?: DeferUsageSet,
  ) => IncrementalExecutor<TExperimental> {
    const validatedExecutionArgs = this.validatedExecutionArgs;
    const sharedExecutionContext = this.sharedExecutionContext;
    return (deferUsageSet?: DeferUsageSet) =>
      new IncrementalExecutor<TExperimental>(
        validatedExecutionArgs,
        sharedExecutionContext,
        deferUsageSet,
      );
  }
  override abort(reason?: unknown): void {
    super.abort(reason);
    const work = this.incrementalWork;
    if (!work) {
      return;
    }
    for (const task of work.tasks) {
      const aborted = task.computation.abort(reason);
      if (!!isPromiseLike(aborted)) invariant(false);
    }
    for (const stream of work.streams) {
      const aborted = stream.queue.abort(reason);
      if (!!isPromiseLike(aborted)) invariant(false);
    }
  }
  /**
   * Given a completed execution context and data, build the `{ errors, data }`
   * response defined by the "Response" section of the GraphQL specification.
   *
   * @internal
   */
  override buildResponse(
    data: ObjMap<unknown> | null,
  ): ExecutionResult | TExperimental {
    const work = this.getIncrementalWork();
    if (!work || (work.tasks.length === 0 && work.streams.length === 0)) {
      return super.buildResponse(data);
    }
    if (!(data !== null)) invariant(false);
    return this.buildIncrementalResponse(data, work);
  }
  buildIncrementalResponse(
    data: ObjMap<unknown>,
    work: IncrementalWork,
  ): TExperimental {
    const incrementalPublisher = new IncrementalPublisher();
    return incrementalPublisher.buildResponse(
      data,
      this.collectedErrors.errors,
      work,
      this.validatedExecutionArgs.externalAbortSignal,
      this.getFinishSharedExecution(),
    ) as TExperimental;
  }
  override executeCollectedRootFields(
    rootType: GraphQLObjectType,
    rootValue: unknown,
    originalGroupedFieldSet: GroupedFieldSet,
    serially: boolean,
    newDeferUsages: ReadonlyArray<DeferUsage>,
  ): PromiseOrValue<ObjMap<unknown>> {
    if (newDeferUsages.length === 0) {
      return this.executeRootGroupedFieldSet(
        rootType,
        rootValue,
        originalGroupedFieldSet,
        serially,
        undefined,
      );
    }
    if (
      !(
        this.validatedExecutionArgs.operation.operation !==
        OperationTypeNode.SUBSCRIPTION
      )
    )
      invariant(
        false,
        '`@defer` directive not supported on subscription operations. Disable `@defer` by setting the `if` argument to `false`.',
      );
    const { newDeliveryGroups, newDeliveryGroupMap } =
      this.getNewDeliveryGroupMap(newDeferUsages);
    const { groupedFieldSet, newGroupedFieldSets } =
      this.buildRootExecutionPlan(originalGroupedFieldSet);
    const data = this.executeRootGroupedFieldSet(
      rootType,
      rootValue,
      groupedFieldSet,
      serially,
      newDeliveryGroupMap,
    );
    this.getOrCreateIncrementalWork().groups.push(...newDeliveryGroups);
    if (newGroupedFieldSets.size > 0) {
      this.collectExecutionGroups(
        rootType,
        rootValue,
        undefined,
        newGroupedFieldSets,
        newDeliveryGroupMap,
      );
    }
    return data;
  }
  getOrCreateIncrementalWork(): CollectedIncrementalWork {
    return (this.incrementalWork ??= { groups: [], tasks: [], streams: [] });
  }
  buildRootExecutionPlan(
    originalGroupedFieldSet: GroupedFieldSet,
  ): ExecutionPlan {
    return buildExecutionPlanFromInitial(originalGroupedFieldSet);
  }
  override executeCollectedSubfields(
    parentType: GraphQLObjectType,
    sourceValue: unknown,
    path: Path | undefined,
    originalGroupedFieldSet: GroupedFieldSet,
    newDeferUsages: ReadonlyArray<DeferUsage>,
    fieldDetailsList: FieldDetailsList,
    deliveryGroupMap: ReadonlyMap<DeferUsage, DeliveryGroup> | undefined,
  ): PromiseOrValue<ObjMap<unknown>> {
    if (newDeferUsages.length > 0) {
      if (
        !(
          this.validatedExecutionArgs.operation.operation !==
          OperationTypeNode.SUBSCRIPTION
        )
      )
        invariant(
          false,
          '`@defer` directive not supported on subscription operations. Disable `@defer` by setting the `if` argument to `false`.',
        );
    }
    if (deliveryGroupMap === undefined && newDeferUsages.length === 0) {
      return this.executeFields(
        parentType,
        sourceValue,
        path,
        originalGroupedFieldSet,
        deliveryGroupMap,
      );
    }
    const { newDeliveryGroups, newDeliveryGroupMap } =
      this.getNewDeliveryGroupMap(
        newDeferUsages,
        fieldDetailsList,
        deliveryGroupMap,
        path,
      );
    const { groupedFieldSet, newGroupedFieldSets } = this.buildSubExecutionPlan(
      originalGroupedFieldSet,
    );
    const data = this.executeFields(
      parentType,
      sourceValue,
      path,
      groupedFieldSet,
      newDeliveryGroupMap,
    );
    if (newDeliveryGroups.length > 0) {
      this.getOrCreateIncrementalWork().groups.push(...newDeliveryGroups);
    }
    if (newGroupedFieldSets.size > 0) {
      this.collectExecutionGroups(
        parentType,
        sourceValue,
        path,
        newGroupedFieldSets,
        newDeliveryGroupMap,
      );
    }
    return data;
  }
  buildSubExecutionPlan(
    originalGroupedFieldSet: GroupedFieldSet,
  ): ExecutionPlan {
    return this.deferUsageSet === undefined
      ? buildExecutionPlanFromInitial(originalGroupedFieldSet)
      : buildExecutionPlanFromDeferred(
          originalGroupedFieldSet,
          this.deferUsageSet,
        );
  }
  collectExecutionGroups(
    parentType: GraphQLObjectType,
    sourceValue: unknown,
    path: Path | undefined,
    newGroupedFieldSets: SetMap<DeferUsage, GroupedFieldSet>,
    deliveryGroupMap: ReadonlyMap<DeferUsage, DeliveryGroup>,
  ): void {
    const createSubExecutor = this.getCreateSubExecutor();
    const { asyncWorkTracker } = this.sharedExecutionContext;
    for (const [deferUsageSet, groupedFieldSet] of newGroupedFieldSets) {
      if (this.aborted) {
        return;
      }
      const deliveryGroups = getDeliveryGroups(deferUsageSet, deliveryGroupMap);
      const executor = createSubExecutor(deferUsageSet);
      const executionGroup: ExecutionGroup = {
        groups: deliveryGroups,
        path,
        computation: new Computation(
          () =>
            asyncWorkTracker.run(() =>
              executor.executeExecutionGroup(
                deliveryGroups,
                parentType,
                sourceValue,
                path,
                groupedFieldSet,
                deliveryGroupMap,
              ),
            ),
          (reason) => executor.abort(reason),
        ),
      };
      this.getOrCreateIncrementalWork().tasks.push(executionGroup);
      this.pendingTasksAndStreams?.add(path, executionGroup);
      const parentDeferUsages = this.deferUsageSet;
      if (this.validatedExecutionArgs.enableEarlyExecution) {
        if (this.shouldDefer(parentDeferUsages, deferUsageSet)) {
          // eslint-disable-next-line @typescript-eslint/no-floating-promises
          Promise.resolve().then(() => executionGroup.computation.prime());
        } else {
          executionGroup.computation.prime();
        }
      }
    }
  }
  executeExecutionGroup(
    deliveryGroups: ReadonlyArray<DeliveryGroup>,
    parentType: GraphQLObjectType,
    sourceValue: unknown,
    path: Path | undefined,
    groupedFieldSet: GroupedFieldSet,
    deliveryGroupMap: ReadonlyMap<DeferUsage, DeliveryGroup>,
  ): PromiseOrValue<ExecutionGroupResult> {
    let result;
    try {
      result = this.executeFields(
        parentType,
        sourceValue,
        path,
        groupedFieldSet,
        deliveryGroupMap,
      );
    } catch (error) {
      this.abort();
      throw error;
    }
    if (isPromise(result)) {
      const groupResult = result.then(
        (resolved) =>
          this.buildExecutionGroupResult(deliveryGroups, path, resolved),
        (error: unknown) => {
          this.abort();
          throw error;
        },
      );
      this.sharedExecutionContext.asyncWorkTracker.add(groupResult);
      return groupResult;
    }
    return this.buildExecutionGroupResult(deliveryGroups, path, result);
  }
  buildExecutionGroupResult(
    deliveryGroups: ReadonlyArray<DeliveryGroup>,
    path: Path | undefined,
    result: ObjMap<unknown>,
  ): ExecutionGroupResult {
    const data = result;
    const errors = this.collectedErrors.errors;
    return this.finish({
      value: errors.length
        ? { deliveryGroups, path: pathToArray(path), errors, data }
        : { deliveryGroups, path: pathToArray(path), data },
      work: this.getIncrementalWork(),
    });
  }
  getIncrementalWork(): CollectedIncrementalWork | undefined {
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
    function isVisible(taskOrStream: ExecutionGroup | ItemStream): boolean {
      return !collectedErrors.hasNulledPosition(taskOrStream.path);
    }
  }
  /**
   * Instantiates new DeliveryGroups for the given path, returning an
   * updated map of DeferUsage objects to DeliveryGroups.
   *
   * Note: As defer directives may be used with operations returning lists,
   * a DeferUsage object may correspond to many DeliveryGroups.
   *
   * @internal
   */
  getNewDeliveryGroupMap(
    newDeferUsages: ReadonlyArray<DeferUsage>,
    fieldDetailsList?: FieldDetailsList,
    deliveryGroupMap?: ReadonlyMap<DeferUsage, DeliveryGroup>,
    path?: Path,
  ): {
    newDeliveryGroups: ReadonlyArray<DeliveryGroup>;
    newDeliveryGroupMap: ReadonlyMap<DeferUsage, DeliveryGroup>;
  } {
    const newDeliveryGroups: Array<DeliveryGroup> = [];
    if (deliveryGroupMap !== undefined && newDeferUsages.length === 0) {
      return { newDeliveryGroups, newDeliveryGroupMap: deliveryGroupMap };
    }
    const newDeliveryGroupMap = new Map<DeferUsage, DeliveryGroup>();
    // Only defers that selected this field can reach its children. Each list
    // item extends those bindings with its own delivery groups.
    if (fieldDetailsList !== undefined && deliveryGroupMap !== undefined) {
      for (const deferUsage of getInheritedDeferUsages(fieldDetailsList)) {
        newDeliveryGroupMap.set(
          deferUsage,
          deliveryGroupFromDeferUsage(deferUsage, deliveryGroupMap),
        );
      }
    }
    // For each new deferUsage object:
    for (const newDeferUsage of newDeferUsages) {
      const parentDeferUsage = newDeferUsage.parentDeferUsage;
      const parent =
        parentDeferUsage === undefined
          ? undefined
          : deliveryGroupFromDeferUsage(parentDeferUsage, newDeliveryGroupMap);
      // Create a new DeliveryGroup object
      const deliveryGroup: DeliveryGroup = {
        path,
        label: newDeferUsage.label,
        parent,
      };
      // Add it to the list of new groups
      newDeliveryGroups.push(deliveryGroup);
      // Update the map
      newDeliveryGroupMap.set(newDeferUsage, deliveryGroup);
    }
    return {
      newDeliveryGroups,
      newDeliveryGroupMap,
    };
  }
  shouldDefer(
    parentDeferUsages: undefined | DeferUsageSet,
    deferUsages: DeferUsageSet,
  ): boolean {
    // If we have a new child defer usage, defer.
    // Otherwise, this defer usage was already deferred when it was initially
    // encountered, and is now in the midst of executing early, so the new
    // deferred grouped fields set can be executed immediately.
    return (
      parentDeferUsages === undefined ||
      !Array.from(deferUsages).every((deferUsage) =>
        parentDeferUsages.has(deferUsage),
      )
    );
  }
  override handleStream(
    index: number,
    path: Path,
    iterator: ListIterator,
    streamUsage: StreamUsage,
    info: GraphQLResolveInfo,
    itemType: GraphQLOutputType,
  ): void {
    if (!iterator.isAsync) {
      const buffered = new BufferedStreamItems(
        iterator.handle,
        itemType,
        this.sharedExecutionContext.asyncWorkTracker,
      );
      if (this.aborted) {
        buffered.return();
        return;
      }
      iterator.handle = buffered;
    }
    const queue = this.buildStreamItemQueue(
      index,
      path,
      iterator,
      streamUsage.fieldDetailsList,
      info,
      itemType,
    );
    const itemStream: ItemStream = {
      label: streamUsage.label,
      path,
      queue,
      initialCount: index,
    };
    this.getOrCreateIncrementalWork().streams.push(itemStream);
    this.pendingTasksAndStreams?.add(path, itemStream);
  }
  buildStreamItemQueue(
    initialIndex: number,
    streamPath: Path,
    iterator: ListIterator,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    itemType: GraphQLOutputType,
  ): Queue<StreamItemResult> {
    const createSubExecutor = this.getCreateSubExecutor();
    const { enableEarlyExecution } = this.validatedExecutionArgs;
    const { asyncWorkTracker } = this.sharedExecutionContext;
    return new Queue<StreamItemResult>(
      async ({ push, stop, onStop, started }) => {
        const activeItems = new Set<IncrementalExecutor<TExperimental>>();
        let currentItem: IncrementalExecutor<TExperimental> | undefined;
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
        // Stopping a stream before its first pull can still start async cleanup.
        const release = asyncWorkTracker.retain();
        onStop(release);
        await (enableEarlyExecution ? Promise.resolve() : started);
        const producer = produce();
        asyncWorkTracker.add(producer);
        return producer;
        async function produce() {
          let index = initialIndex;
          // eslint-disable-next-line no-unmodified-loop-condition -- onStop can run during an await.
          while (!stopRequested) {
            let iteration;
            try {
              if (iterator.isAsync) {
                // eslint-disable-next-line no-await-in-loop
                iteration = await iterator.handle.next();
              } else {
                iteration = iterator.handle.next();
              }
            } catch (rawError) {
              throw locatedError(
                rawError,
                toNodes(fieldDetailsList),
                pathToArray(streamPath),
              );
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
            const itemPath = addPath(streamPath, index, undefined);
            const executor = createSubExecutor();
            currentItem = executor;
            let streamItemResult = executor.completeStreamItem(
              itemPath,
              iteration.value,
              fieldDetailsList,
              info,
              itemType,
            );
            if (isPromiseLike(streamItemResult)) {
              if (enableEarlyExecution) {
                activeItems.add(executor);
                asyncWorkTracker.add(streamItemResult.then(settled, settled));
                function settled(): void {
                  activeItems.delete(executor);
                  stopIfDone();
                }
              } else {
                // The producer itself waits for this item before pulling another.
                // eslint-disable-next-line no-await-in-loop
                streamItemResult = await streamItemResult;
              }
            }
            currentItem = undefined;
            if (stopRequested) {
              return;
            }
            // An unfinished item can still produce nested work before delivery.
            const itemExecutor =
              !executor.aborted || executor.incrementalWork
                ? executor
                : undefined;
            const pushResult = push(streamItemResult, itemExecutor);
            if (isPromise(pushResult)) {
              // eslint-disable-next-line no-await-in-loop
              await pushResult;
            }
            index += 1;
          }
        }
        // Exhausting the iterator still leaves buffered items cancellable.
        function stopIfDone(): void {
          if (sourceExhausted && activeItems.size === 0) {
            ignoreRejection(stop());
          }
        }
      },
      // set initialCapacity to 100 by default
      100,
    );
  }
  completeStreamItem(
    itemPath: Path,
    rawItem: unknown,
    fieldDetailsList: FieldDetailsList,
    info: GraphQLResolveInfo,
    itemType: GraphQLOutputType,
  ): PromiseLike<StreamItemResult> | StreamItemResult {
    const item = this.observeListItem(rawItem, itemType, itemPath, info);
    let pending: PromiseLike<unknown>;
    if (isPromiseLike(item)) {
      pending = this.completePromisedValue(
        itemType,
        fieldDetailsList,
        info,
        itemPath,
        item,
        undefined,
      );
    } else {
      let result: PromiseOrValue<unknown>;
      try {
        result = this.completeValue(
          itemType,
          fieldDetailsList,
          info,
          itemPath,
          item,
          undefined,
        );
      } catch (rawError) {
        try {
          this.handleFieldError(rawError, itemType, fieldDetailsList, itemPath);
          return this.buildStreamItemResult(null);
        } catch (error) {
          this.abort();
          throw error;
        }
      }
      if (!isPromiseLike(result)) {
        return this.buildStreamItemResult(result);
      }
      pending = result;
    }
    return pending
      .then(
        (value) => this.buildStreamItemResult(value),
        (rawError: unknown) => {
          this.handleFieldError(rawError, itemType, fieldDetailsList, itemPath);
          return this.buildStreamItemResult(null);
        },
      )
      .then(undefined, (error: unknown) => {
        this.abort();
        throw error;
      });
  }
  buildStreamItemResult(item: unknown): StreamItemResult {
    const errors = this.collectedErrors.errors;
    const work = this.getIncrementalWork();
    return this.finish(
      errors.length > 0
        ? { value: { item, errors }, work }
        : { value: { item }, work },
    );
  }
  override cancelWorkAt(path: Path | undefined, error: GraphQLError): void {
    super.cancelWorkAt(path, error);
    const work = this.incrementalWork;
    if (!work) {
      return;
    }
    let pending = this.pendingTasksAndStreams;
    if (!pending) {
      pending = this.pendingTasksAndStreams = new PendingWork();
      for (const task of work.tasks) {
        pending.add(task.path, task);
      }
      for (const stream of work.streams) {
        pending.add(stream.path, stream);
      }
    }
    pending.forEachAt(path, (taskOrStream) => {
      pending.delete(taskOrStream.path, taskOrStream);
      const aborted =
        'queue' in taskOrStream
          ? taskOrStream.queue.abort(error)
          : taskOrStream.computation.abort(error);
      if (!!isPromiseLike(aborted)) invariant(false);
    });
  }
}
function toNodes(fieldDetailsList: FieldDetailsList): ReadonlyArray<FieldNode> {
  return fieldDetailsList.map((fieldDetails) => fieldDetails.node);
}
function getDeliveryGroups(
  deferUsageSet: DeferUsageSet,
  deliveryGroupMap: ReadonlyMap<DeferUsage, DeliveryGroup>,
): ReadonlyArray<DeliveryGroup> {
  return Array.from(deferUsageSet).map((deferUsage) =>
    deliveryGroupFromDeferUsage(deferUsage, deliveryGroupMap),
  );
}
function deliveryGroupFromDeferUsage(
  deferUsage: DeferUsage,
  deliveryGroupMap: ReadonlyMap<DeferUsage, DeliveryGroup>,
): DeliveryGroup {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return deliveryGroupMap.get(deferUsage)!;
}
