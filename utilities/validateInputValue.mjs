import { didYouMean } from "../jsutils/didYouMean.mjs";
import { enumerableKeys } from "../jsutils/enumerableKeys.mjs";
import { inspect, truncateString } from "../jsutils/inspect.mjs";
import { isIterableObject } from "../jsutils/isIterableObject.mjs";
import { isObjectLike } from "../jsutils/isObjectLike.mjs";
import { keyMap } from "../jsutils/keyMap.mjs";
import { addPath, pathToArray } from "../jsutils/Path.mjs";
import { SuggestionBudget, suggestionList } from "../jsutils/suggestionList.mjs";
import { ensureGraphQLError } from "../error/ensureGraphQLError.mjs";
import { GraphQLError } from "../error/GraphQLError.mjs";
import { Kind } from "../language/kinds.mjs";
import { isConstValueNode } from "../language/predicates.mjs";
import { printForError as print } from "../language/printer.mjs";
import { assertLeafType, isEnumType, isInputObjectType, isListType, isNonNullType, isRequiredInputField, } from "../type/definition.mjs";
import { replaceVariables } from "./replaceVariables.mjs";
export function validateInputValue(inputValue, type, onError, hideSuggestions, suggestionBudget = new SuggestionBudget()) {
    validateInputValueImpl(inputValue, type, onError, hideSuggestions, suggestionBudget, undefined);
}
function validateInputValueImpl(inputValue, type, onError, hideSuggestions, suggestionBudget, path) {
    if (isNonNullType(type)) {
        if (inputValue === undefined) {
            reportInvalidValue(onError, `Expected a value of non-null type "${type}" to be provided.`, path);
            return;
        }
        if (inputValue === null) {
            reportInvalidValue(onError, `Expected value of non-null type "${type}" not to be null.`, path);
            return;
        }
        return validateInputValueImpl(inputValue, type.ofType, onError, hideSuggestions, suggestionBudget, path);
    }
    if (inputValue == null) {
        return null;
    }
    if (isListType(type)) {
        if (!isIterableObject(inputValue)) {
            validateInputValueImpl(inputValue, type.ofType, onError, hideSuggestions, suggestionBudget, path);
        }
        else {
            let index = 0;
            for (const itemValue of inputValue) {
                validateInputValueImpl(itemValue, type.ofType, onError, hideSuggestions, suggestionBudget, addPath(path, index++, undefined));
            }
        }
    }
    else if (isInputObjectType(type)) {
        if (!isObjectLike(inputValue) || Array.isArray(inputValue)) {
            reportInvalidValue(onError, `Expected value of type "${type}" to be an object, found: ${inspect(inputValue)}.`, path);
            return;
        }
        const fieldDefs = type.getFields();
        let printedValue;
        let matchedFieldCount = 0;
        let nullField;
        for (const field of Object.values(fieldDefs)) {
            const fieldValue = inputValue[field.name];
            if (fieldValue === undefined) {
                if (isRequiredInputField(field)) {
                    reportInvalidValue(onError, `Expected value of type "${type}" to include required field "${field.name}", found: ${(printedValue ??= inspect(inputValue))}.`, path);
                }
            }
            else {
                matchedFieldCount++;
                const result = validateInputValueImpl(fieldValue, field.type, onError, hideSuggestions, suggestionBudget, addPath(path, field.name, type.name));
                if (result === null) {
                    nullField = field.name;
                }
            }
        }
        let suppliedKeyCount = 0;
        for (const fieldName of Object.keys(inputValue)) {
            if (Object.hasOwn(fieldDefs, fieldName)) {
                if (type.isOneOf && inputValue[fieldName] !== undefined) {
                    suppliedKeyCount++;
                }
            }
            else if (inputValue[fieldName] !== undefined) {
                const suggestion = suggestInputField(fieldDefs, fieldName, hideSuggestions, suggestionBudget);
                reportInvalidValue(onError, `Expected value of type "${type}" not to include unknown field "${truncateString(fieldName)}"${suggestion ? `.${suggestion} Found` : ', found'}: ${(printedValue ??= inspect(inputValue))}.`, path);
            }
        }
        if (type.isOneOf) {
            if (suppliedKeyCount !== 1 || matchedFieldCount !== 1) {
                reportInvalidValue(onError, getOneOfInputObjectErrorMessage(type), path);
            }
            else if (nullField !== undefined) {
                reportInvalidValue(onError, getOneOfInputObjectErrorMessage(type), addPath(path, nullField, type.name));
            }
        }
    }
    else {
        const leafType = assertLeafType(type);
        let result;
        let caughtError;
        let originalError;
        try {
            result = isEnumType(leafType)
                ? leafType.coerceInputValue(inputValue, hideSuggestions, suggestionBudget)
                : leafType.coerceInputValue(inputValue);
        }
        catch (error) {
            if (error instanceof GraphQLError) {
                onError(error, pathToArray(path));
                return;
            }
            caughtError = error;
            originalError = ensureGraphQLError(error);
        }
        if (result === undefined) {
            reportInvalidValue(onError, getInvalidScalarMessage(type, inspect(inputValue), caughtError), path, originalError);
        }
        else if (result === null) {
            return null;
        }
    }
}
function suggestInputField(fields, fieldName, hideSuggestions, budget) {
    return hideSuggestions || budget.exhausted
        ? ''
        : didYouMean(suggestionList(fieldName, enumerableKeys(fields), budget));
}
function reportInvalidValue(onError, message, path, originalError) {
    onError(new GraphQLError(message, { originalError }), pathToArray(path));
}
export function validateInputLiteral(valueNode, type, onError, variables, fragmentVariableValues, hideSuggestions, suggestionBudget = new SuggestionBudget()) {
    const context = {
        static: !variables && !fragmentVariableValues,
        suggestionBudget,
        onError,
        variables,
        fragmentVariableValues,
    };
    validateInputLiteralImpl(context, valueNode, type, hideSuggestions, undefined);
}
function validateInputLiteralImpl(context, valueNode, type, hideSuggestions, path) {
    if (valueNode.kind === Kind.VARIABLE) {
        if (context.static) {
            return;
        }
        const scopedVariableValues = getScopedVariableValues(context, valueNode);
        const value = scopedVariableValues?.coerced[valueNode.name.value];
        if (isNonNullType(type)) {
            if (value === undefined) {
                reportInvalidLiteral(context.onError, `Expected variable "$${truncateString(valueNode.name.value)}" provided to type "${type}" to provide a runtime value.`, valueNode, path);
            }
            else if (value === null) {
                reportInvalidLiteral(context.onError, `Expected variable "$${truncateString(valueNode.name.value)}" provided to non-null type "${type}" not to be null.`, valueNode, path);
            }
        }
        return;
    }
    if (isNonNullType(type)) {
        if (valueNode.kind === Kind.NULL) {
            reportInvalidLiteral(context.onError, `Expected value of non-null type "${type}" not to be null.`, valueNode, path);
            return;
        }
        return validateInputLiteralImpl(context, valueNode, type.ofType, hideSuggestions, path);
    }
    if (valueNode.kind === Kind.NULL) {
        return null;
    }
    if (isListType(type)) {
        if (valueNode.kind !== Kind.LIST) {
            validateInputLiteralImpl(context, valueNode, type.ofType, hideSuggestions, path);
        }
        else {
            let index = 0;
            for (const itemNode of valueNode.values) {
                validateInputLiteralImpl(context, itemNode, type.ofType, hideSuggestions, addPath(path, index++, undefined));
            }
        }
    }
    else if (isInputObjectType(type)) {
        if (valueNode.kind !== Kind.OBJECT) {
            reportInvalidLiteral(context.onError, `Expected value of type "${type}" to be an object, found: ${print(valueNode)}.`, valueNode, path);
            return;
        }
        const fieldDefs = type.getFields();
        const fieldNodes = keyMap(valueNode.fields, (field) => field.name.value);
        let printedValue;
        let nullField;
        for (const field of Object.values(fieldDefs)) {
            const fieldNode = fieldNodes[field.name];
            if (fieldNode === undefined) {
                if (isRequiredInputField(field)) {
                    reportInvalidLiteral(context.onError, `Expected value of type "${type}" to include required field "${field.name}", found: ${(printedValue ??= print(valueNode))}.`, valueNode, path);
                }
            }
            else {
                const fieldValueNode = fieldNode.value;
                if (fieldValueNode.kind === Kind.VARIABLE && !context.static) {
                    const scopedVariableValues = getScopedVariableValues(context, fieldValueNode);
                    const variableName = fieldValueNode.name.value;
                    const value = scopedVariableValues?.coerced[variableName];
                    if (type.isOneOf) {
                        if (value === undefined) {
                            reportInvalidLiteral(context.onError, `Expected variable "$${truncateString(variableName)}" provided to field "${field.name}" for OneOf Input Object type "${type}" to provide a runtime value.`, valueNode, path);
                        }
                        else if (value === null) {
                            reportInvalidLiteral(context.onError, `Expected variable "$${truncateString(variableName)}" provided to field "${field.name}" for OneOf Input Object type "${type}" not to be null.`, valueNode, path);
                        }
                    }
                    else if (value === undefined && !isRequiredInputField(field)) {
                        continue;
                    }
                }
                const result = validateInputLiteralImpl(context, fieldValueNode, field.type, hideSuggestions, addPath(path, field.name, type.name));
                if (result === null) {
                    nullField = fieldNode;
                }
            }
        }
        let providedFieldCount = 0;
        for (const fieldNode of valueNode.fields) {
            const fieldName = fieldNode.name.value;
            if (!Object.hasOwn(fieldDefs, fieldName)) {
                const suggestion = suggestInputField(fieldDefs, fieldName, hideSuggestions, context.suggestionBudget);
                reportInvalidLiteral(context.onError, `Expected value of type "${type}" not to include unknown field "${truncateString(fieldName)}"${suggestion ? `.${suggestion} Found` : ', found'}: ${(printedValue ??= print(valueNode))}.`, fieldNode, path);
            }
            else {
                providedFieldCount++;
            }
        }
        if (type.isOneOf) {
            if (providedFieldCount !== 1) {
                reportInvalidLiteral(context.onError, getOneOfInputObjectErrorMessage(type), valueNode, path);
            }
            else if (nullField !== undefined &&
                (!context.static || isConstValueNode(nullField.value))) {
                reportInvalidLiteral(context.onError, getOneOfInputObjectErrorMessage(type), nullField.value.kind === Kind.NULL ? valueNode : nullField.value, addPath(path, nullField.name.value, type.name));
            }
        }
    }
    else {
        const leafType = assertLeafType(type);
        let result;
        let caughtError;
        let originalError;
        try {
            if (leafType.coerceInputLiteral) {
                const literal = replaceVariables(valueNode, context.variables, context.fragmentVariableValues);
                result = isEnumType(leafType)
                    ? leafType.coerceInputLiteral(literal, hideSuggestions, context.suggestionBudget)
                    : leafType.coerceInputLiteral(literal);
            }
            else {
                result = leafType.parseLiteral(valueNode, context.variables?.coerced);
            }
        }
        catch (error) {
            if (error instanceof GraphQLError) {
                context.onError(error, pathToArray(path));
                return;
            }
            caughtError = error;
            originalError = ensureGraphQLError(error);
        }
        if (result === undefined) {
            reportInvalidLiteral(context.onError, getInvalidScalarMessage(type, print(valueNode), caughtError), valueNode, path, originalError);
        }
        else if (result === null) {
            return null;
        }
    }
}
function getScopedVariableValues(context, valueNode) {
    const variableName = valueNode.name.value;
    const { fragmentVariableValues, variables } = context;
    return fragmentVariableValues?.sources[variableName]
        ? fragmentVariableValues
        : variables;
}
function reportInvalidLiteral(onError, message, valueNode, path, originalError) {
    onError(new GraphQLError(message, {
        nodes: valueNode,
        originalError,
    }), pathToArray(path));
}
function getInvalidScalarMessage(type, value, caughtError) {
    const message = caughtError == null ? undefined : getCaughtErrorMessage(caughtError);
    return `Expected value of type "${type}"${message === undefined
        ? ', found'
        : `, but encountered error "${message}"; found`}: ${value}.`;
}
function getCaughtErrorMessage(caughtError) {
    if (isObjectLike(caughtError)) {
        const message = caughtError.message;
        if (typeof message === 'string' && message !== '') {
            return message;
        }
    }
    try {
        return String(caughtError);
    }
    catch {
    }
}
function getOneOfInputObjectErrorMessage(type) {
    return `Within OneOf Input Object type "${type}", exactly one field must be specified, and the value for that field must be non-null.`;
}
//# sourceMappingURL=validateInputValue.mjs.map