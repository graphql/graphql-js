import { inspect } from "../jsutils/inspect.mjs";
import { isIterableObject } from "../jsutils/isIterableObject.mjs";
import { isObjectLike } from "../jsutils/isObjectLike.mjs";
import { Kind } from "../language/kinds.mjs";
import { assertName } from "../type/assertName.mjs";
import { assertLeafType, isInputObjectType, isListType, isNonNullType, isRequiredInputField, } from "../type/definition.mjs";
export function valueToLiteral(value, type) {
    if (isNonNullType(type)) {
        const literal = valueToLiteral(value, type.ofType);
        if (literal?.kind === Kind.NULL) {
            return;
        }
        return literal;
    }
    if (value == null) {
        return { kind: Kind.NULL };
    }
    if (isListType(type)) {
        if (!isIterableObject(value)) {
            return valueToLiteral(value, type.ofType);
        }
        const values = [];
        for (const itemValue of value) {
            const itemNode = valueToLiteral(itemValue, type.ofType);
            if (!itemNode) {
                return;
            }
            values.push(itemNode);
        }
        return { kind: Kind.LIST, values };
    }
    if (isInputObjectType(type)) {
        if (!isObjectLike(value) || Array.isArray(value)) {
            return;
        }
        const fields = [];
        const fieldDefs = type.getFields();
        const hasUnknownField = Object.keys(value).some((name) => !Object.hasOwn(fieldDefs, name) && value[name] !== undefined);
        if (hasUnknownField) {
            return;
        }
        for (const field of Object.values(fieldDefs)) {
            const fieldValue = value[field.name];
            if (fieldValue === undefined) {
                if (isRequiredInputField(field)) {
                    return;
                }
            }
            else {
                const fieldNode = valueToLiteral(fieldValue, field.type);
                if (!fieldNode) {
                    return;
                }
                fields.push({
                    kind: Kind.OBJECT_FIELD,
                    name: { kind: Kind.NAME, value: field.name },
                    value: fieldNode,
                });
            }
        }
        if (type.isOneOf &&
            (fields.length !== 1 || fields[0].value.kind === Kind.NULL)) {
            return;
        }
        return { kind: Kind.OBJECT, fields };
    }
    const leafType = assertLeafType(type);
    try {
        return leafType.valueToLiteral
            ? leafType.valueToLiteral(value)
            : defaultScalarValueToLiteral(value);
    }
    catch (_error) {
    }
}
export function defaultScalarValueToLiteral(value) {
    if (value == null) {
        return { kind: Kind.NULL };
    }
    switch (typeof value) {
        case 'boolean':
            return { kind: Kind.BOOLEAN, value };
        case 'string':
            return { kind: Kind.STRING, value, block: false };
        case 'bigint':
            return { kind: Kind.INT, value: value.toString() };
        case 'number': {
            if (!Number.isFinite(value)) {
                return { kind: Kind.NULL };
            }
            const stringValue = String(value);
            return /^-?(?:0|[1-9][0-9]*)$/.test(stringValue)
                ? { kind: Kind.INT, value: stringValue }
                : { kind: Kind.FLOAT, value: stringValue };
        }
        case 'object': {
            if (isIterableObject(value)) {
                return {
                    kind: Kind.LIST,
                    values: Array.from(value, defaultScalarValueToLiteral),
                };
            }
            const objValue = value;
            const fields = [];
            for (const fieldName of Object.keys(objValue)) {
                const fieldValue = objValue[fieldName];
                if (fieldValue !== undefined) {
                    fields.push({
                        kind: Kind.OBJECT_FIELD,
                        name: { kind: Kind.NAME, value: assertName(fieldName) },
                        value: defaultScalarValueToLiteral(fieldValue),
                    });
                }
            }
            return { kind: Kind.OBJECT, fields };
        }
    }
    throw new TypeError(`Cannot convert value to AST: ${inspect(value)}.`);
}
//# sourceMappingURL=valueToLiteral.mjs.map