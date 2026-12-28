import { describe, it } from 'node:test';

import { expect } from 'chai';

import { expectPromise } from '../../../__testUtils__/expectPromise.ts';
import { resolveOnNextTick } from '../../../__testUtils__/resolveOnNextTick.ts';
import { spyOn } from '../../../__testUtils__/spyOn.ts';

import { isPromise } from '../../../jsutils/isPromise.ts';
import type { PromiseOrValue } from '../../../jsutils/PromiseOrValue.ts';
import { promiseWithResolvers } from '../../../jsutils/promiseWithResolvers.ts';

import { Computation } from '../Computation.ts';
import { Queue } from '../Queue.ts';
import type {
  Group,
  Stream,
  StreamItem,
  Task,
  TaskResult,
  Work,
  WorkQueueEvent,
} from '../WorkQueue.ts';
import { createWorkQueue } from '../WorkQueue.ts';

type TestTaskValue = string | number;
type TestStreamItemValue = number;
type TestGroup = Group<TestGroup>;
type TestStream = Stream<
  TestTaskValue,
  TestStreamItemValue,
  TestGroup,
  TestStream
>;
type TestStreamItem = StreamItem<
  TestTaskValue,
  TestStreamItemValue,
  TestGroup,
  TestStream
>;
type TestWork = Work<TestTaskValue, TestStreamItemValue, TestGroup, TestStream>;
type TestWorkQueueEvent = WorkQueueEvent<
  TestTaskValue,
  TestStreamItemValue,
  TestGroup,
  TestStream
>;

async function collectWorkRun(work: TestWork): Promise<{
  events: Array<TestWorkQueueEvent>;
  initialGroups: ReadonlyArray<TestGroup>;
  initialStreams: ReadonlyArray<TestStream>;
}> {
  const events: Array<TestWorkQueueEvent> = [];
  const workQueue = createWorkQueue<
    TestTaskValue,
    TestStreamItemValue,
    TestGroup,
    TestStream
  >(work);

  for await (const batch of workQueue.events) {
    events.push(...batch);
  }
  return {
    initialGroups: workQueue.initialGroups,
    initialStreams: workQueue.initialStreams,
    events,
  };
}

function makeTask(
  groups: ReadonlyArray<TestGroup>,
  valueOrFactory:
    | TestTaskValue
    | (() => PromiseOrValue<
        TaskResult<TestTaskValue, TestStreamItemValue, TestGroup, TestStream>
      >),
  work?: TestWork,
): Task<TestTaskValue, TestStreamItemValue, TestGroup, TestStream> {
  if (typeof valueOrFactory === 'function') {
    return {
      groups,
      computation: new Computation(valueOrFactory),
    };
  }
  return {
    groups,
    computation: new Computation(() => ({ value: valueOrFactory, work })),
  };
}

const streamFailureError = new Error('stream failure');

function streamFrom(
  items: ReadonlyArray<TestStreamItem>,
  options?: {
    throwAfter?: boolean;
    error?: Error;
    initialCapacity?: number;
  },
): TestStream {
  const { throwAfter, error, initialCapacity } = options ?? {};
  return {
    queue: new Queue<TestStreamItem>(async ({ push, stop }) => {
      for (const item of items) {
        const pushed = push(item);
        if (isPromise(pushed)) {
          // eslint-disable-next-line no-await-in-loop
          await pushed;
        }
      }
      if (throwAfter) {
        throw error ?? streamFailureError;
      }

      stop();
    }, initialCapacity),
  };
}

