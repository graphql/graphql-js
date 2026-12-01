"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.graphql = graphql;
exports.graphqlSync = graphqlSync;
const ignoreRejection_ts_1 = require("./jsutils/ignoreRejection.js");
const isPromise_ts_1 = require("./jsutils/isPromise.js");
const ensureGraphQLError_ts_1 = require("./error/ensureGraphQLError.js");
const validate_ts_1 = require("./type/validate.js");
const execute_ts_1 = require("./execution/execute.js");
const SynchronousExecutor_ts_1 = require("./execution/SynchronousExecutor.js");
const harness_ts_1 = require("./harness.js");
async function graphql(args) {
    const harness = args.harness ?? harness_ts_1.defaultHarness;
    const { schema } = args;
    let document = parseRequest(args, harness);
    if ((0, isPromise_ts_1.isPromiseLike)(document)) {
        try {
            document = await document;
        }
        catch (syntaxError) {
            return { errors: [(0, ensureGraphQLError_ts_1.ensureGraphQLError)(syntaxError)] };
        }
    }
    if (!('kind' in document)) {
        return document;
    }
    let errors = harness.validate(schema, document, args.rules, args);
    if ((0, isPromise_ts_1.isPromiseLike)(errors)) {
        errors = await errors;
    }
    if (errors.length > 0) {
        return { errors };
    }
    return harness.execute({ ...args, document });
}
function graphqlSync(args) {
    const harness = args.harness ?? harness_ts_1.defaultHarness;
    const document = requireSynchronous(parseRequest(args, harness));
    if (!('kind' in document)) {
        return document;
    }
    const errors = requireSynchronous(harness.validate(args.schema, document, args.rules, args));
    if (errors.length > 0) {
        return { errors };
    }
    const executionArgs = { ...args, document };
    return harness.execute === execute_ts_1.execute
        ? (0, execute_ts_1.executeSyncImpl)(executionArgs, true)
        : requireSynchronous(harness.execute(executionArgs));
}
function requireSynchronous(value) {
    if ((0, isPromise_ts_1.isPromiseLike)(value)) {
        (0, ignoreRejection_ts_1.ignoreRejection)(value);
        throw new Error(SynchronousExecutor_ts_1.SYNC_EXECUTION_ERROR);
    }
    return value;
}
function parseRequest(args, harness) {
    const errors = (0, validate_ts_1.validateSchema)(args.schema);
    if (errors.length > 0) {
        return { errors };
    }
    try {
        return harness.parse(args.source, args);
    }
    catch (syntaxError) {
        return { errors: [(0, ensureGraphQLError_ts_1.ensureGraphQLError)(syntaxError)] };
    }
}
//# sourceMappingURL=graphql.js.map