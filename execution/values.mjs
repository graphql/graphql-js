import { truncateString } from "../jsutils/inspect.mjs";
import { invariant } from "../jsutils/invariant.mjs";
import { printPathArray } from "../jsutils/printPathArray.mjs";
import { SuggestionBudget } from "../jsutils/suggestionList.mjs";
import { ensureGraphQLError } from "../error/ensureGraphQLError.mjs";
import { GraphQLError } from "../error/GraphQLError.mjs";
import { Kind } from "../language/kinds.mjs";
import { isArgument, isNonNullType, isRequiredArgument, } from "../type/definition.mjs";
import { validateDefaultInput } from "../type/validate.mjs";
import { coerceDefaultValue, coerceInputLiteral, coerceInputValue, } from "../utilities/coerceInputValue.mjs";
import { validateInputLiteral, validateInputValue, } from "../utilities/validateInputValue.mjs";
import { getVariableSignature } from "./getVariableSignature.mjs";
export function getVariableValues(schema, varDefNodes, inputs, options) {
    const errors = [];
    const maxErrors = options?.maxErrors;
    try {
        const variableValues = coerceVariableValues(schema, varDefNodes, inputs, (error) => {
            if (maxErrors != null && errors.length >= maxErrors) {
                throw new GraphQLError('Too many errors processing variables, error limit reached. Execution aborted.');
            }
            errors.push(error);
        }, options?.hideSuggestions);
        if (errors.length === 0) {
            return { variableValues };
        }
    }
    catch (error) {
        errors.push(ensureGraphQLError(error));
    }
    return { errors };
}
function coerceVariableValues(schema, varDefNodes, inputs, onError, hideSuggestions) {
    const suggestionBudget = new SuggestionBudget();
    const sources = Object.create(null);
    const coerced = Object.create(null);
    for (const varDefNode of varDefNodes) {
        const varSignature = getVariableSignature(schema, varDefNode);
        if (varSignature instanceof GraphQLError) {
            onError(varSignature);
            continue;
        }
        const { name: varName, type: varType } = varSignature;
        const value = Object.hasOwn(inputs, varName) ? inputs[varName] : undefined;
        if (value === undefined) {
            sources[varName] = { signature: varSignature };
            if (varDefNode.defaultValue) {
                maybeUseDefaultValue(coerced, varName, varSignature, (error, path) => {
                    onError(new GraphQLError(`Variable "$${truncateString(varName)}" has invalid default value${printPathArray(path)}: ${error.message}`, { nodes: varDefNode, originalError: error }));
                }, hideSuggestions, suggestionBudget);
                continue;
            }
            else if (!isNonNullType(varType)) {
                continue;
            }
        }
        else {
            sources[varName] = { signature: varSignature, value };
        }
        const coercedValue = coerceInputValue(value, varType);
        if (coercedValue !== undefined) {
            coerced[varName] = coercedValue;
        }
        else {
            let reportedValidationError = false;
            validateInputValue(value, varType, (error, path) => {
                reportedValidationError = true;
                onError(new GraphQLError(`Variable "$${truncateString(varName)}" has invalid value${printPathArray(path)}: ${error.message}`, { nodes: varDefNode, originalError: error }));
            }, hideSuggestions, suggestionBudget);
            if (!reportedValidationError) {
                onError(new GraphQLError(`Variable "$${truncateString(varName)}" has invalid value for type "${varType}".`, { nodes: varDefNode }));
            }
        }
    }
    return { sources, coerced };
}
function maybeUseDefaultValue(coercedValues, name, inputValue, onError, hideSuggestions, suggestionBudget) {
    try {
        const coercedDefaultValue = coerceDefaultValue(inputValue);
        if (coercedDefaultValue !== undefined) {
            coercedValues[name] = coercedDefaultValue;
        }
    }
    catch (error) {
        const defaultInput = inputValue.default;
        if (defaultInput === undefined) {
            throw error;
        }
        let reportedValidationError = false;
        validateDefaultInput(defaultInput, inputValue.type, (defaultError, path) => {
            reportedValidationError = true;
            onError(defaultError, path);
        }, hideSuggestions, suggestionBudget);
        if (!reportedValidationError) {
            onError(ensureGraphQLError(error), []);
        }
    }
}
export function getFragmentVariableValues(fragmentSpreadNode, fragmentSignatures, variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget) {
    const argNodeMap = getArgumentNodeMap(fragmentSpreadNode.arguments);
    const sources = Object.create(null);
    const coerced = Object.create(null);
    for (const [varName, varSignature] of Object.entries(fragmentSignatures)) {
        const value = coerceArgument(coerced, fragmentSpreadNode, varName, varSignature, argNodeMap?.get(varName), variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget);
        sources[varName] =
            value === undefined
                ? { signature: varSignature }
                : fragmentVariableValues == null
                    ? { signature: varSignature, value }
                    : { signature: varSignature, value, fragmentVariableValues };
    }
    return { sources, coerced };
}
export function getArgumentValues(def, node, variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget) {
    const coercedValues = Object.create(null);
    if (def.args.length === 0) {
        return coercedValues;
    }
    const argNodeMap = getArgumentNodeMap(node.arguments);
    for (const argDef of def.args) {
        const name = argDef.name;
        coerceArgument(coercedValues, node, name, argDef, argNodeMap?.get(name), variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget);
    }
    return coercedValues;
}
function getArgumentNodeMap(argumentNodes) {
    if (argumentNodes == null || argumentNodes.length === 0) {
        return;
    }
    const map = new Map();
    for (const node of argumentNodes) {
        map.set(node.name.value, node);
    }
    return map;
}
function coerceArgument(coercedValues, node, argName, argDef, argumentNode, variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget) {
    const argType = argDef.type;
    const onArgDefaultValueError = (error, path) => {
        throw new GraphQLError(`${printArgumentOrFragmentVariable(argDef, node)} has invalid default value${printPathArray(path)}: ${error.message}`, { nodes: node, originalError: error });
    };
    if (!argumentNode) {
        if (isRequiredArgument(argDef)) {
            throw new GraphQLError(`${printArgumentOrFragmentVariable(argDef, node)} of required type "${argType}" was not provided.`, { nodes: node });
        }
        maybeUseDefaultValue(coercedValues, argName, argDef, onArgDefaultValueError, hideSuggestions, suggestionBudget);
        return;
    }
    const valueNode = argumentNode.value;
    if (valueNode.kind === Kind.VARIABLE) {
        const variableName = valueNode.name.value;
        const scopedVariableValues = fragmentVariableValues?.sources[variableName]
            ? fragmentVariableValues
            : variableValues;
        if ((scopedVariableValues == null ||
            !Object.hasOwn(scopedVariableValues.coerced, variableName)) &&
            !isRequiredArgument(argDef)) {
            maybeUseDefaultValue(coercedValues, argName, argDef, onArgDefaultValueError, hideSuggestions, suggestionBudget);
            return;
        }
    }
    const coercedValue = coerceInputLiteral(valueNode, argType, variableValues, fragmentVariableValues);
    if (coercedValue === undefined) {
        validateInputLiteral(valueNode, argType, (error, path) => {
            throw new GraphQLError(`${printArgumentOrFragmentVariable(argDef, node)} has invalid value${printPathArray(path)}: ${error.message}`, {
                nodes: error.nodes,
                source: error.source,
                positions: error.positions,
                path: error.path,
                originalError: error,
            });
        }, variableValues, fragmentVariableValues, hideSuggestions, suggestionBudget);
        invariant(false, 'Invalid argument');
    }
    coercedValues[argName] = coercedValue;
    return valueNode;
}
function printArgumentOrFragmentVariable(argDef, node) {
    return isArgument(argDef)
        ? `Argument "${argDef}"`
        : `Variable "$${truncateString(argDef.name)}" defined by fragment "${truncateString(node.name.value)}"`;
}
export function getDirectiveValues(directiveDef, node, variableValues, fragmentVariableValues, hideSuggestions) {
    const directiveNode = node.directives?.find((directive) => directive.name.value === directiveDef.name);
    if (directiveNode) {
        return getArgumentValues(directiveDef, directiveNode, variableValues, fragmentVariableValues, hideSuggestions);
    }
}
//# sourceMappingURL=values.mjs.map