describe('WorkQueue', () => {
  it('discards a completed task result once when two groups are cancelled', async () => {
    const groups: Array<TestGroup> = [{}, {}];
    const onAbort = spyOn(() => undefined);
    const task = {
      groups,
      computation: new Computation(() => ({ value: 'done' }), onAbort),
    };
    const result = task.computation.result();
    const queue = createWorkQueue({ groups, tasks: [task] });

    await queue.events.return();

    expect(onAbort.callCount).to.equal(1);
    expect(task.computation.result()).to.equal(result);
  });

  it('cancels the child after the queue accepts its parent result', async () => {
    const group: TestGroup = {};
    const started = promiseWithResolvers<undefined>();
    const pending = promiseWithResolvers<{ value: string }>();
    const abortChild = spyOn(() => undefined);
    const abortParent = spyOn(() => undefined);
    const child = {
      groups: [group],
      computation: new Computation(() => {
        started.resolve(undefined);
        return pending.promise;
      }, abortChild),
    };
    const parent = {
      groups: [group],
      computation: new Computation(
        () => ({ value: 'parent', work: { tasks: [child] } }),
        abortParent,
      ),
    };
    const queue = createWorkQueue({ groups: [group], tasks: [parent] });
    const pull = queue.events.next();
    await started.promise;

    await queue.events.return();
    expect(await pull).to.deep.equal({ done: true, value: undefined });
    expect(abortParent.callCount).to.equal(0);
    expect(abortChild.callCount).to.equal(1);
    pending.resolve({ value: 'child' });
  });

  it('cancels sibling tasks and streams when a newly added task closes the queue', async () => {
    const group: TestGroup = {};
    const stream: TestStream = { queue: new Queue(() => undefined) };
    const pending = promiseWithResolvers<{ value: string }>();
    const onAbort = spyOn(() => undefined);
    const sibling = {
      groups: [group],
      computation: new Computation(() => pending.promise, onAbort),
    };
    sibling.computation.prime();
    const child = makeTask([group], async () => {
      await queue.events.return();
      return { value: 'child' };
    });
    const parent = makeTask([group], 'parent', {
      tasks: [child, sibling],
      streams: [stream],
    });
    const queue = createWorkQueue({ groups: [group], tasks: [parent] });

    await queue.events.next();
    pending.resolve({ value: 'sibling' });
    expect(onAbort.callCount).to.equal(1);
    expect(stream.queue.isStopped()).to.equal(true);
  });

  it('closes a sibling stream when a newly released group cancels', async () => {
    const root: TestGroup = {};
    const group: TestGroup = { parent: root };
    const onStart = spyOn(() => undefined);
    const stream: TestStream = {
      queue: new Queue(({ started }) => started.then(onStart)),
    };
    const child = makeTask([group], async () => {
      await queue.events.return();
      return { value: 'child' };
    });
    const parent = makeTask([root], 'parent', {
      groups: [group],
      tasks: [child],
      streams: [stream],
    });
    const queue = createWorkQueue({ groups: [root], tasks: [parent] });

    await queue.events.next();
    expect(stream.queue.isStopped()).to.equal(true);
    expect(onStart.callCount).to.equal(0);
  });

  it('runs parent and child groups sequentially', async () => {
    const root: TestGroup = { parent: undefined };
    const child: TestGroup = { parent: root };

    const childRanSpy = spyOn(() => ({ value: 'child' }));
    const childTask = makeTask([child], childRanSpy);
    const rootTask = makeTask([root], 'root', {
      groups: [child],
      tasks: [childTask],
    });

    const workQueue = await collectWorkRun({
      groups: [root],
      tasks: [rootTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: root,
          values: ['root'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: root,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child,
          values: ['child'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });

    expect(childRanSpy.callCount).to.equal(1);
  });

  it('can handle child groups passed prior to parents', async () => {
    const root: TestGroup = { parent: undefined };
    const child: TestGroup = { parent: root };

    const childTask = makeTask([child], 'child', {});
    const rootTask = makeTask([root], 'root', {});

    const workQueue = await collectWorkRun({
      groups: [child, root],
      tasks: [rootTask, childTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: root,
          values: ['root'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: root,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child,
          values: ['child'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('propagates task failures and skips descendant groups', async () => {
    const root: TestGroup = { parent: undefined };
    const child: TestGroup = { parent: root };
    const grandchild: TestGroup = { parent: child };
    const grandchildRanSpy = spyOn(() => ({ value: 'grandchild' }));
    const grandchildTask = makeTask([grandchild], grandchildRanSpy);

    const boom = new Error('boom');
    const childRanSpy = spyOn(() => {
      throw boom;
    });
    const failingChildTask = makeTask([child], childRanSpy);

    const rootTask = makeTask([root], 'root', {
      groups: [child, grandchild],
      tasks: [failingChildTask, grandchildTask],
    });

    const workQueue = await collectWorkRun({
      groups: [root],
      tasks: [rootTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: root,
          values: ['root'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: root,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_FAILURE',
          group: child,
          error: boom,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });

    expect(grandchildRanSpy.callCount).to.equal(0);
    expect(childRanSpy.callCount).to.equal(1);
  });

  it('replays the first cached shared failure when its group is announced', async () => {
    const failingRoot: TestGroup = { parent: undefined };
    const secondRoot: TestGroup = { parent: undefined };
    const otherRoot: TestGroup = { parent: undefined };
    const child: TestGroup = { parent: otherRoot };

    const error = new Error('shared failure');
    const secondError = new Error('second shared failure');

    const sharedTask = makeTask([failingRoot, child], () => {
      throw error;
    });
    const otherTask = makeTask([otherRoot], async () => {
      await resolveOnNextTick();
      return { value: 'other' };
    });
    const secondTask = makeTask([secondRoot, child], () => {
      throw secondError;
    });

    const workQueue = await collectWorkRun({
      groups: [failingRoot, secondRoot, otherRoot, child],
      tasks: [sharedTask, secondTask, otherTask, makeTask([child], 'child')],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [failingRoot, secondRoot, otherRoot],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: failingRoot,
          error,
        },
        {
          kind: 'GROUP_FAILURE',
          group: secondRoot,
          error: secondError,
        },
        {
          kind: 'GROUP_VALUES',
          group: otherRoot,
          values: ['other'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: otherRoot,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_FAILURE',
          group: child,
          error,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('replays cached failures in task order when earlier child work succeeds', async () => {
    const firstRoot: TestGroup = {};
    const secondRoot: TestGroup = {};
    const parent: TestGroup = {};
    const child: TestGroup = { parent };

    const firstError = new Error('first task');
    const secondError = new Error('first failure');
    const firstTaskSpy = spyOn(async () => {
      await resolveOnNextTick();
      throw firstError;
    });

    const workQueue = await collectWorkRun({
      groups: [firstRoot, secondRoot, parent, child],
      tasks: [
        makeTask([child], 'child'),
        makeTask([firstRoot, child], firstTaskSpy),
        makeTask([secondRoot, child], () => {
          throw secondError;
        }),
        makeTask([parent], async () => {
          await resolveOnNextTick();
          await resolveOnNextTick();
          return { value: 'parent' };
        }),
      ],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [firstRoot, secondRoot, parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: secondRoot,
          error: secondError,
        },
        {
          kind: 'GROUP_FAILURE',
          group: firstRoot,
          error: firstError,
        },
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_FAILURE',
          group: child,
          error: firstError,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });

    expect(firstTaskSpy.callCount).to.equal(1);
  });

  it('discards children discovered after their parent fails', async () => {
    const root: TestGroup = {};
    const otherRoot: TestGroup = {};
    const parent: TestGroup = {};
    const child: TestGroup = { parent };
    const lateChild: TestGroup = { parent: child };
    const emptyChild: TestGroup = { parent: root };
    const lateGrandchild: TestGroup = { parent: emptyChild };

    const error = new Error('shared failure');
    const otherError = new Error('other failure');

    const workQueue = await collectWorkRun({
      groups: [root, otherRoot, parent, child],
      tasks: [
        makeTask([root, child], () => {
          throw error;
        }),
        makeTask([root, otherRoot], 'producer', {
          groups: [lateChild, lateGrandchild, emptyChild],
          tasks: [
            makeTask([otherRoot], () => {
              throw otherError;
            }),
            makeTask([otherRoot, lateChild, lateGrandchild, child], () => {
              throw new Error('cancelled failure');
            }),
          ],
        }),
        makeTask([parent], async () => {
          await resolveOnNextTick();
          await resolveOnNextTick();
          return { value: 'parent' };
        }),
      ],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root, otherRoot, parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: root,
          error,
        },
        {
          kind: 'GROUP_FAILURE',
          group: otherRoot,
          error: otherError,
        },
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_FAILURE',
          group: child,
          error,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('cancels a shared task when its only registered group fails', async () => {
    const group: TestGroup = {};
    const missing: TestGroup = {};
    const pending = promiseWithResolvers<{ value: string }>();
    const onAbort = spyOn(() => undefined);

    await collectWorkRun({
      groups: [group],
      tasks: [
        {
          groups: [group, missing],
          computation: new Computation(() => pending.promise, onAbort),
        },
        makeTask([group], () => {
          throw new Error('group failed');
        }),
      ],
    });

    expect(onAbort.callCount).to.equal(1);
    pending.resolve({ value: 'done' });
  });

  it('cancels a primed task discovered after its parent group was removed', async () => {
    const parent: TestGroup = {};
    const child: TestGroup = { parent };
    const pending = promiseWithResolvers<{ value: string }>();
    const closed = spyOn(() => undefined);
    const computation = new Computation(() => pending.promise, closed);
    computation.prime();

    const queue = createWorkQueue({
      groups: [child],
      tasks: [{ groups: [child], computation }],
    });

    expect(queue.initialGroups).to.deep.equal([]);
    expect(closed.callCount).to.equal(1);
    pending.resolve({ value: 'done' });
    await queue.events.return();
  });

  it('keeps a stream lazy when the consumer pulls after abort', async () => {
    const started = spyOn(() => undefined);
    const stream: TestStream = {
      queue: new Queue(({ started: firstPull }) => firstPull.then(started)),
    };
    const work: TestWork = { streams: [stream] };
    const workQueue = createWorkQueue(work);
    await workQueue.abort(new Error('delivery cancelled'));

    await expectPromise(workQueue.events.next()).toRejectWith(
      'delivery cancelled',
    );
    expect(started.callCount).to.equal(0);
  });

  it('closes a buffered child stream when its last group fails', async () => {
    const group: TestGroup = {};
    const failed = promiseWithResolvers<never>();
    const error = new Error('group failed');
    const closed = spyOn(async () => {
      await resolveOnNextTick();
    });
    const childStream: TestStream = {
      queue: new Queue(({ onStop }) => onStop(closed)),
    };
    const root = createWorkQueue({
      groups: [group],
      tasks: [
        makeTask([group], 'ready', { streams: [childStream] }),
        makeTask([group], () => failed.promise),
      ],
    });
    const next = root.events.next();
    await resolveOnNextTick();
    failed.reject(error);
    expect(await next).to.deep.equal({
      done: false,
      value: [
        { kind: 'GROUP_FAILURE', group, error },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
    expect(closed.callCount).to.equal(1);
  });

  it('ignores late outcomes owned only by failed groups and their descendants', async () => {
    const root: TestGroup = {};
    const parent: TestGroup = {};
    const child: TestGroup = { parent };
    const descendant: TestGroup = { parent: child };

    const error = new Error('shared failure');

    const workQueue = await collectWorkRun({
      groups: [root, parent, child, descendant],
      tasks: [
        makeTask([root, child], () => {
          throw error;
        }),
        makeTask([root], 'cancelled root'),
        makeTask([root, child], 'cancelled child'),
        makeTask([root, descendant], 'cancelled descendant'),
        makeTask([root, descendant], () => {
          throw new Error('cancelled failure');
        }),
        makeTask([parent], async () => {
          await resolveOnNextTick();
          return { value: 'parent' };
        }),
      ],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root, parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: root,
          error,
        },
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_FAILURE',
          group: child,
          error,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('releases buffered shared work and its stream when its group is announced', async () => {
    const root: TestGroup = {};
    const parent: TestGroup = {};
    const child: TestGroup = { parent };
    const stream = streamFrom([{ value: 1 }]);

    const error = new Error('root failure');

    const workQueue = await collectWorkRun({
      groups: [root, parent, child],
      tasks: [
        makeTask([root], () => {
          throw error;
        }),
        makeTask([root, child], 'shared', { streams: [stream] }),
        makeTask([parent], async () => {
          await resolveOnNextTick();
          return { value: 'parent' };
        }),
      ],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root, parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: root,
          error,
        },
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child,
          values: ['shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child,
          newGroups: [],
          newStreams: [stream],
        },
        {
          kind: 'STREAM_VALUES',
          stream,
          values: [1],
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('integrates work object returned by task', async () => {
    const root: TestGroup = { parent: undefined };
    const child: TestGroup = { parent: root };

    const childTask = makeTask([child], () => ({ value: 'child' }));
    const rootTask = makeTask([root], () => ({
      value: 'root',
      work: { groups: [child], tasks: [childTask] },
    }));

    const workQueue = await collectWorkRun({
      groups: [root],
      tasks: [rootTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: root,
          values: ['root'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: root,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child,
          values: ['child'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('purges shared tasks so sibling groups finish without re-running work', async () => {
    const groupA: TestGroup = { parent: undefined };
    const groupB: TestGroup = { parent: undefined };

    const sharedTask = makeTask([groupA, groupB], 'shared');

    const workQueue = await collectWorkRun({
      groups: [groupA, groupB],
      tasks: [sharedTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [groupA, groupB],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: groupA,
          values: ['shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupA,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupB,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('ignores task-emitted groups without a valid parent', async () => {
    const root: TestGroup = { parent: undefined };

    const orphanGroup: TestGroup = { parent: undefined };
    const task = makeTask([root], 'root', {
      groups: [orphanGroup],
    });

    const workQueue = await collectWorkRun({
      groups: [root],
      tasks: [task],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: root,
          values: ['root'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: root,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('handles shared child tasks that settle before their second parent completes', async () => {
    const parent1: TestGroup = { parent: undefined };
    const parent2: TestGroup = { parent: undefined };
    const child1: TestGroup = { parent: parent1 };
    const child2: TestGroup = { parent: parent2 };

    const parent1Task = makeTask([parent1], 'parent1');
    const slowParent2Task = makeTask([parent2], async () => {
      await resolveOnNextTick();
      return { value: 'parent2-slow' };
    });
    const sharedChildTask = makeTask([child1, child2], 'child-shared');
    const slowChild1FollowUpTask = makeTask([child1], async () => {
      await resolveOnNextTick();
      await resolveOnNextTick();
      await resolveOnNextTick();
      return { value: 'child1-slow' };
    });

    const workQueue = await collectWorkRun({
      groups: [parent1, parent2, child1, child2],
      tasks: [
        parent1Task,
        slowParent2Task,
        sharedChildTask,
        slowChild1FollowUpTask,
      ],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [parent1, parent2],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: parent1,
          values: ['parent1'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent1,
          newGroups: [child1],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: parent2,
          values: ['parent2-slow'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent2,
          newGroups: [child2],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child2,
          values: ['child-shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child2,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child1,
          values: ['child1-slow'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child1,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('skips promoted child groups that already completed shared tasks', async () => {
    const parent: TestGroup = { parent: undefined };
    const child: TestGroup = { parent };

    const parentTask = makeTask([parent], async () => {
      await resolveOnNextTick();
      await resolveOnNextTick();
      return { value: 'parent' };
    });

    const sharedTask = makeTask([parent, child], 'shared');

    const workQueue = await collectWorkRun({
      groups: [parent, child],
      tasks: [parentTask, sharedTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent', 'shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('handles a ready child whose shared co-owner still has pending tasks', async () => {
    const parent: TestGroup = { parent: undefined };
    const child: TestGroup = { parent };
    const otherRoot: TestGroup = { parent: undefined };

    const parentTask = makeTask([parent], async () => {
      await resolveOnNextTick();
      await resolveOnNextTick();
      return { value: 'parent' };
    });

    const sharedTask = makeTask([child, otherRoot], 'shared');
    const slowOtherRootTask = makeTask([otherRoot], async () => {
      await resolveOnNextTick();
      await resolveOnNextTick();
      await resolveOnNextTick();
      await resolveOnNextTick();
      return { value: 'other-root' };
    });

    const workQueue = await collectWorkRun({
      groups: [parent, otherRoot, child],
      tasks: [parentTask, sharedTask, slowOtherRootTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [parent, otherRoot],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [child],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: child,
          values: ['shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: child,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: otherRoot,
          values: ['other-root'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: otherRoot,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('accounts for shared work delivered before another owner is announced', async () => {
    const root: TestGroup = {};
    const firstParent: TestGroup = {};
    const secondParent: TestGroup = {};
    const firstChild: TestGroup = { parent: firstParent };
    const secondChild: TestGroup = { parent: secondParent };

    const error = new Error('root failure');
    const sharedTaskSpy = spyOn(() => ({ value: 'shared' }));

    const workQueue = await collectWorkRun({
      groups: [root, firstParent, secondParent, firstChild, secondChild],
      tasks: [
        makeTask([root], () => {
          throw error;
        }),
        makeTask([root, firstChild, secondChild], sharedTaskSpy),
        makeTask([firstParent], async () => {
          await resolveOnNextTick();
          return { value: 'first parent' };
        }),
        makeTask([secondParent], async () => {
          await resolveOnNextTick();
          await resolveOnNextTick();
          return { value: 'second parent' };
        }),
        makeTask([secondChild], 'second child'),
      ],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [root, firstParent, secondParent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: root,
          error,
        },
        {
          kind: 'GROUP_VALUES',
          group: firstParent,
          values: ['first parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: firstParent,
          newGroups: [firstChild],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: firstChild,
          values: ['shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: firstChild,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: secondParent,
          values: ['second parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: secondParent,
          newGroups: [secondChild],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: secondChild,
          values: ['second child'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: secondChild,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });

    expect(sharedTaskSpy.callCount).to.equal(1);
  });

  it('does not promote child groups that only share work with the parent', async () => {
    const parent: TestGroup = { parent: undefined };
    const child: TestGroup = { parent };

    const sharedTask = makeTask([parent, child], 'shared');
    const parentOnlyTask = makeTask([parent], async () => {
      await resolveOnNextTick();
      return { value: 'parent-only' };
    });

    const workQueue = await collectWorkRun({
      groups: [parent, child],
      tasks: [sharedTask, parentOnlyTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['shared', 'parent-only'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('does not promote children when their final shared task completes the parent', async () => {
    const parent: TestGroup = { parent: undefined };
    const child: TestGroup = { parent };

    const sharedTask = makeTask([parent, child], 'shared');
    const parentOnlyTask = makeTask([parent], 'parent-only');

    const workQueue = await collectWorkRun({
      groups: [parent, child],
      tasks: [parentOnlyTask, sharedTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent-only', 'shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('ignores work returned by tasks whose groups already failed', async () => {
    const group: TestGroup = { parent: undefined };
    const lateGroup: TestGroup = { parent: undefined };

    const failing = makeTask([group], () => {
      throw new Error('fail early');
    });

    const slow = makeTask([group], async () => {
      await resolveOnNextTick();
      return { value: 'late', work: { groups: [lateGroup] } };
    });

    const workQueue = await collectWorkRun({
      groups: [group],
      tasks: [failing, slow],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [group],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group,
          error: new Error('fail early'),
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('defers task-emitted streams until the parent group succeeds', async () => {
    const parent: TestGroup = { parent: undefined };
    const deferredStream = streamFrom([{ value: 7 }]);

    const parentTask = makeTask([parent], 'parent', {
      streams: [deferredStream],
    });

    const workQueue = await collectWorkRun({
      groups: [parent],
      tasks: [parentTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [parent],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: parent,
          values: ['parent'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: parent,
          newStreams: [deferredStream],
          newGroups: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream: deferredStream,
          values: [7],
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream: deferredStream },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('only promotes shared streams after all parent groups finish', async () => {
    const groupA: TestGroup = { parent: undefined };
    const groupB: TestGroup = { parent: undefined };
    const sharedStream = streamFrom([{ value: 1 }]);

    const sharedTask = makeTask([groupA, groupB], 'shared', {
      streams: [sharedStream],
    });

    const workQueue = await collectWorkRun({
      groups: [groupA, groupB],
      tasks: [sharedTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [groupA, groupB],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: groupA,
          values: ['shared'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupA,
          newStreams: [sharedStream],
          newGroups: [],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupB,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream: sharedStream,
          values: [1],
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream: sharedStream },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('starts a shared stream once even when the second parent is slower', async () => {
    const groupA: TestGroup = { parent: undefined };
    const groupB: TestGroup = { parent: undefined };
    const sharedStream = streamFrom([{ value: 5 }]);

    const sharedTask = makeTask([groupA, groupB], 'shared', {
      streams: [sharedStream],
    });
    const fastTaskA = makeTask([groupA], 'A-only');

    const slowTaskB = makeTask([groupB], async () => {
      const { promise: delay, resolve } =
        // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
        promiseWithResolvers<void>();
      setTimeout(resolve, 0);
      await delay;
      return { value: 'B-slow' };
    });

    const workQueue = await collectWorkRun({
      groups: [groupA, groupB],
      tasks: [sharedTask, fastTaskA, slowTaskB],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [groupA, groupB],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: groupA,
          values: ['shared', 'A-only'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupA,
          newStreams: [sharedStream],
          newGroups: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream: sharedStream,
          values: [5],
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream: sharedStream },
        {
          kind: 'GROUP_VALUES',
          group: groupB,
          values: ['B-slow'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupB,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('does not promote a child stream if the parent fails', async () => {
    const group: TestGroup = { parent: undefined };
    const stream = streamFrom([{ value: 99 }]);

    const task = makeTask([group], 'task', {
      streams: [stream],
    });
    const boom = new Error('boom');
    const failingTask = makeTask([group], () => {
      throw boom;
    });

    const workQueue = await collectWorkRun({
      groups: [group],
      tasks: [task, failingTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [group],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group,
          error: boom,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('promotes a stream with multiple parents when only a single parent fails', async () => {
    const groupA: TestGroup = { parent: undefined };
    const groupB: TestGroup = { parent: undefined };
    const sharedStream = streamFrom([{ value: 99 }]);

    const sharedTask = makeTask([groupA, groupB], 'shared', {
      streams: [sharedStream],
    });
    const boom = new Error('boom');
    const failingTask = makeTask([groupA], () => {
      throw boom;
    });
    const slowTaskB = makeTask([groupB], async () => {
      await resolveOnNextTick();
      return { value: 'B-resolved' };
    });

    const workQueue = await collectWorkRun({
      groups: [groupA, groupB],
      tasks: [sharedTask, failingTask, slowTaskB],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [groupA, groupB],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group: groupA,
          error: boom,
        },
        {
          kind: 'GROUP_VALUES',
          group: groupB,
          values: ['shared', 'B-resolved'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: groupB,
          newStreams: [sharedStream],
          newGroups: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream: sharedStream,
          values: [99],
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_SUCCESS',
          stream: sharedStream,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('emits stream items followed by success', async () => {
    const stream = streamFrom([{ value: 1 }, { value: 2 }, { value: 3 }]);

    const workQueue = await collectWorkRun({ streams: [stream] });

    expect(workQueue).to.deep.equal({
      initialGroups: [],
      initialStreams: [stream],
      events: [
        {
          kind: 'STREAM_VALUES',
          stream,
          values: [1],
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream,
          values: [2],
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream,
          values: [3],
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('handles batched stream items', async () => {
    const spawned: TestGroup = { parent: undefined };
    const spawnedTask = makeTask([spawned], 'spawned-from-stream');

    const stream = streamFrom(
      [
        { value: 1 },
        {
          value: 2,
          work: { groups: [spawned], tasks: [spawnedTask] },
        },
      ],
      { initialCapacity: 2 },
    );

    const workQueue = await collectWorkRun({ streams: [stream] });

    expect(workQueue).to.deep.equal({
      initialGroups: [],
      initialStreams: [stream],
      events: [
        {
          kind: 'STREAM_VALUES',
          stream,
          values: [1, 2],
          newGroups: [spawned],
          newStreams: [],
        },
        {
          kind: 'GROUP_VALUES',
          group: spawned,
          values: ['spawned-from-stream'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: spawned,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('emits stream failure when the iterator throws', async () => {
    const brokenStreamError = new Error('broken stream');
    const failingStream = streamFrom([{ value: 42 }], {
      throwAfter: true,
      error: brokenStreamError,
    });

    const workQueue = await collectWorkRun({ streams: [failingStream] });

    expect(workQueue).to.deep.equal({
      initialGroups: [],
      initialStreams: [failingStream],
      events: [
        {
          kind: 'STREAM_VALUES',
          stream: failingStream,
          values: [42],
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_FAILURE',
          stream: failingStream,
          error: brokenStreamError,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('emits stream success in a later payload when stream is slow to stop', async () => {
    const stream: TestStream = {
      queue: new Queue<TestStreamItem>(async ({ push, stop }) => {
        push({ value: 1 });
        const { promise: delay, resolve } =
          // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
          promiseWithResolvers<void>();
        setTimeout(resolve, 0);
        await delay;

        stop();
      }, 1),
    };

    const workQueue = await collectWorkRun({
      streams: [stream],
    });

    expect(workQueue.events).to.deep.equal([
      {
        kind: 'STREAM_VALUES',
        stream,
        values: [1],
        newGroups: [],
        newStreams: [],
      },
      { kind: 'STREAM_SUCCESS', stream },
      { kind: 'WORK_QUEUE_TERMINATION' },
    ]);
  });

  it('emits late root groups and streams immediately when triggered from stream', async () => {
    const initial: TestGroup = { parent: undefined };
    const lateGroup: TestGroup = { parent: undefined };

    const lateTask = makeTask([lateGroup], 'late');
    const secondaryStream = streamFrom([{ value: 9 }]);
    const triggerStream = streamFrom([
      {
        value: 0,
        work: {
          groups: [lateGroup],
          tasks: [lateTask],
          streams: [secondaryStream],
        },
      },
    ]);

    const initialTask = makeTask([initial], 'initial');

    const workQueue = await collectWorkRun({
      groups: [initial],
      tasks: [initialTask],
      streams: [triggerStream],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [initial],
      initialStreams: [triggerStream],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: initial,
          values: ['initial'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: initial,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream: triggerStream,
          values: [0],
          newGroups: [lateGroup],
          newStreams: [secondaryStream],
        },
        {
          kind: 'GROUP_VALUES',
          group: lateGroup,
          values: ['late'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: lateGroup,
          newGroups: [],
          newStreams: [],
        },
        {
          kind: 'STREAM_VALUES',
          stream: secondaryStream,
          values: [9],
          newGroups: [],
          newStreams: [],
        },
        { kind: 'STREAM_SUCCESS', stream: triggerStream },
        { kind: 'STREAM_SUCCESS', stream: secondaryStream },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });
  it('handles tasks that are started manually before they complete', async () => {
    const group: TestGroup = { parent: undefined };
    const computation = new Computation(async () => {
      await resolveOnNextTick();
      return { value: 'primed' };
    });
    const primedTask = {
      groups: [group],
      computation,
    };

    computation.prime();

    const workQueue = await collectWorkRun({
      groups: [group],
      tasks: [primedTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [group],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group,
          values: ['primed'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('propagates failures for tasks started manually', async () => {
    const group: TestGroup = { parent: undefined };
    const primedFailure = new Error('primed failure');
    const computation = new Computation(async () => {
      await resolveOnNextTick();
      throw primedFailure;
    });
    const primedTask = {
      groups: [group],
      computation,
    };

    computation.prime();

    const workQueue = await collectWorkRun({
      groups: [group],
      tasks: [primedTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [group],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_FAILURE',
          group,
          error: primedFailure,
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('skips groups with no tasks and promotes descendants', async () => {
    const root: TestGroup = { parent: undefined };
    const emptyParent: TestGroup = { parent: root };
    const leaf: TestGroup = { parent: emptyParent };

    const leafTask = makeTask([leaf], 'leaf');

    const workQueue = await collectWorkRun({
      groups: [root, emptyParent, leaf],
      tasks: [leafTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [leaf],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group: leaf,
          values: ['leaf'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group: leaf,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('handles tasks that are already settled before being queued', async () => {
    const group: TestGroup = { parent: undefined };
    const computation = new Computation(() => ({
      value: 'eager',
    }));
    const eagerTask = {
      groups: [group],
      computation,
    };

    computation.prime();

    const workQueue = await collectWorkRun({
      groups: [group],
      tasks: [eagerTask],
    });

    expect(workQueue).to.deep.equal({
      initialGroups: [group],
      initialStreams: [],
      events: [
        {
          kind: 'GROUP_VALUES',
          group,
          values: ['eager'],
        },
        {
          kind: 'GROUP_SUCCESS',
          group,
          newGroups: [],
          newStreams: [],
        },
        { kind: 'WORK_QUEUE_TERMINATION' },
      ],
    });
  });

  it('cancels nested work when the events iterator is returned early', async () => {
    const root: TestGroup = { parent: undefined };
    const child: TestGroup = { parent: root };
    const rootStream = streamFrom([{ value: 1 }]);

    let childStreamCancelled = false;
    const { promise: childStreamCleanup, resolve: resolveChildStreamCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const childStreamQueue = new Queue<TestStreamItem>(({ onStop }) => {
      onStop(() => {
        childStreamCancelled = true;
        return childStreamCleanup;
      });
    });
    const childStream: TestStream = { queue: childStreamQueue };

    let childTaskCancelled = false;
    const { promise: childTaskCleanup, resolve: resolveChildTaskCleanup } =
      // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
      promiseWithResolvers<void>();
    const childTask: Task<
      TestTaskValue,
      TestStreamItemValue,
      TestGroup,
      TestStream
    > = {
      groups: [root],
      computation: new Computation(
        () =>
          new Promise(() => {
            // never resolves
          }),
        () => {
          childTaskCancelled = true;
          return childTaskCleanup;
        },
      ),
    };

    const rootTask = makeTask([root], () => ({
      value: 'root',
      work: { streams: [childStream] },
    }));

    const workQueue = createWorkQueue({
      groups: [root, child],
      tasks: [rootTask, childTask],
      streams: [rootStream],
    });

    const { initialGroups, initialStreams, events } = workQueue;
    const iterator = events[Symbol.asyncIterator]();
    expect(initialGroups).to.deep.equal([root]);
    expect(initialStreams).to.deep.equal([rootStream]);
    expect(await iterator.next()).to.deep.equal({
      value: [
        {
          kind: 'STREAM_VALUES',
          stream: rootStream,
          values: [1],
          newGroups: [],
          newStreams: [],
        },
      ],
      done: false,
    });
    const returnPromise = iterator.return();

    await resolveOnNextTick();

    resolveChildStreamCleanup();
    resolveChildTaskCleanup();

    expect(await returnPromise).to.deep.equal({
      value: undefined,
      done: true,
    });

    expect(childTaskCancelled).to.equal(true);
    expect(childStreamCancelled).to.equal(true);
  });

  it('forwards throw reason when cancelling nested work', async () => {
    const root: TestGroup = { parent: undefined };
    const rootStream = streamFrom([{ value: 1 }]);
    const abortReason = new Error('Abort nested work');

    let childStreamCancelReason: unknown;
    const childStreamQueue = new Queue<TestStreamItem>(({ onStop }) => {
      onStop((reason) => {
        childStreamCancelReason = reason;
      });
    });
    const childStream: TestStream = { queue: childStreamQueue };

    let childTaskCancelReason: unknown;
    const childTask: Task<
      TestTaskValue,
      TestStreamItemValue,
      TestGroup,
      TestStream
    > = {
      groups: [root],
      computation: new Computation(
        () =>
          new Promise(() => {
            // never resolves
          }),
        (reason) => {
          childTaskCancelReason = reason;
        },
      ),
    };

    const rootTask = makeTask([root], () => ({
      value: 'root',
      work: { streams: [childStream] },
    }));

    const workQueue = createWorkQueue({
      groups: [root],
      tasks: [rootTask, childTask],
      streams: [rootStream],
    });

    const iterator = workQueue.events[Symbol.asyncIterator]();
    await iterator.next();

    await expectPromise(iterator.throw(abortReason)).toRejectWith(
      'Abort nested work',
    );

    await resolveOnNextTick();

    expect(childTaskCancelReason).to.equal(abortReason);
    expect(childStreamCancelReason).to.equal(abortReason);
  });
});
