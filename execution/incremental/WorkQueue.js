"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createWorkQueue = createWorkQueue;
const ignoreRejection_ts_1 = require("../../jsutils/ignoreRejection.js");
const isPromise_ts_1 = require("../../jsutils/isPromise.js");
const Queue_ts_1 = require("./Queue.js");
function createWorkQueue(initialWork) {
    const rootGroups = new Set();
    const rootStreams = new Set();
    const startCallbacks = [];
    const groupNodes = new Map();
    const taskResults = new Map();
    let pushGraphEvent;
    let stopGraphEvents;
    const nonEmptyInitialRootGroups = pruneEmptyGroups(addGroupsAndTasks(initialWork));
    const initialRootStreams = initialWork?.streams ?? [];
    for (const group of nonEmptyInitialRootGroups) {
        rootGroups.add(group);
    }
    for (const stream of initialRootStreams) {
        rootStreams.add(stream);
    }
    const queue = new Queue_ts_1.Queue(({ push: _push, stop: _stop, onStop, started }) => {
        pushGraphEvent = _push;
        stopGraphEvents = _stop;
        started.then(() => {
            for (const group of rootGroups) {
                startGroup(group);
            }
            for (const stream of rootStreams) {
                startStream(stream);
            }
        });
        onStop((reason) => cancel(reason));
    }, 1);
    return {
        initialGroups: nonEmptyInitialRootGroups,
        initialStreams: initialRootStreams,
        events: queue.subscribe(handleGraphEvents),
        abort: (reason) => queue.abort(reason),
    };
    function cancel(reason) {
        pushGraphEvent = () => undefined;
        startCallbacks.length = 0;
        const cancelPromises = [];
        for (const group of rootGroups) {
            cancelGroup(group);
        }
        rootGroups.clear();
        for (const stream of rootStreams) {
            collect(stream.queue.abort(reason));
        }
        rootStreams.clear();
        if (cancelPromises.length > 0) {
            return Promise.allSettled(cancelPromises).then(() => undefined);
        }
        function collect(cleanup) {
            if ((0, isPromise_ts_1.isPromiseLike)(cleanup)) {
                cancelPromises.push(cleanup);
            }
        }
        function cancelGroup(group) {
            const groupNode = groupNodes.get(group);
            if (groupNode) {
                for (const task of groupNode.tasks.keys()) {
                    cancelTask(task, reason, collect);
                }
                for (const childGroup of groupNode.childGroups) {
                    cancelGroup(childGroup);
                }
            }
        }
    }
    function cancelTask(task, reason, onCleanup) {
        const taskResult = taskResults.get(task);
        if (taskResult) {
            for (const childStream of taskResult.work?.streams ?? []) {
                onCleanup(childStream.queue.abort(reason));
            }
        }
        else {
            onCleanup(task.computation.abort(reason));
        }
        removeTask(task);
    }
    function addGroupsAndTasks(work) {
        if (!work) {
            return [];
        }
        const { groups, tasks } = work;
        const newGroups = groups ? addGroups(groups) : [];
        if (tasks) {
            for (const task of tasks) {
                addTask(task);
            }
        }
        return newGroups;
    }
    function addGroups(originalGroups) {
        const remainingGroups = new Set(originalGroups);
        const newRootGroups = [];
        for (const group of originalGroups) {
            addGroup(group, remainingGroups, newRootGroups);
        }
        return newRootGroups;
    }
    function addGroup(group, remainingGroups, newRootGroups) {
        if (!remainingGroups.delete(group)) {
            return;
        }
        const parent = group.parent;
        if (parent === undefined) {
            newRootGroups.push(group);
        }
        else {
            addGroup(parent, remainingGroups, newRootGroups);
            const parentNode = groupNodes.get(parent);
            if (!parentNode) {
                return;
            }
            parentNode.childGroups.push(group);
        }
        const groupNode = {
            childGroups: [],
            tasks: new Map(),
            pending: 0,
        };
        groupNodes.set(group, groupNode);
    }
    function addTask(task) {
        const registration = { remainingGroups: 0 };
        for (const group of task.groups) {
            const groupNode = groupNodes.get(group);
            if (groupNode) {
                ++registration.remainingGroups;
                groupNode.tasks.set(task, registration);
                groupNode.pending++;
                if (rootGroups.has(group)) {
                    startCallbacks.push(() => startTask(task));
                }
            }
        }
        if (registration.remainingGroups === 0) {
            (0, ignoreRejection_ts_1.ignoreRejection)(task.computation.abort());
        }
    }
    function pruneEmptyGroups(newGroups, nonEmptyNewGroups = []) {
        for (const newGroup of newGroups) {
            const newGroupState = groupNodes.get(newGroup);
            if (newGroupState) {
                if (newGroupState.tasks.size === 0) {
                    groupNodes.delete(newGroup);
                    pruneEmptyGroups(newGroupState.childGroups, nonEmptyNewGroups);
                }
                else {
                    nonEmptyNewGroups.push(newGroup);
                }
            }
        }
        return nonEmptyNewGroups;
    }
    function startGroup(group) {
        const groupNode = groupNodes.get(group);
        if (groupNode) {
            for (const task of groupNode.tasks.keys()) {
                startTask(task);
            }
        }
    }
    function startTask(task) {
        const alreadyStarted = taskResults.has(task);
        if (!alreadyStarted) {
            taskResults.set(task, undefined);
        }
        try {
            const result = task.computation.result();
            if (alreadyStarted) {
                return;
            }
            if ((0, isPromise_ts_1.isPromiseLike)(result)) {
                result.then((resolved) => {
                    pushGraphEvent({ kind: 'TASK_SUCCESS', task, result: resolved });
                }, (error) => {
                    pushGraphEvent({ kind: 'TASK_FAILURE', task, error });
                });
            }
            else {
                pushGraphEvent({ kind: 'TASK_SUCCESS', task, result });
            }
        }
        catch (error) {
            pushGraphEvent({ kind: 'TASK_FAILURE', task, error });
        }
    }
    async function startStream(stream) {
        try {
            await stream.queue.forEachBatch(async (items) => {
                const pushed = pushGraphEvent({
                    kind: 'STREAM_ITEMS',
                    stream,
                    items,
                });
                if ((0, isPromise_ts_1.isPromise)(pushed)) {
                    await pushed;
                }
            });
            pushGraphEvent({ kind: 'STREAM_SUCCESS', stream });
        }
        catch (error) {
            pushGraphEvent({ kind: 'STREAM_FAILURE', stream, error });
        }
    }
    function handleGraphEvents(graphEvents) {
        const workQueueEvents = [];
        for (const graphEvent of graphEvents) {
            switch (graphEvent.kind) {
                case 'TASK_SUCCESS':
                    workQueueEvents.push(...taskSuccess(graphEvent));
                    break;
                case 'TASK_FAILURE':
                    workQueueEvents.push(...taskFailure(graphEvent));
                    break;
                case 'STREAM_ITEMS':
                    workQueueEvents.push(...streamItems(graphEvent));
                    break;
                case 'STREAM_SUCCESS':
                    if (rootStreams.delete(graphEvent.stream)) {
                        workQueueEvents.push(graphEvent);
                    }
                    break;
                case 'STREAM_FAILURE':
                    rootStreams.delete(graphEvent.stream);
                    workQueueEvents.push(graphEvent);
                    break;
            }
            for (const start of startCallbacks) {
                start();
            }
            startCallbacks.length = 0;
        }
        if (rootGroups.size === 0 && rootStreams.size === 0) {
            stopGraphEvents();
            workQueueEvents.push({ kind: 'WORK_QUEUE_TERMINATION' });
        }
        return workQueueEvents.length > 0 ? workQueueEvents : undefined;
    }
    function taskSuccess(graphEvent) {
        const { task, result } = graphEvent;
        if (!taskResults.has(task)) {
            return [];
        }
        taskResults.set(task, result);
        addGroupsAndTasks(result.work);
        const groupEvents = [];
        const newGroups = [];
        const newStreams = [];
        for (const group of task.groups) {
            const groupNode = groupNodes.get(group);
            if (groupNode) {
                groupNode.pending--;
                maybeFinishGroup(group, groupNode, groupEvents, newGroups, newStreams);
            }
        }
        for (const group of newGroups) {
            registerGroup(group);
            const groupNode = groupNodes.get(group);
            if (groupNode) {
                maybeFinishGroup(group, groupNode, groupEvents, newGroups, newStreams);
            }
        }
        for (const stream of newStreams) {
            registerStream(stream);
        }
        return groupEvents;
    }
    function registerGroup(group) {
        rootGroups.add(group);
        startCallbacks.push(() => startGroup(group));
    }
    function registerStream(stream) {
        rootStreams.add(stream);
        startCallbacks.push(() => {
            startStream(stream);
        });
    }
    function taskFailure(graphEvent) {
        const { task, error } = graphEvent;
        if (!taskResults.has(task)) {
            return [];
        }
        const groupFailureEvents = [];
        for (const group of task.groups) {
            const groupNode = groupNodes.get(group);
            if (groupNode && rootGroups.has(group)) {
                groupFailureEvents.push(finishGroupFailure(group, groupNode, error));
            }
        }
        return groupFailureEvents;
    }
    function streamItems(graphEvent) {
        const { stream, items } = graphEvent;
        const values = [];
        const newGroups = [];
        const newStreams = [];
        for (const { value, work } of items) {
            values.push(value);
            if (!work) {
                continue;
            }
            for (const group of pruneEmptyGroups(addGroupsAndTasks(work))) {
                registerGroup(group);
                newGroups.push(group);
            }
            for (const childStream of work.streams ?? []) {
                registerStream(childStream);
                newStreams.push(childStream);
            }
        }
        const streamValuesEvent = {
            kind: 'STREAM_VALUES',
            stream,
            values,
            newGroups,
            newStreams,
        };
        if (stream.queue.isStopped()) {
            rootStreams.delete(stream);
            return [streamValuesEvent, { kind: 'STREAM_SUCCESS', stream }];
        }
        return [streamValuesEvent];
    }
    function maybeFinishGroup(group, groupNode, groupEvents, groupsToStart, streamsToStart) {
        if (groupNode.pending !== 0 || !rootGroups.has(group)) {
            return;
        }
        groupNodes.delete(group);
        const values = [];
        const newStreams = [];
        for (const task of groupNode.tasks.keys()) {
            const taskResult = taskResults.get(task);
            if (taskResult) {
                const { value, work } = taskResult;
                if (value !== undefined) {
                    values.push(value);
                }
                for (const childStream of work?.streams ?? []) {
                    newStreams.push(childStream);
                }
                removeTask(task);
            }
        }
        const newGroups = pruneEmptyGroups(groupNode.childGroups);
        rootGroups.delete(group);
        if (values.length > 0) {
            groupEvents.push({ kind: 'GROUP_VALUES', group, values });
        }
        groupEvents.push({ kind: 'GROUP_SUCCESS', group, newGroups, newStreams });
        groupsToStart.push(...newGroups);
        streamsToStart.push(...newStreams);
    }
    function finishGroupFailure(group, groupNode, error) {
        removeGroup(group, groupNode, error);
        return { kind: 'GROUP_FAILURE', group, error };
    }
    function removeGroup(group, groupNode, reason) {
        rootGroups.delete(group);
        groupNodes.delete(group);
        for (const [task, registration] of groupNode.tasks) {
            if (--registration.remainingGroups === 0) {
                cancelTask(task, reason, ignoreRejection_ts_1.ignoreRejection);
            }
        }
        for (const childGroup of groupNode.childGroups) {
            const childGroupState = groupNodes.get(childGroup);
            if (childGroupState) {
                removeGroup(childGroup, childGroupState, reason);
            }
        }
    }
    function removeTask(task) {
        for (const group of task.groups) {
            const groupNode = groupNodes.get(group);
            groupNode?.tasks.delete(task);
        }
        taskResults.delete(task);
    }
}
//# sourceMappingURL=WorkQueue.js.map