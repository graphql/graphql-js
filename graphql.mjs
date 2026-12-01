import { ignoreRejection } from "./jsutils/ignoreRejection.mjs";
import { isPromiseLike } from "./jsutils/isPromise.mjs";
import { ensureGraphQLError } from "./error/ensureGraphQLError.mjs";
import { validateSchema } from "./type/validate.mjs";
import { execute, executeSyncImpl } from "./execution/execute.mjs";
import { SYNC_EXECUTION_ERROR } from "./execution/SynchronousExecutor.mjs";
import { defaultHarness } from "./harness.mjs";
export async function graphql(args) {
    const harness = args.harness ?? defaultHarness;
    const { schema } = args;
    let document = parseRequest(args, harness);
    if (isPromiseLike(document)) {
        try {
            document = await document;
        }
        catch (syntaxError) {
            return { errors: [ensureGraphQLError(syntaxError)] };
        }
    }
    if (!('kind' in document)) {
        return document;
    }
    let errors = harness.validate(schema, document, args.rules, args);
    if (isPromiseLike(errors)) {
        errors = await errors;
    }
    if (errors.length > 0) {
        return { errors };
    }
    return harness.execute({ ...args, document });
}
export function graphqlSync(args) {
    const harness = args.harness ?? defaultHarness;
    const document = requireSynchronous(parseRequest(args, harness));
    if (!('kind' in document)) {
        return document;
    }
    const errors = requireSynchronous(harness.validate(args.schema, document, args.rules, args));
    if (errors.length > 0) {
        return { errors };
    }
    const executionArgs = { ...args, document };
    return harness.execute === execute
        ? executeSyncImpl(executionArgs, true)
        : requireSynchronous(harness.execute(executionArgs));
}
function requireSynchronous(value) {
    if (isPromiseLike(value)) {
        ignoreRejection(value);
        throw new Error(SYNC_EXECUTION_ERROR);
    }
    return value;
}
function parseRequest(args, harness) {
    const errors = validateSchema(args.schema);
    if (errors.length > 0) {
        return { errors };
    }
    try {
        return harness.parse(args.source, args);
    }
    catch (syntaxError) {
        return { errors: [ensureGraphQLError(syntaxError)] };
    }
}
//# sourceMappingURL=graphql.mjs.map