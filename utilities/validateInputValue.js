"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateInputValue = validateInputValue;
exports.validateInputLiteral = validateInputLiteral;
const didYouMean_ts_1 = require("../jsutils/didYouMean.js");
const enumerableKeys_ts_1 = require("../jsutils/enumerableKeys.js");
const inspect_ts_1 = require("../jsutils/inspect.js");
const isIterableObject_ts_1 = require("../jsutils/isIterableObject.js");
const isObjectLike_ts_1 = require("../jsutils/isObjectLike.js");
const keyMap_ts_1 = require("../jsutils/keyMap.js");
const Path_ts_1 = require("../jsutils/Path.js");
const suggestionList_ts_1 = require("../jsutils/suggestionList.js");
const ensureGraphQLError_ts_1 = require("../error/ensureGraphQLError.js");
const GraphQLError_ts_1 = require("../error/GraphQLError.js");
const kinds_ts_1 = require("../language/kinds.js");
const predicates_ts_1 = require("../language/predicates.js");
const printer_ts_1 = require("../language/printer.js");
const definition_ts_1 = require("../type/definition.js");
const replaceVariables_ts_1 = require("./replaceVariables.js");
function validateInputValue(inputValue, type, onError, hideSuggestions, suggestionBudget = new suggestionList_ts_1.SuggestionBudget()) {
    validateInputValueImpl(inputValue, type, onError, hideSuggestions, suggestionBudget, undefined);
}
function validateInputValueImpl(inputValue, type, onError, hideSuggestions, suggestionBudget, path) {
    if ((0, definition_ts_1.isNonNullType)(type)) {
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
    if ((0, definition_ts_1.isListType)(type)) {
        if (!(0, isIterableObject_ts_1.isIterableObject)(inputValue)) {
            validateInputValueImpl(inputValue, type.ofType, onError, hideSuggestions, suggestionBudget, path);
        }
        else {
            let index = 0;
            for (const itemValue of inputValue) {
                validateInputValueImpl(itemValue, type.ofType, onError, hideSuggestions, suggestionBudget, (0, Path_ts_1.addPath)(path, index++, undefined));
            }
        }
    }
    else if ((0, definition_ts_1.isInputObjectType)(type)) {
        if (!(0, isObjectLike_ts_1.isObjectLike)(inputValue) || Array.isArray(inputValue)) {
            reportInvalidValue(onError, `Expected value of type "${type}" to be an object, found: ${(0, inspect_ts_1.inspect)(inputValue)}.`, path);
            return;
        }
        const fieldDefs = type.getFields();
        let printedValue;
        let matchedFieldCount = 0;
        let nullField;
        for (const field of Object.values(fieldDefs)) {
            const fieldValue = inputValue[field.name];
            if (fieldValue === undefined) {
                if ((0, definition_ts_1.isRequiredInputField)(field)) {
                    reportInvalidValue(onError, `Expected value of type "${type}" to include required field "${field.name}", found: ${(printedValue ??= (0, inspect_ts_1.inspect)(inputValue))}.`, path);
                }
            }
            else {
                matchedFieldCount++;
                const result = validateInputValueImpl(fieldValue, field.type, onError, hideSuggestions, suggestionBudget, (0, Path_ts_1.addPath)(path, field.name, type.name));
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
                reportInvalidValue(onError, `Expected value of type "${type}" not to include unknown field "${(0, inspect_ts_1.truncateString)(fieldName)}"${suggestion ? `.${suggestion} Found` : ', found'}: ${(printedValue ??= (0, inspect_ts_1.inspect)(inputValue))}.`, path);
            }
        }
        if (type.isOneOf) {
            if (suppliedKeyCount !== 1 || matchedFieldCount !== 1) {
                reportInvalidValue(onError, getOneOfInputObjectErrorMessage(type), path);
            }
            else if (nullField !== undefined) {
                reportInvalidValue(onError, getOneOfInputObjectErrorMessage(type), (0, Path_ts_1.addPath)(path, nullField, type.name));
            }
        }
    }
    else {
        const leafType = (0, definition_ts_1.assertLeafType)(type);
        let result;
        let caughtError;
        let originalError;
        try {
            result = (0, definition_ts_1.isEnumType)(leafType)
                ? leafType.coerceInputValue(inputValue, hideSuggestions, suggestionBudget)
                : leafType.coerceInputValue(inputValue);
        }
        catch (error) {
            if (error instanceof GraphQLError_ts_1.GraphQLError) {
                onError(error, (0, Path_ts_1.pathToArray)(path));
                return;
            }
            caughtError = error;
            originalError = (0, ensureGraphQLError_ts_1.ensureGraphQLError)(error);
        }
        if (result === undefined) {
            reportInvalidValue(onError, getInvalidScalarMessage(type, (0, inspect_ts_1.inspect)(inputValue), caughtError), path, originalError);
        }
        else if (result === null) {
            return null;
        }
    }
}
function suggestInputField(fields, fieldName, hideSuggestions, budget) {
    return hideSuggestions || budget.exhausted
        ? ''
        : (0, didYouMean_ts_1.didYouMean)((0, suggestionList_ts_1.suggestionList)(fieldName, (0, enumerableKeys_ts_1.enumerableKeys)(fields), budget));
}
function reportInvalidValue(onError, message, path, originalError) {
    onError(new GraphQLError_ts_1.GraphQLError(message, { originalError }), (0, Path_ts_1.pathToArray)(path));
}
function validateInputLiteral(valueNode, type, onError, variables, fragmentVariableValues, hideSuggestions, suggestionBudget = new suggestionList_ts_1.SuggestionBudget()) {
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
    if (valueNode.kind === kinds_ts_1.Kind.VARIABLE) {
        if (context.static) {
            return;
        }
        const scopedVariableValues = getScopedVariableValues(context, valueNode);
        const value = scopedVariableValues?.coerced[valueNode.name.value];
        if ((0, definition_ts_1.isNonNullType)(type)) {
            if (value === undefined) {
                reportInvalidLiteral(context.onError, `Expected variable "$${(0, inspect_ts_1.truncateString)(valueNode.name.value)}" provided to type "${type}" to provide a runtime value.`, valueNode, path);
            }
            else if (value === null) {
                reportInvalidLiteral(context.onError, `Expected variable "$${(0, inspect_ts_1.truncateString)(valueNode.name.value)}" provided to non-null type "${type}" not to be null.`, valueNode, path);
            }
        }
        return;
    }
    if ((0, definition_ts_1.isNonNullType)(type)) {
        if (valueNode.kind === kinds_ts_1.Kind.NULL) {
            reportInvalidLiteral(context.onError, `Expected value of non-null type "${type}" not to be null.`, valueNode, path);
            return;
        }
        return validateInputLiteralImpl(context, valueNode, type.ofType, hideSuggestions, path);
    }
    if (valueNode.kind === kinds_ts_1.Kind.NULL) {
        return null;
    }
    if ((0, definition_ts_1.isListType)(type)) {
        if (valueNode.kind !== kinds_ts_1.Kind.LIST) {
            validateInputLiteralImpl(context, valueNode, type.ofType, hideSuggestions, path);
        }
        else {
            let index = 0;
            for (const itemNode of valueNode.values) {
                validateInputLiteralImpl(context, itemNode, type.ofType, hideSuggestions, (0, Path_ts_1.addPath)(path, index++, undefined));
            }
        }
    }
    else if ((0, definition_ts_1.isInputObjectType)(type)) {
        if (valueNode.kind !== kinds_ts_1.Kind.OBJECT) {
            reportInvalidLiteral(context.onError, `Expected value of type "${type}" to be an object, found: ${(0, printer_ts_1.printForError)(valueNode)}.`, valueNode, path);
            return;
        }
        const fieldDefs = type.getFields();
        const fieldNodes = (0, keyMap_ts_1.keyMap)(valueNode.fields, (field) => field.name.value);
        let printedValue;
        let nullField;
        for (const field of Object.values(fieldDefs)) {
            const fieldNode = fieldNodes[field.name];
            if (fieldNode === undefined) {
                if ((0, definition_ts_1.isRequiredInputField)(field)) {
                    reportInvalidLiteral(context.onError, `Expected value of type "${type}" to include required field "${field.name}", found: ${(printedValue ??= (0, printer_ts_1.printForError)(valueNode))}.`, valueNode, path);
                }
            }
            else {
                const fieldValueNode = fieldNode.value;
                if (fieldValueNode.kind === kinds_ts_1.Kind.VARIABLE && !context.static) {
                    const scopedVariableValues = getScopedVariableValues(context, fieldValueNode);
                    const variableName = fieldValueNode.name.value;
                    const value = scopedVariableValues?.coerced[variableName];
                    if (type.isOneOf) {
                        if (value === undefined) {
                            reportInvalidLiteral(context.onError, `Expected variable "$${(0, inspect_ts_1.truncateString)(variableName)}" provided to field "${field.name}" for OneOf Input Object type "${type}" to provide a runtime value.`, valueNode, path);
                        }
                        else if (value === null) {
                            reportInvalidLiteral(context.onError, `Expected variable "$${(0, inspect_ts_1.truncateString)(variableName)}" provided to field "${field.name}" for OneOf Input Object type "${type}" not to be null.`, valueNode, path);
                        }
                    }
                    else if (value === undefined && !(0, definition_ts_1.isRequiredInputField)(field)) {
                        continue;
                    }
                }
                const result = validateInputLiteralImpl(context, fieldValueNode, field.type, hideSuggestions, (0, Path_ts_1.addPath)(path, field.name, type.name));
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
                reportInvalidLiteral(context.onError, `Expected value of type "${type}" not to include unknown field "${(0, inspect_ts_1.truncateString)(fieldName)}"${suggestion ? `.${suggestion} Found` : ', found'}: ${(printedValue ??= (0, printer_ts_1.printForError)(valueNode))}.`, fieldNode, path);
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
                (!context.static || (0, predicates_ts_1.isConstValueNode)(nullField.value))) {
                reportInvalidLiteral(context.onError, getOneOfInputObjectErrorMessage(type), nullField.value.kind === kinds_ts_1.Kind.NULL ? valueNode : nullField.value, (0, Path_ts_1.addPath)(path, nullField.name.value, type.name));
            }
        }
    }
    else {
        const leafType = (0, definition_ts_1.assertLeafType)(type);
        let result;
        let caughtError;
        let originalError;
        try {
            if (leafType.coerceInputLiteral) {
                const literal = (0, replaceVariables_ts_1.replaceVariables)(valueNode, context.variables, context.fragmentVariableValues);
                result = (0, definition_ts_1.isEnumType)(leafType)
                    ? leafType.coerceInputLiteral(literal, hideSuggestions, context.suggestionBudget)
                    : leafType.coerceInputLiteral(literal);
            }
            else {
                result = leafType.parseLiteral(valueNode, context.variables?.coerced);
            }
        }
        catch (error) {
            if (error instanceof GraphQLError_ts_1.GraphQLError) {
                context.onError(error, (0, Path_ts_1.pathToArray)(path));
                return;
            }
            caughtError = error;
            originalError = (0, ensureGraphQLError_ts_1.ensureGraphQLError)(error);
        }
        if (result === undefined) {
            reportInvalidLiteral(context.onError, getInvalidScalarMessage(type, (0, printer_ts_1.printForError)(valueNode), caughtError), valueNode, path, originalError);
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
    onError(new GraphQLError_ts_1.GraphQLError(message, {
        nodes: valueNode,
        originalError,
    }), (0, Path_ts_1.pathToArray)(path));
}
function getInvalidScalarMessage(type, value, caughtError) {
    const message = caughtError == null ? undefined : getCaughtErrorMessage(caughtError);
    return `Expected value of type "${type}"${message === undefined
        ? ', found'
        : `, but encountered error "${message}"; found`}: ${value}.`;
}
function getCaughtErrorMessage(caughtError) {
    if ((0, isObjectLike_ts_1.isObjectLike)(caughtError)) {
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
//# sourceMappingURL=validateInputValue.js.map